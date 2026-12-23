import { useState } from 'react';
import { Clock, ExternalLink, Lock, ShieldCheck } from 'lucide-react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { saveScreenTimeResult } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import { formatDurationLocalized } from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';
import type { ScreenTimePermissionStatus } from '../lib/personalization';
import {
  openAndroidUsageSettings,
  requestScreenTimeAccess,
} from '../lib/screenTimeBridge';
import type { ScreenTimeCheckResult } from '../lib/screenTimeBridge';

interface PersonalizationScreenTimeIntroProps {
  estimatedMinutes: number;
  onBack?: () => void;
  onActualRetrieved: (user: PublicUser) => void;
  onCompleteWithoutData: (user: PublicUser) => void;
}

export function PersonalizationScreenTimeIntro({
  estimatedMinutes,
  onBack,
  onActualRetrieved,
  onCompleteWithoutData,
}: PersonalizationScreenTimeIntroProps) {
  const { language, tx } = useLanguage();
  const [isChecking, setIsChecking] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [checkResult, setCheckResult] = useState<ScreenTimeCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCheckScreenTime = async () => {
    if (isChecking || isSkipping) return;
    setError(null);
    setIsChecking(true);

    const result = await requestScreenTimeAccess();
    setCheckResult(result);

    if (result.status === 'granted') {
      const saved = await saveScreenTimeResult({
        permissionStatus: 'granted',
        actualScreenTimeMinutes: result.dailyAverageMinutes,
        period: result.period,
        complete: false,
      });
      setIsChecking(false);

      if (!saved.ok) {
        setError(saved.error);
        return;
      }

      onActualRetrieved(saved.user);
      return;
    }

    if (result.status === 'granted_extension_only') {
      await saveScreenTimeResult({
        permissionStatus: 'granted',
        actualScreenTimeMinutes: null,
        period: result.period,
        complete: false,
      });
    } else if (result.status === 'denied') {
      await saveScreenTimeResult({
        permissionStatus: 'denied',
        actualScreenTimeMinutes: null,
        period: null,
        complete: false,
      });
    } else if (result.status === 'unavailable') {
      await saveScreenTimeResult({
        permissionStatus: 'unavailable',
        actualScreenTimeMinutes: null,
        period: null,
        complete: false,
      });
    }

    setIsChecking(false);
  };

  const handleContinueOrSkip = async (
    statusOverride?: Exclude<ScreenTimePermissionStatus, 'not_requested'>,
  ) => {
    if (isChecking || isSkipping) return;
    setError(null);
    setIsSkipping(true);

    let statusToSave: Exclude<ScreenTimePermissionStatus, 'not_requested'> = 'skipped';
    if (statusOverride) {
      statusToSave = statusOverride;
    } else if (checkResult?.status === 'denied') {
      statusToSave = 'denied';
    } else if (checkResult?.status === 'unavailable') {
      statusToSave = 'unavailable';
    } else if (checkResult?.status === 'granted_extension_only') {
      statusToSave = 'granted';
    }

    const saved = await saveScreenTimeResult({
      permissionStatus: statusToSave,
      actualScreenTimeMinutes: null,
      period: checkResult?.status === 'granted_extension_only' ? checkResult.period : null,
      complete: true,
    });
    setIsSkipping(false);

    if (!saved.ok) {
      setError(saved.error);
      return;
    }

    onCompleteWithoutData(saved.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))]">
      <PersonalizationHeader
        progress={0.94}
        onBack={onBack}
        rightAction={{
          label: tx('Skip', 'تخطّي', 'Passer'),
          onClick: () => void handleContinueOrSkip('skipped'),
          disabled: isChecking || isSkipping,
        }}
      />

      <div className="w-full max-w-[460px] flex-1 flex flex-col justify-center py-8 sm:py-10">
        <div className="flex flex-col items-center text-center mb-8">
          <div className="relative w-16 h-16 rounded-2xl bg-[#171406] border border-[#FFD600]/40 flex items-center justify-center mb-6">
            <div
              aria-hidden="true"
              className="path-reveal-glow pointer-events-none absolute -inset-6"
            />
            <Clock className="relative w-7 h-7 text-[#FFD600]" strokeWidth={1.9} />
          </div>

          <h1 className="font-display font-bold text-[clamp(1.7rem,5.8vw,2.15rem)] leading-[1.18] tracking-[-0.02em] text-white text-balance">
            {tx(
              "Now, let's discover the real picture.",
              'الآن، لنكتشف الصورة الحقيقية.',
              'Découvrons maintenant la réalité.',
            )}
          </h1>
          <p className="mt-3 text-[15px] leading-[1.6] text-[#A3A3A3] max-w-[36ch]">
            {tx(
              "Let's see how much time you actually spend on your phone.",
              'لنرَ مقدار الوقت الفعلي الذي تقضيه على هاتفك يومياً.',
              'Voyons combien de temps vous passez réellement sur votre téléphone.',
            )}
          </p>

          <p className="mt-5 text-[13px] text-[#8C8C8C] tabular-nums">
            {tx('Your estimate', 'تقديرك', 'Votre estimation')} ·{' '}
            <span className="text-white font-semibold">
              {formatDurationLocalized(estimatedMinutes, language)}
            </span>{' '}
            {tx('per day', 'يومياً', 'par jour')}
          </p>
        </div>

        {/* Calm, unboxed privacy guarantee */}
        <div className="border-t border-b border-[#1E1E1E] py-5 space-y-3 mb-7 text-start">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="w-5 h-5 text-[#FFD600] shrink-0 mt-0.5"
              strokeWidth={1.9}
            />
            <p className="text-[13px] leading-[1.55] text-[#C8C8C8]">
              {language === 'ar' ? (
                <>
                  يطلب{' '}
                  <span className="font-brand-latin font-bold text-white" dir="ltr">
                    PATH
                  </span>{' '}
                  فقط مدة استخدام هاتفك لحساب متوسط الاستخدام اليومي لآخر 7 أيام.
                </>
              ) : language === 'fr' ? (
                "PATH demande uniquement la durée d’utilisation de votre téléphone pour calculer votre moyenne quotidienne sur 7 jours."
              ) : (
                "PATH only asks for your phone's usage duration to calculate your 7-day daily average."
              )}
            </p>
          </div>
          <div className="flex items-start gap-3">
            <Lock
              className="w-5 h-5 text-[#8C8C8C] shrink-0 mt-0.5"
              strokeWidth={1.9}
            />
            <p className="text-[13px] leading-[1.55] text-[#9A9A9A]">
              {tx(
                'We never access private conversations, message contents, photos, or personal files, and detailed usage history stays on your device.',
                'نحن لا نصل أبداً إلى المحادثات الخاصة أو الرسائل أو الصور أو الملفات الشخصية، ويبقى سجل الاستخدام التفصيلي على جهازك.',
                'Nous n’accédons jamais à vos conversations privées, messages, photos ou fichiers personnels, et l’historique détaillé reste sur votre appareil.',
              )}
            </p>
          </div>
        </div>

        {/* Honest platform / permission state response */}
        {checkResult && checkResult.status !== 'granted' && (
          <div
            role="status"
            className="rounded-2xl bg-[#121212] border border-[#262626] p-4 sm:p-5 space-y-3 mb-4 text-start"
          >
            <p className="text-[14px] font-semibold text-white">
              {checkResult.status === 'needs_settings'
                ? tx('Enable Usage Access on Android', 'فعّل إذن الوصول إلى الاستخدام على Android', 'Activer l’accès à l’utilisation sur Android')
                : checkResult.status === 'granted_extension_only'
                  ? tx('Screen Time connected on iPhone', 'تم ربط مدة استخدام الجهاز على iPhone', 'Temps d’écran connecté sur iPhone')
                  : checkResult.status === 'denied'
                    ? tx('Permission not granted', 'لم يتم منح الإذن', 'Autorisation refusée')
                    : checkResult.status === 'insufficient_data'
                      ? tx('Not enough usage history yet', 'لا توجد بيانات استخدام كافية بعد', 'Historique d’utilisation insuffisant')
                      : tx('Native screen-time access required', 'يتطلب الوصول الأصلي لوقت الشاشة', 'Accès natif au temps d’écran requis')}
            </p>
            <p className="text-[13px] leading-[1.6] text-[#A3A3A3]" dir="auto">
              {checkResult.message}
            </p>

            {checkResult.status === 'needs_settings' && (
              <div className="pt-1 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => openAndroidUsageSettings()}
                  className="w-full min-h-[48px] px-5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[14px] flex items-center justify-center gap-2 cursor-pointer hover:bg-[#F5CE00] active:scale-[0.98] transition-[transform,background-color] duration-150"
                >
                  <span>{tx('Open Usage Access Settings', 'فتح إعدادات الوصول إلى الاستخدام', 'Ouvrir les paramètres d’accès')}</span>
                  <ExternalLink className="w-4 h-4 rtl:rotate-180" strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={() => void handleCheckScreenTime()}
                  disabled={isChecking}
                  className="w-full min-h-[48px] px-5 rounded-xl bg-[#1C1C1C] border border-[#303030] text-white text-[14px] font-medium flex items-center justify-center cursor-pointer hover:bg-[#242424] transition-colors"
                >
                  {isChecking
                    ? tx('Checking…', 'جارٍ التحقق…', 'Vérification…')
                    : tx("I've enabled access — check again", 'لقد فعّلت الإذن — أعد التحقق', 'J’ai activé l’accès — revérifier')}
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="mt-2 text-center text-[13px] leading-[1.5] text-[#FF7A7A]"
          >
            {error}
          </p>
        )}
      </div>

      <div className="w-full max-w-[460px] flex flex-col gap-3">
        {!checkResult ||
        checkResult.status === 'denied' ||
        checkResult.status === 'unavailable' ||
        checkResult.status === 'insufficient_data' ? (
          <>
            {!checkResult && (
              <button
                type="button"
                onClick={() => void handleCheckScreenTime()}
                disabled={isChecking || isSkipping}
                className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap select-none cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
              >
                {isChecking
                  ? tx('Requesting access…', 'جارٍ طلب الإذن…', 'Demande d’autorisation…')
                  : tx('Check My Screen Time', 'تحقق من وقت الشاشة', 'Vérifier mon temps d’écran')}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleContinueOrSkip()}
              disabled={isChecking || isSkipping}
              className={`w-full min-h-[56px] px-8 rounded-2xl font-display text-[15px] flex items-center justify-center whitespace-nowrap select-none cursor-pointer disabled:opacity-60 transition-[transform,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
                checkResult
                  ? 'bg-[#FFD600] text-black font-bold hover:bg-[#F5CE00] active:scale-[0.98]'
                  : 'bg-transparent text-[#A3A3A3] hover:text-white font-medium'
              }`}
            >
              {isSkipping
                ? tx('Saving…', 'جارٍ الحفظ…', 'Enregistrement…')
                : checkResult
                  ? tx('Continue without screen time', 'المتابعة دون وقت الشاشة', 'Continuer sans temps d’écran')
                  : tx('Skip for now', 'تخطّي الآن', 'Passer pour l’instant')}
            </button>
          </>
        ) : checkResult.status === 'granted_extension_only' ? (
          <button
            type="button"
            onClick={() => void handleContinueOrSkip('granted')}
            disabled={isSkipping}
            className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] font-display font-bold text-[16px] text-black flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150"
          >
            {isSkipping ? tx('Saving…', 'جارٍ الحفظ…', 'Enregistrement…') : tx('Continue', 'متابعة', 'Continuer')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleContinueOrSkip('skipped')}
            disabled={isSkipping}
            className="w-full min-h-[48px] px-6 rounded-2xl bg-transparent text-[#A3A3A3] hover:text-white text-[14px] font-medium flex items-center justify-center cursor-pointer transition-colors"
          >
            {isSkipping ? tx('Saving…', 'جارٍ الحفظ…', 'Enregistrement…') : tx('Skip for now', 'تخطّي الآن', 'Passer pour l’instant')}
          </button>
        )}
      </div>
    </section>
  );
}
