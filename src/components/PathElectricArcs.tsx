interface PathElectricArcsProps {
  className?: string;
  surge?: boolean;
}

/**
 * Precision electric filaments & micro-sparks anchored to the exact PATH logo
 * coordinates (viewBox 0 0 1024 1024) — with white-hot inner cores, traveling
 * specular light pulses, and crisp 4-point glints on key charge nodes.
 */
export function PathElectricArcs({
  className = '',
  surge = false,
}: PathElectricArcsProps) {
  const glintClass = (name: string) => (surge ? 'opacity-100' : name);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      className={`pointer-events-none select-none overflow-visible ${className}`}
    >
      {/* Arc 1: Branching filament crackling off the top lightning fin peak (762, 62) */}
      <g className={surge ? 'opacity-100' : 'animate-arc-a'}>
        <path
          d="M 754 78 L 792 44 L 784 68 L 832 34 L 822 58 L 866 28"
          fill="none"
          stroke="#FFD600"
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 754 78 L 792 44 L 784 68 L 832 34 L 822 58 L 866 28"
          fill="none"
          stroke="#FFF5A3"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 754 78 L 792 44 L 784 68 L 832 34 L 822 58 L 866 28"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={100}
          className={surge ? '' : 'animate-charge-shine-a'}
        />
        <path
          d="M 818 46 L 838 72 L 856 66"
          fill="none"
          stroke="#FFD600"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 818 46 L 838 72 L 856 66"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 730 98 L 692 64 L 702 82 L 664 56"
          fill="none"
          stroke="#FFD600"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 730 98 L 692 64 L 702 82 L 664 56"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Arc 2: Crisp discharge skimming the outer right rounded bowl of the P */}
      <g className={surge ? 'opacity-100' : 'animate-arc-b'}>
        <path
          d="M 898 358 L 932 384 L 916 406 L 948 446 L 920 478 L 938 518 L 892 552"
          fill="none"
          stroke="#FFD600"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 898 358 L 932 384 L 916 406 L 948 446 L 920 478 L 938 518 L 892 552"
          fill="none"
          stroke="#FFF5A3"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 898 358 L 932 384 L 916 406 L 948 446 L 920 478 L 938 518 L 892 552"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={100}
          className={surge ? '' : 'animate-charge-shine-b'}
        />
        <path
          d="M 948 446 L 976 436 L 990 450"
          fill="none"
          stroke="#FFD600"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 948 446 L 976 436 L 990 450"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Arc 3: Energetic forked crackle off the bottom razor bolt tip (260, 918) */}
      <g className={surge ? 'opacity-100' : 'animate-arc-c'}>
        <path
          d="M 278 898 L 244 934 L 254 912 L 204 958 L 214 938 L 166 980"
          fill="none"
          stroke="#FFD600"
          strokeWidth="5.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 278 898 L 244 934 L 254 912 L 204 958 L 214 938 L 166 980"
          fill="none"
          stroke="#FFF5A3"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 278 898 L 244 934 L 254 912 L 204 958 L 214 938 L 166 980"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={100}
          className={surge ? '' : 'animate-charge-shine-c'}
        />
        <path
          d="M 304 888 L 352 922 L 340 936 L 386 958"
          fill="none"
          stroke="#FFD600"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 304 888 L 352 922 L 340 936 L 386 958"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Arc 4: Small sharp voltage zaps near left slanted edge & upper-left shoulder */}
      <g className={surge ? 'opacity-100' : 'animate-arc-d'}>
        <path
          d="M 294 316 L 264 282 L 284 268 L 250 232"
          fill="none"
          stroke="#FFD600"
          strokeWidth="4.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 294 316 L 264 282 L 284 268 L 250 232"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 192 612 L 154 634 L 166 654 L 122 686"
          fill="none"
          stroke="#FFD600"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 192 612 L 154 634 L 166 654 L 122 686"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 652 678 L 690 704 L 676 720 L 724 750"
          fill="none"
          stroke="#FFD600"
          strokeWidth="3.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 652 678 L 690 704 L 676 720 L 724 750"
          fill="none"
          stroke="#FFFBE0"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Luminous spark motes with white-hot pinpoints & crisp diagonal charge ticks */}
      <g className={surge ? 'opacity-100' : 'animate-sparks'}>
        <circle cx="888" cy="116" r="5.5" fill="#FFD600" />
        <circle cx="888" cy="116" r="2.6" fill="#FFFFFF" />
        <circle cx="964" cy="316" r="4.5" fill="#FFD600" />
        <circle cx="964" cy="316" r="2" fill="#FFFFFF" />
        <circle cx="904" cy="614" r="5" fill="#FFD600" />
        <circle cx="904" cy="614" r="2.2" fill="#FFFFFF" />
        <circle cx="152" cy="540" r="4.5" fill="#FFD600" />
        <circle cx="152" cy="540" r="2.1" fill="#FFFFFF" />
        <circle cx="212" cy="256" r="4" fill="#FFD600" />
        <circle cx="212" cy="256" r="1.8" fill="#FFFFFF" />
        <circle cx="436" cy="900" r="5" fill="#FFD600" />
        <circle cx="436" cy="900" r="2.2" fill="#FFFFFF" />
        <circle cx="748" cy="792" r="4.5" fill="#FFD600" />
        <circle cx="748" cy="792" r="2" fill="#FFFFFF" />
        <circle cx="624" cy="108" r="4.5" fill="#FFD600" />
        <circle cx="624" cy="108" r="2" fill="#FFFFFF" />

        {/* Sharp diagonal charge ticks with bright shine cores */}
        <line x1="468" y1="196" x2="492" y2="174" stroke="#FFD600" strokeWidth="5" strokeLinecap="round" />
        <line x1="468" y1="196" x2="492" y2="174" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="836" y1="612" x2="862" y2="634" stroke="#FFD600" strokeWidth="4.6" strokeLinecap="round" />
        <line x1="836" y1="612" x2="862" y2="634" stroke="#FFFBE0" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="158" y1="428" x2="188" y2="412" stroke="#FFD600" strokeWidth="4.6" strokeLinecap="round" />
        <line x1="158" y1="428" x2="188" y2="412" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="490" y1="824" x2="518" y2="808" stroke="#FFD600" strokeWidth="4.6" strokeLinecap="round" />
        <line x1="490" y1="824" x2="518" y2="808" stroke="#FFFBE0" strokeWidth="1.5" strokeLinecap="round" />
      </g>

      {/* Crisp 4-point specular shine glints on key electrical charge points */}
      <g className={glintClass('animate-glint-a')}>
        <path
          d="M 832 6 Q 832 34 860 34 Q 832 34 832 62 Q 832 34 804 34 Q 832 34 832 6 Z"
          fill="#FFFFFF"
        />
      </g>
      <g className={glintClass('animate-glint-b')}>
        <path
          d="M 948 420 Q 948 446 974 446 Q 948 446 948 472 Q 948 446 922 446 Q 948 446 948 420 Z"
          fill="#FFFBE0"
        />
      </g>
      <g className={glintClass('animate-glint-c')}>
        <path
          d="M 206 926 Q 206 956 236 956 Q 206 956 206 986 Q 206 956 176 956 Q 206 956 206 926 Z"
          fill="#FFFFFF"
        />
      </g>
      <g className={glintClass('animate-glint-d')}>
        <path
          d="M 264 264 Q 264 282 282 282 Q 264 282 264 300 Q 264 282 246 282 Q 264 282 264 264 Z"
          fill="#FFFBE0"
        />
      </g>
    </svg>
  );
}
