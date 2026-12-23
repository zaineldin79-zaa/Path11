import type { VoltMood } from '../../lib/voltApi';

interface VoltMascotProps {
  mood?: VoltMood;
  size?: number;
  className?: string;
  label?: string;
}

export function VoltMascot({
  mood = 'idle',
  size = 44,
  className = '',
  label = 'VOLT robot mascot',
}: VoltMascotProps) {
  const isGreeting = mood === 'greeting';
  const isThinking = mood === 'thinking';
  const isResponding = mood === 'responding';
  const isExcited = mood === 'excited';
  const isCelebrating = mood === 'celebrating';
  const showWaveArm = isGreeting || isCelebrating;
  const showSparks = isExcited || isCelebrating || isThinking;

  const bodyAnimClass = isCelebrating
    ? 'volt-anim-celebrate'
    : isExcited
      ? 'volt-anim-excited'
      : isGreeting
        ? 'volt-anim-greet'
        : isThinking
          ? 'volt-anim-think'
          : isResponding
            ? 'volt-anim-respond'
            : 'volt-anim-idle';

  return (
    <svg
      viewBox="0 0 80 80"
      width={size}
      height={size}
      role="img"
      aria-label={label}
      className={`block shrink-0 overflow-visible select-none ${className}`}
    >
      <g className={bodyAnimClass}>
        {/* Celebratory / Excited / Thinking flat 2D spark accents */}
        {showSparks && (
          <g className={isThinking ? 'volt-bolt-pulse' : 'volt-sparks-burst'} aria-hidden="true">
            {isCelebrating && (
              <>
                <circle cx="14" cy="18" r="2.8" fill="#FFD600" />
                <circle cx="66" cy="16" r="2.4" fill="#FFFFFF" />
                <rect x="20" y="9" width="4" height="4" rx="1" fill="#FFFFFF" transform="rotate(24 22 11)" />
                <rect x="57" y="10" width="4.2" height="4.2" rx="1" fill="#FFD600" transform="rotate(-18 59 12)" />
                <path d="M9 32 L13 30" stroke="#FFD600" strokeWidth="2.2" strokeLinecap="round" />
                <path d="M71 29 L67 27" stroke="#FFD600" strokeWidth="2.2" strokeLinecap="round" />
              </>
            )}
            {isExcited && (
              <>
                <circle cx="16" cy="20" r="2.2" fill="#FFD600" />
                <circle cx="64" cy="20" r="2.2" fill="#FFD600" />
                <path d="M62 12 L65 9" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                <path d="M18 12 L15 9" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
              </>
            )}
            {isThinking && (
              <>
                <circle cx="62" cy="16" r="2.2" fill="#FFD600" />
                <circle cx="68" cy="10" r="1.6" fill="#FFFFFF" />
              </>
            )}
          </g>
        )}

        {/* Antenna stem + signature yellow lightning symbol */}
        <line
          x1="40"
          y1="23"
          x2="40"
          y2="16"
          stroke="#FFFFFF"
          strokeWidth="3"
          strokeLinecap="round"
          className="volt-antenna-stem"
        />
        <g className={isThinking || isCelebrating || isExcited ? 'volt-bolt-pulse' : 'volt-bolt-soft'}>
          <path
            d="M42.8 4 L34.8 14.5 H39.6 L37.2 21.8 L45.6 10.8 H40.8 Z"
            fill="#FFD600"
            stroke="#080808"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </g>

        {/* Rounded side ear caps */}
        <rect
          x="10.5"
          y="35"
          width="8"
          height="14"
          rx="4"
          fill="#FFD600"
          stroke="#080808"
          strokeWidth="2.4"
        />
        <rect
          x="61.5"
          y="35"
          width="8"
          height="14"
          rx="4"
          fill="#FFD600"
          stroke="#080808"
          strokeWidth="2.4"
        />

        {/* Optional waving 2D hand for greeting & celebrating */}
        {showWaveArm && (
          <g className="volt-arm-wave">
            <rect
              x="64"
              y="52"
              width="8.5"
              height="16"
              rx="4.25"
              fill="#FFFFFF"
              stroke="#080808"
              strokeWidth="2.4"
              transform="rotate(-28 66 64)"
            />
            <circle cx="71.5" cy="51.5" r="3.6" fill="#FFD600" stroke="#080808" strokeWidth="2" />
          </g>
        )}

        {/* Rounded compact robot shoulders / torso */}
        <rect
          x="23"
          y="58"
          width="34"
          height="16"
          rx="8"
          fill="#FFFFFF"
          stroke="#080808"
          strokeWidth="2.6"
        />
        {/* Chest lightning emblem */}
        <circle cx="40" cy="66" r="5.2" fill="#0B0B0B" />
        <path
          d="M41 62.5 L37.7 66.4 H39.8 L39 69.5 L42.4 65.5 H40.3 Z"
          fill="#FFD600"
          className={isThinking ? 'volt-bolt-pulse' : undefined}
        />

        {/* Friendly rounded 2D robot head */}
        <rect
          x="16"
          y="23"
          width="48"
          height="37"
          rx="16"
          fill="#FFFFFF"
          stroke="#080808"
          strokeWidth="2.8"
        />

        {/* Flat top accent band */}
        <rect
          x="32"
          y="26.5"
          width="16"
          height="2.8"
          rx="1.4"
          fill="#E5E5E5"
        />

        {/* Crisp obsidian rounded visor screen */}
        <rect
          x="22"
          y="31.5"
          width="36"
          height="22"
          rx="9.5"
          fill="#0B0B0B"
        />

        {/* Facial expressions inside visor */}
        {isThinking ? (
          <g>
            {/* Focused thinking dots looking slightly up-right */}
            <circle cx="32.5" cy="40.5" r="3.1" fill="#FFD600" />
            <circle cx="48.5" cy="40.5" r="3.1" fill="#FFD600" />
            <path
              d="M36 47.5 Q40 46 44 47.5"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        ) : isExcited || isCelebrating ? (
          <g>
            {/* Joyful curved happy eyes */}
            <path
              d="M28.5 41.5 Q32 36.2 35.5 41.5"
              fill="none"
              stroke="#FFD600"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M44.5 41.5 Q48 36.2 51.5 41.5"
              fill="none"
              stroke="#FFD600"
              strokeWidth="3"
              strokeLinecap="round"
            />
            {/* Happy cheeks */}
            <circle cx="27.2" cy="45.2" r="1.9" fill="#FFD600" opacity="0.6" />
            <circle cx="52.8" cy="45.2" r="1.9" fill="#FFD600" opacity="0.6" />
            {/* Wide friendly smile */}
            <path
              d="M34.5 45.8 Q40 50.8 45.5 45.8"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          </g>
        ) : isGreeting ? (
          <g>
            {/* Warm welcoming curved-top eyes */}
            <ellipse cx="32" cy="40.5" rx="3.4" ry="4.1" fill="#FFD600" />
            <circle cx="33.1" cy="39.2" r="1.1" fill="#FFFFFF" />
            <ellipse cx="48" cy="40.5" rx="3.4" ry="4.1" fill="#FFD600" />
            <circle cx="49.1" cy="39.2" r="1.1" fill="#FFFFFF" />
            {/* Friendly open smile */}
            <path
              d="M35.5 46.2 Q40 49.8 44.5 46.2"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
          </g>
        ) : isResponding ? (
          <g>
            <g className="volt-eyes-blink">
              <rect x="28.6" y="36.8" width="6.8" height="7.4" rx="3.4" fill="#FFD600" />
              <circle cx="33" cy="39" r="1.1" fill="#FFFFFF" />
              <rect x="44.6" y="36.8" width="6.8" height="7.4" rx="3.4" fill="#FFD600" />
              <circle cx="49" cy="39" r="1.1" fill="#FFFFFF" />
            </g>
            {/* Expressive animated talking smile */}
            <rect
              x="36"
              y="46.2"
              width="8"
              height="3.4"
              rx="1.7"
              fill="#FFFFFF"
              className="volt-mouth-talk"
            />
          </g>
        ) : (
          <g>
            {/* Idle friendly rounded eyes with gentle blinking */}
            <g className="volt-eyes-blink">
              <rect x="28.8" y="37" width="6.4" height="7.2" rx="3.2" fill="#FFD600" />
              <circle cx="33" cy="39.2" r="1" fill="#FFFFFF" />
              <rect x="44.8" y="37" width="6.4" height="7.2" rx="3.2" fill="#FFD600" />
              <circle cx="49" cy="39.2" r="1" fill="#FFFFFF" />
            </g>
            <path
              d="M36 46.6 Q40 49.4 44 46.6"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        )}
      </g>
    </svg>
  );
}
