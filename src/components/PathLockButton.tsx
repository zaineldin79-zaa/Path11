import { useId } from 'react';
import { PathIcon } from './PathIcon';

interface PathLockButtonProps {
  selected?: boolean;
  onClick: () => void;
}

/**
 * Central PATH Lock button.
 *
 * Geometry guarantees exact horizontal symmetry and all visual specs:
 * - Outer SVG viewBox 100x100 centered at (50, 50)
 * - Glossy yellow U-shaped lower half-circle arc at r=44 (strokeWidth 6.5)
 *   spanning strictly the lower portion (NOT a complete ring)
 * - Inner circular black button at r=33 (diameter 66% of wrapper)
 * - Clear, uniform visible gap (~7.75 units) between the black circle and the yellow arc
 * - Subtle yellow PATH P emblem behind the prominent foreground yellow padlock
 */
export function PathLockButton({ selected = false, onClick }: PathLockButtonProps) {
  const uid = useId().replace(/:/g, '');
  const arcGradId = `lock-arc-grad-${uid}`;
  const arcShineId = `lock-arc-shine-${uid}`;
  const arcGlowId = `lock-arc-glow-${uid}`;
  const lockGradId = `lock-body-grad-${uid}`;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="PATH Lock"
      aria-current={selected ? 'page' : undefined}
      className="group relative -mt-8 flex flex-col items-center justify-center w-[86px] h-[86px] sm:w-[92px] sm:h-[92px] mx-auto cursor-pointer select-none bg-transparent border-0 p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] rounded-full transition-transform duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.95]"
    >
      {/* Soft ambient yellow halo emanating behind the lower U-shaped arc */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-1 bottom-0 top-6 rounded-full transition-opacity duration-300 ${
          selected ? 'opacity-85' : 'opacity-55 group-hover:opacity-80'
        }`}
        style={{
          background:
            'radial-gradient(ellipse 68% 58% at 50% 62%, rgba(255, 214, 0, 0.34) 0%, rgba(255, 214, 0, 0.1) 50%, rgba(255, 214, 0, 0) 78%)',
        }}
      />

      {/* Thick, glossy yellow U-shaped lower half-circle (not a full ring) */}
      <svg
        viewBox="0 0 100 100"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
      >
        <defs>
          <linearGradient id={arcGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFE866" />
            <stop offset="32%" stopColor="#FFD600" />
            <stop offset="68%" stopColor="#FFB800" />
            <stop offset="100%" stopColor="#FFE866" />
          </linearGradient>

          <linearGradient id={arcShineId} x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#FFFDE0" stopOpacity="0.9" />
            <stop offset="50%" stopColor="#FFF6A3" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#FFFDE0" stopOpacity="0.85" />
          </linearGradient>

          <filter
            id={arcGlowId}
            x="-35%"
            y="-35%"
            width="170%"
            height="170%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="3.4" result="blur" />
            <feColorMatrix
              in="blur"
              type="matrix"
              values="1 0 0 0 0  0 0.85 0 0 0  0 0 0 0 0  0 0 0 0.72 0"
              result="glow"
            />
            <feMerge>
              <feMergeNode in="glow" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Soft glow + main thick U-shaped half-circle around lower portion */}
        <path
          d="M 6.5 52 A 43.5 43.5 0 0 0 93.5 52"
          fill="none"
          stroke={`url(#${arcGradId})`}
          strokeWidth="6.2"
          strokeLinecap="round"
          filter={`url(#${arcGlowId})`}
          className="path-lock-arc-glow"
        />

        {/* Glossy specular highlight running cleanly along the upper face of the arc */}
        <path
          d="M 8.5 52.2 A 41.5 41.5 0 0 0 91.5 52.2"
          fill="none"
          stroke={`url(#${arcShineId})`}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>

      {/* Main circular black button with visible gap separating it from the yellow U-arc */}
      <span
        className={`relative z-10 flex items-center justify-center w-[56px] h-[56px] sm:w-[60px] sm:h-[60px] rounded-full bg-[#0A0A0A] border transition-[border-color,box-shadow,background-color] duration-200 ${
          selected
            ? 'border-[#FFD600]/45 bg-[#111009] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_8px_22px_rgba(0,0,0,0.85)]'
            : 'border-[#222222] group-hover:border-[#343434] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_22px_rgba(0,0,0,0.85)]'
        }`}
      >
        {/* Subtle yellow PATH P emblem positioned behind the foreground padlock */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-[9px] flex items-center justify-center opacity-[0.26]"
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
          className="relative z-10 w-[26px] h-[26px] sm:w-[27px] sm:h-[27px] drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)]"
        >
          <defs>
            <linearGradient id={lockGradId} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFE866" />
              <stop offset="55%" stopColor="#FFD600" />
              <stop offset="100%" stopColor="#E6B800" />
            </linearGradient>
          </defs>
          {/* Rounded shackle */}
          <path
            d="M 9.2 12.2 V 8.8 C 9.2 6.0 11.35 3.8 14 3.8 C 16.65 3.8 18.8 6.0 18.8 8.8 V 12.2"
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
          {/* Subtle keyhole */}
          <circle cx="14" cy="17.1" r="1.55" fill="#0A0A0A" />
          <path
            d="M 13.3 17.6 L 13 20.6 H 15 L 14.7 17.6 Z"
            fill="#0A0A0A"
          />
        </svg>
      </span>
    </button>
  );
}
