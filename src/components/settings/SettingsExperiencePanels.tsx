import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Lock,
  Monitor,
  Moon,
  Shield,
  Smartphone,
  Sun,
} from 'lucide-react';
import {
  fetchPushStatus,
  getPushPermissionState,
  requestPushPermission,
  subscribeWebPushIfConfigured,
  updateNotificationPreferences,
} from '../../lib/notificationsApi';
import type {
  NotificationPreferences,
  PushPermissionState,
  PushStatusResponse,
} from '../../lib/notificationsApi';
import { detectPathLockPlatform } from '../../lib/pathLockBridge';
import { loadPathLockState } from '../../lib/pathLockStorage';
import { updateUserPreferences } from '../../lib/settingsApi';
import type {
  AppLanguage,
  AppearanceContrast,
  AppearanceDensity,
  AppearanceMotion,
  PlannerWeekStart,
  ThemeMode,
  UserSettingsData,
} from '../../lib/settingsApi';
import {
  SettingsCard,
  SettingsNotice,
  SettingsToggleRow,
} from './SettingsPrimitives';
import { useLanguage } from '../../lib/languageContext';

export function NotificationsSettingsPanel({
  preferences,
  userType,
  onPreferencesUpdated,
}: {
  preferences: NotificationPreferences;
  userType?: 'student' | 'teacher' | 'parent' | null;
  onPreferencesUpdated: (prefs: NotificationPreferences) => void;
}) {
  const { tx } = useLanguage();
  const isStudent = !userType || userType === 'student';
  const [saving, setSaving] = useState(false);
  const [pushPermission, setPushPermission] = useState<PushPermissionState>(() =>
    getPushPermissionState(),
  );
  const [pushStatus, setPushStatus] = useState<PushStatusResponse | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPushStatus().then((res) => {
      if (active && res.ok) setPushStatus(res.status);
    });
    return () => {
      active = false;
    };
  }, []);

  const patchPrefs = async (
    patch: Partial<Omit<NotificationPreferences, 'security' | 'updatedAt'>>,
  ) => {
    setSaving(true);
    setNotice(null);
    const res = await updateNotificationPreferences(patch);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onPreferencesUpdated(res.preferences);
  };

  const handleTogglePush = async (wantEnabled: boolean) => {
    setNotice(null);
    if (!wantEnabled) {
      await patchPrefs({ pushEnabled: false });
      return;
    }
    const currentPerm = getPushPermissionState();
    setPushPermission(currentPerm);
    if (currentPerm === 'unsupported') {
      setNotice({
        tone: 'info',
        message: tx(
          'Phone or browser push notifications are not supported in this view. In-app alerts remain available.',
          'إشعارات الجهاز غير مدعومة في هذا العرض. تبقى الإشعارات الداخلية متاحة.',
        ),
      });
      return;
    }
    if (currentPerm === 'denied') {
      setNotice({
        tone: 'info',
        message: tx(
          'Notifications are blocked in your device or browser settings. Enable them there to receive push alerts.',
          'الإشعارات محظورة في إعدادات الجهاز أو المتصفح. فعّلها هناك لاستقبال التنبيهات.',
        ),
      });
      return;
    }
    let nextPerm: PushPermissionState = currentPerm;
    if (currentPerm === 'default') {
      nextPerm = await requestPushPermission();
      setPushPermission(nextPerm);
    }
    if (nextPerm === 'granted') {
      await patchPrefs({ pushEnabled: true });
      const vapidKey = pushStatus?.providers.webpush.publicKey ?? null;
      if (vapidKey) {
        const subRes = await subscribeWebPushIfConfigured(vapidKey);
        if (subRes.subscribed) {
          const refreshed = await fetchPushStatus();
          if (refreshed.ok) setPushStatus(refreshed.status);
          setNotice({
            tone: 'success',
            message: tx('Device push notifications enabled.', 'تم تفعيل إشعارات الجهاز.'),
          });
        } else {
          setNotice({
            tone: 'info',
            message: tx(
              'Permission saved, but background Web Push subscription could not be completed in this browser.',
              'تم حفظ الإذن، لكن تعذر إكمال اشتراك إشعارات الخلفية في هذا المتصفح.',
            ),
          });
        }
      } else {
        setNotice({
          tone: 'info',
          message: tx(
            'Permission saved for in-session alerts. Background push delivery requires server VAPID, FCM, or APNs setup.',
            'تم حفظ الإذن لتنبيهات الجلسة. يتطلب الإرسال في الخلفية إعداد خدمة الإشعارات على الخادم.',
          ),
        });
      }
    } else {
      setNotice({
        tone: 'info',
        message: tx(
          'Permission was not granted. You can enable it anytime from device settings.',
          'لم يتم منح الإذن. يمكنك تفعيله في أي وقت من إعدادات الجهاز.',
        ),
      });
    }
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Delivery channels', 'قنوات الإشعارات')}
        description={tx(
          'Choose how PATH alerts reach you. Changes save automatically.',
          'اختر كيفية وصول تنبيهات PATH إليك. تُحفظ التغييرات تلقائياً.',
        )}
      >
        <SettingsToggleRow
          title={tx('In-app notifications', 'الإشعارات داخل التطبيق')}
          description={tx(
            'Show alerts in your Notification Centre inside PATH.',
            'إظهار التنبيهات في مركز الإشعارات داخل PATH.',
          )}
          checked={preferences.inAppEnabled}
          disabled={saving}
          onChange={(next) => void patchPrefs({ inAppEnabled: next })}
        />
        <SettingsToggleRow
          title={tx('Phone push notifications', 'إشعارات الجهاز الفورية')}
          description={
            pushPermission === 'granted'
              ? pushStatus?.configured
                ? tx(
                    `Permission granted · ${pushStatus.devices.length} registered device(s).`,
                    `الإذن مفعّل · ${pushStatus.devices.length} أجهزة مسجّلة.`,
                  )
                : tx(
                    'Permission granted. Background delivery requires server push provider setup.',
                    'الإذن مفعّل. يتطلب الإرسال في الخلفية إعداد مزوّد الإشعارات على الخادم.',
                  )
              : pushPermission === 'denied'
                ? tx('Blocked by browser/OS settings.', 'محظورة من إعدادات المتصفح أو النظام.')
                : tx(
                    'Send alerts when PATH is in the background where supported.',
                    'إرسال تنبيهات عندما يكون PATH في الخلفية حيثما أمكن.',
                  )
          }
          checked={preferences.pushEnabled}
          disabled={saving}
          onChange={(next) => void handleTogglePush(next)}
        />
        {pushStatus && !pushStatus.configured && (
          <div className="px-4 py-3 text-[12px] leading-[1.45] text-[#9A9A9A]">
            {tx(
              'Missing server push configuration: Web Push (VAPID keys), FCM (service account & Android/iOS config files), or APNs (signing key & iOS entitlement).',
              'إعداد إشعارات الخادم غير مكتمل حالياً (Web Push أو FCM أو APNs).',
            )}
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title={tx('Quiet hours', 'ساعات الهدوء')}
        description={tx(
          'Pause non-security push alerts during your quiet window.',
          'إيقاف إشعارات الجهاز غير الأمنية مؤقتاً خلال ساعات الهدوء.',
        )}
      >
        <SettingsToggleRow
          title={tx('Enable quiet hours', 'تفعيل ساعات الهدوء')}
          description={tx(
            'Account & Security alerts are never silenced.',
            'تنبيهات الحساب والأمان لا يتم كتمها أبداً.',
          )}
          checked={preferences.quietHoursEnabled}
          disabled={saving}
          onChange={(next) => void patchPrefs({ quietHoursEnabled: next })}
        />
        {preferences.quietHoursEnabled && (
          <div className="px-4 py-3.5 grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[12px] text-[#8F8F8F]">{tx('Start time', 'وقت البدء')}</span>
              <input
                type="time"
                dir="ltr"
                value={preferences.quietHoursStart}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(val)) {
                    void patchPrefs({ quietHoursStart: val });
                  }
                }}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0B0B] border border-[#2C2C2C] text-white text-[14px] focus:outline-none focus:border-[#FFD600]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[12px] text-[#8F8F8F]">{tx('End time', 'وقت الانتهاء')}</span>
              <input
                type="time"
                dir="ltr"
                value={preferences.quietHoursEnd}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(val)) {
                    void patchPrefs({ quietHoursEnd: val });
                  }
                }}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0B0B] border border-[#2C2C2C] text-white text-[14px] focus:outline-none focus:border-[#FFD600]"
              />
            </label>
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title={tx('Notification categories', 'فئات الإشعارات')}
        description={tx(
          'Toggle each category individually. Security alerts stay protected.',
          'تحكم في كل فئة على حدة. تنبيهات الأمان تبقى مفعّلة دائماً.',
        )}
      >
        <SettingsToggleRow
          title={tx('Academic', 'الأكاديمي')}
          description={
            userType === 'teacher'
              ? tx(
                  'Submissions, grading progress, deadlines, and SmartMark alerts.',
                  'التسليمات، تقدم التصحيح، المواعيد النهائية وتنبيهات SmartMark.',
                )
              : userType === 'parent'
                ? tx(
                    'Grades, low-mark alerts, examinations, and official results.',
                    'الدرجات، تنبيهات الدرجات المنخفضة، الامتحانات والنتائج الرسمية.',
                  )
                : tx(
                    'Homework, deadlines, exams, grades, and teacher feedback.',
                    'الواجبات، المواعيد النهائية، الامتحانات، الدرجات وملاحظات المعلم.',
                  )
          }
          checked={preferences.academic}
          disabled={saving}
          onChange={(next) => void patchPrefs({ academic: next })}
        />
        <SettingsToggleRow
          title={tx('Classrooms', 'الفصول')}
          description={
            userType === 'teacher'
              ? tx(
                  'Student join requests, announcements, and classroom summit updates.',
                  'طلبات انضمام الطلاب، الإعلانات وتحديثات قمة الفصل.',
                )
              : userType === 'parent'
                ? tx(
                    'Teacher announcements and academic updates for connected children.',
                    'إعلانات المعلم والتحديثات الأكاديمية للأبناء المرتبطين.',
                  )
                : tx(
                    'Teacher announcements, invitations, and classroom updates.',
                    'إعلانات المعلم، الدعوات وتحديثات الفصول.',
                  )
          }
          checked={preferences.classrooms}
          disabled={saving}
          onChange={(next) => void patchPrefs({ classrooms: next })}
        />
        {isStudent && (
          <>
            <SettingsToggleRow
              title={tx('Friends', 'الأصدقاء')}
              description={tx('Friend requests and accepted friendships.', 'طلبات الصداقة والصداقات المقبولة.')}
              checked={preferences.friends}
              disabled={saving}
              onChange={(next) => void patchPrefs({ friends: next })}
            />
            <SettingsToggleRow
              title={tx('Challenges', 'التحديات')}
              description={tx('Challenge invitations, responses, and results.', 'دعوات التحديات، الردود والنتائج.')}
              checked={preferences.challenges}
              disabled={saving}
              onChange={(next) => void patchPrefs({ challenges: next })}
            />
            <SettingsToggleRow
              title={tx('Daily Planner', 'المخطط اليومي')}
              description={tx(
                'Planned reminders and unfinished required tasks.',
                'التذكيرات المجدولة والمهام الأساسية غير المكتملة.',
              )}
              checked={preferences.planner}
              disabled={saving}
              onChange={(next) => void patchPrefs({ planner: next })}
            />
            <SettingsToggleRow
              title="PATH LOCK"
              description={tx(
                'Activation, deactivation, Freedom Mode, and permission alerts.',
                'التفعيل، الإيقاف، وضع الحرية وتنبيهات الأذونات.',
              )}
              checked={preferences.pathLock}
              disabled={saving}
              onChange={(next) => void patchPrefs({ pathLock: next })}
            />
          </>
        )}
        <div className="px-4 py-3.5 flex items-center justify-between gap-4 bg-[#14130C]/60">
          <div className="flex items-start gap-2.5 min-w-0">
            <Shield className="w-4 h-4 text-[#FFD600] mt-0.5 shrink-0" strokeWidth={2.2} />
            <div className="min-w-0">
              <p className="text-[14.5px] font-medium text-white">
                {tx('Account & Security', 'الحساب والأمان')}
              </p>
              <p className="text-[12.5px] text-[#8F8F8F]">
                {tx(
                  'Sign-in alerts, password changes, and recovery email updates stay enabled.',
                  'تنبيهات تسجيل الدخول وتغييرات كلمة المرور وبريد الاسترداد تبقى مفعّلة دائماً.',
                )}
              </p>
            </div>
          </div>
          <span className="shrink-0 text-[11.5px] font-semibold text-[#FFD600]">
            {tx('Always on', 'مفعّل دائماً')}
          </span>
        </div>
      </SettingsCard>
    </div>
  );
}

