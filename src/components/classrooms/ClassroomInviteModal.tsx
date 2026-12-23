import { useEffect, useState } from 'react';
import { GraduationCap, X } from 'lucide-react';
import { AvatarBadge } from '../groups/AvatarBadge';
import { joinClassroom, previewClassroomInvite } from '../../lib/classroomApi';
import type { ClassroomPreview, ClassroomSummary } from '../../lib/classroomApi';
import { useLanguage } from '../../lib/languageContext';

interface ClassroomInviteModalProps {
  inviteToken: string;
  isAuthenticated: boolean;
  onClose: () => void;
  onRequireAuth: () => void;
  onJoined: (classroom: ClassroomSummary) => void;
}

export function ClassroomInviteModal({
  inviteToken,
  isAuthenticated,
  onClose,
  onRequireAuth,
  onJoined,
}: ClassroomInviteModalProps) {
  const { tx } = useLanguage();
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string>('loading');
  const [preview, setPreview] = useState<ClassroomPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    setLoading(true);
    previewClassroomInvite({ token: inviteToken }).then((res) => {
      setLoading(false);
      if (!res.ok) {
        setStatus('invalid');
        setMessage(res.error);
        return;
      }
      setStatus(res.status);
      setPreview(res.preview ?? null);
      setMessage(res.message ?? null);
    });
  }, [inviteToken, isAuthenticated]);

  const handleConfirmJoin = async () => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    setJoining(true);
    const res = await joinClassroom({ token: inviteToken, confirmed: true });
    setJoining(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    onJoined(res.classroom);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-5"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Classroom invitation', 'دعوة فصل دراسي')}
    >
      <div className="w-full max-w-[400px] rounded-3xl bg-[#111111] border border-[#2A2A2A] p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div className="inline-flex items-center gap-2 text-[#FFD600] text-[13px] font-semibold">
            <GraduationCap className="w-4 h-4" />
            <span>{tx('Classroom Invitation', 'دعوة فصل دراسي')}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close', 'إغلاق')}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-[#9A9A9A] hover:text-white hover:bg-[#1E1E1E] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx('Checking invitation…', 'جارٍ التحقق من الدعوة…')}
          </p>
        ) : (
          <>
            {preview && (
              <div className="rounded-2xl bg-[#171717] border border-[#262626] p-4 flex items-center gap-3.5">
                <AvatarBadge
                  name={preview.name}
                  imageUrl={preview.avatarUrl}
                  style={preview.avatarStyle}
                  size="md"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-display font-bold text-[17px] text-white truncate" dir="auto">
                    {preview.name}
                  </p>
                  {preview.subject && (
                    <p className="text-[12.5px] text-[#FFD600]" dir="auto">{preview.subject}</p>
                  )}
                  <p className="text-[12.5px] text-[#9A9A9A] tabular-nums">
                    <span className="path-ltr">{preview.memberCount} / {preview.maxMembers}</span>{' '}
                    {tx('members', 'عضو')} ·{' '}
                    {tx(`${preview.remainingSpots} spots remaining`, `${preview.remainingSpots} مكان متاح`)}
                  </p>
                </div>
              </div>
            )}

            {message && (
              <p className="text-[13.5px] leading-[1.5] text-[#D4D4D4]">{message}</p>
            )}

            <div className="flex flex-col gap-2.5">
              {status === 'valid' && !isAuthenticated && (
                <button
                  type="button"
                  onClick={onRequireAuth}
                  className="w-full min-h-[50px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer"
                >
                  {tx('Continue to Sign In', 'المتابعة لتسجيل الدخول')}
                </button>
              )}
              {status === 'valid' && isAuthenticated && (
                <button
                  type="button"
                  disabled={joining}
                  onClick={() => void handleConfirmJoin()}
                  className="w-full min-h-[50px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
                >
                  {joining ? tx('Joining…', 'جارٍ الانضمام…') : tx('Confirm & Join Classroom', 'تأكيد والانضمام للفصل')}
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[46px] rounded-2xl bg-[#1A1A1A] border border-[#2C2C2C] text-white font-medium text-[14px] cursor-pointer"
              >
                {tx('Close', 'إغلاق')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
