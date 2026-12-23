import { useEffect, useRef, useState } from 'react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { saveEstimatedScreenTime } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import { formatDurationLocalized } from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';

interface PersonalizationScreenTimeGuessProps {
  initialMinutes?: number | null;
  onBack?: () => void;
  onComplete: (user: PublicUser) => void;
}

const TOTAL_HOURS = 24;
const INCREMENT_MINUTES = 30;
const STEP_COUNT = (TOTAL_HOURS * 60) / INCREMENT_MINUTES + 1; // 49 ticks: 0h to 24h
const TICK_SPACING = 30; // px between consecutive 30-minute ticks
const DEFAULT_MINUTES = 300; // 5 hours

const TICKS = Array.from({ length: STEP_COUNT }, (_, index) => {
  const minutes = index * INCREMENT_MINUTES;
  const isHour = minutes % 60 === 0;
  const hour = Math.floor(minutes / 60);
  return { index, minutes, isHour, hour };
});

export function PersonalizationScreenTimeGuess({
  initialMinutes,
  onBack,
  onComplete,
}: PersonalizationScreenTimeGuessProps) {
  const { language, tx } = useLanguage();
  const startingMinutes =
    typeof initialMinutes === 'number' &&
    initialMinutes >= 0 &&
    initialMinutes <= 1440 &&
    initialMinutes % 30 === 0
      ? initialMinutes
      : DEFAULT_MINUTES;

  const startingIndex = startingMinutes / INCREMENT_MINUTES;

  const [selectedIndex, setSelectedIndex] = useState(startingIndex);
  const [viewportWidth, setViewportWidth] = useState(360);
  const [isDragging, setIsDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
  }>({ active: false, startX: 0, startScrollLeft: 0, moved: false });

  const selectedMinutes = selectedIndex * INCREMENT_MINUTES;
  const sideSpacerWidth = Math.max(0, viewportWidth / 2 - TICK_SPACING / 2);

  // Measure ruler width accurately across mobile and desktop resizes
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    const updateWidth = () => {
      setViewportWidth(scroller.clientWidth || 360);
    };

    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // Position ruler cleanly at the initial/saved value without dizzy animation
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || initializedRef.current || viewportWidth <= 0) return;
    scroller.scrollLeft = startingIndex * TICK_SPACING;
    initializedRef.current = true;
  }, [startingIndex, viewportWidth]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const syncIndexFromScroll = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const raw = Math.round(scroller.scrollLeft / TICK_SPACING);
    const clamped = Math.max(0, Math.min(STEP_COUNT - 1, raw));
    setSelectedIndex(clamped);
  };

  const handleScroll = () => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      syncIndexFromScroll();
    });
  };

  const scrollToIndex = (index: number, behavior: ScrollBehavior = 'smooth') => {
    const scroller = scrollerRef.current;
    const clamped = Math.max(0, Math.min(STEP_COUNT - 1, index));
    setSelectedIndex(clamped);
    setError(null);
    if (scroller) {
      scroller.scrollTo({ left: clamped * TICK_SPACING, behavior });
    }
  };

  // Mouse click-and-drag support on desktop (touch uses native momentum scroll-snap)
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    dragStateRef.current = {
      active: true,
      startX: event.clientX,
      startScrollLeft: scroller.scrollLeft,
      moved: false,
    };
    setIsDragging(true);
    scroller.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active || event.pointerType !== 'mouse') return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const delta = event.clientX - dragStateRef.current.startX;
    if (Math.abs(delta) > 3) {
      dragStateRef.current.moved = true;
    }
    scroller.scrollLeft = dragStateRef.current.startScrollLeft - delta;
    syncIndexFromScroll();
  };

  const endMouseDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active || event.pointerType !== 'mouse') return;
    const scroller = scrollerRef.current;
    dragStateRef.current.active = false;
    setIsDragging(false);
    if (scroller && scroller.hasPointerCapture(event.pointerId)) {
      scroller.releasePointerCapture(event.pointerId);
    }
    if (scroller && dragStateRef.current.moved) {
      const snapped = Math.max(
        0,
        Math.min(STEP_COUNT - 1, Math.round(scroller.scrollLeft / TICK_SPACING)),
      );
      scrollToIndex(snapped, 'smooth');
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      scrollToIndex(selectedIndex + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      scrollToIndex(selectedIndex - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      scrollToIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      scrollToIndex(STEP_COUNT - 1);
    }
  };

  const handleContinue = async () => {
    if (isSaving) return;
    setError(null);
    setIsSaving(true);
    const result = await saveEstimatedScreenTime(selectedMinutes);
    setIsSaving(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onComplete(result.user);
  };

  const displayHours = Math.floor(selectedMinutes / 60);
  const displayMinutes = selectedMinutes % 60;

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))] overflow-x-hidden">
      <PersonalizationHeader progress={0.8} onBack={onBack} />

      <div className="w-full max-w-[560px] flex-1 flex flex-col justify-center py-8 sm:py-10">
        <div className="text-center space-y-2.5 mb-12 px-1">
          <h1 className="font-display font-bold text-[clamp(1.6rem,5.4vw,2.05rem)] leading-[1.2] tracking-[-0.02em] text-white text-balance">
            {tx(
              'How much time do you think you spend on your phone daily?',
              'كم من الوقت تعتقد أنك تقضيه على هاتفك يومياً؟',
              'Combien de temps pensez-vous passer sur votre téléphone chaque jour ?',
            )}
          </h1>
          <p className="text-[15px] leading-[1.55] text-[#A3A3A3]">
            {tx(
              "Don't check your screen-time statistics yet. Just guess!",
              'لا تتحقق من إحصاءات وقت الشاشة الآن، فقط خمّن!',
              'Ne regardez pas encore vos statistiques de temps d’écran. Devinez simplement !',
            )}
          </p>
        </div>

        {/* Prominent selected time display directly above the ruler */}
        <div className="relative flex flex-col items-center justify-center mb-10 select-none">
          <div
            aria-hidden="true"
            className="path-reveal-glow pointer-events-none absolute -inset-x-10 -inset-y-8 opacity-90"
          />
          <div
            aria-live="polite"
            className="relative font-display font-bold text-[clamp(2rem,8.5vw,3rem)] leading-[1.1] tracking-[-0.025em] text-white tabular-nums text-center"
          >
            {language === 'ar' ? (
              <span className="text-[#FFD600]">
                {formatDurationLocalized(selectedMinutes, 'ar')}
              </span>
            ) : language === 'fr' ? (
              <span className="text-[#FFD600]">
                {formatDurationLocalized(selectedMinutes, 'fr')}
              </span>
            ) : displayHours === 0 ? (
              <span>
                <span className="text-[#FFD600]">{displayMinutes}</span>{' '}
                <span>{displayMinutes === 1 ? 'minute' : 'minutes'}</span>
              </span>
            ) : displayMinutes === 0 ? (
              <span>
                <span className="text-[#FFD600]">{displayHours}</span>{' '}
                <span>{displayHours === 1 ? 'hour' : 'hours'}</span>
              </span>
            ) : (
              <span className="inline-flex flex-wrap items-baseline justify-center gap-x-2.5 gap-y-1">
                <span>
                  <span className="text-[#FFD600]">{displayHours}</span>{' '}
                  {displayHours === 1 ? 'hour' : 'hours'}
                </span>
                <span>
                  <span className="text-[#FFD600]">{displayMinutes}</span>{' '}
                  minutes
                </span>
              </span>
            )}
          </div>
          <p className="relative mt-2.5 text-[13px] text-[#8C8C8C]">
            {tx('Your daily guess', 'تقديرك اليومي', 'Votre estimation quotidienne')}
          </p>
        </div>

        {/* Horizontal scrollable ruler (keep LTR for consistent scrollLeft math) */}
        <div className="relative w-full" dir="ltr">
          {/* Precision center indicator needle */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 z-20 flex flex-col items-center"
          >
            <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-t-[6px] border-l-transparent border-r-transparent border-t-[#FFD600]" />
            <div className="w-[2.5px] h-[52px] rounded-full bg-[#FFD600] shadow-[0_0_14px_rgba(255,214,0,0.65)]" />
          </div>

          {/* Base hairline axis running beneath the tick marks */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-6 right-6 top-[16px] h-[1px] bg-[#262626]"
          />

          <div
            ref={scrollerRef}
            role="slider"
            tabIndex={0}
            aria-label={tx(
              'Estimated daily screen time',
              'الوقت اليومي المقدّر على الهاتف',
              'Temps d’écran quotidien estimé',
            )}
            aria-valuemin={0}
            aria-valuemax={1440}
            aria-valuenow={selectedMinutes}
            aria-valuetext={formatDurationLocalized(selectedMinutes, language)}
            onScroll={handleScroll}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endMouseDrag}
            onPointerCancel={endMouseDrag}
            onKeyDown={handleKeyDown}
            className={`path-ruler-scroll relative w-full overflow-x-auto overflow-y-hidden flex items-start pt-4 pb-2 touch-pan-x select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] rounded-xl ${
              isDragging
                ? 'cursor-grabbing snap-none'
                : 'cursor-grab snap-x snap-mandatory'
            }`}
          >
            {/* Left spacer centers 0h exactly under the yellow needle */}
            <div
              aria-hidden="true"
              className="shrink-0"
              style={{ width: `${sideSpacerWidth}px` }}
            />

            {TICKS.map(({ index, isHour, hour }) => {
              const distance = Math.abs(index - selectedIndex);
              const isActive = distance === 0;
              const isNear = distance === 1;

              return (
                <button
                  key={index}
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  onClick={() => {
                    if (!dragStateRef.current.moved) {
                      scrollToIndex(index);
                    }
                  }}
                  className="shrink-0 snap-center flex flex-col items-center justify-start bg-transparent border-0 p-0 cursor-pointer focus:outline-none"
                  style={{ width: `${TICK_SPACING}px` }}
                >
                  <div
                    className={`rounded-full transition-[background-color,transform,opacity] duration-150 ${
                      isActive
                        ? 'w-[2.5px] h-[44px] bg-[#FFD600] opacity-100'
                        : isHour
                          ? `w-[2px] h-[36px] bg-white ${isNear ? 'opacity-80' : 'opacity-45'}`
                          : `w-[1.5px] h-[18px] bg-[#737373] ${isNear ? 'opacity-85' : 'opacity-50'}`
                    }`}
                  />

                  <div className="mt-3 h-[20px] flex items-center justify-center">
                    {isHour && (
                      <span
                        className={`text-[12px] font-medium tabular-nums transition-colors duration-150 ${
                          isActive
                            ? 'text-[#FFD600] font-semibold'
                            : isNear
                              ? 'text-[#CCCCCC]'
                              : 'text-[#6E6E6E]'
                        }`}
                      >
                        {hour}h
                      </span>
                    )}
                  </div>
                </button>
              );
            })}

            {/* Right spacer centers 24h exactly under the yellow needle */}
            <div
              aria-hidden="true"
              className="shrink-0"
              style={{ width: `${sideSpacerWidth}px` }}
            />
          </div>

          <p className="mt-4 text-center text-[12px] text-[#737373] select-none" dir={language === 'ar' ? 'rtl' : 'ltr'}>
            {tx(
              'Swipe left or right to adjust · 30-minute increments',
              'اسحب يميناً أو يساراً للتعديل · بزيادة 30 دقيقة',
              'Balayez à gauche ou à droite · paliers de 30 minutes',
            )}
          </p>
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

      <div className="w-full max-w-[560px]">
        <button
          type="button"
          onClick={handleContinue}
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
