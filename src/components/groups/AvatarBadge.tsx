import { useState } from 'react';
import type { GroupAvatarStyle } from '../../lib/socialApi';

const STYLE_CLASSES: Record<GroupAvatarStyle, string> = {
  gold: 'bg-[#FFD600] text-black',
  amber: 'bg-[#261D04] text-[#FFD600] border border-[#FFD600]/45',
  obsidian: 'bg-[#171717] text-white border border-[#303030]',
  slate: 'bg-[#1E1F22] text-[#E5E5E5] border border-[#34363B]',
  sand: 'bg-[#2B2618] text-[#FFE873] border border-[#594E2B]',
};

export function getInitials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function isSafeImageSrc(src: string | null | undefined): src is string {
  if (!src) return false;
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(src);
}

interface AvatarBadgeProps {
  name: string;
  imageUrl?: string | null;
  style?: GroupAvatarStyle;
  size?: 'sm' | 'md' | 'lg';
  shape?: 'rounded' | 'circle';
}

export function AvatarBadge({
  name,
  imageUrl,
  style = 'amber',
  size = 'md',
  shape = 'rounded',
}: AvatarBadgeProps) {
  const [failed, setFailed] = useState(false);

  const sizeClass =
    size === 'sm'
      ? 'w-9 h-9 text-[12px]'
      : size === 'lg'
        ? 'w-14 h-14 text-[18px]'
        : 'w-11 h-11 text-[14px]';

  const shapeClass = shape === 'circle' ? 'rounded-full' : 'rounded-2xl';
  const showImage = isSafeImageSrc(imageUrl) && !failed;

  if (showImage) {
    return (
      <img
        src={imageUrl}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${sizeClass} ${shapeClass} object-cover shrink-0 bg-[#171717] border border-[#2C2C2C]`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} ${shapeClass} ${STYLE_CLASSES[style]} font-display font-bold flex items-center justify-center shrink-0 select-none`}
    >
      {getInitials(name)}
    </div>
  );
}
