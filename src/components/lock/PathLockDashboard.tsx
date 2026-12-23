import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Info, Settings, SlidersHorizontal } from 'lucide-react';
import { PathLockHeroButton } from './PathLockHeroButton';
import { RestrictionEditorView } from './RestrictionEditorView';
import { PathLockDeactivationView } from './PathLockDeactivationView';
import { PathLockSettingsSheet } from './PathLockSettingsSheet';
import {
  MANAGED_APPS,
  RESTRICTION_STATUS_META,
} from '../../lib/pathLockTypes';
import type {
  AppRestrictionConfig,
  PathLockPersistedState,
  RestrictionStatus,
} from '../../lib/pathLockTypes';
import {
  applyPathLockRestrictions,
  deactivatePathLockRestrictions,
  getPlatformCapabilities,
  requestPathLockPermissions,
} from '../../lib/pathLockBridge';
import { loadPathLockState, savePathLockState } from '../../lib/pathLockStorage';
import { fetchFreedomModeStatus } from '../../lib/plannerApi';
import type { FreedomModeStatus } from '../../lib/plannerApi';
import { formatFreedomExpiryTime } from '../../lib/pathLockFreedom';
import { recordPathLockNotification } from '../../lib/notificationsApi';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

interface PathLockDashboardProps {
  userId: string;
}

type LockSubView = 'dashboard' | 'edit' | 'deactivate';

interface SummaryRow {
  key: string;
  title: string;
  detail: string;
  status: RestrictionStatus;
}

const STATUS_LABEL_AR: Record<RestrictionStatus, string> = {
  configured: 'مُعدّ',
  permission_required: 'يتطلب إذناً',
  active: 'نشط',
  unsupported: 'غير مدعوم',
  failed: 'فشل',
};

