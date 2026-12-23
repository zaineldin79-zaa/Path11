import { useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCheck,
  Clock,
  Repeat,
  Smartphone,
  Target,
} from 'lucide-react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { savePersonalGoals } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import {
  INDIVIDUAL_GOAL_IDS,
  PERSONAL_GOAL_LABELS,
} from '../lib/personalization';
import type { PersonalGoalId } from '../lib/personalization';
import { localizeGoal } from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';

interface PersonalizationGoalsProps {
  initialGoals?: PersonalGoalId[];
  onBack?: () => void;
  onComplete: (user: PublicUser) => void;
}

const GOAL_OPTIONS: Array<{
  id: PersonalGoalId;
  Icon: typeof Smartphone;
  isAll?: boolean;
}> = [
  { id: 'reduce_scrolling', Icon: Smartphone },
  { id: 'study_teaching_productivity', Icon: BookOpen },
  { id: 'focus_concentration', Icon: Target },
  { id: 'better_habits', Icon: Repeat },
  { id: 'time_management', Icon: Clock },
  { id: 'all', Icon: CheckCheck, isAll: true },
];

export function PersonalizationGoals({
  initialGoals = [],
  onBack,
  onComplete,
}: PersonalizationGoalsProps) {
  const { language, tx } = useLanguage();
  const [selected, setSelected] = useState<PersonalGoalId[]>(() => initialGoals);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSet = new Set(selected);

  const handleToggle = (id: PersonalGoalId) => {
    setError(null);

    setSelected((prev) => {
      const next = new Set(prev);

      if (id === 'all') {
        if (next.has('all')) {
          return [];
        }
        return [...INDIVIDUAL_GOAL_IDS, 'all'];
      }

      const hadAll = next.has('all');
      if (hadAll) {
        next.delete('all');
      }

      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }

      return Array.from(next);
    });
  };

  const handleContinue = async () => {
    if (selected.length === 0 || isSaving) return;
    setError(null);
    setIsSaving(true);
    const result = await savePersonalGoals(selected);
    setIsSaving(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onComplete(result.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))]">
      <PersonalizationHeader progress={0.4} onBack={onBack} />

      <div className="w-full max-w-[520px] flex-1 flex flex-col justify-center py-8 sm:py-10">
        <div className="text-center space-y-2.5 mb-8">
          <h1 className="font-display font-bold text-[clamp(1.65rem,5.5vw,2.1rem)] leading-[1.18] tracking-[-0.02em] text-white text-balance">
            {tx('What would you like to improve?', 'ما الذي ترغب في تحسينه؟')}
          </h1>
          <p className="text-[15px] leading-[1.55] text-[#A3A3A3]">
            {language === 'ar' ? (
              <>
                اختر المجالات التي تريد أن يساعدك فيها{' '}
                <span className="font-brand-latin font-bold text-white" dir="ltr">
                  PATH
                </span>
                .
              </>
            ) : (
              'Choose the areas you want PATH to help you with.'
            )}
          </p>
        </div>

        <div
          role="group"
          aria-label={tx('What would you like to improve?', 'ما الذي ترغب في تحسينه؟')}
          className="flex flex-col gap-3"
        >
          {GOAL_OPTIONS.map(({ id, Icon, isAll }) => {
            const isSelected = selectedSet.has(id);
            return (
              <div key={id} className={isAll ? 'pt-2 mt-1 border-t border-[#1D1D1D]' : ''}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isSelected}
                  onClick={() => handleToggle(id)}
                  className={`group w-full min-h-[68px] rounded-2xl px-4 sm:px-5 py-3.5 flex items-center justify-between gap-4 border-[1.5px] text-start cursor-pointer select-none transition-[transform,border-color,background-color] duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.988] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
                    isSelected
                      ? 'bg-[#171406] border-[#FFD600] scale-[1.008]'
                      : 'bg-[#121212] border-[#242424] hover:border-[#3A3A3A] hover:bg-[#161616]'
                  }`}
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <div
                      className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-180 ${
                        isSelected
                          ? 'bg-[#FFD600] text-black'
                          : 'bg-[#1C1C1C] text-[#D4D4D4] group-hover:text-white'
                      }`}
                    >
                      <Icon className="w-5 h-5" strokeWidth={1.9} />
                    </div>

                    <span
                      className={`text-[15px] leading-[1.35] font-medium transition-colors duration-180 ${
                        isSelected ? 'text-white' : 'text-[#EAEAEA]'
                      }`}
                    >
                      {localizeGoal(id, PERSONAL_GOAL_LABELS[id], language)}
                    </span>
                  </div>

                  <div
                    aria-hidden="true"
                    className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-[background-color,border-color,transform] duration-180 ${
                      isSelected
                        ? 'bg-[#FFD600] border-[#FFD600] text-black scale-100'
                        : 'border-[#333333] bg-transparent scale-95'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                  </div>
                </button>
              </div>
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

      <div className="w-full max-w-[520px]">
        <button
          type="button"
          onClick={handleContinue}
          disabled={selected.length === 0 || isSaving}
          className={`w-full min-h-[56px] px-8 rounded-2xl font-display font-bold text-[16px] tracking-[0.01em] flex items-center justify-center whitespace-nowrap select-none transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
            selected.length > 0 && !isSaving
              ? 'bg-[#FFD600] text-black hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] cursor-pointer'
              : 'bg-[#1F1F1F] text-[#666666] cursor-not-allowed'
          }`}
        >
          {isSaving ? tx('Saving…', 'جارٍ الحفظ…') : tx('Continue', 'متابعة')}
        </button>
      </div>
    </section>
  );
}