export function PathLockSettingsPanel({
  userId,
  settings,
  onSettingsUpdated,
  onOpenPathLock,
}: {
  userId: string;
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
  onOpenPathLock?: () => void;
}) {
  const { tx } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const platform = detectPathLockPlatform();
  const lockState = loadPathLockState(userId);
  const enabledAppCount = Object.values(lockState.selectedApps).filter((a) => a.enabled).length;

  const statusLabel =
    lockState.lockStatus === 'active'
      ? tx('Active', 'نشط')
      : lockState.lockStatus === 'permission_required'
        ? tx('Permission required', 'يتطلب إذن')
        : lockState.lockStatus === 'unsupported'
          ? tx('Unsupported on this device', 'غير مدعوم على هذا الجهاز')
          : tx('Ready', 'جاهز');

  const permissionLabel =
    lockState.permissionStatus === 'granted'
      ? tx('Granted', 'ممنوح')
      : lockState.permissionStatus === 'denied'
        ? tx('Denied', 'مرفوض')
        : lockState.permissionStatus === 'needs_settings'
          ? tx('Needs device settings', 'يحتاج إعدادات الجهاز')
          : platform === 'web'
            ? tx('Requires mobile app', 'يتطلب تطبيق الهاتف')
            : tx('Not requested', 'لم يُطلب بعد');

  const handleToggleAutoActivate = async (next: boolean) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences({ pathLockAutoActivate: next });
    setSaving(false);
    if (!res.ok) {
      setNotice(res.error);
      return;
    }
    onSettingsUpdated(res.settings);
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone="error" message={notice} />}

      <SettingsCard
        title={tx('Current PATH LOCK status', 'حالة PATH LOCK الحالية')}
        description={tx(
          'Use the PATH LOCK screen to manage app restrictions or activate/deactivate focus lock.',
          'استخدم شاشة PATH LOCK لإدارة قيود التطبيقات أو تفعيل القفل وإيقافه.',
        )}
      >
        <dl className="divide-y divide-[#1C1C1C] text-[14px]">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Session status', 'حالة الجلسة')}</dt>
            <dd className="text-[#FFD600] font-semibold">{statusLabel}</dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Selected app rules', 'قواعد التطبيقات المحددة')}</dt>
            <dd className="text-white tabular-nums">
              {tx(`${enabledAppCount} enabled`, `${enabledAppCount} مفعّلة`)}
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('OS permissions', 'أذونات النظام')}</dt>
            <dd className="text-[#D4D4D4]">{permissionLabel}</dd>
          </div>
        </dl>
      </SettingsCard>

      <SettingsCard title={tx('Automation & safeguards', 'الأتمتة والضوابط')}>
        <SettingsToggleRow
          title={tx('Automatic activation after midnight', 'التفعيل التلقائي بعد منتصف الليل')}
          description={tx(
            'Only re-enables PATH LOCK for a new day when explicitly turned on and supported by your mobile OS. Off by default.',
            'يعيد تفعيل PATH LOCK لليوم الجديد فقط عند تشغيله صراحةً ودعم النظام لذلك. متوقف افتراضياً.',
          )}
          checked={settings.pathLockAutoActivate}
          disabled={saving}
          onChange={(next) => void handleToggleAutoActivate(next)}
        />
        {platform === 'web' && (
          <div className="px-4 py-3 flex items-start gap-2.5 text-[12.5px] leading-[1.5] text-[#9A9A9A]">
            <Smartphone className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" strokeWidth={2} />
            <p>
              {tx(
                'Device-level app blocking requires the native Android or iPhone PATH app. Your preferences remain saved for when you sign in on mobile.',
                'يتطلب حظر التطبيقات على مستوى الجهاز تطبيق PATH الأصلي على Android أو iPhone. تبقى تفضيلاتك محفوظة.',
              )}
            </p>
          </div>
        )}
      </SettingsCard>

      {onOpenPathLock && (
        <button
          type="button"
          onClick={onOpenPathLock}
          className="w-full min-h-[50px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer transition-[transform,background-color]"
        >
          <Lock className="w-4 h-4" strokeWidth={2.3} />
          {tx('Manage PATH LOCK & app restrictions', 'إدارة PATH LOCK وقيود التطبيقات')}
        </button>
      )}
    </div>
  );
}

