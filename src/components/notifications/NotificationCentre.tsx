import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  BellOff,
  BookOpen,
  CalendarClock,
  CheckCheck,
  Flame,
  GraduationCap,
  Lock,
  Shield,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  clearAllNotifications,
  deleteNotification,
  dispatchUnreadPushNotifications,
  fetchNotifications,
  fetchPushStatus,
  getPushPermissionState,
  markAllNotificationsRead,
  markNotificationRead,
  requestPushPermission,
  subscribeWebPushIfConfigured,
  updateNotificationPreferences,
  formatNotificationTime,
} from '../../lib/notificationsApi';
import { formatRelativeTimeLocalized } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { useVoltActionRefresh } from '../../lib/voltApi';
import type {
  NotificationCategory,
  NotificationItem,
  NotificationPreferences,
  NotificationTarget,
  PushPermissionState,
  PushStatusResponse,
} from '../../lib/notificationsApi';

interface NotificationCentreProps {
  userId: string;
  onClose: () => void;
  onUnreadCountChange: (count: number) => void;
  onOpenTarget: (target: NotificationTarget, category: NotificationCategory) => void;
}

const CATEGORY_META: Record<
  NotificationCategory,
  { label: string; labelAr: string; Icon: typeof Bell; description: string; descriptionAr: string }
> = {
  academic: {
    label: 'Academic',
    labelAr: 'الأكاديمي',
    Icon: BookOpen,
    description: 'Homework, deadlines, exams, grades, and teacher feedback.',
    descriptionAr: 'الواجبات، المواعيد النهائية، الامتحانات، الدرجات وملاحظات المعلم.',
  },
  classrooms: {
    label: 'Classrooms',
    labelAr: 'الفصول',
    Icon: GraduationCap,
    description: 'Announcements, invitations, and classroom updates.',
    descriptionAr: 'الإعلانات، الدعوات وتحديثات الفصول.',
  },
  friends: {
    label: 'Friends',
    labelAr: 'الأصدقاء',
    Icon: Users,
    description: 'Friend requests and accepted friendships.',
    descriptionAr: 'طلبات الصداقة والصداقات المقبولة.',
  },
  challenges: {
    label: 'Challenges',
    labelAr: 'التحديات',
    Icon: Flame,
    description: 'Invitations, responses, completions, and results.',
    descriptionAr: 'الدعوات، الردود، الإنجازات والنتائج.',
  },
  planner: {
    label: 'Daily Planner',
    labelAr: 'المخطط اليومي',
    Icon: CalendarClock,
    description: 'Planned reminders and unfinished required tasks.',
    descriptionAr: 'التذكيرات المجدولة والمهام الأساسية غير المكتملة.',
  },
  path_lock: {
    label: 'PATH LOCK',
    labelAr: 'PATH LOCK',
    Icon: Lock,
    description: 'Activation, deactivation, Freedom Mode, and permission alerts.',
    descriptionAr: 'التفعيل، الإيقاف، وضع الحرية وتنبيهات الأذونات.',
  },
  security: {
    label: 'Account & Security',
    labelAr: 'الحساب والأمان',
    Icon: Shield,
    description: 'Sign-in alerts, password updates, and account protection.',
    descriptionAr: 'تنبيهات تسجيل الدخول وتغييرات كلمة المرور وحماية الحساب.',
  },
};

const TOGGLE_CATEGORIES: Array<{
  key: 'academic' | 'classrooms' | 'friends' | 'challenges' | 'planner' | 'pathLock';
  metaKey: NotificationCategory;
}> = [
  { key: 'academic', metaKey: 'academic' },
  { key: 'classrooms', metaKey: 'classrooms' },
  { key: 'friends', metaKey: 'friends' },
  { key: 'challenges', metaKey: 'challenges' },
  { key: 'planner', metaKey: 'planner' },
  { key: 'pathLock', metaKey: 'path_lock' },
];

