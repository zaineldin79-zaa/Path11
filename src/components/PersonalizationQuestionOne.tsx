import { useState } from 'react';
import { Check, GraduationCap, Presentation, Users } from 'lucide-react';
import { BackButton } from './BackButton';
import { PathIcon } from './PathIcon';
import { saveUserType } from '../lib/authApi';
import type { PublicUser, UserType } from '../lib/authApi';
import { useLanguage } from '../lib/languageContext';

interface PersonalizationQuestionOneProps {
  initialSelection?: UserType | null;
  onBack?: () => void;
  onComplete: (user: PublicUser) => void;
}

const ROLE_OPTIONS: Array<{
  value: UserType;
  label: string;
  Icon: typeof GraduationCap;
}> = [
  {
    value: 'student',
    label: 'Student',
    Icon: GraduationCap,
  },
  {
    value: 'teacher',
    label: 'Teacher',
    Icon: Presentation,
  },
  {
    value: 'parent',
    label: 'Parent',
    Icon: Users,
  },
];

export function PersonalizationQuestionOne({
  initialSelection = null,
  onBack,
  onComplete,
}: PersonalizationQuestionOneProps) {
  const { tx, t } = useLanguage();
  const [selected, setSelected] = useState<UserType | null>(initialSelection);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleContinue = async () => {
    if (!selected || isSaving) return;
    setError(null);
    setIsSaving(true);
    const result = await saveUserType(selected);
    setIsSaving(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onComplete(result.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      {/* Subtle top brand mark */}
      <div className="w-full max-w-[400px] flex items-center justify-between min-h-[44px]">
        <div className="w-[44px] flex items-center justify-start shrink-0">
          {onBack && <BackButton onClick={onBack} />}
        </div>
        <div className="flex items-center gap-2.5 select-none" dir="ltr">
          <div className="w-8 h-8 shrink-0">
            <PathIcon
              size="100%"
              transparent
              subtleGlow
              className="w-full h-full block"
              title="PATH logo"
            />
          </div>
          <span className="font-brand-latin font-black text-[16px] tracking-[0.16em] text-white leading-none">
            PATH
          </span>
        </div>
        <div className="w-[44px] shrink-0" aria-hidden="true" />
      </div>

      {/* Main question & selection cards */}
      <div className="w-full max-w-[400px] flex-1 flex flex-col justify-center py-10">
        <div className="text-center space-y-3 mb-10">
          <h1 className="font-display font-bold text-[clamp(1.75rem,6vw,2.125rem)] leading-[1.18] tracking-[-0.02em] text-white text-balance">
            {tx('What best describes you?', 'ما الذي يصفك بشكل أفضل؟', 'Qu’est-ce qui vous décrit le mieux ?')}
          </h1>
          <p className="text-[15px] leading-[1.55] text-[#A3A3A3]">
            {tx(
              "Let's personalize your PATH experience.",
              'لنخصّص تجربتك داخل PATH.',
              'Personnalisons votre expérience PATH.',
            )}
          </p>
        </div>

        <div
          role="radiogroup"
          aria-label={tx(
            'What best describes you?',
            'ما الذي يصفك بشكل أفضل؟',
            'Qu’est-ce qui vous décrit le mieux ?',
          )}
          className="flex flex-col gap-3.5"
        >
          {ROLE_OPTIONS.map(({ value, label, Icon }) => {
            const isSelected = selected === value;
            const roleLabel =
              value === 'student'
                ? t('roleStudent')
                : value === 'teacher'
                  ? t('roleTeacher')
                  : value === 'parent'
                    ? t('roleParent')
                    : label;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => {
                  setSelected(value);
                  setError(null);
                }}
                className={`group w-full min-h-[86px] rounded-3xl px-6 py-4 flex items-center justify-between gap-4 border-2 text-start cursor-pointer select-none transition-[transform,border-color,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
                  isSelected
                    ? 'bg-[#171406] border-[#FFD600] scale-[1.015]'
                    : 'bg-[#121212] border-[#242424] hover:border-[#3A3A3A] hover:bg-[#161616]'
                }`}
              >
                <div className="flex items-center gap-5">
                  <div
                    className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                      isSelected
                        ? 'bg-[#FFD600] text-black'
                        : 'bg-[#1B1B1B] text-[#E5E5E5] group-hover:text-white'
                    }`}
                  >
                    <Icon className="w-7 h-7" strokeWidth={1.9} />
                  </div>

                  <span
                    className={`font-display font-bold text-[21px] tracking-[-0.01em] transition-colors duration-200 ${
                      isSelected ? 'text-white' : 'text-[#EAEAEA]'
                    }`}
                  >
                    {roleLabel}
                  </span>
                </div>

                <div
                  aria-hidden="true"
                  className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-[background-color,border-color,transform] duration-200 ${
                    isSelected
                      ? 'bg-[#FFD600] border-[#FFD600] text-black scale-100'
                      : 'border-[#333333] bg-transparent scale-95'
                  }`}
                >
                  {isSelected && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                </div>
              </button>
            );
          })}
        </div>

        {error && (
          <p
            role="alert"
            className="mt-5 text-center text-[13px] leading-[1.5] text-[#FF7A7A]"
          >
            {error}
          </p>
        )}
      </div>

      {/* Continue button — disabled until an option is selected */}
      <div className="w-full max-w-[400px]">
        <button
          type="button"
          onClick={handleContinue}
          disabled={!selected || isSaving}
          className={`w-full min-h-[56px] px-8 rounded-2xl font-display font-bold text-[16px] tracking-[0.01em] flex items-center justify-center whitespace-nowrap select-none transition-[transform,background-color,color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
            selected && !isSaving
              ? 'bg-[#FFD600] text-black hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] cursor-pointer'
              : 'bg-[#1F1F1F] text-[#666666] cursor-not-allowed'
          }`}
        >
          {isSaving ? t('saving') : t('continueBtn')}
        </button>
      </div>
    </section>
  );
}
