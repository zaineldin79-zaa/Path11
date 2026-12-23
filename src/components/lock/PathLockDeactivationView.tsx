import { useEffect, useState } from 'react';
import { Check, Copy, ShieldAlert } from 'lucide-react';
import {
  DEACTIVATION_COUNTDOWN_SECONDS,
  DEACTIVATION_PARAGRAPH,
} from '../../lib/pathLockTypes';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

type DeactivationStep = 'paragraph' | 'countdown' | 'final';

const DEACTIVATION_PARAGRAPH_AR =
  'أدرك أن إيقاف PATH LOCK قد يعرّضني لمشتتات توقف تقدمي، ومع ذلك أختار إنهاء جلسة التركيز الآن وأتحمل مسؤولية وقتي وأهدافي.';

interface PathLockDeactivationViewProps {
  onCancel: () => void;
  onConfirmDeactivate: () => Promise<void>;
}

export function PathLockDeactivationView({
  onCancel,
  onConfirmDeactivate,
}: PathLockDeactivationViewProps) {
  const { language } = useLanguage();
  const targetParagraph =
    language === 'ar' ? DEACTIVATION_PARAGRAPH_AR : DEACTIVATION_PARAGRAPH;
  const [step, setStep] = useState<DeactivationStep>('paragraph');
  const [typedText, setTypedText] = useState('');
  const [copied, setCopied] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(DEACTIVATION_COUNTDOWN_SECONDS);
  const [deactivating, setDeactivating] = useState(false);

  // Strict exact match: spelling, punctuation, and capitalization
  const isExactMatch = typedText === targetParagraph;
  const hasMismatch =
    typedText.length > 0 && !targetParagraph.startsWith(typedText);

  useEffect(() => {
    if (step !== 'countdown') return;
    setSecondsLeft(DEACTIVATION_COUNTDOWN_SECONDS);

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          setStep('final');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [step]);

  const handleCopyParagraph = async () => {
    try {
      await navigator.clipboard.writeText(targetParagraph);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures gracefully
    }
  };

  const handleFinalDeactivate = async () => {
    setDeactivating(true);
    await onConfirmDeactivate();
    setDeactivating(false);
  };

  const progressFraction =
    step === 'final'
      ? 0
      : Math.max(0, Math.min(1, secondsLeft / DEACTIVATION_COUNTDOWN_SECONDS));
  const ringRadius = 54;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const strokeDashoffset = ringCircumference * (1 - progressFraction);

  return (
    <div className="animate-screen-enter space-y-6">
      <div className="space-y-1.5 text-center pt-2">
        <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-[#1A1606] border border-[#FFD600]/40 mx-auto mb-1">
          <ShieldAlert className="w-5 h-5 text-[#FFD600]" strokeWidth={2} />
        </div>
        <h2 className="font-display font-bold text-[clamp(1.5rem,5.5vw,1.9rem)] leading-[1.15] tracking-[-0.02em] rtl:tracking-normal text-white">
          {tx(language, 'Before you leave Focus Mode...', 'قبل مغادرة وضع التركيز...')}
        </h2>
        <p className="text-[14.5px] text-[#9A9A9A]">
          {tx(
            language,
            'Take a moment to reconsider your decision.',
            'خذ لحظة لإعادة التفكير في قرارك.',
          )}
        </p>
      </div>

      {step === 'paragraph' && (
        <div className="space-y-5">
          {/* Reference paragraph */}
          <div className="rounded-3xl bg-[#121212] border border-[#2A2A2A] p-5 space-y-3 text-start">
            <p className="text-[14.5px] leading-[1.65] text-white select-text" dir="auto">
              {targetParagraph}
            </p>
            <button
              type="button"
              onClick={() => void handleCopyParagraph()}
              className="min-h-[38px] px-3.5 rounded-xl bg-[#1B1B1B] border border-[#2F2F2F] text-[12.5px] font-medium text-[#D4D4D4] hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#FFD600]" />
                  <span>{tx(language, 'Copied for reference', 'تم النسخ للمرجع')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#FFD600]" />
                  <span>{tx(language, 'Copy paragraph', 'نسخ الفقرة')}</span>
                </>
              )}
            </button>
          </div>

          {/* Required exact input */}
          <div className="space-y-2 text-start">
            <label
              htmlFor="path-lock-confirm-text"
              className="block text-[13px] font-semibold text-[#CFCFCF]"
            >
              {tx(
                language,
                'Type the exact paragraph above to continue',
                'اكتب الفقرة أعلاه تماماً كما هي للمتابعة',
              )}
            </label>
            <textarea
              id="path-lock-confirm-text"
              value={typedText}
              onChange={(e) => setTypedText(e.target.value)}
              rows={5}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="sentences"
              spellCheck={false}
              dir={language === 'ar' ? 'rtl' : 'ltr'}
              placeholder={tx(
                language,
                'Enter the paragraph exactly, including capitalization and punctuation…',
                'أدخل الفقرة بدقة، بما في ذلك علامات الترقيم…',
              )}
              className={`w-full rounded-2xl bg-[#111111] border p-4 text-[14.5px] leading-[1.55] text-white placeholder-[#6D6D6D] focus:outline-none transition-colors ${
                isExactMatch
                  ? 'border-[#FFD600]'
                  : hasMismatch
                    ? 'border-[#FF7A7A]/75'
                    : 'border-[#2A2A2A] focus:border-[#FFD600]/70'
              }`}
            />
            {isExactMatch ? (
              <p className="text-[12.5px] text-[#FFD600] flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                <span>{tx(language, 'Exact match confirmed.', 'تم تأكيد التطابق التام.')}</span>
              </p>
            ) : hasMismatch ? (
              <p className="text-[12.5px] text-[#FF8A8A]">
                {tx(
                  language,
                  'Text does not match exactly yet. Check spelling, punctuation, and capitalization.',
                  'النص لا يتطابق تماماً بعد. تحقق من الإملاء وعلامات الترقيم.',
                )}
              </p>
            ) : (
              <p className="text-[12.5px] text-[#8C8C8C] tabular-nums">
                <span className="path-ltr">{typedText.length} / {targetParagraph.length}</span>{' '}
                {tx(language, 'characters', 'حرف')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={!isExactMatch}
              onClick={() => setStep('countdown')}
              className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] disabled:opacity-35 text-black font-display font-bold text-[15.5px] cursor-pointer disabled:cursor-not-allowed transition-[opacity,background-color] duration-150"
            >
              {tx(language, 'Continue', 'متابعة')}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="w-full min-h-[50px] px-6 rounded-2xl bg-[#161616] border border-[#2A2A2A] text-white font-semibold text-[14.5px] cursor-pointer"
            >
              {tx(
                language,
                'Cancel & Keep Focus Mode Active',
                'إلغاء وإبقاء وضع التركيز مفعّلاً',
              )}
            </button>
          </div>
        </div>
      )}

      {(step === 'countdown' || step === 'final') && (
        <div className="space-y-6 text-center py-2">
          {/* Large animated 10-second countdown ring */}
          <div className="relative w-[144px] h-[144px] mx-auto flex items-center justify-center" dir="ltr">
            <svg viewBox="0 0 128 128" className="w-full h-full -rotate-90" aria-hidden="true">
              <circle
                cx="64"
                cy="64"
                r={ringRadius}
                fill="none"
                stroke="#232323"
                strokeWidth="7"
              />
              <circle
                cx="64"
                cy="64"
                r={ringRadius}
                fill="none"
                stroke="#FFD600"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={strokeDashoffset}
                className="transition-[stroke-dashoffset] duration-1000 linear"
              />
            </svg>
            <span className="absolute font-display font-black text-[44px] text-[#FFD600] tabular-nums leading-none">
              {secondsLeft}
            </span>
          </div>

          <div className="space-y-1.5">
            <p className="font-display font-bold text-[18px] text-white">
              {tx(
                language,
                'Take a moment. Your focus is worth protecting.',
                'خذ لحظة. تركيزك يستحق الحماية.',
              )}
            </p>
            <p className="text-[13.5px] text-[#9A9A9A]">
              {step === 'countdown'
                ? tx(
                    language,
                    'All active restrictions remain enabled during this countdown.',
                    'تبقى جميع القيود النشطة مفعّلة خلال هذا العد التنازلي.',
                  )
                : language === 'ar' ? (
                    <>
                      يمكنك الآن اختيار إيقاف <span className="font-brand-latin">PATH LOCK</span> أو
                      الاستمرار في التركيز.
                    </>
                  ) : (
                    'You can now choose to deactivate PATH LOCK or stay focused.'
                  )}
            </p>
          </div>

          <div className="flex flex-col gap-2.5 pt-2">
            <button
              type="button"
              disabled={step !== 'final' || deactivating}
              onClick={() => void handleFinalDeactivate()}
              className="w-full min-h-[54px] px-6 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] disabled:opacity-35 text-black font-display font-bold text-[15.5px] cursor-pointer disabled:cursor-not-allowed transition-[opacity,background-color] duration-150"
            >
              {deactivating ? (
                tx(language, 'Deactivating…', 'جارٍ الإيقاف…')
              ) : language === 'ar' ? (
                <>
                  إيقاف <span className="font-brand-latin">PATH LOCK</span>
                </>
              ) : (
                'Deactivate PATH LOCK'
              )}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={deactivating}
              className="w-full min-h-[50px] px-6 rounded-2xl bg-[#161616] border border-[#2A2A2A] text-white font-semibold text-[14.5px] cursor-pointer"
            >
              {tx(
                language,
                'Cancel & Keep Focus Mode Active',
                'إلغاء وإبقاء وضع التركيز مفعّلاً',
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
