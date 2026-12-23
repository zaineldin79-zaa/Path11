import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, Copy, ImagePlus, Share2, X } from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import { createGroup } from '../../lib/socialApi';
import type {
  GroupAvatarStyle,
  GroupInvitation,
  GroupSummary,
} from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';

interface CreateGroupModalProps {
  onClose: () => void;
  onCreated: (group: GroupSummary, invitation: GroupInvitation) => void;
  onOpenGroup: (groupId: string) => void;
}

const AVATAR_STYLES: Array<{ id: GroupAvatarStyle; labelEn: string; labelAr: string; swatch: string }> = [
  { id: 'gold', labelEn: 'Gold', labelAr: 'ذهبي', swatch: 'bg-[#FFD600]' },
  { id: 'amber', labelEn: 'Amber', labelAr: 'كهرماني', swatch: 'bg-[#261D04] border border-[#FFD600]/60' },
  { id: 'obsidian', labelEn: 'Obsidian', swatch: 'bg-[#171717] border border-[#3C3C3C]', labelAr: 'أوبسيديان' },
  { id: 'slate', labelEn: 'Slate', labelAr: 'رمادي', swatch: 'bg-[#24262B] border border-[#454850]' },
  { id: 'sand', labelEn: 'Sand', labelAr: 'رملي', swatch: 'bg-[#3A3219] border border-[#6E5F30]' },
];

