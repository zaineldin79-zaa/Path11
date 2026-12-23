import { useId } from 'react';
import { PathIcon } from '../PathIcon';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import type { LockSessionStatus } from '../../lib/pathLockTypes';

interface PathLockHeroButtonProps {
  status: LockSessionStatus;
  onClick: () => void;
  disabled?: boolean;
}

/**
 * Large, perfectly symmetrical central PATH LOCK button.
 *
 * Geometry guarantees exact horizontal & vertical centering:
 * - Outer SVG viewBox 100x100 centered at (50, 50)
 * - Glossy yellow U-shaped lower half-circle arc at r=44 (strictly lower half, NOT a full ring)
 * - Inner circular black button scaled symmetrically with a clear visible gap (~8 units)
 * - Subtle yellow PATH P emblem positioned cleanly behind the foreground yellow padlock
 */
export function PathLockHeroButton({
  status,
  onClick,
  disabled = false,
}: PathLockHeroButtonProps) {
  const { language } = useLanguage();
  const uid = useId().replace(/:/g, '');
  const arcGradId = `hero-lock-arc-${uid}`;
  const arcShineId = `hero-lock-shine-${uid}`;
  const arcGlowId = `hero-lock-glow-${uid}`;
  const lockGradId = `hero-lock-body-${uid}`;

  const isActive = status === 'active';
  const isActivating = status === 'activating';
  const isWarning = status === 'permission_required' || status === 'failed';

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={
        isActive
          ? tx(language, 'PATH LOCK is active', 'وضع PATH LOCK مفعّل')
          : tx(language, 'Activate PATH LOCK', 'تفعيل PATH LOCK')
      }
      className="group relative flex items-center justify-center w-[216px] h-[216px] sm:w-[236px] sm:h-[236px] mx-auto cursor-pointer disabled:cursor-default select-none bg-transparent border-0 p-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.96]"
    >
      {/* Ambient yellow light emanating around and beneath the lower half-circle */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -inset-6 rounded-full transition-[opacity,transform] duration-500 ${
          isActive
            ? 'opacity-100 scale-105'
            : isActivating
              ? 'opacity-90 scale-102 animate-pulse'
              : 'opacity-65 group-hover:opacity-85'
        }`}
        style={{
          background: isActive
            ? 'radial-gradient(ellipse 68% 60% at 50% 60%, rgba(255, 214, 0, 0.36) 0%, rgba(255, 200, 0, 0.14) 44%, rgba(8, 8, 8, 0) 76%)'
            : 'radial-gradient(ellipse 62% 54% at 50% 62%, rgba(255, 214, 0, 0.24) 0%, rgba(255, 200, 0, 0.08) 46%, rgba(8, 8, 8, 0) 74%)',
        }}
      />

      {/* Bold, shiny yellow U-shaped lower half-circle (NOT a complete ring) */}
      <svg
        viewBox="0 0 100 100"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
      >
        <defs>
          <linearGradient id={arcGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={isActive ? '#FFF199' : '#FFE866'} />
            <stop offset="35%" stopColor="#FFD600" />
            <stop offset="68%" stopColor="#FFB800" />
            <stop offset="100%" stopColor={isActive ? '#FFF199' : '#FFE866'} />
          </linearGradient>

          <linearGradient id={arcShineId} x1="12%" y1="0%" x2="88%" y2="100%">
            <stop offset="0%" stopColor="#FFFDE0" stopOpacity="0.95" />
            <stop offset="50%" stopColor="#FFF6A3" stopOpacity="0.52" />
            <stop offset="100%" stopColor="#FFFDE0" stopOpacity="0.92" />
          </linearGradient>

          <filter
            id={arcGlowId}
            x="-40%"
            y="-40%"
            width="180%"
            height="180%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation={isActive ? '4.4' : '2.8'}
              result="blur"
            />
            <feColorMatrix
              in="blur"
              type="matrix"
              values={
                isActive
                  ? '1 0 0 0 0  0 0.86 0 0 0  0 0 0 0 0  0 0 0 0.92 0'
                  : '1 0 0 0 0  0 0.84 0 0 0  0 0 0 0 0  0 0 0 0.65 0'
              }
              result="glow"
            />
            <feMerge>
              <feMergeNode in="glow" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Main thick U-shaped half-circle strictly spanning the lower half */}
        <path
          d="M 6 52 A 44 44 0 0 0 94 52"
          fill="none"
          stroke={`url(#${arcGradId})`}
          strokeWidth={isActive ? '5.8' : '5.2'}
          strokeLinecap="round"
          filter={`url(#${arcGlowId})`}
          className="transition-[stroke-width] duration-300"
        />

        {/* Glossy specular highlight along the upper inner ridge of the arc */}
        <path
          d="M 8 52.2 A 42 42 0 0 0 92 52.2"
          fill="none"
          stroke={`url(#${arcShineId})`}
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>

      {/* Main black circle with clear, uniform visible gap inside the yellow U-arc */}
      <span
        className={`relative z-10 flex items-center justify-center w-[144px] h-[144px] sm:w-[158px] sm:h-[158px] rounded-full border transition-[border-color,background-color,box-shadow,transform] duration-300 ${
          isActive
            ? 'bg-[#0E0D08] border-[#FFD600]/65 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_14px_38px_rgba(0,0,0,0.9),0_0_28px_rgba(255,214,0,0.18)]'
            : isWarning
              ? 'bg-[#0C0B0A] border-[#FFD600]/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_14px_34px_rgba(0,0,0,0.9)]'
              : 'bg-[#0A0A0A] border-[#242424] group-hover:border-[#3A3A3A] shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_14px_34px_rgba(0,0,0,0.9)]'
        }`}
      >
        {/* Subtle yellow PATH P emblem positioned behind the foreground padlock */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-[22px] flex items-center justify-center transition-opacity duration-300 ${
            isActive ? 'opacity-[0.34]' : 'opacity-[0.22]'
          }`}
        >
          <PathIcon
            size="100%"
            layer="letter"
            transparent
            noFilter
            solidFill="#FFD600"
            title=""
            className="w-full h-full block"
          />
        </span>

        {/* Prominent foreground yellow padlock */}
        <svg
          viewBox="0 0 28 28"
          aria-hidden="true"
          className={`relative z-10 w-[64px] h-[64px] sm:w-[70px] sm:h-[70px] transition-[transform,filter] duration-300 ${
            isActive
              ? 'scale-105 drop-shadow-[0_0_14px_rgba(255,214,0,0.45)]'
              : 'drop-shadow-[0_4px_10px_rgba(0,0,0,0.85)]'
          }`}
        >
          <defs>
            <linearGradient id={lockGradId} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor={isActive ? '#FFF3A8' : '#FFE866'} />
              <stop offset="55%" stopColor="#FFD600" />
              <stop offset="100%" stopColor="#E6B800" />
            </linearGradient>
          </defs>
          {/* Rounded shackle — slightly lifted when unlocked/ready, firmly closed when active */}
          <path
            d={
              isActive
                ? 'M 9.2 12.2 V 8.8 C 9.2 6.0 11.35 3.8 14 3.8 C 16.65 3.8 18.8 6.0 18.8 8.8 V 12.2'
                : 'M 9.2 12.2 V 8.8 C 9.2 6.0 11.35 3.8 14 3.8 C 16.65 3.8 18.8 6.0 18.8 8.8 V 12.2'
            }
            fill="none"
            stroke={`url(#${lockGradId})`}
            strokeWidth="2.55"
            strokeLinecap="round"
          />
          {/* Padlock body */}
          <rect
            x="5.8"
            y="11.6"
            width="16.4"
            height="12.6"
            rx="3.4"
            fill={`url(#${lockGradId})`}
          />
          {/* Subtle dark keyhole */}
          <circle cx="14" cy="17.1" r="1.55" fill="#0A0A0A" />
          <path d="M 13.3 17.6 L 13 20.6 H 15 L 14.7 17.6 Z" fill="#0A0A0A" />
        </svg>
      </span>
    </button>
  );
}
