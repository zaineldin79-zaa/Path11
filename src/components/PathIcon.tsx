import { useId } from 'react';

export type PathIconShape = 'rounded' | 'square' | 'circle';
export type PathIconLayer = 'full' | 'base' | 'bolt' | 'letter';

export const PATH_TOP_FIN_D =
  'M 360 302 L 762 62 L 584 288 L 712 288 L 698 302 Z';

export const PATH_MAIN_MARK_D =
  'M 326 320 L 732 320 C 844 320 888 370 880 436 C 874 508 812 572 722 572 L 536 572 L 500 666 L 622 666 L 260 918 L 440 486 L 694 486 C 740 486 760 468 760 444 C 760 416 738 402 694 402 L 436 402 L 356 612 L 192 674 Z';

interface PathIconProps {
  size?: number | string;
  shape?: PathIconShape;
  layer?: PathIconLayer;
  transparent?: boolean;
  subtleGlow?: boolean;
  noFilter?: boolean;
  solidFill?: string;
  className?: string;
  title?: string;
}

export function PathIcon({
  size = 256,
  shape = 'rounded',
  layer = 'full',
  transparent = false,
  subtleGlow = false,
  noFilter = false,
  solidFill,
  className = '',
  title = 'PATH logo',
}: PathIconProps) {
  const uid = useId().replace(/:/g, '');
  const clipId = `path-clip-${uid}`;
  const auraId = `path-aura-${uid}`;
  const topGradId = `path-top-grad-${uid}`;
  const mainGradId = `path-main-grad-${uid}`;
  const glowId = `path-glow-${uid}`;

  const showAura = layer !== 'base' && !transparent && !solidFill;
  const showTopFin = layer === 'full' || layer === 'bolt';
  const showMainMark = layer === 'full' || layer === 'letter';

  const glowInner = subtleGlow ? 5 : 9;
  const glowOuter = subtleGlow ? 16 : 24;
  const glowAlpha = subtleGlow ? 0.28 : 0.55;

  const topFill = solidFill ?? `url(#${topGradId})`;
  const mainFill = solidFill ?? `url(#${mainGradId})`;

  const content = (
    <>
      {!transparent && <rect width="1024" height="1024" fill="#000000" />}
      {showAura && (
        <rect width="1024" height="1024" fill={`url(#${auraId})`} />
      )}
      <g filter={noFilter || solidFill ? undefined : `url(#${glowId})`}>
        {showTopFin && <path d={PATH_TOP_FIN_D} fill={topFill} />}
        {showMainMark && <path d={PATH_MAIN_MARK_D} fill={mainFill} />}
      </g>
    </>
  );

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      className={className}
    >
      {!solidFill && (
        <defs>
          {!transparent && (
            <clipPath id={clipId}>
              {shape === 'circle' ? (
                <circle cx="512" cy="512" r="512" />
              ) : (
                <rect
                  width="1024"
                  height="1024"
                  rx={shape === 'rounded' ? 224 : 0}
                  ry={shape === 'rounded' ? 224 : 0}
                />
              )}
            </clipPath>
          )}

          <radialGradient id={auraId} cx="54%" cy="50%" r="48%">
            <stop offset="0%" stopColor="#FFD600" stopOpacity="0.14" />
            <stop offset="55%" stopColor="#FFAA00" stopOpacity="0.04" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={topGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFE548" />
            <stop offset="60%" stopColor="#FFD600" />
            <stop offset="100%" stopColor="#FFC700" />
          </linearGradient>

          <linearGradient id={mainGradId} x1="20%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stopColor="#FFE548" />
            <stop offset="45%" stopColor="#FFD600" />
            <stop offset="100%" stopColor="#FFC400" />
          </linearGradient>

          <filter
            id={glowId}
            x="-25%"
            y="-25%"
            width="150%"
            height="150%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation={glowInner}
              result="g-tight"
            />
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation={glowOuter}
              result="g-wide"
            />
            <feColorMatrix
              in="g-wide"
              type="matrix"
              values={`1 0 0 0 0  0 0.85 0 0 0  0 0 0 0 0  0 0 0 ${glowAlpha} 0`}
              result="g-wide-tint"
            />
            <feMerge>
              <feMergeNode in="g-wide-tint" />
              <feMergeNode in="g-tight" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      )}

      {transparent ? (
        content
      ) : (
        <g clipPath={`url(#${clipId})`}>{content}</g>
      )}
    </svg>
  );
}
