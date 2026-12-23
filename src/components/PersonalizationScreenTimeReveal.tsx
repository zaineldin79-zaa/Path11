import { useEffect, useState } from 'react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { saveScreenTimeResult } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import { getScreenTimeComparison } from '../lib/personalization';
import { formatDurationLocalized } from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';

interface PersonalizationScreenTimeRevealProps {
  estimatedMinutes: number;
  actualMinutes: number;
  period: string | null;
  onBack?: () => void;
  onComplete: (user: PublicUser) => void;
}

function easeOutExpo(t: number): number {
  return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

export function PersonalizationScreenTimeReveal({
  estimatedMinutes,
  actualMinutes,
  period,
  onBack,
  onComplete,
}: PersonalizationScreenTimeRevealProps) {
  const { language, tx } = useLanguage();
  const [displayedMinutes, setDisplayedMinutes] = useState(0);
  const [barsReady, setBarsReady] = useState(false);
  const [messageVisible, setMessageVisible] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reportingPeriod = period || tx('Previous 7 days', 'آخر 7 أيام', '7 derniers jours');
  const comparison = getScreenTimeComparison(estimatedMinutes, actualMinutes);

  const comparisonTitle =
    comparison.kind === 'close'
      ? tx('Your estimate was close!', 'تقديرك كان قريباً جداً!', 'Votre estimation était proche !')
      : comparison.kind === 'higher'
        ? tx('A little more than you thought?', 'أكثر قليلاً مما كنت تظن؟', 'Un peu plus que prévu ?')
        : tx('Good news!', 'أخبار رائعة!', 'Bonne nouvelle !');

  const comparisonMessage =
    comparison.kind === 'close'
      ? tx(
          comparison.message,
          'أنت واعٍ بالفعل بكيفية قضاء وقتك. وهذه خطوة أولى مهمة. PATH هنا لمساعدتك على اتخاذ اختيارات أكثر وعياً.',
          'Vous êtes déjà conscient de la façon dont vous utilisez votre temps. C’est un premier pas important.',
        )
      : comparison.kind === 'higher'
        ? tx(
            comparison.message,
            'لا تقلق، لا يوجد أي حكم هنا. سنساعدك على استعادة السيطرة على وقتك خطوة بخطوة.',
            'Ne vous inquiétez pas, sans jugement. Nous vous aiderons à reprendre le contrôle de votre temps, étape par étape.',
          )
        : tx(
            comparison.message,
            'أنت تقضي وقتاً أقل على هاتفك مما كنت تظن. إنها نقطة انطلاق ممتازة، فلنواصل البناء عليها.',
            'Vous passez moins de temps sur votre téléphone que prévu. C’est un excellent point de départ.',
          );

  const maxMinutes = Math.max(estimatedMinutes, actualMinutes, 60);
  const estimateRatio = Math.max(0.04, Math.min(1, estimatedMinutes / maxMinutes));
  const actualRatio = Math.max(0.04, Math.min(1, actualMinutes / maxMinutes));

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    if (prefersReducedMotion) {
      setDisplayedMinutes(actualMinutes);
      setBarsReady(true);
      setMessageVisible(true);
      return;
    }

    const durationMs = 1400;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = easeOutExpo(progress);
      setDisplayedMinutes(Math.round(actualMinutes * eased));

      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setDisplayedMinutes(actualMinutes);
      }
    };

    const barTimer = window.setTimeout(() => setBarsReady(true), 160);
    const msgTimer = window.setTimeout(() => setMessageVisible(true), 780);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(barTimer);
      window.clearTimeout(msgTimer);
    };
  }, [actualMinutes]);

  const handleContinue = async () => {
    if (isSaving) return;
    setError(null);
    setIsSaving(true);
    const saved = await saveScreenTimeResult({
      permissionStatus: 'granted',
      actualScreenTimeMinutes: actualMinutes,
      period: reportingPeriod,
      complete: true,
    });
    setIsSaving(false);

    if (!saved.ok) {
      setError(saved.error);
      return;
    }

    onComplete(saved.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))]">
      <PersonalizationHeader progress={1} onBack={onBack} />

      <div className="w-full max-w-[460px] flex-1 flex flex-col justify-center py-8 sm:py-10">
        {/* Quiet reporting period context */}
        <p className="text-center text-[13px] text-[#8C8C8C] mb-8">
          {tx('Daily average', 'المتوسط اليومي', 'Moyenne quotidienne')} ·{' '}
          <span className="text-[#C8C8C8]" dir="auto">
            {reportingPeriod}
          </span>
        </p>

        {/* Primary comparison reveal */}
        <div className="space-y-8">
          <div className="text-center space-y-2">
            <p className="text-[12px] font-semibold tracking-[0.14em] rtl:tracking-normal text-[#8C8C8C]">
              {tx('YOUR ESTIMATE', 'تقديرك', 'VOTRE ESTIMATION')}
            </p>
            <p className="font-display font-bold text-[clamp(1.6rem,5.5vw,2rem)] leading-tight text-white/90 tabular-nums">
              {formatDurationLocalized(estimatedMinutes, language)}
            </p>
          </div>

          <div className="relative text-center space-y-2.5 py-2">
            <div
              aria-hidden="true"
              className="path-reveal-glow pointer-events-none absolute -inset-x-8 -inset-y-10"
            />
            <p className="relative text-[12px] font-semibold tracking-[0.14em] rtl:tracking-normal text-[#FFD600]">
              {tx('YOUR ACTUAL DAILY AVERAGE', 'متوسط استخدامك الفعلي اليومي', 'VOTRE MOYENNE QUOTIDIENNE RÉELLE')}
            </p>
            <p className="relative font-display font-bold text-[clamp(2.35rem,9vw,3.35rem)] leading-[1.08] tracking-[-0.03em] text-[#FFD600] tabular-nums">
              {formatDurationLocalized(displayedMinutes, language)}
            </p>
          </div>

          {/* Minimalist visual scale comparison (compositor-only scaleX) */}
          <div className="space-y-4 pt-2" aria-hidden="true">
            <div className="space-y-1.5">
              <div className="flex justify-between text-[12px] text-[#8C8C8C] tabular-nums">
                <span>{tx('Estimate', 'التقدير', 'Estimation')}</span>
                <span>{formatDurationLocalized(estimatedMinutes, language)}</span>
              </div>
              <div className="w-full h-[6px] rounded-full bg-[#1C1C1C] overflow-hidden">
                <div
                  className="h-full w-full rounded-full bg-[#525252] origin-left rtl:origin-right transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]"
                  style={{ transform: `scaleX(${barsReady ? estimateRatio : 0})` }}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[12px] text-[#CCCCCC] tabular-nums">
                <span>{tx('Actual average', 'المتوسط الفعلي', 'Moyenne réelle')}</span>
                <span className="text-[#FFD600] font-semibold">
                  {formatDurationLocalized(actualMinutes, language)}
                </span>
              </div>
              <div className="w-full h-[6px] rounded-full bg-[#1C1C1C] overflow-hidden">
                <div
                  className="h-full w-full rounded-full bg-[#FFD600] origin-left rtl:origin-right transition-transform duration-1000 ease-[cubic-bezier(0.16,1,0.3,1)]"
                  style={{ transform: `scaleX(${barsReady ? actualRatio : 0})` }}
                />
              </div>
            </div>
          </div>

          {/* Encouraging personalized message */}
          <div
            className={`border-t border-[#1E1E1E] pt-7 text-center space-y-2.5 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              messageVisible
                ? 'opacity-100 translate-y-0'
                : 'opacity-0 translate-y-3'
            }`}
          >
            <h2 className="font-display font-bold text-[22px] leading-[1.25] tracking-[-0.015em] text-white">
              {comparisonTitle}
            </h2>
            <p className="text-[15px] leading-[1.65] text-[#B8B8B8] max-w-[38ch] mx-auto">
              {comparisonMessage}
            </p>
          </div>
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

      <div className="w-full max-w-[460px]">
        <button
          type="button"
          onClick={() => void handleContinue()}
          disabled={isSaving}
          className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap select-none cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
        >
          {isSaving
            ? tx('Saving…', 'جارٍ الحفظ…', 'Enregistrement…')
            : tx('Continue', 'متابعة', 'Continuer')}
        </button>
      </div>
    </section>
  );
}
