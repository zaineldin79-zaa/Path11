import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Link2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserMinus,
  X,
} from 'lucide-react';
import {
  disconnectParentLink,
  fetchStudentParentAccess,
  generateParentInvitation,
  respondToParentRequest,
  revokeParentInvitation,
} from '../../lib/parentApi';
import type { StudentParentAccessData } from '../../lib/parentApi';
import { UserAvatarCircle } from '../settings/ProfileAvatarUploader';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import type { AppLanguage } from '../../lib/settingsApi';

interface StudentParentAccessModalProps {
  onClose: () => void;
}

function formatExpiry(iso: string, lang: AppLanguage): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return formatLocalizedDate(iso, lang, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatAuditEvent(type: string, lang: AppLanguage): string {
  switch (type) {
    case 'invite_created':
      return lang === 'ar' ? 'تم إنشاء دعوة' : 'Created invitation';
    case 'invite_revoked':
      return lang === 'ar' ? 'تم إلغاء الدعوة' : 'Revoked invitation';
    case 'requested':
      return lang === 'ar' ? 'طلب ربط جديد' : 'Connection requested';
    case 'approved':
      return lang === 'ar' ? 'تمت الموافقة على ولي الأمر' : 'Approved parent';
    case 'rejected':
      return lang === 'ar' ? 'تم رفض الطلب' : 'Declined request';
    case 'revoked':
      return lang === 'ar' ? 'تم فصل ولي الأمر' : 'Disconnected parent';
    default:
      return type;
  }
}

export function StudentParentAccessModal({ onClose }: StudentParentAccessModalProps) {
  const { language, tx } = useLanguage();
  const [data, setData] = useState<StudentParentAccessData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [freshInvite, setFreshInvite] = useState<{
    id: string;
    code: string;
    inviteUrl: string;
    expiresAt: string;
    qrDataUrl: string | null;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchStudentParentAccess();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData(res.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = async () => {
    setBusyId('generate');
    setError(null);
    setNotice(null);
    const res = await generateParentInvitation();
    if (!res.ok) {
      setBusyId(null);
      setError(res.error);
      return;
    }
    let qrDataUrl: string | null = null;
    try {
      qrDataUrl = await QRCode.toDataURL(res.invitation.inviteUrl, {
        width: 240,
        margin: 2,
        color: { dark: '#080808', light: '#FFFFFF' },
      });
    } catch {
      qrDataUrl = null;
    }
    setFreshInvite({
      id: res.invitation.id,
      code: res.invitation.code,
      inviteUrl: res.invitation.inviteUrl,
      expiresAt: res.invitation.expiresAt,
      qrDataUrl,
    });
    setNotice(
      tx(
        'New 24-hour invitation created. Previous unused invitations were revoked.',
        'تم إنشاء دعوة جديدة صالحة لمدة 24 ساعة. تم إلغاء الدعوات السابقة غير المستخدمة.',
      ),
    );
    setBusyId(null);
    void load();
  };

  const handleRevoke = async (invId: string) => {
    setBusyId(invId);
    setError(null);
    setNotice(null);
    const res = await revokeParentInvitation(invId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error ?? tx('Could not revoke invitation.', 'تعذّر إلغاء الدعوة.'));
      return;
    }
    if (freshInvite?.id === invId) setFreshInvite(null);
    setNotice(tx('Invitation revoked.', 'تم إلغاء الدعوة.'));
    void load();
  };

  const handleRespond = async (linkId: string, action: 'approve' | 'reject') => {
    setBusyId(linkId);
    setError(null);
    setNotice(null);
    const res = await respondToParentRequest(linkId, action);
    setBusyId(null);
    if (!res.ok) {
      setError(
        res.error ??
          (action === 'approve'
            ? tx('Could not approve request.', 'تعذّرت الموافقة على الطلب.')
            : tx('Could not decline request.', 'تعذّر رفض الطلب.')),
      );
      return;
    }
    setNotice(
      action === 'approve'
        ? tx('Parent approved.', 'تمت الموافقة على ولي الأمر.')
        : tx('Request declined.', 'تم رفض الطلب.'),
    );
    void load();
  };

  const handleDisconnect = async (linkId: string) => {
    setBusyId(linkId);
    setError(null);
    setNotice(null);
    const res = await disconnectParentLink(linkId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error ?? tx('Could not disconnect parent.', 'تعذّر فصل ولي الأمر.'));
      return;
    }
    setNotice(
      tx(
        'Parent disconnected. Their access has been revoked.',
        'تم فصل ولي الأمر وإلغاء صلاحية وصوله.',
      ),
    );
    void load();
  };

  const handleCopy = async (text: string, key: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError(tx('Could not copy to clipboard.', 'تعذّر النسخ إلى الحافظة.'));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Parent Access', 'وصول ولي الأمر')}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-white/[0.1] text-white p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display font-bold text-[20px] leading-tight text-white">
              {tx('Parent Access', 'وصول ولي الأمر')}
            </h2>
            <p className="mt-1 text-[13px] text-[#9A9A9A]">
              {tx(
                'Only parents you explicitly approve can view your classrooms, assignments, and released results.',
                'لا يمكن إلا لأولياء الأمور الذين توافق عليهم صراحةً الاطلاع على فصولك وواجباتك ونتائجك الصادرة.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close Parent Access', 'إغلاق وصول ولي الأمر')}
            className="min-w-[40px] min-h-[40px] rounded-xl bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center cursor-pointer transition-colors shrink-0"
          >
            <X className="w-4 h-4 text-[#D4D4D4]" />
          </button>
        </div>

        {error && (
          <div dir="auto" className="rounded-xl bg-red-500/10 border border-red-400/25 px-3.5 py-2.5 text-[13px] text-red-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl bg-[#FFD600]/10 border border-[#FFD600]/30 px-3.5 py-2.5 text-[13px] text-[#FFE875]">
            {notice}
          </div>
        )}

        {/* Generate secure QR / Code / Link */}
        <section className="rounded-2xl bg-[#151515] border border-white/[0.08] p-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-semibold text-[15px] text-white">
                {tx('Invite a parent', 'دعوة ولي أمر')}
              </h3>
              <p className="text-[12px] text-[#8E8E8E]">
                {tx(
                  'QR codes and links expire after 24 hours and carry no private info.',
                  'تنتهي صلاحية رموز QR والروابط بعد 24 ساعة ولا تحتوي على معلومات خاصة.',
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={busyId === 'generate'}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13px] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
            >
              {freshInvite || data?.activeInvitation ? (
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={2.4} />
              ) : (
                <QrCode className="w-3.5 h-3.5" strokeWidth={2.4} />
              )}
              <span>
                {busyId === 'generate'
                  ? tx('Creating…', 'جارٍ الإنشاء…')
                  : freshInvite || data?.activeInvitation
                    ? tx('Regenerate', 'إعادة توليد')
                    : tx('Generate', 'إنشاء')}
              </span>
            </button>
          </div>

          {freshInvite ? (
            <div className="space-y-4 pt-2 border-t border-white/[0.07]">
              {freshInvite.qrDataUrl && (
                <div className="flex justify-center">
                  <div className="p-3 rounded-2xl bg-white inline-block" dir="ltr">
                    <img
                      src={freshInvite.qrDataUrl}
                      alt={tx('Parent connection QR code', 'رمز QR لربط ولي الأمر')}
                      className="w-44 h-44 block"
                    />
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[#0D0D0D] border border-white/[0.08] px-3.5 py-2.5">
                <div>
                  <p className="text-[11px] text-[#8E8E8E]">
                    {tx('Invitation code', 'رمز الدعوة')}
                  </p>
                  <p
                    dir="ltr"
                    className="font-mono font-bold text-[18px] tracking-[0.12em] text-[#FFD600] tabular-nums path-ltr"
                  >
                    {freshInvite.code}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(freshInvite.code, 'code')}
                  className="min-h-[38px] px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] font-medium text-white flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedKey === 'code' ? <Check className="w-3.5 h-3.5 text-[#FFD600]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'code' ? tx('Copied', 'تم النسخ') : tx('Copy', 'نسخ')}</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px] text-[#9A9A9A] flex-wrap">
                <span>
                  {tx('Expires', 'تنتهي الصلاحية')} {formatExpiry(freshInvite.expiresAt, language)}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(freshInvite.inviteUrl, 'link')}
                    className="min-h-[34px] px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-white flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'link' ? <Check className="w-3.5 h-3.5 text-[#FFD600]" /> : <Link2 className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'link' ? tx('Copied link', 'تم نسخ الرابط') : tx('Copy link', 'نسخ الرابط')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRevoke(freshInvite.id)}
                    disabled={busyId === freshInvite.id}
                    className="min-h-[34px] px-2.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{tx('Revoke', 'إلغاء')}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : data?.activeInvitation ? (
            <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] text-[#8E8E8E]">
                  {tx('Active code · expires', 'رمز نشط · ينتهي في')} {formatExpiry(data.activeInvitation.expiresAt, language)}
                </p>
                <p
                  dir="ltr"
                  className="font-mono font-bold text-[16px] tracking-[0.1em] text-[#FFD600] tabular-nums path-ltr"
                >
                  {data.activeInvitation.code}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy(data.activeInvitation!.code, 'code')}
                  className="min-h-[36px] px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[12px] text-white flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedKey === 'code' ? <Check className="w-3.5 h-3.5 text-[#FFD600]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'code' ? tx('Copied', 'تم النسخ') : tx('Copy', 'نسخ')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRevoke(data.activeInvitation!.id)}
                  disabled={busyId === data.activeInvitation.id}
                  className="min-h-[36px] px-2.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-[12px] text-red-200 cursor-pointer"
                >
                  {tx('Revoke', 'إلغاء')}
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {loading && !data ? (
          <p className="text-[13px] text-[#8E8E8E] py-2">
            {tx('Loading parent connections…', 'جارٍ تحميل ارتباطات أولياء الأمور…')}
          </p>
        ) : (
          <>
            {/* Pending requests */}
            {data && data.pendingRequests.length > 0 && (
              <section className="space-y-2.5">
                <h3 className="font-display font-semibold text-[14px] text-[#FFD600]">
                  {tx('Waiting for your approval', 'بانتظار موافقتك')} ({data.pendingRequests.length})
                </h3>
                <div className="space-y-2">
                  {data.pendingRequests.map((req) => (
                    <div
                      key={req.id}
                      className="rounded-2xl bg-[#18160B] border border-[#FFD600]/30 p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatarCircle name={req.displayName} avatarUrl={req.avatarUrl} size="sm" />
                        <div className="min-w-0">
                          <p dir="auto" className="text-[14px] font-semibold text-white truncate">
                            {req.displayName}
                          </p>
                          <p className="text-[12px] text-[#9A9A9A] truncate">
                            <span className="path-ltr">@{req.username}</span> ·{' '}
                            {req.initiatedBy === 'qr'
                              ? tx('via QR code', 'عبر رمز QR')
                              : req.initiatedBy === 'code'
                                ? tx('via invite code', 'عبر رمز الدعوة')
                                : tx('via username', 'عبر اسم المستخدم')}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleRespond(req.id, 'approve')}
                          disabled={busyId === req.id}
                          className="min-h-[36px] px-3 rounded-lg bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[12px] cursor-pointer disabled:opacity-60"
                        >
                          {tx('Approve', 'موافقة')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRespond(req.id, 'reject')}
                          disabled={busyId === req.id}
                          className="min-h-[36px] px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white text-[12px] cursor-pointer disabled:opacity-60"
                        >
                          {tx('Decline', 'رفض')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Approved parents */}
            <section className="space-y-2.5">
              <h3 className="font-display font-semibold text-[14px] text-white flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#FFD600] shrink-0" />
                <span>
                  {tx('Connected parents', 'أولياء الأمور المرتبطون')} ({data?.approvedParents.length ?? 0})
                </span>
              </h3>
              {data && data.approvedParents.length > 0 ? (
                <div className="divide-y divide-white/[0.07] rounded-2xl bg-[#151515] border border-white/[0.08]">
                  {data.approvedParents.map((p) => (
                    <div key={p.id} className="p-3.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatarCircle name={p.displayName} avatarUrl={p.avatarUrl} size="sm" />
                        <div className="min-w-0">
                          <p dir="auto" className="text-[14px] font-medium text-white truncate">{p.displayName}</p>
                          <p className="text-[12px] text-[#8E8E8E] truncate path-ltr">@{p.username}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDisconnect(p.id)}
                        disabled={busyId === p.id}
                        className="min-h-[36px] px-3 rounded-lg bg-white/[0.06] hover:bg-red-500/20 text-[#D4D4D4] hover:text-red-200 text-[12px] flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                        <span>{tx('Disconnect', 'فصل')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[13px] text-[#8E8E8E] rounded-2xl bg-[#141414] border border-white/[0.06] p-3.5">
                  {tx(
                    'No parents are connected yet. Generate an invitation above or wait for a request to approve.',
                    'لا يوجد أولياء أمور مرتبطون بعد. أنشئ دعوة بالأعلى أو انتظر طلب ربط للموافقة عليه.',
                  )}
                </p>
              )}
            </section>

            {/* Audit history */}
            {data && data.auditHistory.length > 0 && (
              <section className="space-y-2">
                <h3 className="font-display font-semibold text-[13px] text-[#9A9A9A]">
                  {tx('Recent activity', 'النشاط الأخير')}
                </h3>
                <div className="divide-y divide-white/[0.06] text-[12px]">
                  {data.auditHistory.slice(0, 6).map((item) => (
                    <div key={item.id} className="py-2 flex items-center justify-between gap-3 text-[#9A9A9A]">
                      <span className="truncate">
                        <span className="text-white/90">{formatAuditEvent(item.eventType, language)}</span>
                        {' · '}
                        <span dir="auto">{item.actorName}</span>
                      </span>
                      <span className="shrink-0 tabular-nums">{formatExpiry(item.createdAt, language)}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