function isToday(iso: string): boolean {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export function NotificationCentre({
  userId,
  onClose,
  onUnreadCountChange,
  onOpenTarget,
}: NotificationCentreProps) {
  const { language, tx } = useLanguage();
  const [view, setView] = useState<'list' | 'preferences'>('list');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [filterCategory, setFilterCategory] = useState<NotificationCategory | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [savingPref, setSavingPref] = useState(false);
  const [pushPermission, setPushPermission] = useState<PushPermissionState>(() =>
    getPushPermissionState(),
  );
  const [pushMessage, setPushMessage] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatusResponse | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    const [res, psRes] = await Promise.all([fetchNotifications(), fetchPushStatus()]);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotifications(res.notifications);
    setUnreadCount(res.unreadCount);
    setPreferences(res.preferences);
    if (psRes.ok) {
      setPushStatus(psRes.status);
    }
    onUnreadCountChange(res.unreadCount);
    void dispatchUnreadPushNotifications(userId, res.notifications, res.preferences);
  }, [onUnreadCountChange, userId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useVoltActionRefresh(['notifications'], () => {
    void loadData();
  });

  const filtered = useMemo(() => {
    if (filterCategory === 'all') return notifications;
    return notifications.filter((n) => n.category === filterCategory);
  }, [filterCategory, notifications]);

  const todayItems = useMemo(() => filtered.filter((n) => isToday(n.createdAt)), [filtered]);
  const earlierItems = useMemo(() => filtered.filter((n) => !isToday(n.createdAt)), [filtered]);

  const handleOpenItem = async (item: NotificationItem) => {
    if (!item.isRead) {
      const res = await markNotificationRead(item.id);
      if (res.ok) {
        setNotifications((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)),
        );
        setUnreadCount(res.unreadCount);
        onUnreadCountChange(res.unreadCount);
      }
    }
    onOpenTarget(item.target, item.category);
  };

  const handleMarkAllRead = async () => {
    const res = await markAllNotificationsRead();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    onUnreadCountChange(0);
  };

  const handleDeleteOne = async (id: string) => {
    const res = await deleteNotification(id);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    setUnreadCount(res.unreadCount);
    onUnreadCountChange(res.unreadCount);
  };

  const handleClearAll = async () => {
    const res = await clearAllNotifications();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotifications([]);
    setUnreadCount(0);
    setConfirmClearAll(false);
    onUnreadCountChange(0);
  };

  const handleToggleCategory = async (
    key: 'academic' | 'classrooms' | 'friends' | 'challenges' | 'planner' | 'pathLock',
  ) => {
    if (!preferences || savingPref) return;
    setSavingPref(true);
    setError(null);
    const res = await updateNotificationPreferences({ [key]: !preferences[key] });
    setSavingPref(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPreferences(res.preferences);
  };

  const handleTogglePush = async () => {
    if (!preferences || savingPref) return;
    setPushMessage(null);

    if (preferences.pushEnabled) {
      setSavingPref(true);
      const res = await updateNotificationPreferences({ pushEnabled: false });
      setSavingPref(false);
      if (res.ok) setPreferences(res.preferences);
      return;
    }

    const currentPerm = getPushPermissionState();
    setPushPermission(currentPerm);

    if (currentPerm === 'unsupported') {
      setPushMessage(
        'Phone/browser push notifications are not supported in this view. In-app notifications remain active.',
      );
      return;
    }

    if (currentPerm === 'denied') {
      setPushMessage(
        'Notifications are blocked in your device or browser settings. Enable them there to receive push alerts.',
      );
      return;
    }

    let nextPerm: PushPermissionState = currentPerm;
    if (currentPerm === 'default') {
      nextPerm = await requestPushPermission(userId);
      setPushPermission(nextPerm);
    }

    if (nextPerm !== 'granted') {
      setPushMessage(
        'Permission was not granted. You will still see all updates inside the Notification Centre, and PATH will not prompt you again.',
      );
      return;
    }

    setSavingPref(true);
    const res = await updateNotificationPreferences({ pushEnabled: true });
    setSavingPref(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPreferences(res.preferences);

    const vapidKey = pushStatus?.providers.webpush.publicKey ?? null;
    if (vapidKey) {
      const subRes = await subscribeWebPushIfConfigured(vapidKey);
      if (subRes.subscribed) {
        const refreshed = await fetchPushStatus();
        if (refreshed.ok) setPushStatus(refreshed.status);
        setPushMessage('This browser is subscribed for Web Push notifications.');
      } else {
        setPushMessage(
          'Push preference saved, but this browser could not complete a background Web Push subscription.',
        );
      }
    } else {
      setPushMessage(
        'Permission saved for in-session alerts. Background push delivery requires server VAPID, FCM, or APNs configuration.',
      );
    }
  };

  const renderItem = (item: NotificationItem) => {
    const meta = CATEGORY_META[item.category] ?? CATEGORY_META.academic;
    const Icon = meta.Icon;
    const timeLabel =
      language === 'ar'
        ? formatRelativeTimeLocalized(item.createdAt, 'ar')
        : formatNotificationTime(item.createdAt);
    return (
      <div
        key={item.id}
        className={`rounded-2xl border p-3.5 transition-colors flex items-start gap-3 ${
          item.isRead
            ? 'bg-[#101010] border-[#1E1E1E]'
            : 'bg-[#16140A] border-[#FFD600]/45'
        }`}
      >
        <button
          type="button"
          onClick={() => void handleOpenItem(item)}
          className="flex-1 min-w-0 flex items-start gap-3 text-start cursor-pointer"
        >
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
              item.isRead
                ? 'bg-[#181818] border-[#262626] text-[#8C8C8C]'
                : 'bg-[#1E1805] border-[#FFD600]/40 text-[#FFD600]'
            }`}
          >
            <Icon className="w-4 h-4" strokeWidth={2} />
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              {!item.isRead && (
                <span
                  aria-label={tx('Unread', 'غير مقروء')}
                  className="w-2 h-2 rounded-full bg-[#FFD600] shrink-0"
                />
              )}
              <p
                dir="auto"
                className={`text-[14px] leading-snug truncate ${
                  item.isRead ? 'font-medium text-[#BDBDBD]' : 'font-semibold text-white'
                }`}
              >
                {item.title}
              </p>
            </div>
            <p dir="auto" className="text-[12.5px] leading-[1.45] text-[#9A9A9A] line-clamp-2">
              {item.message}
            </p>
            <p className="text-[11px] text-[#737373] pt-0.5">
              {tx(meta.label, meta.labelAr)} · {timeLabel}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => void handleDeleteOne(item.id)}
          aria-label={tx(`Clear ${item.title}`, `مسح ${item.title}`)}
          className="min-w-[36px] min-h-[36px] -me-1 -mt-1 rounded-xl flex items-center justify-center text-[#737373] hover:text-white hover:bg-[#1E1E1E] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" strokeWidth={2} />
        </button>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#080808] flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Notifications', 'الإشعارات')}
    >
      {/* Top bar */}
      <header className="w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-[max(1rem,env(safe-area-inset-top))] pb-3 border-b border-[#1D1D1D] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {view === 'preferences' ? (
            <button
              type="button"
              onClick={() => setView('list')}
              aria-label={tx('Back to notifications', 'العودة للإشعارات')}
              className="min-w-[40px] min-h-[40px] -ms-2 rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5 rtl:rotate-180" />
            </button>
          ) : null}
          <h1 className="font-display font-bold text-[22px] text-white truncate">
            {view === 'list'
              ? tx('Notifications', 'الإشعارات')
              : tx('Notification Settings', 'إعدادات الإشعارات')}
          </h1>
          {view === 'list' && unreadCount > 0 && (
            <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-[#FFD600] text-black text-[11px] font-bold flex items-center justify-center tabular-nums shrink-0">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {view === 'list' && (
            <button
              type="button"
              onClick={() => setView('preferences')}
              aria-label={tx('Notification preferences', 'تفضيلات الإشعارات')}
              className="min-w-[42px] min-h-[42px] rounded-xl flex items-center justify-center text-[#CFCFCF] hover:text-[#FFD600] hover:bg-[#141414] cursor-pointer"
            >
              <SlidersHorizontal className="w-[19px] h-[19px]" strokeWidth={1.9} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close notifications', 'إغلاق الإشعارات')}
            className="min-w-[42px] min-h-[42px] -me-2 rounded-xl flex items-center justify-center text-[#CFCFCF] hover:text-white hover:bg-[#141414] cursor-pointer"
          >
            <X className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-5">
          {error && (
            <p role="alert" className="text-[13px] text-[#FF7A7A]">
              {error}
            </p>
          )}

          {view === 'preferences' ? (
            <div className="space-y-5">
              {/* Phone / browser push notifications */}
              <div className="rounded-3xl bg-[#111111] border border-[#242424] p-5 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0 text-start">
                    <div className="flex items-center gap-2">
                      {preferences?.pushEnabled && pushPermission === 'granted' ? (
                        <Bell className="w-4 h-4 text-[#FFD600] shrink-0" />
                      ) : (
                        <BellOff className="w-4 h-4 text-[#8C8C8C] shrink-0" />
                      )}
                      <h2 className="font-display font-bold text-[16px] text-white">
                        {tx('Phone Push Notifications', 'إشعارات الجهاز الفورية')}
                      </h2>
                    </div>
                    <p className="text-[13px] leading-[1.5] text-[#9A9A9A]">
                      {tx(
                        'Receive concise alerts when PATH is in the background. In-app notifications always stay available in this centre.',
                        'استقبل تنبيهات سريعة عندما يكون PATH في الخلفية. تبقى الإشعارات الداخلية متاحة دائماً في هذا المركز.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(preferences?.pushEnabled && pushPermission === 'granted')}
                    disabled={savingPref || !preferences}
                    onClick={() => void handleTogglePush()}
                    className={`relative w-12 h-7 rounded-full shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                      preferences?.pushEnabled && pushPermission === 'granted'
                        ? 'bg-[#FFD600]'
                        : 'bg-[#2A2A2A]'
                    }`}
                  >
                    <span
                      className={`absolute top-1 ltr:left-1 rtl:right-1 w-5 h-5 rounded-full transition-transform ${
                        preferences?.pushEnabled && pushPermission === 'granted'
                          ? 'ltr:translate-x-5 rtl:-translate-x-5 bg-black'
                          : 'translate-x-0 bg-[#9A9A9A]'
                      }`}
                    />
                  </button>
                </div>

                {pushMessage && (
                  <p className="text-[12.5px] leading-[1.45] text-[#E6CE6A]">{pushMessage}</p>
                )}
                {!pushMessage && pushPermission === 'denied' && (
                  <p className="text-[12.5px] text-[#9A9A9A]">
                    {tx(
                      'Device notification permission is currently denied. Update it in browser or device settings to turn push alerts on.',
                      'تم رفض إذن الإشعارات حالياً. يمكنك تفعيله من إعدادات المتصفح أو الجهاز.',
                    )}
                  </p>
                )}
                {pushStatus && !pushStatus.configured && (
                  <div className="rounded-2xl bg-[#161616] border border-[#2A2A2A] p-3 space-y-1 text-start">
                    <p className="text-[12px] font-semibold text-[#E6CE6A]">
                      {tx(
                        'Background push delivery not yet configured',
                        'إشعارات الخلفية غير مهيأة بعد',
                      )}
                    </p>
                    <p className="text-[11.5px] leading-[1.45] text-[#9A9A9A]">
                      {tx(
                        'In-app notifications are active. Background device delivery requires server credentials for Web Push (VAPID), FCM (Android), or APNs (iOS).',
                        'الإشعارات داخل التطبيق نشطة. يتطلب إرسال إشعارات الخلفية إعداد خدمة الإشعارات على الخادم.',
                      )}
                    </p>
                  </div>
                )}
                {pushStatus && pushStatus.configured && (
                  <p className="text-[11.5px] text-[#8C8C8C]">
                    {tx(
                      `Registered devices on your account: ${pushStatus.devices.length}`,
                      `الأجهزة المسجّلة في حسابك: ${pushStatus.devices.length}`,
                    )}
                  </p>
                )}
              </div>

              {/* Independent category toggles */}
              <div className="space-y-2.5">
                <h2 className="font-display font-bold text-[16px] text-white px-1 text-start">
                  {tx('Categories', 'الفئات')}
                </h2>
                <div className="rounded-3xl bg-[#111111] border border-[#242424] divide-y divide-[#1E1E1E]">
                  {TOGGLE_CATEGORIES.map(({ key, metaKey }) => {
                    const meta = CATEGORY_META[metaKey];
                    const Icon = meta.Icon;
                    const enabled = preferences ? preferences[key] : true;
                    return (
                      <div
                        key={key}
                        className="p-4 flex items-center justify-between gap-4"
                      >
                        <div className="flex items-start gap-3 min-w-0 text-start">
                          <div className="w-9 h-9 rounded-xl bg-[#191919] border border-[#282828] flex items-center justify-center text-[#FFD600] shrink-0 mt-0.5">
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[14.5px] font-semibold text-white">
                              {tx(meta.label, meta.labelAr)}
                            </p>
                            <p className="text-[12px] leading-[1.45] text-[#8C8C8C]">
                              {tx(meta.description, meta.descriptionAr)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-label={tx(`${meta.label} notifications`, `إشعارات ${meta.labelAr}`)}
                          aria-checked={enabled}
                          disabled={savingPref || !preferences}
                          onClick={() => void handleToggleCategory(key)}
                          className={`relative w-12 h-7 rounded-full shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                            enabled ? 'bg-[#FFD600]' : 'bg-[#2A2A2A]'
                          }`}
                        >
                          <span
                            className={`absolute top-1 ltr:left-1 rtl:right-1 w-5 h-5 rounded-full transition-transform ${
                              enabled
                                ? 'ltr:translate-x-5 rtl:-translate-x-5 bg-black'
                                : 'translate-x-0 bg-[#9A9A9A]'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}

                  {/* Account & Security protected row */}
                  <div className="p-4 flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0 text-start">
                      <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/40 flex items-center justify-center text-[#FFD600] shrink-0 mt-0.5">
                        <Shield className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14.5px] font-semibold text-white">
                          {tx(CATEGORY_META.security.label, CATEGORY_META.security.labelAr)}
                        </p>
                        <p className="text-[12px] leading-[1.45] text-[#8C8C8C]">
                          {tx(
                            CATEGORY_META.security.description,
                            CATEGORY_META.security.descriptionAr,
                          )}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11.5px] font-semibold text-[#FFD600] whitespace-nowrap shrink-0">
                      {tx('Protected', 'محمي')}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Action bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={unreadCount === 0}
                  onClick={() => void handleMarkAllRead()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#151515] border border-[#262626] text-[13px] font-semibold text-[#FFD600] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:text-[#8C8C8C]"
                >
                  <CheckCheck className="w-4 h-4" />
                  <span>{tx('Mark All as Read', 'تحديد الكل كمقروء')}</span>
                </button>

                {notifications.length > 0 &&
                  (!confirmClearAll ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(true)}
                      className="min-h-[40px] px-3 rounded-xl text-[12.5px] font-medium text-[#9A9A9A] hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{tx('Clear All', 'مسح الكل')}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleClearAll()}
                        className="min-h-[38px] px-3 rounded-xl bg-[#3B1818] border border-[#6E2C2C] text-[12px] font-semibold text-[#FFB4B4] cursor-pointer"
                      >
                        {tx('Confirm Clear', 'تأكيد المسح')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(false)}
                        className="min-h-[38px] px-2.5 text-[12px] text-[#9A9A9A] hover:text-white cursor-pointer"
                      >
                        {tx('Cancel', 'إلغاء')}
                      </button>
                    </div>
                  ))}
              </div>

              {/* Scrollable category filter bar */}
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setFilterCategory('all')}
                  className={`min-h-[36px] px-3 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
                    filterCategory === 'all'
                      ? 'bg-[#FFD600] border-[#FFD600] text-black'
                      : 'bg-[#121212] border-[#242424] text-[#A3A3A3] hover:text-white'
                  }`}
                >
                  {tx('All', 'الكل')}
                </button>
                {(Object.keys(CATEGORY_META) as NotificationCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFilterCategory(cat)}
                    className={`min-h-[36px] px-3 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
                      filterCategory === cat
                        ? 'bg-[#FFD600] border-[#FFD600] text-black'
                        : 'bg-[#121212] border-[#242424] text-[#A3A3A3] hover:text-white'
                    }`}
                  >
                    {tx(CATEGORY_META[cat].label, CATEGORY_META[cat].labelAr)}
                  </button>
                ))}
              </div>

              {loading ? (
                <p className="py-12 text-center text-[14px] text-[#8C8C8C]">
                  {tx('Loading notifications…', 'جارٍ تحميل الإشعارات…')}
                </p>
              ) : filtered.length === 0 ? (
                <div className="rounded-3xl bg-[#111111] border border-[#222222] px-6 py-12 text-center flex flex-col items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
                    <Bell className="w-6 h-6 text-[#FFD600]" strokeWidth={1.85} />
                  </div>
                  <div className="space-y-1 max-w-[30ch]">
                    <p className="font-display font-bold text-[17px] text-white">
                      {tx("You're all caught up", 'اطّلعت على كل جديد')}
                    </p>
                    <p className="text-[13.5px] leading-[1.55] text-[#9A9A9A]">
                      {tx(
                        'Real updates from your classrooms, friends, challenges, planner, and account security will appear here.',
                        'ستظهر هنا التحديثات الفعلية من فصولك وأصدقائك وتحدياتك ومخططك وأمان حسابك.',
                      )}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  {todayItems.length > 0 && (
                    <section className="space-y-2.5">
                      <h2 className="text-[12.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#8C8C8C] px-1 text-start">
                        {tx('Today', 'اليوم')}
                      </h2>
                      <div className="space-y-2.5">{todayItems.map(renderItem)}</div>
                    </section>
                  )}

                  {earlierItems.length > 0 && (
                    <section className="space-y-2.5">
                      <h2 className="text-[12.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#8C8C8C] px-1 text-start">
                        {tx('Earlier', 'سابقاً')}
                      </h2>
                      <div className="space-y-2.5">{earlierItems.map(renderItem)}</div>
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
