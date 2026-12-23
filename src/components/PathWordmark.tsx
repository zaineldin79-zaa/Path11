import { PathIcon } from './PathIcon';

interface PathWordmarkProps {
  tone?: 'white' | 'yellow' | 'black';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<PathWordmarkProps['size']>, string> = {
  sm: 'text-[1.125rem] tracking-[0.14em]',
  md: 'text-[1.75rem] tracking-[0.14em]',
  lg: 'text-[3rem] sm:text-[3.5rem] tracking-[0.14em]',
  xl: 'text-[clamp(3.25rem,8vw,6.25rem)] tracking-[0.1em]',
};

const TONE_CLASSES: Record<NonNullable<PathWordmarkProps['tone']>, string> = {
  white: 'text-white',
  yellow: 'text-[#FFD600]',
  black: 'text-black',
};

export function PathWordmark({
  tone = 'white',
  size = 'md',
  className = '',
}: PathWordmarkProps) {
  return (
    <span
      className={`font-display font-black leading-none select-none whitespace-nowrap shrink-0 ${SIZE_CLASSES[size]} ${TONE_CLASSES[tone]} ${className}`}
    >
      PATH
    </span>
  );
}

interface PathLockupProps {
  layout?: 'horizontal' | 'stacked';
  iconSize?: number;
  tone?: 'white' | 'yellow';
  className?: string;
}

export function PathLockup({
  layout = 'horizontal',
  iconSize = 48,
  tone = 'white',
  className = '',
}: PathLockupProps) {
  if (layout === 'stacked') {
    return (
      <div className={`inline-flex flex-col items-center gap-5 ${className}`}>
        <PathIcon size={iconSize} shape="rounded" />
        <PathWordmark tone={tone} size="lg" />
      </div>
    );
  }

  return (
    <div className={`inline-flex items-center gap-4 ${className}`}>
      <PathIcon size={iconSize} shape="rounded" />
      <PathWordmark tone={tone} size="md" />
    </div>
  );
}
