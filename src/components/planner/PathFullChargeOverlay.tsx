import { useEffect, useId, useState } from 'react';
import { PATH_MAIN_MARK_D, PATH_TOP_FIN_D } from '../PathIcon';
import { PathElectricArcs } from '../PathElectricArcs';

interface PathFullChargeOverlayProps {
  active: boolean;
  onComplete: () => void;
}

const FULL_ANIMATION_MS = 2850;
const REDUCED_MOTION_MS = 700;

/**
 * Pure full-screen cinematic PATH lightning charging animation triggered
 * when all required tasks for the selected day reach 100%.
 * No dashboards, no statistics, no banners, no confetti.
 */
export function PathFullChargeOverlay({
  active,
  onComplete,
}: PathFullChargeOverlayProps) {
  const uid = useId().replace(/:/g, '');
  const clipId = `pfc-clip-${uid}`;
  const gradId = `pfc-grad-${uid}`;
  const glowId = `pfc-glow-${uid}`;
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const listener = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.('change', listener);
    return () => mq.removeEventListener?.('change', listener);
  }, []);

  useEffect(() => {
    if (!active) return;
    const duration = reducedMotion ? REDUCED_MOTION_MS : FULL_ANIMATION_MS;
    const timer = window.setTimeout(() => {
      onComplete();
    }, duration);
    return () => window.clearTimeout(timer);
  }, [active, onComplete, reducedMotion]);

  if (!active) return null;

  return (
    <div
      role="presentation"
      aria-hidden="true"
      className={`fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black pointer-events-auto ${
        reducedMotion ? 'opacity-100 transition-opacity duration-500' : 'animate-full-backdrop'
      }`}
    >
      {/* Expanding outer golden aura pulse */}
      <div
        className={`pointer-events-none absolute w-[68vmin] h-[68vmin] rounded-full ${
          reducedMotion ? 'opacity-70' : 'animate-full-aura-expand'
        }`}
        style={{
          background:
            'radial-gradient(circle, rgba(255,244,163,0.72) 0%, rgba(255,214,0,0.48) 28%, rgba(255,190,0,0.18) 54%, rgba(0,0,0,0) 76%)',
        }}
      />

      {/* Crisp expanding energy ring at full charge moment */}
      {!reducedMotion && (
        <div
          className="pointer-events-none absolute w-[54vmin] h-[54vmin] rounded-full border-2 border-[#FFD600]/80 shadow-[0_0_60px_rgba(255,214,0,0.55)] animate-full-flash-ring"
        />
      )}

      {/* Centered colossal PATH lightning bolt charging from dark to glossy yellow */}
      <div
        className={`relative flex items-center justify-center w-[min(78vw,70vh,520px)] h-[min(78vw,70vh,520px)] ${
          reducedMotion ? 'opacity-100' : 'animate-full-bolt-rise'
        }`}
      >
        {/* Branching realistic electric arcs crackling around the colossal bolt */}
        {!reducedMotion && (
          <>
            <div className="absolute inset-[-14%] animate-full-arc-surge path-arcs-bloom opacity-85">
              <PathElectricArcs surge className="w-full h-full" />
            </div>
            <div className="absolute inset-[-14%] animate-full-arc-surge">
              <PathElectricArcs surge className="w-full h-full" />
            </div>
          </>
        )}

        <svg
          viewBox="0 0 1024 1024"
          className="relative z-10 w-full h-full overflow-visible"
        >
          <defs>
            <linearGradient id={gradId} x1="15%" y1="0%" x2="85%" y2="100%">
              <stop offset="0%" stopColor="#FFFDE0" />
              <stop offset="28%" stopColor="#FFE95C" />
              <stop offset="62%" stopColor="#FFD600" />
              <stop offset="100%" stopColor="#F5B400" />
            </linearGradient>

            <clipPath id={clipId}>
              <rect
                x="0"
                y="0"
                width="1024"
                height="1024"
                className={reducedMotion ? '' : 'animate-full-fill-sweep'}
              />
            </clipPath>

            <filter
              id={glowId}
              x="-35%"
              y="-35%"
              width="170%"
              height="170%"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur in="SourceGraphic" stdDeviation="14" result="inner" />
              <feGaussianBlur in="SourceGraphic" stdDeviation="38" result="mid" />
              <feGaussianBlur in="SourceGraphic" stdDeviation="72" result="outer" />
              <feColorMatrix
                in="outer"
                type="matrix"
                values="1 0 0 0 0  0 0.85 0 0 0  0 0 0 0 0  0 0 0 0.72 0"
                result="outerTint"
              />
              <feMerge>
                <feMergeNode in="outerTint" />
                <feMergeNode in="mid" />
                <feMergeNode in="inner" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Dim dark metallic starting silhouette */}
          <g>
            <path
              d={PATH_TOP_FIN_D}
              fill="#171715"
              stroke="#3B3829"
              strokeWidth="8"
              strokeLinejoin="round"
            />
            <path
              d={PATH_MAIN_MARK_D}
              fill="#171715"
              stroke="#3B3829"
              strokeWidth="8"
              strokeLinejoin="round"
            />
          </g>

          {/* Glossy charging energy sweeping bottom-to-top through the exact bolt shape */}
          <g clipPath={`url(#${clipId})`} filter={`url(#${glowId})`}>
            <path d={PATH_TOP_FIN_D} fill={`url(#${gradId})`} />
            <path d={PATH_MAIN_MARK_D} fill={`url(#${gradId})`} />
          </g>
        </svg>
      </div>
    </div>
  );
}
