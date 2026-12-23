import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  RefreshCw,
  Share2,
  Shield,
  Trash2,
  Trophy,
} from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import {
  fetchGroupDetail,
  regenerateGroupInvitation,
  revokeGroupInvitation,
} from '../../lib/socialApi';
import type { GroupDetailResponse } from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';

interface GroupDetailViewProps {
  groupId: string;
  onBack: () => void;
  onOpenLeaderboard: (groupId: string) => void;
}

export function GroupDetailView({
  groupId,
  onBack,
  onOpenLeaderboard,
}: GroupDetailViewProps) {
  const { tx, language } = useLanguage();
  const [detail, setDetail] = useState<GroupDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'regen' | 'revoke' | null>(null);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
    const res = await fetchGroupDetail(groupId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDetail(res.data);
  };

  useEffect(() => {
    void loadDetail();
  }, [groupId]);

  const handleCopy = async (text: string, which: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setError(tx('Could not copy to clipboard.', 'تعذّر النسخ إلى الحافظة.'));
    }
  };

  const handleShare = async () => {
    if (!detail?.invitation) return;
    const shareText = tx(
      `Join "${detail.group.name}" on PATH using code ${detail.invitation.code}`,
      `انضم إلى "${detail.group.name}" على PATH باستخدام الرمز ${detail.invitation.code}`,
    );
    if (navigator.share) {
      try {
        await navigator.share({
          title: tx(`Join ${detail.group.name} on PATH`, `انضم إلى ${detail.group.name} على PATH`),
          text: shareText,
          url: detail.invitation.inviteUrl,
        });
        return;
      } catch {
        // Fallback to copying link
      }
    }
    await handleCopy(detail.invitation.inviteUrl, 'link');
  };

  const handleRegenerate = async () => {
    if (busyAction) return;
    setBusyAction('regen');
    setError(null);
    const res = await regenerateGroupInvitation(groupId);
    setBusyAction(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDetail((prev) => (prev ? { ...prev, invitation: res.invitation } : prev));
  };

  const handleRevoke = async () => {
    if (!detail?.invitation || busyAction) return;
    setBusyAction('revoke');
    setError(null);
    const res = await revokeGroupInvitation(groupId, detail.invitation.id);
    setBusyAction(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDetail((prev) => (prev ? { ...prev, invitation: null } : prev));
  };

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 min-h-[40px] -ms-1 text-[14px] font-medium text-[#A3A3A3] hover:text-white cursor-pointer transition-colors"
      >
        <ArrowLeft className="w-4 h-4 rtl:rotate-180" strokeWidth={2} />
        <span>{tx('All Groups', 'كل المجموعات')}</span>
      </button>

      {loading ? (
        <p className="text-[14px] text-[#8C8C8C] py-8 text-center">
          {tx('Loading group…', 'جارٍ تحميل المجموعة…')}
        </p>
      ) : !detail ? (
        <p className="text-[14px] text-[#FF7A7A] py-8 text-center">
          {error || tx('Group could not be loaded.', 'تعذّر تحميل المجموعة.')}
        </p>
      ) : (
        <div className="space-y-6">
          {/* Group Header */}
          <div className="flex items-start gap-4">
            <AvatarBadge
              name={detail.group.name}
              imageUrl={detail.group.avatarUrl}
              style={detail.group.avatarStyle}
              size="lg"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="font-display font-bold text-[22px] leading-[1.2] text-white" dir="auto">
                {detail.group.name}
              </h2>
              {detail.group.description && (
                <p className="text-[14px] leading-[1.55] text-[#A3A3A3]" dir="auto">
                  {detail.group.description}
                </p>
              )}
              <p className="text-[13px] text-[#8C8C8C] tabular-nums">
                {tx(
                  `${detail.group.memberCount} ${detail.group.memberCount === 1 ? 'member' : 'members'}`,
                  `${detail.group.memberCount} عضو`,
                )}
                {detail.group.role === 'admin' ? ` · ${tx('Administrator', 'المشرف')}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenLeaderboard(detail.group.id)}
            className="w-full min-h-[50px] px-5 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer transition-[transform,background-color] duration-150"
          >
            <Trophy className="w-4 h-4" strokeWidth={2.2} />
            <span>{tx('View Group Leaderboard', 'عرض تصنيف المجموعة')}</span>
          </button>

          {error && (
            <p role="alert" className="text-[13px] text-[#FF7A7A]">
              {error}
            </p>
          )}

          {/* Admin-only Invitation Management */}
          {detail.group.role === 'admin' && (
            <section className="rounded-2xl bg-[#111111] border border-[#242424] p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
                <h3 className="font-display font-bold text-[16px] text-white">
                  {tx('Invitation Management', 'إدارة الدعوات')}
                </h3>
              </div>

              {detail.invitation ? (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-[#171717] border border-[#2A2A2A] px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-[11px] text-[#8C8C8C]">
                        {tx('Invitation code', 'رمز الدعوة')}
                      </p>
                      <p className="font-display font-bold text-[16px] tracking-[0.06em] text-[#FFD600] tabular-nums path-ltr">
                        {detail.invitation.code}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy(detail.invitation!.code, 'code')}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg bg-[#222222] hover:bg-[#2B2B2B] text-[13px] font-medium text-white cursor-pointer shrink-0"
                    >
                      {copied === 'code' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#FFD600]" />
                          <span className="text-[#FFD600]">{tx('Copied', 'تم النسخ')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>{tx('Copy Code', 'نسخ الرمز')}</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCopy(detail.invitation!.inviteUrl, 'link')}
                      className="min-h-[44px] px-3 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-[13px] font-medium text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      {copied === 'link' ? (
                        <>
                          <Check className="w-4 h-4 text-[#FFD600]" />
                          <span>{tx('Copied', 'تم النسخ')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4" />
                          <span>{tx('Copy Link', 'نسخ الرابط')}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleShare()}
                      className="min-h-[44px] px-3 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-[13px] font-medium text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Share2 className="w-4 h-4" />
                      <span>{tx('Share Link', 'مشاركة الرابط')}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-1 border-t border-[#1E1E1E]">
                    <button
                      type="button"
                      onClick={() => void handleRegenerate()}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1.5 min-h-[38px] text-[13px] font-medium text-[#FFD600] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {busyAction === 'regen'
                          ? tx('Generating…', 'جارٍ التوليد…')
                          : tx('Generate New Invitation Link', 'إنشاء رابط دعوة جديد')}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRevoke()}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1.5 min-h-[38px] text-[13px] font-medium text-[#FF8A8A] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>
                        {busyAction === 'revoke'
                          ? tx('Revoking…', 'جارٍ الإلغاء…')
                          : tx('Revoke Existing Link', 'إلغاء الرابط الحالي')}
                      </span>
                    </button>
                  </div>

                  {detail.invitation.expiresAt && (
                    <p className="text-[12px] text-[#737373]">
                      {tx('Active until', 'ساري حتى')}{' '}
                      {formatLocalizedDate(detail.invitation.expiresAt, language, {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-[13px] leading-[1.55] text-[#A3A3A3]">
                    {tx(
                      'No active invitation link right now. Previous links are revoked.',
                      'لا يوجد رابط دعوة نشط حاليًا. تم إلغاء الروابط السابقة.',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleRegenerate()}
                    disabled={busyAction !== null}
                    className="min-h-[44px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13px] inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>
                      {busyAction === 'regen'
                        ? tx('Generating…', 'جارٍ التوليد…')
                        : tx('Generate New Invitation Link', 'إنشاء رابط دعوة جديد')}
                    </span>
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Member list */}
          <section className="space-y-3">
            <h3 className="font-display font-bold text-[16px] text-white">
              {tx('Members', 'الأعضاء')}
            </h3>
            <ul className="border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A]">
              {detail.members.map((member) => (
                <li
                  key={member.id}
                  className="py-3.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <AvatarBadge
                      name={member.displayName}
                      imageUrl={member.avatarUrl}
                      style={member.role === 'admin' ? 'amber' : 'obsidian'}
                      size="sm"
                      shape="circle"
                    />
                    <div className="min-w-0">
                      <p className="text-[14px] font-medium text-white truncate">
                        <span dir="auto">{member.displayName}</span>
                        {member.isCurrentUser ? ` ${tx('(You)', '(أنت)')}` : ''}
                      </p>
                      <p className="text-[12px] text-[#8C8C8C] truncate">
                        <span className="path-ltr">@{member.username}</span>
                        {member.role === 'admin' ? ` · ${tx('Admin', 'مشرف')}` : ''}
                      </p>
                    </div>
                  </div>
                  <span className="text-[13px] font-semibold text-[#A3A3A3] tabular-nums shrink-0">
                    {member.score !== null ? member.score.toLocaleString('en-US') : '—'}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
