import { BackButton } from './BackButton';
import { PathIcon } from './PathIcon';
import { useLanguage } from '../lib/languageContext';

interface PersonalizationHeaderProps {
  /** Progress fraction between 0 and 1 */
  progress: number;
  onBack?: () => void;
  rightAction?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
  };
}

export function PersonalizationHeader({
  progress,
  onBack,
  rightAction,
}: PersonalizationHeaderProps) {
  const { tx } = useLanguage();
  const clamped = Math.max(0, Math.min(1, progress));

  return (
    <header className="w-full max-w-[520px] flex flex-col gap-4">
      <div className="w-full flex items-center justify-between gap-4 min-h-[44px]">
        <div className="w-[68px] flex items-center justify-start shrink-0">
          {onBack && <BackButton onClick={onBack} />}
        </div>

        <div className="flex items-center gap-2 select-none" dir="ltr">
          <div className="w-7 h-7 shrink-0">
            <PathIcon
              size="100%"
              transparent
              subtleGlow
              className="w-full h-full block"
              title="PATH logo"
            />
          </div>
          <span className="font-brand-latin font-black text-[15px] tracking-[0.16em] text-white leading-none">
            PATH
          </span>
        </div>

        <div className="w-[68px] flex items-center justify-end shrink-0">
          {rightAction && (
            <button
              type="button"
              onClick={rightAction.onClick}
              disabled={rightAction.disabled}
              className="min-h-[44px] px-2 -me-2 text-[14px] font-medium text-[#A3A3A3] hover:text-white disabled:opacity-50 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] rounded-lg"
            >
              {rightAction.label}
            </button>
          )}
        </div>
      </div>

      {/* Minimal hairline progress track */}
      <div
        role="progressbar"
        aria-valuenow={Math.round(clamped * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={tx('Personalization progress', 'تقدّم إعداد الحساب', 'Progression de la personnalisation')}
        className="w-full h-[2px] rounded-full bg-[#1E1E1E] overflow-hidden"
      >
        <div
          className="h-full w-full bg-[#FFD600] origin-left rtl:origin-right transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]"
          style={{ transform: `scaleX(${clamped})` }}
        />
      </div>
    </header>
  );
}
