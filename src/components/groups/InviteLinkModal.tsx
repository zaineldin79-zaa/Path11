import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import {
  joinGroupConfirmed,
  previewGroupInvite,
} from '../../lib/socialApi';
import type { GroupSummary, InvitePreviewResponse } from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';

interface InviteLinkModalProps {
  inviteToken: string;
  isAuthenticated: boolean;
  onClose: () => void;
  onRequireAuth: () => void;
  onJoined: (group: GroupSummary) => void;
}

export function InviteLinkModal({
  inviteToken,
  isAuthenticated,
  onClose,
  onRequireAuth,
  onJoined,
}: InviteLinkModalProps) {
  const { tx, language } = useLanguage();
  const [preview, setPreview] = useState<InvitePreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    previewGroupInvite({ token: inviteToken }).then((result) => {
      if (cancelled) return;
      setPreview(result);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [inviteToken, isAuthenticated]);

  const handleJoin = async () => {
    setError(null);
    setIsJoining(true);
    const result = await joinGroupConfirmed({ token: inviteToken });
    setIsJoining(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onJoined(result.group);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Group Invitation', 'دعوة إلى مجموعة')}
    >
      <div className="w-full max-w-[440px] rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-[#242424] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-4 mb-5">
          <h2 className="font-display font-bold text-[20px] text-white">
            {tx('Group Invitation', 'دعوة إلى مجموعة')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] -me-2 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#1C1C1C] cursor-pointer"
          >
            <X className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>

        {loading ? (
          <p className="text-[14px] text-[#A3A3A3] py-6 text-center">
            {tx('Verifying invitation…', 'جارٍ التحقق من الدعوة…')}
          </p>
        ) : !preview?.group ? (
          <div className="space-y-5">
            <p className="text-[14px] leading-[1.6] text-[#FF7A7A]">
              {preview?.message || tx('This invitation link is invalid or expired.', 'رابط الدعوة غير صالح أو منتهي الصلاحية.')}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[52px] rounded-2xl bg-[#1E1E1E] text-white font-semibold text-[15px] cursor-pointer"
            >
              {tx('Close', 'إغلاق')}
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="rounded-2xl bg-[#161616] border border-[#282828] p-4 flex items-start gap-4">
              <AvatarBadge
                name={preview.group.name}
                imageUrl={preview.group.avatarUrl}
                style={preview.group.avatarStyle}
                size="lg"
              />
              <div className="min-w-0 space-y-1">
                <p className="font-display font-bold text-[19px] text-white truncate" dir="auto">
                  {preview.group.name}
                </p>
                {preview.group.description && (
                  <p className="text-[13px] leading-[1.5] text-[#A3A3A3]" dir="auto">
                    {preview.group.description}
                  </p>
                )}
                <p className="text-[12px] text-[#8C8C8C] tabular-nums">
                  {tx(
                    `${preview.group.memberCount} ${preview.group.memberCount === 1 ? 'member' : 'members'}`,
                    `${preview.group.memberCount} عضو`,
                  )}
                </p>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-[13px] text-[#FF7A7A]">
                {error}
              </p>
            )}

            {!isAuthenticated ? (
              <div className="space-y-2.5">
                <p className="text-[13px] leading-[1.5] text-[#A3A3A3]">
                  {language === 'ar' ? (
                    <>
                      سجّل الدخول أو أنشئ حساب <span className="font-brand-latin">PATH</span> لتأكيد الانضمام إلى هذه المجموعة.
                    </>
                  ) : (
                    'Sign in or create a PATH account to confirm joining this group.'
                  )}
                </p>
                <button
                  type="button"
                  onClick={onRequireAuth}
                  className="w-full min-h-[54px] rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[15px] cursor-pointer"
                >
                  {tx('Continue to Sign In', 'المتابعة لتسجيل الدخول')}
                </button>
              </div>
            ) : preview.status === 'already_member' ? (
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[54px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer"
              >
                {tx("You're already in this group", 'أنت عضو بالفعل في هذه المجموعة')}
              </button>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => void handleJoin()}
                  disabled={isJoining}
                  className="w-full min-h-[54px] rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] disabled:opacity-60 text-black font-display font-bold text-[15px] cursor-pointer"
                >
                  {isJoining
                    ? tx('Joining…', 'جارٍ الانضمام…')
                    : tx(`Join ${preview.group.name}`, `انضم إلى ${preview.group.name}`)}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full min-h-[44px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
                >
                  {tx('Not now', 'ليس الآن')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