export function PlannerPreferencesPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx, language } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const patch = async (next: Partial<Omit<UserSettingsData, 'updatedAt'>>) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences(next);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setNotice({
      tone: 'success',
      message: tx('Planner preferences saved.', 'تم حفظ تفضيلات المخطط اليومي.'),
    });
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Schedule week start', 'بداية الأسبوع')}
        description={tx(
          'Existing tasks and completed history are never modified.',
          'لا يتم تعديل المهام الحالية أو السجل المكتمل أبداً.',
        )}
      >
        <div className="p-4 grid grid-cols-2 gap-2.5">
          {(
            [
              ['monday', tx('Monday', 'الإثنين')],
              ['sunday', tx('Sunday', 'الأحد')],
            ] as Array<[PlannerWeekStart, string]>
          ).map(([value, label]) => {
            const active = settings.plannerWeekStart === value;
            return (
              <button
                key={value}
                type="button"
                disabled={saving}
                onClick={() => void patch({ plannerWeekStart: value })}
                className={`min-h-[44px] rounded-xl text-[14px] font-semibold border cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#FFD600] text-black border-[#FFD600]'
                    : 'bg-[#171717] text-[#CFCFCF] border-[#2A2A2A] hover:border-[#3D3D3D]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx('Reminders & notifications', 'التذكيرات والإشعارات')}
        description={tx(
          'Control when PATH reminds you about unfinished required tasks.',
          'تحكم في موعد تذكيرك بالمهام الأساسية غير المكتملة.',
        )}
      >
        <SettingsToggleRow
          title={tx('Study reminders', 'تذكيرات المذاكرة')}
          description={tx('Enable reminder checks for your Daily Plan.', 'تفعيل فحص التذكيرات لخطتك اليومية.')}
          checked={settings.plannerRemindersEnabled}
          disabled={saving}
          onChange={(next) => void patch({ plannerRemindersEnabled: next })}
        />
        <SettingsToggleRow
          title={tx('Upcoming task reminders', 'تذكيرات المهام القادمة')}
          description={tx(
            'Notify you before scheduled study tasks become overdue.',
            'تنبيهك قبل انتهاء موعد المهام الدراسية المجدولة.',
          )}
          checked={settings.plannerUpcomingTaskRemindersEnabled !== false}
          disabled={saving || !settings.plannerRemindersEnabled}
          onChange={(next) => void patch({ plannerUpcomingTaskRemindersEnabled: next })}
        />
        <SettingsToggleRow
          title={tx('Daily planning notifications', 'إشعارات التخطيط اليومي')}
          description={tx(
            'Receive a reminder when required tasks remain unfinished.',
            'استقبال تذكير عند بقاء مهام أساسية غير مكتملة.',
          )}
          checked={settings.plannerDailyNotificationEnabled}
          disabled={saving || !settings.plannerRemindersEnabled}
          onChange={(next) => void patch({ plannerDailyNotificationEnabled: next })}
        />
        <div className="px-4 py-3.5 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[14.5px] font-medium text-white">
              {tx('Reminder start hour', 'ساعة بدء التذكير')}
            </p>
            <p className="text-[12.5px] text-[#8F8F8F]">
              {tx('Local time for unfinished task alerts.', 'التوقيت المحلي لتنبيهات المهام غير المكتملة.')}
            </p>
          </div>
          <select
            aria-label={tx('Reminder start hour', 'ساعة بدء التذكير')}
            value={settings.plannerReminderHour}
            disabled={saving || !settings.plannerRemindersEnabled}
            onChange={(e) => void patch({ plannerReminderHour: Number(e.target.value) })}
            className="min-h-[40px] px-3 rounded-xl bg-[#0B0B0B] border border-[#2C2C2C] text-white text-[13.5px] focus:outline-none focus:border-[#FFD600] disabled:opacity-50"
          >
            {Array.from({ length: 24 }, (_, hour) => {
              const am = language === 'ar' ? 'ص' : 'AM';
              const pm = language === 'ar' ? 'م' : 'PM';
              const label =
                hour === 0
                  ? `12:00 ${am}`
                  : hour < 12
                    ? `${hour}:00 ${am}`
                    : hour === 12
                      ? `12:00 ${pm}`
                      : `${hour - 12}:00 ${pm}`;
              return (
                <option key={hour} value={hour}>
                  {label}
                </option>
              );
            })}
          </select>
        </div>
      </SettingsCard>

      <SettingsCard title={tx('Display preferences', 'تفضيلات العرض')}>
        <SettingsToggleRow
          title={tx('Show completed tasks', 'إظهار المهام المكتملة')}
          description={tx(
            'Keep finished tasks visible in your daily checklist.',
            'إبقاء المهام المنجزة ظاهرة في قائمة يومك.',
          )}
          checked={settings.plannerShowCompleted}
          disabled={saving}
          onChange={(next) => void patch({ plannerShowCompleted: next })}
        />
        <SettingsToggleRow
          title={tx('Compact task spacing', 'عرض مضغوط للمهام')}
          description={tx(
            'Reduce vertical padding between schedule rows.',
            'تقليل المسافات الرأسية بين صفوف الجدول.',
          )}
          checked={settings.plannerCompactView}
          disabled={saving}
          onChange={(next) => void patch({ plannerCompactView: next })}
        />
      </SettingsCard>
    </div>
  );
}

export function AppearanceSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const patch = async (next: Partial<Omit<UserSettingsData, 'updatedAt'>>) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences(next);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setNotice({
      tone: 'success',
      message: tx('Appearance updated.', 'تم تحديث المظهر.'),
    });
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Theme', 'السمة')}
        description={tx(
          'Applies consistently across PATH, including VOLT. Dark Mode is the default for new accounts.',
          'تُطبّق السمة في جميع أجزاء PATH بما في ذلك VOLT. الوضع الداكن هو الافتراضي للحسابات الجديدة.',
        )}
      >
        {(
          [
            {
              value: 'dark' as ThemeMode,
              label: tx('Dark Mode', 'الوضع الداكن'),
              badge: tx('Default', 'افتراضي'),
              desc: tx('Signature black-and-yellow PATH design.', 'تصميم PATH المميز بالأسود والأصفر.'),
              icon: Moon,
            },
            {
              value: 'light' as ThemeMode,
              label: tx('Light Mode', 'الوضع الفاتح'),
              desc: tx('Soft grey surfaces, white cards, dark text, and yellow accents.', 'خلفيات رمادية ناعمة، بطاقات بيضاء، نص داكن ولمسات صفراء.'),
              icon: Sun,
            },
            {
              value: 'system' as ThemeMode,
              label: tx('System Default', 'افتراضي النظام'),
              desc: tx('Automatically matches your device appearance.', 'يتطابق تلقائياً مع مظهر جهازك.'),
              icon: Monitor,
            },
          ] as const
        ).map((item) => {
          const active = (settings.themeMode ?? 'dark') === item.value;
          const Icon = item.icon;
          return (
            <button
              key={item.value}
              type="button"
              disabled={saving}
              onClick={() => void patch({ themeMode: item.value })}
              aria-pressed={active}
              className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-start hover:bg-[#161616] cursor-pointer transition-colors disabled:opacity-60"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center border ${
                    active
                      ? 'bg-[#FFD600] border-[#FFD600] text-black'
                      : 'bg-[#171717] border-[#262626] text-[#FFD600]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={2.1} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-[15px] font-semibold text-white">{item.label}</p>
                    {'badge' in item && item.badge && (
                      <span className="text-[11px] font-semibold text-[#FFD600]">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12.5px] leading-[1.4] text-[#8F8F8F]">
                    {item.desc}
                  </p>
                </div>
              </div>
              <span
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                  active ? 'border-[#FFD600] bg-[#FFD600]' : 'border-[#454545]'
                }`}
              >
                {active && <span className="w-2 h-2 rounded-full bg-black" />}
              </span>
            </button>
          );
        })}
      </SettingsCard>

      {(settings.themeMode ?? 'dark') !== 'light' && (
        <SettingsCard
          title={tx('Surface contrast', 'تباين الخلفية')}
          description={tx(
            'Refines dark surfaces while preserving PATH’s black and yellow identity.',
            'يضبط عمق الخلفيات الداكنة مع الحفاظ على هوية PATH.',
          )}
        >
          <div className="p-4 grid grid-cols-2 gap-2.5">
            {(
              [
                ['default', tx('PATH Obsidian', 'داكن PATH')],
                ['high_contrast', tx('Pure Black', 'أسود خالص')],
              ] as Array<[AppearanceContrast, string]>
            ).map(([value, label]) => {
              const active = settings.appearanceContrast === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={saving}
                  onClick={() => void patch({ appearanceContrast: value })}
                  className={`min-h-[46px] px-3 rounded-xl text-[13.5px] font-semibold border cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#FFD600] text-black border-[#FFD600]'
                      : 'bg-[#171717] text-[#CFCFCF] border-[#2A2A2A] hover:border-[#3D3D3D]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </SettingsCard>
      )}

      <SettingsCard
        title={tx('Interface density', 'كثافة الواجهة')}
        description={tx(
          'Adjust spacing comfort across Settings and lists.',
          'اضبط راحة المسافات داخل الإعدادات والقوائم.',
        )}
      >
        <div className="p-4 grid grid-cols-2 gap-2.5">
          {(
            [
              ['comfortable', tx('Comfortable', 'مريح')],
              ['compact', tx('Compact', 'مضغوط')],
            ] as Array<[AppearanceDensity, string]>
          ).map(([value, label]) => {
            const active = settings.appearanceDensity === value;
            return (
              <button
                key={value}
                type="button"
                disabled={saving}
                onClick={() => void patch({ appearanceDensity: value })}
                className={`min-h-[44px] px-3 rounded-xl text-[13.5px] font-semibold border cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#FFD600] text-black border-[#FFD600]'
                    : 'bg-[#171717] text-[#CFCFCF] border-[#2A2A2A] hover:border-[#3D3D3D]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx('Motion preference', 'تفضيل الحركة')}
        description={tx(
          'Reduce animations for calmer focus or battery savings.',
          'قلّل الحركات للتركيز الهادئ أو لتوفير البطارية.',
        )}
      >
        <div className="p-4 grid grid-cols-3 gap-2">
          {(
            [
              ['system', tx('System', 'النظام')],
              ['normal', tx('Full', 'كامل')],
              ['reduce', tx('Reduced', 'مخفض')],
            ] as Array<[AppearanceMotion, string]>
          ).map(([value, label]) => {
            const active = settings.appearanceMotion === value;
            return (
              <button
                key={value}
                type="button"
                disabled={saving}
                onClick={() => void patch({ appearanceMotion: value })}
                className={`min-h-[42px] px-2 rounded-xl text-[13px] font-semibold border cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#FFD600] text-black border-[#FFD600]'
                    : 'bg-[#171717] text-[#CFCFCF] border-[#2A2A2A] hover:border-[#3D3D3D]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </SettingsCard>
    </div>
  );
}

export function LanguageSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const chooseLanguage = async (language: AppLanguage) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences({ language });
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setNotice({
      tone: 'success',
      message:
        language === 'ar'
          ? 'تم تحديث لغة الواجهة إلى العربية مع اتجاه من اليمين إلى اليسار.'
          : language === 'fr'
            ? "La langue de l'interface a été mise à jour en français (LTR)."
            : 'Interface language updated to English (LTR).',
    });
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('App language', 'لغة التطبيق')}
        description={tx(
          'Updates the entire interface and layout direction (LTR/RTL) instantly. User-generated content is never auto-translated.',
          'يُحدّث الواجهة بالكامل واتجاه التخطيط (من اليمين إلى اليسار) فوراً دون ترجمة تلقائية لمحتوى المستخدمين.',
          "Met à jour instantanément toute l'interface et le sens d'affichage (LTR/RTL). Le contenu créé par les utilisateurs n'est jamais traduit automatiquement.",
        )}
      >
        {(
          [
            {
              code: 'en' as AppLanguage,
              flag: '🇬🇧',
              name: 'English',
              sub: 'Left-to-right (LTR)',
            },
            {
              code: 'ar' as AppLanguage,
              flag: '🇪🇬',
              name: 'العربية',
              sub: 'من اليمين إلى اليسار (RTL)',
            },
            {
              code: 'fr' as AppLanguage,
              flag: '🇫🇷',
              name: 'Français',
              sub: 'De gauche à droite (LTR)',
            },
          ] as const
        ).map((item) => {
          const active = settings.language === item.code;
          return (
            <button
              key={item.code}
              type="button"
              disabled={saving}
              onClick={() => void chooseLanguage(item.code)}
              className="w-full px-4 py-4 flex items-center justify-between gap-3 text-start hover:bg-[#161616] cursor-pointer transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-[22px] leading-none shrink-0" aria-hidden="true">
                  {item.flag}
                </span>
                <div>
                  <p className="text-[15.5px] font-semibold text-white">{item.name}</p>
                  <p className="text-[12.5px] text-[#8F8F8F]">{item.sub}</p>
                </div>
              </div>
              <span
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                  active ? 'border-[#FFD600] bg-[#FFD600]' : 'border-[#454545]'
                }`}
              >
                {active && <span className="w-2 h-2 rounded-full bg-black" />}
              </span>
            </button>
          );
        })}
      </SettingsCard>
    </div>
  );
}

const FAQS: Array<{ q: string; qAr: string; qFr: string; a: string; aAr: string; aFr: string }> = [
  {
    q: 'How does Freedom Mode unlock?',
    qAr: 'كيف يُفتح وضع الحرية؟',
    qFr: 'Comment se débloque le mode Liberté ?',
    a: 'Complete 100% of your required tasks for today in My Daily Plan. Optional tasks do not block Freedom Mode. It stays active until local midnight.',
    aAr: 'أكمل 100% من مهامك الأساسية لليوم داخل خطتي اليومية. المهام الاختيارية لا تمنع فتح وضع الحرية، ويبقى نشطاً حتى منتصف الليل.',
    aFr: 'Terminez 100 % de vos tâches obligatoires du jour dans Mon planning du jour. Les tâches facultatives ne bloquent pas le mode Liberté, qui reste actif jusqu’à minuit.',
  },
  {
    q: 'Why can’t a web browser block apps directly?',
    qAr: 'لماذا لا يستطيع المتصفح حظر التطبيقات مباشرةً؟',
    qFr: 'Pourquoi un navigateur ne peut-il pas bloquer des applications directement ?',
    a: 'Web browsers cannot enforce operating-system app restrictions. Full PATH LOCK blocking works in the native Android and iPhone PATH apps.',
    aAr: 'لا تستطيع متصفحات الويب فرض قيود على تطبيقات النظام. يعمل الحظر الكامل في PATH LOCK داخل تطبيقات Android وiPhone الأصلية.',
    aFr: 'Les navigateurs web ne peuvent pas imposer de restrictions système. Le blocage complet PATH LOCK fonctionne dans les applications natives Android et iPhone.',
  },
  {
    q: 'Are my classroom assignments duplicated if I sync again?',
    qAr: 'هل تتكرر واجبات الفصل عند إعادة المزامنة؟',
    qFr: 'Mes devoirs de classe sont-ils dupliqués lors d’une nouvelle synchronisation ?',
    a: 'No. PATH deduplicates synced homework, exams, and teacher announcements by classroom source ID and updates existing items when deadlines or statuses change.',
    aAr: 'لا. يمنع PATH تكرار الواجبات والامتحانات والإعلانات تلقائياً ويحدّث العناصر الحالية عند تغيّر المواعيد أو الحالة.',
    aFr: 'Non. PATH évite les doublons de devoirs, examens et annonces, et met à jour les éléments existants lorsque les échéances ou statuts changent.',
  },
  {
    q: 'How are Top Students ranked?',
    qAr: 'كيف يتم ترتيب أوائل الطلاب؟',
    qFr: 'Comment les meilleurs élèves sont-ils classés ?',
    a: 'Top Students ranks students only by points genuinely awarded through marked classroom homework and released exam results.',
    aAr: 'يتم ترتيب أوائل الطلاب فقط بناءً على النقاط المكتسبة فعلياً من الواجبات المصحّحة ونتائج الامتحانات المعلنة.',
    aFr: 'Le classement des meilleurs élèves repose uniquement sur les points réellement obtenus grâce aux devoirs corrigés et aux résultats d’examens publiés.',
  },
];

export function HelpSupportPanel({ appVersion }: { appVersion: string }) {
  const { tx } = useLanguage();
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <div className="space-y-4">
      <SettingsCard
        title={tx('Help centre & FAQs', 'مركز المساعدة والأسئلة الشائعة')}
        description={tx('Answers to common questions about PATH.', 'إجابات على الأسئلة الشائعة حول PATH.')}
      >
        {FAQS.map((item, idx) => {
          const isOpen = openIndex === idx;
          return (
            <div key={item.q}>
              <button
                type="button"
                onClick={() => setOpenIndex(isOpen ? null : idx)}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-start hover:bg-[#161616] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2.5 text-[14px] font-medium text-white">
                  <HelpCircle className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2} />
                  {tx(item.q, item.qAr, item.qFr)}
                </span>
                {isOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#8F8F8F] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#8F8F8F] shrink-0" />
                )}
              </button>
              {isOpen && (
                <p className="px-4 pb-4 ps-[42px] text-[13px] leading-[1.55] text-[#A3A3A3]">
                  {tx(item.a, item.aAr, item.aFr)}
                </p>
              )}
            </div>
          );
        })}
      </SettingsCard>

      <SettingsCard
        title={tx('Contact support & report a problem', 'التواصل مع الدعم والإبلاغ عن مشكلة')}
        description={tx('Support desk availability.', 'توفر فريق الدعم.')}
      >
        <div className="p-4 space-y-2.5 text-[13px] leading-[1.55] text-[#A3A3A3]">
          <p>
            {tx(
              'A live support email or ticketing portal has not been connected to this PATH deployment yet. No messages are sent externally from this screen.',
              'لم يتم ربط بريد دعم مباشر أو نظام تذاكر بهذه النسخة بعد. لا يتم إرسال أي رسائل خارجياً من هذه الشاشة.',
            )}
          </p>
          <p>
            {tx(
              'If you encounter a classroom, homework, or exam issue, please share the details with your teacher or school administrator.',
              'إذا واجهت مشكلة في فصل أو واجب أو امتحان، يرجى مشاركة التفاصيل مع معلمك أو إدارة المدرسة.',
            )}
          </p>
        </div>
      </SettingsCard>

      <SettingsCard title={tx('App information', 'معلومات التطبيق')}>
        <dl className="divide-y divide-[#1C1C1C] text-[14px]">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Application', 'التطبيق')}</dt>
            <dd className="text-white font-semibold font-brand-latin" dir="ltr">
              PATH
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Current version', 'الإصدار الحالي')}</dt>
            <dd className="text-[#FFD600] font-semibold tabular-nums path-ltr">v{appVersion}</dd>
          </div>
        </dl>
      </SettingsCard>
    </div>
  );
}
