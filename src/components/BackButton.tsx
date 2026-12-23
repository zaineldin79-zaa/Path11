import { ArrowLeft } from 'lucide-react';
import { useLanguage } from '../lib/languageContext';

interface BackButtonProps {
  onClick: () => void;
  label?: string;
  showLabel?: boolean;
  className?: string;
}

/**
 * Shared, RTL-aware Back navigation button matching PATH's design system.
 * Uses a minimum 44x44px touch target for reliable Android mobile taps.
 */
export function BackButton({
  onClick,
  label,
  showLabel = false,
  className = '',
}: BackButtonProps) {
  const { tx } = useLanguage();
  const resolvedLabel = label ?? tx('Back', 'رجوع', 'Retour');
  const ariaLabel = label ?? tx('Go back', 'رجوع', 'Retour');

  if (showLabel) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        className={`-ms-2 min-h-[44px] px-2 inline-flex items-center gap-2 text-[14px] font-medium text-[#A3A3A3] hover:text-white active:scale-[0.97] transition-[color,transform] duration-150 rounded-xl cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${className}`}
      >
        <ArrowLeft className="w-[18px] h-[18px] rtl:rotate-180 shrink-0" strokeWidth={2} />
        <span>{resolvedLabel}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className={`min-w-[44px] min-h-[44px] -ms-2.5 flex items-center justify-center rounded-xl text-[#A3A3A3] hover:text-white active:scale-[0.96] transition-[color,transform] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] shrink-0 ${className}`}
    >
      <ArrowLeft className="w-5 h-5 rtl:rotate-180" strokeWidth={2} />
    </button>
  );
}
