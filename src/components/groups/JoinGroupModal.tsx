import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link2, Ticket, X } from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import {
  joinGroupConfirmed,
  previewGroupInvite,
} from '../../lib/socialApi';
import type { GroupSummary, InvitePreviewResponse } from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';

interface JoinGroupModalProps {
  onClose: () => void;
  onJoined: (group: GroupSummary) => void;
  onOpenGroup: (groupId: string) => void;
}

export function JoinGroupModal({
  onClose,
  onJoined,
  onOpenGroup,
}: JoinGroupModalProps) {
  const { tx } = useLanguage();
  const [mode, setMode] = useState<'code' | 'link'>('code');
  const [inputValue, setInputValue] = useState('');
  const [preview, setPreview] = useState<InvitePreviewResponse | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setError(
        mode === 'code'
          ? tx('Please enter a group invitation code.', 'يرجى إدخال رمز دعوة المجموعة.')
          : tx('Please paste a group invitation link.', 'يرجى لصق رابط دعوة المجموعة.'),
      );
      return;
    }

    setIsChecking(true);
    const result = await previewGroupInvite(
      mode === 'code' ? { code: trimmed } : { input: trimmed },
    );
    setIsChecking(false);
    setPreview(result);
  };

  const handleConfirmJoin = async () => {
    if (!preview?.group || isJoining) return;
    setError(null);
    setIsJoining(true);
    const result = await joinGroupConfirmed(
      mode === 'code'
        ? { code: inputValue.trim() }
        : { input: inputValue.trim() },
    );
    setIsJoining(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onJoined(result.group);
    onOpenGroup(result.group.id);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={tx('Join Group', 'الانضمام إلى مجموعة')}
    >
      <div
        className="w-full max-w-[440px] rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-[#242424] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 mb-5">
          <h2 className="font-display font-bold text-[20px] text-white">
            {tx('Join Group', 'الانضمام إلى مجموعة')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] -me-2 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#1C1C1C] cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>

        {/* Option A / Option B selector */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#171717] mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('code');
              setPreview(null);
              setInputValue('');
              setError(null);
            }}
            className={`min-h-[42px] px-3 rounded-lg text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
              mode === 'code'
                ? 'bg-[#FFD600] text-black'
                : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            <Ticket className="w-4 h-4" strokeWidth={2} />
            <span>{tx('Invitation Code', 'رمز الدعوة')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setPreview(null);
              setInputValue('');
              setError(null);
            }}
            className={`min-h-[42px] px-3 rounded-lg text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
              mode === 'link'
                ? 'bg-[#FFD600] text-black'
                : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            <Link2 className="w-4 h-4" strokeWidth={2} />
            <span>{tx('Invitation Link', 'رابط الدعوة')}</span>
          </button>
        </div>

        {!preview?.group ? (
          <form onSubmit={handleCheck} className="space-y-4" noValidate>
            <div className="space-y-2">
              <label
                htmlFor="join-invite-input"
                className="block text-[13px] font-medium text-[#CCCCCC]"
              >
                {mode === 'code'
                  ? tx('Enter invitation code', 'أدخل رمز الدعوة')
                  : tx('Paste invitation link', 'الصق رابط الدعوة')}
              </label>
              <input
                id="join-invite-input"
                type="text"
                dir="ltr"
                value={inputValue}
                onChange={(e) => {
                  setInputValue(e.target.value);
                  setPreview(null);
                  setError(null);
                }}
                placeholder={mode === 'code' ? 'PATH-7K4M9X' : 'https://…?invite=…'}
                autoCapitalize={mode === 'code' ? 'characters' : 'none'}
                autoCorrect="off"
                className={`w-full min-h-[50px] px-4 rounded-2xl bg-[#161616] border border-[#2C2C2C] text-white placeholder:text-[#6B6B6B] text-[15px] focus:outline-none focus:border-[#FFD600] transition-colors ${
                  mode === 'code' ? 'tracking-[0.06em] uppercase font-medium' : ''
                }`}
              />
            </div>

            {preview && preview.status !== 'valid' && (
              <p role="alert" className="text-[13px] leading-[1.5] text-[#FF7A7A]">
                {preview.message || tx('This invitation is no longer valid.', 'هذه الدعوة لم تعد صالحة.')}
              </p>
            )}

            {error && (
              <p role="alert" className="text-[13px] leading-[1.5] text-[#FF7A7A]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={isChecking || !inputValue.trim()}
              className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] disabled:bg-[#1F1F1F] disabled:text-[#666666] text-black font-display font-bold text-[15px] cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,color] duration-150"
            >
              {isChecking ? tx('Checking…', 'جارٍ التحقق…') : tx('Find Group', 'البحث عن المجموعة')}
            </button>
          </form>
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
                <p className="font-display font-bold text-[18px] text-white truncate" dir="auto">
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

            {preview.status === 'already_member' ? (
              <button
                type="button"
                onClick={() => onOpenGroup(preview.group!.id)}
                className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[15px] cursor-pointer"
              >
                {tx('Already a member — open group', 'أنت عضو بالفعل — افتح المجموعة')}
              </button>
            ) : (
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleConfirmJoin()}
                  disabled={isJoining}
                  className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] disabled:opacity-60 text-black font-display font-bold text-[15px] cursor-pointer transition-[transform,background-color] duration-150"
                >
                  {isJoining ? tx('Joining…', 'جارٍ الانضمام…') : tx('Confirm & Join Group', 'تأكيد والانضمام للمجموعة')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreview(null);
                    setError(null);
                  }}
                  className="w-full min-h-[44px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
                >
                  {tx('Try another code or link', 'تجربة رمز أو رابط آخر')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
