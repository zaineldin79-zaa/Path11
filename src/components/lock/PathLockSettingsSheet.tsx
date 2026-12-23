import { ShieldCheck, Smartphone, X } from 'lucide-react';
import {
  openNativeLockSettings,
} from '../../lib/pathLockBridge';
import type { PlatformCapabilities } from '../../lib/pathLockBridge';
import type { LockPermissionStatus } from '../../lib/pathLockTypes';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

interface PathLockSettingsSheetProps {
  capabilities: PlatformCapabilities;
  permissionStatus: LockPermissionStatus;
  permissionMessage: string | null;
  requestingPermission: boolean;
  onRequestPermission: () => void;
  onClose: () => void;
}

export function PathLockSettingsSheet({
  capabilities,
  permissionStatus,
  permissionMessage,
  requestingPermission,
  onRequestPermission,
  onClose,
}: PathLockSettingsSheetProps) {
  const { language } = useLanguage();
  const permLabel =
    permissionStatus === 'granted'
      ? tx(language, 'Granted', 'ممنوح')
      : permissionStatus === 'needs_settings'
        ? tx(language, 'Action required in Settings', 'يتطلب إجراءً في الإعدادات')
        : permissionStatus === 'denied'
          ? tx(language, 'Not granted', 'غير ممنوح')
          : permissionStatus === 'unavailable'
            ? tx(language, 'Unavailable on this device', 'غير متاح على هذا الجهاز')
            : tx(language, 'Not requested yet', 'لم يُطلب بعد');

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={tx(language, 'PATH LOCK settings', 'إعدادات PATH LOCK')}
    >
      <div
        className="w-full max-w-[460px] max-h-[88dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#111111] border border-[#262626] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] space-y-5 text-start"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display font-bold text-[19px] text-white">
            {language === 'ar' ? (
              <>
                إعدادات <span className="font-brand-latin">PATH LOCK</span>
              </>
            ) : (
              'PATH LOCK Settings'
            )}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx(language, 'Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] -me-2 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#1C1C1C] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Platform & Permissions */}
        <div className="rounded-2xl bg-[#171717] border border-[#262626] p-4 space-y-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-white">
            <Smartphone className="w-4 h-4 text-[#FFD600]" />
            <span>
              {capabilities.platform === 'ios'
                ? tx(
                    language,
                    'iPhone (FamilyControls / ManagedSettings)',
                    'iPhone (FamilyControls / ManagedSettings)',
                  )
                : capabilities.platform === 'android'
                  ? tx(language, 'Android Device Controls', 'عناصر تحكم جهاز Android')
                  : tx(language, 'Web Browser', 'متصفح الويب')}
            </span>
          </div>
          <p className="text-[13px] leading-[1.5] text-[#A3A3A3]" dir="auto">
            {capabilities.summary}
          </p>
          <dl className="border-t border-[#262626] pt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-[#8C8C8C]">
                {tx(language, 'Permission status', 'حالة الإذن')}
              </dt>
              <dd className="text-[#FFD600] font-medium text-end">{permLabel}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#8C8C8C]">
                {tx(language, 'Full-app blocking', 'حظر التطبيق بالكامل')}
              </dt>
              <dd className="text-white">
                {capabilities.supportsFullAppBlocking
                  ? tx(language, 'Supported', 'مدعوم')
                  : tx(language, 'Requires mobile app', 'يتطلب تطبيق الهاتف')}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#8C8C8C]">
                {tx(language, 'Selective in-app blocking', 'الحظر الانتقائي داخل التطبيق')}
              </dt>
              <dd className="text-[#A3A3A3]">
                {capabilities.supportsSelectiveInAppBlocking
                  ? tx(language, 'Supported', 'مدعوم')
                  : tx(language, 'Unavailable', 'غير متاح')}
              </dd>
            </div>
          </dl>

          {permissionMessage && (
            <p className="text-[12.5px] leading-[1.5] text-[#D4D4D4]" dir="auto">
              {permissionMessage}
            </p>
          )}

          {capabilities.platform !== 'web' && (
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={requestingPermission}
                onClick={onRequestPermission}
                className="min-h-[42px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer disabled:opacity-50"
              >
                {requestingPermission
                  ? tx(language, 'Checking…', 'جارٍ الفحص…')
                  : tx(language, 'Check / Grant Permission', 'فحص / منح الإذن')}
              </button>
              {capabilities.platform === 'android' && permissionStatus === 'needs_settings' && (
                <button
                  type="button"
                  onClick={() => openNativeLockSettings()}
                  className="min-h-[42px] px-4 rounded-xl bg-[#222222] text-white text-[13px] font-medium cursor-pointer"
                >
                  {tx(language, 'Open Android Settings', 'فتح إعدادات Android')}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Safety & Privacy guarantees */}
        <div className="rounded-2xl bg-[#14130D] border border-[#FFD600]/25 p-4 space-y-2">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-[#FFD600]" />
            <span>{tx(language, 'Safety & Privacy', 'الأمان والخصوصية')}</span>
          </div>
          <p className="text-[12.5px] leading-[1.55] text-[#BDBDBD]">
            {language === 'ar' ? (
              <>
                لا يحظر <span className="font-brand-latin">PATH LOCK</span> أبداً مكالمات الطوارئ
                أو وظائف الهاتف الأساسية أو إعدادات نظام التشغيل أو استعادة الجهاز. تُحفظ تفضيلات
                القيود محلياً لحسابك على هذا الجهاز ولا تُرسل إلى الخادم.
              </>
            ) : (
              'PATH LOCK never blocks emergency calls, essential phone functions, operating-system settings, or normal device recovery. Your restriction preferences are saved locally for your account on this device and are not sent to the server.'
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
