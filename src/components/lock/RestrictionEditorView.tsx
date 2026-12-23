import { useState } from 'react';
import { ArrowLeft, Check, Info, Shield } from 'lucide-react';
import { MANAGED_APPS } from '../../lib/pathLockTypes';
import type {
  AppRestrictionConfig,
  RestrictionMode,
} from '../../lib/pathLockTypes';
import type { PlatformCapabilities } from '../../lib/pathLockBridge';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

interface RestrictionEditorViewProps {
  initialConfigs: Record<string, AppRestrictionConfig>;
  capabilities: PlatformCapabilities;
  onSave: (nextConfigs: Record<string, AppRestrictionConfig>) => void;
  onBack: () => void;
}

export function RestrictionEditorView({
  initialConfigs,
  capabilities,
  onSave,
  onBack,
}: RestrictionEditorViewProps) {
  const { language } = useLanguage();
  const [draft, setDraft] = useState<Record<string, AppRestrictionConfig>>(() => {
    const copy: Record<string, AppRestrictionConfig> = {};
    for (const [k, v] of Object.entries(initialConfigs)) {
      copy[k] = { ...v, blockedFeatures: [...v.blockedFeatures] };
    }
    return copy;
  });

  const updateApp = (appId: string, patch: Partial<AppRestrictionConfig>) => {
    setDraft((prev) => ({
      ...prev,
      [appId]: { ...prev[appId], ...patch },
    }));
  };

  const toggleFeature = (appId: string, featureId: string) => {
    const current = draft[appId];
    if (!current) return;
    const exists = current.blockedFeatures.includes(featureId);
    const nextFeatures = exists
      ? current.blockedFeatures.filter((id) => id !== featureId)
      : [...current.blockedFeatures, featureId];
    updateApp(appId, { blockedFeatures: nextFeatures });
  };

  const setMode = (appId: string, mode: RestrictionMode) => {
    updateApp(appId, { mode, enabled: true, keepAllowed: false });
  };

  return (
    <div className="animate-screen-enter space-y-6 text-start">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 min-h-[42px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx(language, 'Back', 'رجوع')}</span>
        </button>
        <span className="text-[12.5px] font-medium text-[#FFD600]">
          {tx(language, 'Edit Restrictions', 'تعديل القيود')}
        </span>
      </div>

      <div className="space-y-1.5">
        <h2 className="font-display font-bold text-[24px] leading-[1.18] tracking-[-0.02em] rtl:tracking-normal text-white">
          {tx(language, 'App Restrictions', 'قيود التطبيقات')}
        </h2>
        <p className="text-[14px] leading-[1.55] text-[#9A9A9A]">
          {language === 'ar' ? (
            <>
              اختر التطبيقات والأقسام المشتِّتة التي تريد أن يقيّدها{' '}
              <span className="font-brand-latin">PATH LOCK</span>.
            </>
          ) : (
            'Choose which apps and distracting sections you want PATH LOCK to restrict.'
          )}
        </p>
      </div>

      {/* Honest platform capability disclosure */}
      <div className="rounded-2xl bg-[#13120D] border border-[#FFD600]/30 p-4 flex items-start gap-3">
        <Info className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" strokeWidth={2.2} />
        <div className="space-y-1 text-[13px] leading-[1.5]">
          <p className="font-semibold text-white">
            {capabilities.platform === 'ios'
              ? tx(language, 'iPhone Screen Time Capabilities', 'إمكانيات مدة استخدام جهاز iPhone')
              : capabilities.platform === 'android'
                ? tx(language, 'Android Restriction Capabilities', 'إمكانيات قيود Android')
                : tx(language, 'Browser Preview Notice', 'ملاحظة معاينة المتصفح')}
          </p>
          <p className="text-[#BDBDBD]" dir="auto">{capabilities.summary}</p>
        </div>
      </div>

      <div className="space-y-4">
        {MANAGED_APPS.map((app) => {
          const cfg = draft[app.id];
          if (!cfg) return null;

          if (app.category === 'messaging') {
            return (
              <div
                key={app.id}
                className="rounded-3xl bg-[#111111] border border-[#242424] p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="font-display font-bold text-[17px] text-white font-brand-latin">
                      {app.name}
                    </h3>
                    <p className="text-[13px] text-[#9A9A9A]">
                      {tx(
                        language,
                        'Keep essential conversations and direct messages accessible during focus sessions.',
                        'أبقِ المحادثات الأساسية والرسائل المباشرة متاحة أثناء جلسات التركيز.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateApp(app.id, {
                        keepAllowed: !cfg.keepAllowed,
                        enabled: cfg.keepAllowed,
                      })
                    }
                    className={`min-h-[38px] px-3.5 rounded-xl border text-[12.5px] font-semibold shrink-0 cursor-pointer transition-colors ${
                      cfg.keepAllowed
                        ? 'bg-[#1B1606] border-[#FFD600] text-[#FFD600]'
                        : 'bg-[#191919] border-[#2E2E2E] text-[#CFCFCF]'
                    }`}
                  >
                    {cfg.keepAllowed
                      ? tx(language, 'Allowed', 'مسموح')
                      : tx(language, 'Restrict', 'تقييد')}
                  </button>
                </div>
              </div>
            );
          }

          return (
            <div
              key={app.id}
              className={`rounded-3xl bg-[#111111] border p-5 space-y-4 transition-colors ${
                cfg.enabled ? 'border-[#FFD600]/45' : 'border-[#242424]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h3 className="font-display font-bold text-[17px] text-white font-brand-latin">
                    {app.name}
                  </h3>
                  <p className="text-[12.5px] text-[#8C8C8C]">
                    {cfg.enabled
                      ? cfg.mode === 'full_app'
                        ? tx(language, 'Full App Restriction selected', 'تم اختيار حظر التطبيق بالكامل')
                        : tx(language, 'Selective Content Restriction selected', 'تم اختيار حظر المحتوى الانتقائي')
                      : tx(language, 'Not restricted', 'غير مقيّد')}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    updateApp(app.id, { enabled: !cfg.enabled, keepAllowed: false })
                  }
                  aria-pressed={cfg.enabled}
                  className={`min-w-[68px] min-h-[38px] px-3.5 rounded-xl text-[12.5px] font-semibold cursor-pointer transition-colors ${
                    cfg.enabled
                      ? 'bg-[#FFD600] text-black'
                      : 'bg-[#1A1A1A] border border-[#2C2C2C] text-[#A3A3A3]'
                  }`}
                >
                  {cfg.enabled ? tx(language, 'On', 'مفعّل') : tx(language, 'Off', 'متوقف')}
                </button>
              </div>

              {cfg.enabled && (
                <>
                  {/* Mode switcher: Full App vs Selective */}
                  <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#181818] border border-[#262626]">
                    <button
                      type="button"
                      onClick={() => setMode(app.id, 'full_app')}
                      className={`min-h-[40px] px-2.5 rounded-xl text-[12.5px] font-semibold cursor-pointer transition-colors ${
                        cfg.mode === 'full_app'
                          ? 'bg-[#FFD600] text-black'
                          : 'text-[#A3A3A3] hover:text-white'
                      }`}
                    >
                      {tx(language, 'Full App', 'التطبيق بالكامل')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode(app.id, 'selective')}
                      className={`min-h-[40px] px-2.5 rounded-xl text-[12.5px] font-semibold cursor-pointer transition-colors ${
                        cfg.mode === 'selective'
                          ? 'bg-[#FFD600] text-black'
                          : 'text-[#A3A3A3] hover:text-white'
                      }`}
                    >
                      {tx(language, 'Selective', 'انتقائي')}
                    </button>
                  </div>

                  {cfg.mode === 'full_app' ? (
                    <div className="rounded-2xl bg-[#171717] border border-[#262626] p-3.5 flex items-start gap-2.5 text-[13px] text-[#CFCFCF]">
                      <Shield className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" />
                      <p>
                        {language === 'ar' ? (
                          <>
                            يقيّد تطبيق <span className="font-brand-latin">{app.name}</span> بالكامل حيثما يدعم نظام تشغيل جهازك ذلك.
                            {!capabilities.supportsFullAppBlocking &&
                              ' (تم حفظ الإعداد؛ يتطلب تطبيق PATH على Android أو iPhone للتطبيق الفعلي.)'}
                          </>
                        ) : (
                          <>
                            Restricts {app.name} completely where supported by your device&apos;s operating system.
                            {!capabilities.supportsFullAppBlocking &&
                              ' (Saved as configured; requires the Android or iPhone PATH app to enforce.)'}
                          </>
                        )}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {app.selectiveLimitationNote && (
                        <div className="rounded-2xl bg-[#171612] border border-[#3A3520] p-3.5 space-y-2">
                          <p className="text-[12.5px] leading-[1.5] text-[#D7CEAA]" dir="auto">
                            {app.selectiveLimitationNote}
                          </p>
                          <button
                            type="button"
                            onClick={() => setMode(app.id, 'full_app')}
                            className="text-[12.5px] font-semibold text-[#FFD600] hover:underline cursor-pointer"
                          >
                            {language === 'ar'
                              ? `تحويل ${app.name} إلى حظر التطبيق بالكامل`
                              : `Switch ${app.name} to Full App Restriction`}
                          </button>
                        </div>
                      )}

                      <ul className="space-y-2">
                        {app.features.map((feat) => {
                          const isAllowedIntent = feat.recommended === 'allow';
                          const isBlocked = cfg.blockedFeatures.includes(feat.id);

                          return (
                            <li key={feat.id}>
                              <button
                                type="button"
                                disabled={isAllowedIntent}
                                onClick={() => toggleFeature(app.id, feat.id)}
                                className={`w-full rounded-2xl p-3.5 border text-start flex items-start justify-between gap-3 transition-colors ${
                                  isAllowedIntent
                                    ? 'bg-[#141414] border-[#222222] cursor-default'
                                    : isBlocked
                                      ? 'bg-[#1A1606] border-[#FFD600]/45 cursor-pointer'
                                      : 'bg-[#161616] border-[#262626] cursor-pointer hover:border-[#3A3A3A]'
                                }`}
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <p className="text-[14px] font-semibold text-white" dir="auto">
                                    {feat.label}
                                  </p>
                                  <p className="text-[12.5px] text-[#9A9A9A] leading-[1.4]" dir="auto">
                                    {feat.description}
                                  </p>
                                </div>
                                <span
                                  className={`shrink-0 inline-flex items-center gap-1 text-[12px] font-semibold mt-0.5 ${
                                    isAllowedIntent
                                      ? 'text-[#CFCFCF]'
                                      : isBlocked
                                        ? 'text-[#FFD600]'
                                        : 'text-[#8C8C8C]'
                                  }`}
                                >
                                  {isAllowedIntent ? (
                                    tx(language, 'Keep allowed', 'إبقاء مسموحاً')
                                  ) : isBlocked ? (
                                    <>
                                      <Check className="w-3.5 h-3.5" />
                                      {tx(language, 'Block', 'حظر')}
                                    </>
                                  ) : (
                                    tx(language, 'Allow', 'سماح')
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[54px] px-6 rounded-2xl bg-[#161616] border border-[#2A2A2A] text-white font-semibold text-[15px] cursor-pointer"
        >
          {tx(language, 'Cancel', 'إلغاء')}
        </button>
        <button
          type="button"
          onClick={() => onSave(draft)}
          className="flex-1 min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] cursor-pointer transition-[transform,background-color] duration-150"
        >
          {tx(language, 'Save Restrictions', 'حفظ القيود')}
        </button>
      </div>
    </div>
  );
}
