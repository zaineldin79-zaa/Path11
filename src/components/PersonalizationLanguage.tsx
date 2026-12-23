import { useState } from 'react';
import { Check } from 'lucide-react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { saveOnboardingLanguage } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import { useLanguage } from '../lib/languageContext';
import type { AppLanguage } from '../lib/settingsApi';

interface PersonalizationLanguageProps {
  initialLanguage?: AppLanguage | null;
  progress?: number;
  onBack?: () => void;
  onComplete: (user: PublicUser, language: AppLanguage) => void;
}

const LANGUAGE_OPTIONS: Array<{
  value: AppLanguage;
  label: string;
  flag: string;
  dirHint: string;
  subtitle: string;
}> = [
  {
    value: 'en',
    label: 'English',
    flag: '🇬🇧',
    dirHint: 'LTR',
    subtitle: 'Left to right',
  },
  {
    value: 'ar',
    label: 'العربية',
    flag: '🇪🇬',
    dirHint: 'RTL',
    subtitle: 'من اليمين إلى اليسار',
  },
  {
    value: 'fr',
    label: 'Français',
    flag: '🇫🇷',
    dirHint: 'LTR',
    subtitle: 'De gauche à droite',
  },
];

export function PersonalizationLanguage({
  initialLanguage = null,
  progress = 0.28,
  onBack,
  onComplete,
}: PersonalizationLanguageProps) {
  const { setLanguage } = useLanguage();
  // Never auto-select a language unless an existing saved preference already exists
  const [selected, setSelected] = useState<AppLanguage | null>(initialLanguage ?? null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelect = (choice: AppLanguage) => {
    setSelected(choice);
    setError(null);
    // Live preview direction and typography immediately on tap
    setLanguage(choice, false);
  };

  const handleContinue = async () => {
    if (!selected || isSaving) return;
    setError(null);
    setIsSaving(true);
    const result = await saveOnboardingLanguage(selected);
    setIsSaving(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    setLanguage(result.language, true);
    onComplete(result.user, result.language);
  };

  const isAr = selected === 'ar';
  const isFr = selected === 'fr';

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <PersonalizationHeader progress={progress} onBack={onBack} />

      <div className="w-full max-w-[400px] flex-1 flex flex-col justify-center py-10">
        <div className="text-center space-y-2.5 mb-10">
          <h1 className="font-display font-bold text-[clamp(1.7rem,6vw,2.1rem)] leading-[1.2] tracking-[-0.02em] text-white text-balance">
            {isAr
              ? 'ما اللغة التي تفضّلها؟'
              : isFr
                ? 'Quelle langue préférez-vous ?'
                : 'Which language would you prefer?'}
          </h1>
          {selected === null ? (
            <p className="text-[15px] leading-[1.55] text-[#A3A3A3]" dir="rtl">
              ما اللغة التي تفضّلها؟
            </p>
          ) : (
            <p className="text-[15px] leading-[1.55] text-[#A3A3A3]">
              {isAr
                ? 'يمكنك تغيير اللغة في أي وقت من الإعدادات.'
                : isFr
                  ? 'Vous pouvez changer cela à tout moment dans les Paramètres.'
                  : 'You can change this anytime in Settings.'}
            </p>
          )}
        </div>

        <div
          role="radiogroup"
          aria-label="Which language would you prefer?"
          className="flex flex-col gap-3.5"
        >
          {LANGUAGE_OPTIONS.map(({ value, label, flag, subtitle }) => {
            const isSelected = selected === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                dir={value === 'ar' ? 'rtl' : 'ltr'}
                onClick={() => handleSelect(value)}
                className={`group w-full min-h-[86px] rounded-3xl px-6 py-4 flex items-center justify-between gap-4 border-2 text-start cursor-pointer select-none transition-[transform,border-color,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
                  isSelected
                    ? 'bg-[#171406] border-[#FFD600] scale-[1.015]'
                    : 'bg-[#121212] border-[#242424] hover:border-[#3A3A3A] hover:bg-[#161616]'
                }`}
              >
                <div className="flex items-center gap-4 min-w-0">
                  <span
                    aria-hidden="true"
                    className={`w-14 h-14 rounded-2xl flex items-center justify-center text-[28px] leading-none shrink-0 transition-colors duration-200 ${
                      isSelected ? 'bg-[#FFD600]/15' : 'bg-[#1B1B1B]'
                    }`}
                  >
                    {flag}
                  </span>

                  <div className="min-w-0">
                    <span
                      className={`block font-display font-bold text-[21px] leading-tight transition-colors duration-200 ${
                        isSelected ? 'text-white' : 'text-[#EAEAEA]'
                      }`}
                    >
                      {label}
                    </span>
                    <span className="block mt-0.5 text-[12.5px] text-[#9A9A9A]">
                      {subtitle}
                    </span>
                  </div>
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

      <div className="w-full max-w-[400px]">
        <button
          type="button"
          onClick={() => void handleContinue()}
          disabled={!selected || isSaving}
          className={`w-full min-h-[56px] px-8 rounded-2xl font-display font-bold text-[16px] tracking-[0.01em] flex items-center justify-center whitespace-nowrap select-none transition-[transform,background-color,color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
            selected && !isSaving
              ? 'bg-[#FFD600] text-black hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] cursor-pointer'
              : 'bg-[#1F1F1F] text-[#666666] cursor-not-allowed'
          }`}
        >
          {isSaving
            ? isAr
              ? 'جارٍ الحفظ…'
              : isFr
                ? 'Enregistrement…'
                : 'Saving…'
            : isAr
              ? 'متابعة'
              : isFr
                ? 'Continuer'
                : 'Continue'}
        </button>
      </div>
    </section>
  );
}
