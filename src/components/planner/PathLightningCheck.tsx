import { useEffect, useId, useRef, useState } from 'react';
import { PATH_MAIN_MARK_D, PATH_TOP_FIN_D } from '../PathIcon';

interface PathLightningCheckProps {
  completed: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}

/**
 * PATH Lightning Checklist indicator using the exact official PATH lightning bolt geometry.
 * Incomplete: dim dark-grey / muted yellow silhouette.
 * Completed: electric yellow current surge, brief sparks, glossy yellow bolt with persistent glow.
 */
export function PathLightningCheck({
  completed,
  disabled = false,
  label,
  onToggle,
}: PathLightningCheckProps) {
  const uid = useId().replace(/:/g, '');
  const gradId = `plc-grad-${uid}`;
  const glowId = `plc-glow-${uid}`;
  const [burstKey, setBurstKey] = useState(0);
  const prevCompletedRef = useRef(completed);

  useEffect(() => {
    if (!prevCompletedRef.current && completed) {
      setBurstKey((k) => k + 1);
    }
    prevCompletedRef.current = completed;
  }, [completed]);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      disabled={disabled}
      aria-pressed={completed}
      aria-label={label}
      className={`relative shrink-0 w-11 h-11 rounded-2xl flex items-center justify-center cursor-pointer active:scale-[0.9] disabled:opacity-50 transition-[transform,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
        completed
          ? 'bg-[#FFD600]/10 hover:bg-[#FFD600]/16'
          : 'bg-[#171717] hover:bg-[#1F1F1F]'
      }`}
    >
      {/* Persistent soft electric halo when completed */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-1 rounded-full transition-opacity duration-300 ${
          completed ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          background:
            'radial-gradient(circle, rgba(255,214,0,0.28) 0%, rgba(255,214,0,0.06) 52%, rgba(255,214,0,0) 76%)',
        }}
      />

      <svg
        viewBox="0 0 1024 1024"
        aria-hidden="true"
        className="relative z-10 w-[28px] h-[28px] overflow-visible"
      >
        <defs>
          <linearGradient id={gradId} x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#FFF59D" />
            <stop offset="38%" stopColor="#FFD600" />
            <stop offset="100%" stopColor="#F5B800" />
          </linearGradient>

          <filter
            id={glowId}
            x="-45%"
            y="-45%"
            width="190%"
            height="190%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="16" result="tight" />
            <feGaussianBlur in="SourceGraphic" stdDeviation="40" result="wide" />
            <feColorMatrix
              in="wide"
              type="matrix"
              values="1 0 0 0 0  0 0.84 0 0 0  0 0 0 0 0  0 0 0 0.65 0"
              result="wideTint"
            />
            <feMerge>
              <feMergeNode in="wideTint" />
              <feMergeNode in="tight" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Base dim bolt shape (always present for crisp tap recognition) */}
        <g>
          <path
            d={PATH_TOP_FIN_D}
            fill={completed ? '#2A250C' : '#262624'}
            stroke={completed ? '#FFD600' : '#4C4A3B'}
            strokeWidth="26"
            strokeLinejoin="round"
            strokeOpacity={completed ? 0.3 : 0.72}
          />
          <path
            d={PATH_MAIN_MARK_D}
            fill={completed ? '#2A250C' : '#262624'}
            stroke={completed ? '#FFD600' : '#4C4A3B'}
            strokeWidth="26"
            strokeLinejoin="round"
            strokeOpacity={completed ? 0.3 : 0.72}
          />
        </g>

        {/* Illuminated glossy yellow bolt with persistent electric glow */}
        {completed && (
          <g
            key={`lit-${burstKey}`}
            filter={`url(#${glowId})`}
            className={burstKey > 0 ? 'animate-bolt-ignite' : ''}
          >
            <path d={PATH_TOP_FIN_D} fill={`url(#${gradId})`} />
            <path d={PATH_MAIN_MARK_D} fill={`url(#${gradId})`} />
          </g>
        )}

        {/* Brief electric current travel & crisp sparks on fresh completion */}
        {completed && burstKey > 0 && (
          <g key={`fx-${burstKey}`}>
            <path
              d={PATH_MAIN_MARK_D}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="26"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={100}
              className="animate-bolt-current"
            />
            <g className="animate-bolt-sparks">
              <path
                d="M 766 78 L 854 12 L 840 74 L 914 48"
                fill="none"
                stroke="#FFD600"
                strokeWidth="26"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M 766 78 L 854 12 L 840 74 L 914 48"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M 270 900 L 182 976 L 204 892 L 128 928"
                fill="none"
                stroke="#FFD600"
                strokeWidth="24"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M 270 900 L 182 976 L 204 892 L 128 928"
                fill="none"
                stroke="#FFFBE0"
                strokeWidth="8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <line x1="910" y1="430" x2="996" y2="410" stroke="#FFD600" strokeWidth="22" strokeLinecap="round" />
              <line x1="910" y1="430" x2="996" y2="410" stroke="#FFFFFF" strokeWidth="8" strokeLinecap="round" />
              <line x1="176" y1="382" x2="88" y2="338" stroke="#FFD600" strokeWidth="20" strokeLinecap="round" />
              <line x1="176" y1="382" x2="88" y2="338" stroke="#FFFBE0" strokeWidth="7" strokeLinecap="round" />
            </g>
          </g>
        )}
      </svg>
    </button>
  );
}
