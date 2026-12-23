import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Camera, Trash2, Upload } from 'lucide-react';
import type { PublicUser } from '../../lib/authApi';
import { getInitials, processAvatarFile } from '../../lib/avatarUpload';
import { updateProfileSettings } from '../../lib/settingsApi';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

export function UserAvatarCircle({
  name,
  avatarUrl,
  size = 'md',
}: {
  name: string;
  avatarUrl?: string | null;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(avatarUrl && avatarUrl !== failedSrc);

  const dims =
    size === 'sm'
      ? 'w-10 h-10 text-[13px]'
      : size === 'lg'
        ? 'w-[72px] h-[72px] text-[22px]'
        : 'w-12 h-12 text-[15px]';

  return (
    <div
      className={`${dims} shrink-0 rounded-full overflow-hidden border border-[#2D2D2D] bg-[#191919] flex items-center justify-center select-none`}
    >
      {showImage ? (
        <img
          src={avatarUrl!}
          alt={`${name}'s profile picture`}
          onError={() => setFailedSrc(avatarUrl ?? null)}
          className="w-full h-full object-cover block"
        />
      ) : (
        <span className="font-display font-bold text-[#FFD600] leading-none">
          {getInitials(name)}
        </span>
      )}
    </div>
  );
}

export function ProfileAvatarUploader({
  user,
  onUpdated,
  compact = false,
}: {
  user: PublicUser;
  onUpdated: (updatedUser: PublicUser, recoveryEmail: string | null) => void;
  compact?: boolean;
}) {
  const { language } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const displayName = user.displayName || user.username;

  const handleFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset input value so picking the same file again still triggers onChange
    event.target.value = '';
    if (!file) return;

    setError(null);
    setSuccess(null);
    setBusy(true);

    const processed = await processAvatarFile(file);
    if (!processed.ok) {
      setBusy(false);
      setError(processed.error);
      return;
    }

    const res = await updateProfileSettings({ avatarUrl: processed.dataUrl });
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    onUpdated(res.user, res.recoveryEmail);
    setSuccess(tx(language, 'Profile picture updated.', 'تم تحديث الصورة الشخصية.'));
  };

  const handleRemove = async () => {
    setError(null);
    setSuccess(null);
    setBusy(true);
    const res = await updateProfileSettings({ avatarUrl: null });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onUpdated(res.user, res.recoveryEmail);
    setSuccess(tx(language, 'Profile picture removed.', 'تم حذف الصورة الشخصية.'));
  };

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-3'}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void handleFileSelected(e)}
        disabled={busy}
      />

      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          aria-label={tx(language, 'Upload profile picture', 'رفع صورة شخصية')}
          className="relative group rounded-full cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
        >
          <UserAvatarCircle
            name={displayName}
            avatarUrl={user.avatarUrl}
            size={compact ? 'md' : 'lg'}
          />
          <span className="absolute -bottom-0.5 ltr:-right-0.5 rtl:-left-0.5 w-6 h-6 rounded-full bg-[#FFD600] border-2 border-[#111111] text-black flex items-center justify-center group-hover:bg-[#F5CE00] transition-colors">
            <Camera className="w-3 h-3" strokeWidth={2.4} />
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-2 text-start">
          <div>
            <p className="text-[14px] font-semibold text-white">
              {tx(language, 'Profile picture', 'الصورة الشخصية')}
            </p>
            <p className="text-[12px] text-[#8F8F8F]">
              {tx(
                language,
                'PNG, JPEG, or WebP. Automatically cropped to a square.',
                'PNG أو JPEG أو WebP. تُقص تلقائيًا بشكل مربع.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[36px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.97] text-black font-display font-bold text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55 transition-[transform,background-color]"
            >
              <Upload className="w-3.5 h-3.5" strokeWidth={2.4} />
              <span>
                {busy
                  ? tx(language, 'Saving…', 'جارٍ الحفظ…')
                  : user.avatarUrl
                    ? tx(language, 'Change photo', 'تغيير الصورة')
                    : tx(language, 'Upload photo', 'رفع صورة')}
              </span>
            </button>
            {user.avatarUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRemove()}
                className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2D2D2D] text-[#FF9A9A] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{tx(language, 'Remove', 'حذف')}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-[12.5px] text-[#FF9A9A]">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="text-[12.5px] text-[#FFE26A]">
          {success}
        </p>
      )}
    </div>
  );
}