async function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      reject(new Error('Please choose a PNG, JPEG, or WebP image.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not process that image file.'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image processing is unavailable in this browser.'));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

        let dataUrl = canvas.toDataURL('image/webp', 0.82);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        }
        if (dataUrl.length > 215_000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.65);
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function CreateGroupModal({
  onClose,
  onCreated,
  onOpenGroup,
}: CreateGroupModalProps) {
  const { tx, language } = useLanguage();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [avatarStyle, setAvatarStyle] = useState<GroupAvatarStyle>('amber');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [createdResult, setCreatedResult] = useState<{
    group: GroupSummary;
    invitation: GroupInvitation;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressImageFile(file);
      setAvatarUrl(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not use that image.');
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError(tx('Group name must be at least 2 characters.', 'يجب أن لا يقل اسم المجموعة عن حرفين.'));
      return;
    }

    setIsSubmitting(true);
    const result = await createGroup({
      name: name.trim(),
      description: description.trim() || undefined,
      avatarStyle,
      avatarUrl,
    });
    setIsSubmitting(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    setCreatedResult({ group: result.group, invitation: result.invitation });
    onCreated(result.group, result.invitation);
  };

  const handleCopy = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      setError(tx('Could not copy to clipboard.', 'تعذّر النسخ إلى الحافظة.'));
    }
  };

  const handleShare = async () => {
    if (!createdResult) return;
    const shareText = tx(
      `Join "${createdResult.group.name}" on PATH using code ${createdResult.invitation.code}`,
      `انضم إلى "${createdResult.group.name}" على PATH باستخدام الرمز ${createdResult.invitation.code}`,
    );
    if (navigator.share) {
      try {
        await navigator.share({
          title: tx(`Join ${createdResult.group.name} on PATH`, `انضم إلى ${createdResult.group.name} على PATH`),
          text: shareText,
          url: createdResult.invitation.inviteUrl,
        });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to copy
      }
    }
    await handleCopy(createdResult.invitation.inviteUrl, 'link');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={tx('Create Group', 'إنشاء مجموعة')}
    >
      <div
        className="w-full max-w-[460px] max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-[#242424] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 mb-5">
          <h2 className="font-display font-bold text-[20px] text-white">
            {createdResult ? tx('Group created', 'تم إنشاء المجموعة') : tx('Create Group', 'إنشاء مجموعة')}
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

        {createdResult ? (
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <AvatarBadge
                name={createdResult.group.name}
                imageUrl={createdResult.group.avatarUrl}
                style={createdResult.group.avatarStyle}
                size="lg"
              />
              <div className="min-w-0">
                <p className="font-display font-bold text-[19px] text-white truncate" dir="auto">
                  {createdResult.group.name}
                </p>
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx('You are the group administrator', 'أنت مشرف المجموعة')}
                </p>
              </div>
            </div>

            <div className="border-t border-b border-[#1E1E1E] py-4 space-y-4">
              <div>
                <p className="text-[12px] text-[#8C8C8C] mb-1.5">
                  {tx('Invitation code', 'رمز الدعوة')}
                </p>
                <div className="flex items-center justify-between gap-3 rounded-xl bg-[#161616] border border-[#2A2A2A] px-4 py-3">
                  <span className="font-display font-bold text-[16px] tracking-[0.06em] text-[#FFD600] tabular-nums path-ltr">
                    {createdResult.invitation.code}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(createdResult.invitation.code, 'code')}
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-white hover:text-[#FFD600] cursor-pointer min-h-[36px] px-2"
                  >
                    {copiedField === 'code' ? (
                      <>
                        <Check className="w-4 h-4 text-[#FFD600]" />
                        <span className="text-[#FFD600]">{tx('Copied', 'تم النسخ')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>{tx('Copy', 'نسخ')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div>
                <p className="text-[12px] text-[#8C8C8C] mb-1.5">
                  {tx('Invitation link', 'رابط الدعوة')}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(createdResult.invitation.inviteUrl, 'link')}
                    className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#222222] border border-[#2D2D2D] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    {copiedField === 'link' ? (
                      <>
                        <Check className="w-4 h-4 text-[#FFD600]" />
                        <span>{tx('Link copied', 'تم نسخ الرابط')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>{tx('Copy link', 'نسخ الرابط')}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    className="min-h-[46px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#222222] border border-[#2D2D2D] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>{tx('Share', 'مشاركة')}</span>
                  </button>
                </div>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-[13px] text-[#FF7A7A]">
                {error}
              </p>
            )}

            <button
              type="button"
              onClick={() => onOpenGroup(createdResult.group.id)}
              className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] cursor-pointer transition-[transform,background-color] duration-150"
            >
              {tx('Open group', 'فتح المجموعة')}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5" noValidate>
            {/* Preview & optional avatar selection */}
            <div className="flex items-center gap-4">
              <AvatarBadge
                name={name || 'PATH'}
                imageUrl={avatarUrl}
                style={avatarStyle}
                size="lg"
              />
              <div className="space-y-2 min-w-0">
                <div className="flex items-center gap-2">
                  {AVATAR_STYLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      aria-label={tx(
                        `${s.labelEn} icon style`,
                        `نمط الأيقونة: ${s.labelAr}`,
                      )}
                      onClick={() => {
                        setAvatarUrl(null);
                        setAvatarStyle(s.id);
                      }}
                      className={`w-7 h-7 rounded-full ${s.swatch} cursor-pointer transition-transform ${
                        !avatarUrl && avatarStyle === s.id
                          ? 'ring-2 ring-[#FFD600] ring-offset-2 ring-offset-[#101010] scale-105'
                          : 'opacity-75 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#FFD600] hover:underline cursor-pointer"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <span>
                      {avatarUrl
                        ? tx('Change image', 'تغيير الصورة')
                        : tx('Upload image (optional)', 'رفع صورة (اختياري)')}
                    </span>
                  </button>
                  {avatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarUrl(null)}
                      className="text-[12px] text-[#8C8C8C] hover:text-white cursor-pointer"
                    >
                      {tx('Remove', 'إزالة')}
                    </button>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleFileChange(e)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="group-name"
                className="block text-[13px] font-medium text-[#CCCCCC]"
              >
                {tx('Group name', 'اسم المجموعة')}
              </label>
              <input
                id="group-name"
                type="text"
                dir="auto"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder={tx('e.g. Exam Prep Circle', 'مثال: مجموعة التحضير للامتحانات')}
                maxLength={48}
                required
                className="w-full min-h-[50px] px-4 rounded-2xl bg-[#161616] border border-[#2C2C2C] text-white placeholder:text-[#6B6B6B] text-[15px] focus:outline-none focus:border-[#FFD600] transition-colors"
              />
            </div>

            <div className="space-y-2">
              <label
                htmlFor="group-description"
                className="block text-[13px] font-medium text-[#CCCCCC]"
              >
                {tx('Description', 'الوصف')}{' '}
                <span className="text-[#737373]">{tx('(optional)', '(اختياري)')}</span>
              </label>
              <textarea
                id="group-description"
                dir="auto"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setError(null);
                }}
                placeholder={tx('What is this group focused on?', 'ما الهدف من هذه المجموعة؟')}
                maxLength={240}
                rows={3}
                className="w-full px-4 py-3 rounded-2xl bg-[#161616] border border-[#2C2C2C] text-white placeholder:text-[#6B6B6B] text-[15px] resize-none focus:outline-none focus:border-[#FFD600] transition-colors"
              />
            </div>

            {error && (
              <p role="alert" className="text-[13px] text-[#FF7A7A]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={isSubmitting || name.trim().length < 2}
              className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] disabled:bg-[#1F1F1F] disabled:text-[#666666] text-black font-display font-bold text-[15px] cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,color] duration-150"
            >
              {isSubmitting
                ? tx('Creating…', 'جارٍ الإنشاء…')
                : language === 'ar'
                  ? 'إنشاء مجموعة'
                  : 'Create Group'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