export function PathLockDashboard({ userId }: PathLockDashboardProps) {
  const { language } = useLanguage();
  const capabilities = useMemo(() => getPlatformCapabilities(), []);
  const [state, setState] = useState<PathLockPersistedState>(() =>
    loadPathLockState(userId),
  );
  const [subView, setSubView] = useState<LockSubView>('dashboard');
  const [showSettings, setShowSettings] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [permMessage, setPermMessage] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(
    state.lastActivationMessage,
  );
  const [freedomMode, setFreedomMode] = useState<FreedomModeStatus | null>(null);

  useEffect(() => {
    setState(loadPathLockState(userId));
  }, [userId]);

  // Load persisted Freedom Mode status and automatically end it at local midnight
  useEffect(() => {
    let cancelled = false;
    let expiryTimer: number | null = null;

    fetchFreedomModeStatus().then((res) => {
      if (cancelled || !res.ok) return;
      const active = res.freedomMode?.active ? res.freedomMode : null;
      setFreedomMode(active);
      if (active) {
        const msLeft = Math.max(0, Date.parse(active.expiresAt) - Date.now());
        expiryTimer = window.setTimeout(() => {
          if (!cancelled) {
            setFreedomMode(null);
          }
        }, Math.min(msLeft + 250, 2_147_000_000));
      }
    });

    return () => {
      cancelled = true;
      if (expiryTimer !== null) {
        window.clearTimeout(expiryTimer);
      }
    };
  }, [userId]);

  const commitState = (
    updater: (prev: PathLockPersistedState) => PathLockPersistedState,
  ) => {
    setState((prev) => {
      const next = updater(prev);
      savePathLockState(userId, next);
      return next;
    });
  };

  const isActive = state.lockStatus === 'active';
  const isActivating = state.lockStatus === 'activating';

  // Compute honest summary rows distinguishing configured vs permission_required vs active vs unsupported vs failed
  const summaryRows = useMemo<SummaryRow[]>(() => {
    if (isActive && state.runtimeResults.length > 0) {
      return state.runtimeResults.map((res, idx) => ({
        key: `${res.appId}-${res.featureId ?? 'app'}-${idx}`,
        title: res.label,
        detail: res.reason,
        status: res.status,
      }));
    }

    const runtimeMap = new Map<string, { status: RestrictionStatus; reason: string }>();
    for (const r of state.runtimeResults) {
      runtimeMap.set(`${r.appId}:${r.featureId ?? 'app'}`, {
        status: r.status,
        reason: r.reason,
      });
    }

    const rows: SummaryRow[] = [];
    for (const app of MANAGED_APPS) {
      const cfg = state.selectedApps[app.id];
      if (!cfg) continue;

      if (cfg.keepAllowed) {
        rows.push({
          key: `${app.id}-allowed`,
          title:
            language === 'ar'
              ? `${app.name} — مسموح`
              : `${app.name} — Allowed`,
          detail: tx(
            language,
            'Kept accessible for communication.',
            'يبقى متاحاً للتواصل.',
          ),
          status: 'configured',
        });
        continue;
      }

      if (!cfg.enabled) continue;

      if (cfg.mode === 'full_app') {
        const runtime = runtimeMap.get(`${app.id}:app`);
        const status: RestrictionStatus = runtime
          ? runtime.status
          : !capabilities.supportsFullAppBlocking
            ? 'unsupported'
            : state.permissionStatus !== 'granted'
              ? 'configured'
              : 'configured';
        rows.push({
          key: `${app.id}-full`,
          title:
            language === 'ar'
              ? `${app.name} — التطبيق بالكامل`
              : `${app.name} — Full app`,
          detail:
            runtime?.reason ??
            (capabilities.supportsFullAppBlocking
              ? tx(language, 'Full-app restriction configured.', 'تم إعداد حظر التطبيق بالكامل.')
              : tx(
                  language,
                  'Saved. Requires native Android or iPhone app to enforce.',
                  'محفوظ. يتطلب تطبيق Android أو iPhone للتطبيق الفعلي.',
                )),
          status,
        });
      } else {
        for (const featId of cfg.blockedFeatures) {
          const feat = app.features.find((f) => f.id === featId);
          if (!feat) continue;
          const runtime = runtimeMap.get(`${app.id}:${feat.id}`);
          const status: RestrictionStatus = runtime
            ? runtime.status
            : !capabilities.supportsSelectiveInAppBlocking
              ? 'unsupported'
              : 'configured';
          rows.push({
            key: `${app.id}-${feat.id}`,
            title: `${app.name} ${feat.label}`,
            detail:
              runtime?.reason ??
              (capabilities.supportsSelectiveInAppBlocking
                ? tx(language, 'Selective restriction configured.', 'تم إعداد الحظر الانتقائي.')
                : tx(
                    language,
                    'Selective in-app blocking is unavailable on this device. Switch to Full App Restriction.',
                    'الحظر الانتقائي داخل التطبيق غير متاح على هذا الجهاز. حوّل إلى حظر التطبيق بالكامل.',
                  )),
            status,
          });
        }
      }
    }

    return rows;
  }, [
    isActive,
    state.runtimeResults,
    state.selectedApps,
    state.permissionStatus,
    capabilities,
    language,
  ]);

  const handleActivate = async () => {
    if (isActive || isActivating) return;
    setStatusBanner(null);
    commitState((prev) => ({ ...prev, lockStatus: 'activating' }));

    const result = await applyPathLockRestrictions(Object.values(state.selectedApps));
    const nowIso = new Date().toISOString();

    commitState((prev) => ({
      ...prev,
      permissionStatus: result.permissionStatus,
      lockStatus: result.overallStatus,
      runtimeResults: result.results,
      lastActivationAt: result.overallStatus === 'active' ? nowIso : prev.lastActivationAt,
      lastActivationMessage: result.message,
    }));
    setStatusBanner(result.message);
    if (result.overallStatus === 'active') {
      void recordPathLockNotification('activated');
    } else if (result.overallStatus === 'permission_required') {
      void recordPathLockNotification('permission_issue');
    } else if (result.overallStatus === 'failed') {
      void recordPathLockNotification('restriction_failure');
    }
  };

  const handleSaveRestrictions = (nextConfigs: Record<string, AppRestrictionConfig>) => {
    const allowedAppIds = Object.values(nextConfigs)
      .filter((c) => c.keepAllowed)
      .map((c) => c.appId);
    commitState((prev) => ({
      ...prev,
      selectedApps: nextConfigs,
      allowedAppIds,
      lockStatus: prev.lockStatus === 'active' ? 'active' : 'ready',
      runtimeResults: prev.lockStatus === 'active' ? prev.runtimeResults : [],
      lastActivationMessage:
        prev.lockStatus === 'active' ? prev.lastActivationMessage : null,
    }));
    setStatusBanner(tx(language, 'Restrictions saved.', 'تم حفظ القيود.'));
    setSubView('dashboard');
  };

  const handleRequestPermission = async () => {
    setRequestingPerm(true);
    const res = await requestPathLockPermissions();
    setRequestingPerm(false);
    setPermMessage(res.message);
    commitState((prev) => ({ ...prev, permissionStatus: res.status }));
  };

  const handleConfirmDeactivate = async () => {
    const res = await deactivatePathLockRestrictions();
    const nowIso = new Date().toISOString();
    if (!res.ok) {
      setStatusBanner(res.message);
      setSubView('dashboard');
      return;
    }
    commitState((prev) => ({
      ...prev,
      lockStatus: 'ready',
      runtimeResults: [],
      lastDeactivationAt: nowIso,
      lastActivationMessage: res.message,
    }));
    setStatusBanner(res.message);
    setSubView('dashboard');
    void recordPathLockNotification('deactivated');
  };

  const statusHeadline =
    state.lockStatus === 'active'
      ? tx(language, 'ACTIVE', 'مفعّل')
      : state.lockStatus === 'activating'
        ? tx(language, 'ACTIVATING…', 'جارٍ التفعيل…')
        : state.lockStatus === 'permission_required'
          ? tx(language, 'PERMISSION REQUIRED', 'يتطلب إذناً')
          : state.lockStatus === 'unsupported'
            ? tx(language, 'UNSUPPORTED ON WEB', 'غير مدعوم على الويب')
            : state.lockStatus === 'failed'
              ? tx(language, 'NOT APPLIED', 'لم يُطبَّق')
              : tx(language, 'READY', 'جاهز');

  return (
    <main className="animate-screen-enter relative z-10 flex-1 w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-4 pb-[calc(116px+env(safe-area-inset-bottom))] space-y-6">
      {/* Top dashboard header */}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1 text-start">
          <h1 className="font-display font-black text-[clamp(1.85rem,6vw,2.25rem)] leading-[1.08] tracking-[0.04em] text-white font-brand-latin">
            PATH LOCK
          </h1>
          <p className="text-[15px] text-[#9A9A9A]">
            {tx(language, 'Your phone. Your control.', 'هاتفك. تحكّمك الكامل.')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowSettings(true)}
          aria-label={tx(language, 'PATH LOCK settings', 'إعدادات PATH LOCK')}
          className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] cursor-pointer transition-colors"
        >
          <Settings className="w-[21px] h-[21px]" strokeWidth={1.9} />
        </button>
      </div>

      {subView === 'edit' && (
        <RestrictionEditorView
          initialConfigs={state.selectedApps}
          capabilities={capabilities}
          onSave={handleSaveRestrictions}
          onBack={() => setSubView('dashboard')}
        />
      )}

      {subView === 'deactivate' && (
        <PathLockDeactivationView
          onCancel={() => setSubView('dashboard')}
          onConfirmDeactivate={handleConfirmDeactivate}
        />
      )}

      {subView === 'dashboard' && (
        <div className="space-y-7">
          {freedomMode?.active && (
            <div
              role="status"
              className="rounded-2xl bg-[#151206] border border-[#FFD600]/55 px-4 py-3.5 text-start space-y-1 shadow-[0_0_28px_rgba(255,214,0,0.12)]"
            >
              <p className="font-display font-bold text-[12px] tracking-[0.14em] rtl:tracking-normal uppercase text-[#FFD600]">
                {language === 'ar' ? (
                  <>
                    وضع الحرية من <span className="font-brand-latin">PATH</span>
                  </>
                ) : (
                  'Path Freedom Mode'
                )}
              </p>
              <p className="text-[13.5px] leading-[1.5] text-white">
                {language === 'ar'
                  ? `نشط حتى ${formatFreedomExpiryTime(freedomMode.expiresAt)}. تم حفظ إعدادات القيود وإيقافها مؤقتاً حتى منتصف الليل.`
                  : `Active until ${formatFreedomExpiryTime(freedomMode.expiresAt)}. Your saved restriction settings are preserved and paused until midnight.`}
              </p>
              {isActive && (
                <p className="text-[12px] text-[#FFD600]/90 pt-0.5">
                  {language === 'ar' ? (
                    <>
                      إذا لم يتمكن جهازك من فك القفل تلقائياً، استخدم إيقاف{' '}
                      <span className="font-brand-latin">PATH LOCK</span> أدناه أو راجع إعدادات الجهاز.
                    </>
                  ) : (
                    'If your device could not release an active lock automatically, use Deactivate PATH LOCK below or check device Settings.'
                  )}
                </p>
              )}
            </div>
          )}

          {/* Symmetrical central activation hero */}
          <div className="flex flex-col items-center text-center pt-2 pb-1 space-y-4">
            <span
              className={`font-display font-bold text-[12.5px] tracking-[0.18em] rtl:tracking-normal ${
                isActive
                  ? 'text-[#FFD600]'
                  : freedomMode?.active
                    ? 'text-[#FFD600]'
                  : state.lockStatus === 'failed'
                    ? 'text-[#FF8A8A]'
                    : state.lockStatus === 'permission_required'
                      ? 'text-[#FFD600]'
                      : 'text-[#9A9A9A]'
              }`}
            >
              {isActive
                ? statusHeadline
                : freedomMode?.active
                  ? tx(language, 'FREEDOM MODE ACTIVE', 'وضع الحرية نشط')
                  : statusHeadline}
            </span>

            <PathLockHeroButton
              status={state.lockStatus}
              disabled={isActivating || isActive}
              onClick={() => void handleActivate()}
            />

            {statusBanner && (
              <div
                role="status"
                className={`max-w-[38ch] rounded-2xl px-4 py-3 border text-[13.5px] leading-[1.5] flex items-start gap-2.5 text-start ${
                  isActive
                    ? 'bg-[#171306] border-[#FFD600]/45 text-[#FFE566]'
                    : state.lockStatus === 'unsupported' || state.lockStatus === 'permission_required'
                      ? 'bg-[#15130D] border-[#FFD600]/30 text-[#DEDEDE]'
                      : 'bg-[#141414] border-[#262626] text-[#CFCFCF]'
                }`}
              >
                {isActive ? (
                  <CheckCircle2 className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" />
                )}
                <span dir="auto">{statusBanner}</span>
              </div>
            )}

            {/* Primary One-Touch Action */}
            <div className="w-full max-w-[340px] pt-1">
              {isActive ? (
                <button
                  type="button"
                  onClick={() => setSubView('deactivate')}
                  className="w-full min-h-[56px] px-8 rounded-2xl bg-[#161616] hover:bg-[#1F1F1F] active:scale-[0.98] border border-[#323232] text-white font-display font-bold text-[15.5px] cursor-pointer transition-[transform,background-color] duration-150"
                >
                  {language === 'ar' ? (
                    <>
                      إيقاف <span className="font-brand-latin">PATH LOCK</span>
                    </>
                  ) : (
                    'Deactivate PATH LOCK'
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isActivating}
                  onClick={() => void handleActivate()}
                  className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 text-black font-display font-bold text-[16px] cursor-pointer transition-[transform,background-color,opacity] duration-150 shadow-[0_10px_28px_rgba(255,214,0,0.2)]"
                >
                  {isActivating ? (
                    tx(language, 'Activating…', 'جارٍ التفعيل…')
                  ) : language === 'ar' ? (
                    <>
                      تفعيل <span className="font-brand-latin">PATH LOCK</span>
                    </>
                  ) : (
                    'Activate PATH LOCK'
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Saved Restrictions Summary */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display font-bold text-[18px] text-white">
                {isActive
                  ? tx(language, 'Enabled Restrictions', 'القيود المفعّلة')
                  : tx(language, 'Your Restrictions', 'قيودك')}
              </h2>
              <button
                type="button"
                onClick={() => setSubView('edit')}
                className="min-h-[38px] px-3 rounded-xl bg-[#151515] hover:bg-[#1E1E1E] border border-[#282828] text-[12.5px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>{tx(language, 'Edit Restrictions', 'تعديل القيود')}</span>
              </button>
            </div>

            {summaryRows.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-7 text-center">
                <p className="text-[14px] text-[#9A9A9A]">
                  {tx(
                    language,
                    'No restrictions selected yet. Tap Edit Restrictions to configure your setup.',
                    'لم يتم اختيار قيود بعد. اضغط على تعديل القيود لضبط إعداداتك.',
                  )}
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {summaryRows.map((row) => {
                  const meta = RESTRICTION_STATUS_META[row.status];
                  return (
                    <li
                      key={row.key}
                      className="rounded-2xl bg-[#111111] border border-[#222222] px-4 py-3.5 flex items-start justify-between gap-3 text-start"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-[14px] font-semibold text-white" dir="auto">{row.title}</p>
                        <p className="text-[12.5px] text-[#8C8C8C] leading-[1.45]" dir="auto">
                          {row.detail}
                        </p>
                      </div>
                      <span
                        className={`text-[12px] font-semibold whitespace-nowrap shrink-0 mt-0.5 ${meta.toneClass}`}
                      >
                        {language === 'ar' ? STATUS_LABEL_AR[row.status] ?? meta.label : meta.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Compact honest safety note */}
          <p className="text-[12px] leading-[1.55] text-[#7D7D7D] text-center max-w-[44ch] mx-auto">
            {language === 'ar' ? (
              <>
                لا يحظر <span className="font-brand-latin">PATH LOCK</span> أبداً مكالمات الطوارئ أو وظائف الهاتف الأساسية أو إعدادات الجهاز.
              </>
            ) : (
              'Emergency calls, essential phone functions, and device settings are never blocked by PATH LOCK.'
            )}
          </p>
        </div>
      )}

      {showSettings && (
        <PathLockSettingsSheet
          capabilities={capabilities}
          permissionStatus={state.permissionStatus}
          permissionMessage={permMessage}
          requestingPermission={requestingPerm}
          onRequestPermission={() => void handleRequestPermission()}
          onClose={() => setShowSettings(false)}
        />
      )}
    </main>
  );
}
