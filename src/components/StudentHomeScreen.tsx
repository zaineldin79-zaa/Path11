import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../lib/apiClient';
import { ArrowRight, Bell, LogOut, Search, Settings, X, Zap } from 'lucide-react';
import { PathIcon } from './PathIcon';
import { OfflineStatusBar } from './offline/OfflineStatusBar';
import { SmartSearchModal } from './search/SmartSearchModal';
import { StudentBottomNav } from './StudentBottomNav';
import type { StudentNavTab } from './StudentBottomNav';
import { GroupsHub } from './groups/GroupsHub';
import type { CommunityNavRequest, CommunitySection } from './groups/GroupsHub';
import { PathLockDashboard } from './lock/PathLockDashboard';
import { InsightsView } from './insights/InsightsView';
import { DailyPlannerView } from './planner/DailyPlannerView';
import { NotificationCentre } from './notifications/NotificationCentre';
import { SettingsView } from './settings/SettingsView';
import { ProfileAvatarUploader } from './settings/ProfileAvatarUploader';
import { StudentParentAccessModal } from './parent/StudentParentAccessModal';
import { logoutAccount } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import {
  fetchUnreadNotificationCount,
  markNotificationRead,
  registerNotificationServiceWorker,
} from '../lib/notificationsApi';
import type { NotificationTarget } from '../lib/notificationsApi';
import {
  DISCOVERY_SOURCE_LABELS,
} from '../lib/personalization';
import {
  formatDurationLocalized,
  getTimeGreeting,
  localizeDiscoverySource,
  t,
  tx,
} from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';
import { useVoltActionRefresh } from '../lib/voltApi';
import { playPathSound } from '../lib/pathAudio';
import mountainSummitImg from '../assets/images/path_mountain_summit_1797694010360.jpg';

import type { StudentContentTab } from '../lib/navPersistence';

interface StudentHomeScreenProps {
  user: PublicUser;
  initialTab?: StudentNavTab;
  initialContentTab?: StudentContentTab;
  onContentTabChange?: (tab: StudentContentTab) => void;
  onUserUpdated: (user: PublicUser) => void;
  onEditPersonalization: () => void;
  onLogout: () => void;
}

type SheetKind =
  | null
  | 'notifications'
  | 'settings'
  | 'insights'
  | 'lock'
  | 'groups'
  | 'profile';

function resolveInitialContentTab(
  initialTab: StudentNavTab,
  initialContentTab?: StudentContentTab,
): StudentContentTab {
  if (initialContentTab) return initialContentTab;
  if (initialTab === 'groups' || initialTab === 'lock' || initialTab === 'insights') {
    return initialTab;
  }
  return 'home';
}

export function StudentHomeScreen({
  user,
  initialTab = 'home',
  initialContentTab,
  onContentTabChange,
  onUserUpdated,
  onEditPersonalization,
  onLogout,
}: StudentHomeScreenProps) {
  const startingContentTab = resolveInitialContentTab(initialTab, initialContentTab);
  const [activeTab, setActiveTab] = useState<StudentNavTab>(
    startingContentTab === 'planner' ? 'home' : startingContentTab,
  );
  const [contentTab, setContentTab] = useState<StudentContentTab>(startingContentTab);
  const [openSheet, setOpenSheet] = useState<SheetKind>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [communityNavRequest, setCommunityNavRequest] = useState<CommunityNavRequest | null>(null);
  const [parentAccessOpen, setParentAccessOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<string | undefined>(undefined);

  useEffect(() => {
    const next = resolveInitialContentTab(initialTab, initialContentTab);
    setContentTab(next);
    setActiveTab(next === 'planner' ? 'home' : next);
  }, [initialTab, initialContentTab]);

  const { language } = useLanguage();
  const greeting = useMemo(() => getTimeGreeting(language), [language]);
  const individualGoalCount = user.personalGoals.filter((g) => g !== 'all').length;
  const [totalPathPoints, setTotalPathPoints] = useState<number>(user.score ?? 0);

  useEffect(() => {
    setTotalPathPoints(user.score ?? 0);
  }, [user.score]);

  useEffect(() => {
    if (openSheet !== 'profile' || user.userType !== 'student') return;
    let active = true;
    void apiFetch('/api/account/path-points', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { totalPoints?: number } | null) => {
        if (active && typeof data?.totalPoints === 'number' && Number.isFinite(data.totalPoints)) {
          setTotalPathPoints(data.totalPoints);
        }
      })
      .catch(() => {
        // Keep last known score silently on transient fetch error
      });
    return () => {
      active = false;
    };
  }, [openSheet, user.userType]);

  const updateContentTab = useCallback(
    (next: StudentContentTab) => {
      setContentTab(next);
      onContentTabChange?.(next);
    },
    [onContentTabChange],
  );

  const handleOpenNotificationTarget = useCallback(
    (target: NotificationTarget) => {
      setOpenSheet(null);

      if (target.screen === 'planner') {
        setActiveTab('home');
        updateContentTab('planner');
        return;
      }

      if (target.screen === 'lock') {
        setActiveTab('lock');
        updateContentTab('lock');
        return;
      }

      if (target.screen === 'settings') {
        setOpenSheet('settings');
        return;
      }

      if (target.screen === 'community') {
        const validSection: CommunitySection =
          target.section === 'challenges' ||
          target.section === 'friends' ||
          target.section === 'leaderboards'
            ? target.section
            : 'classrooms';
        const validClassroomTab =
          target.subtab === 'chat' ||
          target.subtab === 'homework' ||
          target.subtab === 'exams' ||
          target.subtab === 'members' ||
          target.subtab === 'leaderboard'
            ? target.subtab
            : null;
        setActiveTab('groups');
        updateContentTab('groups');
        setCommunityNavRequest({
          id: `${Date.now()}-${Math.random()}`,
          section: validSection,
          classroomId: target.classroomId ?? null,
          classroomTab: validClassroomTab,
          itemId: target.itemId ?? null,
        });
        return;
      }

      setActiveTab('home');
      updateContentTab('home');
    },
    [updateContentTab],
  );

  const lastUnreadRef = useRef<number | null>(null);

  useVoltActionRefresh(['notifications'], () => {
    void fetchUnreadNotificationCount().then((count) => {
      if (count !== null) {
        lastUnreadRef.current = count;
        setUnreadNotificationsCount(count);
      }
    });
  });

  // Load real unread notification count & listen for background push notification clicks
  useEffect(() => {
    let cancelled = false;
    const refreshCount = async () => {
      const count = await fetchUnreadNotificationCount();
      if (!cancelled && count !== null) {
        if (lastUnreadRef.current !== null && count > lastUnreadRef.current) {
          playPathSound('notification');
        }
        lastUnreadRef.current = count;
        setUnreadNotificationsCount(count);
      }
    };

    void refreshCount();
    void registerNotificationServiceWorker();

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshCount();
      }
    }, 30000);

    const markReadAndOpen = (
      target: NotificationTarget,
      notificationId?: string | null,
    ) => {
      if (notificationId) {
        void markNotificationRead(notificationId).then((res) => {
          if (!cancelled && res.ok) {
            setUnreadNotificationsCount(res.unreadCount);
          }
        });
      }
      handleOpenNotificationTarget(target);
    };

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        notificationId?: string | null;
        target?: NotificationTarget;
      } | null;
      if (data?.type === 'PATH_NOTIFICATION_CLICK' && data.target) {
        markReadAndOpen(data.target, data.notificationId ?? null);
      }
    };

    const handleCustomNotifClick = (event: Event) => {
      const custom = event as CustomEvent<
        NotificationTarget | { notificationId?: string | null; target: NotificationTarget }
      >;
      if (!custom.detail) return;
      if ('target' in custom.detail && custom.detail.target) {
        markReadAndOpen(custom.detail.target, custom.detail.notificationId ?? null);
      } else {
        markReadAndOpen(custom.detail as NotificationTarget, null);
      }
    };

    navigator.serviceWorker?.addEventListener('message', handleSwMessage);
    window.addEventListener('path:notification-click', handleCustomNotifClick);

    // Handle deep-link query params when launched fresh from a background push notification
    const params = new URLSearchParams(window.location.search);
    const nScreen = params.get('nScreen');
    if (nScreen) {
      markReadAndOpen(
        {
          screen: nScreen,
          section: params.get('nSection'),
          subtab: params.get('nSubtab'),
          classroomId: params.get('nClassroom'),
          itemId: params.get('nItem'),
        },
        params.get('nId'),
      );
      window.history.replaceState({}, '', window.location.pathname);
    }

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      navigator.serviceWorker?.removeEventListener('message', handleSwMessage);
      window.removeEventListener('path:notification-click', handleCustomNotifClick);
    };
  }, [user.id, handleOpenNotificationTarget]);

  const closeSheet = () => {
    setOpenSheet(null);
    setActiveTab(contentTab === 'planner' ? 'home' : contentTab);
  };

  const handleSelectTab = (tab: StudentNavTab) => {
    setActiveTab(tab);
    if (tab === 'home' || tab === 'insights' || tab === 'groups' || tab === 'lock') {
      updateContentTab(tab);
      setOpenSheet(null);
      return;
    }
    setOpenSheet(tab);
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    await logoutAccount();
    setIsLoggingOut(false);
    onLogout();
  };

  return (
    <div className="animate-screen-enter relative min-h-[100dvh] w-full bg-[#080808] text-white overflow-x-hidden flex flex-col">
      {/* Subtle top header */}
      <header className="relative z-20 w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-[max(1rem,env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 select-none min-w-0">
          <div className="w-8 h-8 shrink-0">
            <PathIcon
              size="100%"
              transparent
              subtleGlow
              className="w-full h-full block"
              title="PATH logo"
            />
          </div>
          <span className="font-display font-brand-latin font-black text-[18px] tracking-[0.16em] text-white leading-none whitespace-nowrap">
            PATH
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label={tx(language, 'Search PATH', 'البحث في PATH')}
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] active:scale-[0.94] cursor-pointer transition-[color,background-color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
          >
            <Search className="w-[20px] h-[20px]" strokeWidth={1.85} />
          </button>
          <button
            type="button"
            onClick={() => setOpenSheet('notifications')}
            aria-label={t(language, 'notificationsTitle')}
            className="relative min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] active:scale-[0.94] cursor-pointer transition-[color,background-color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
          >
            <Bell className="w-[21px] h-[21px]" strokeWidth={1.85} />
            {unreadNotificationsCount > 0 && (
              <span
                aria-label={tx(language, 'Unread notifications', 'إشعارات غير مقروءة')}
                className="w-2 h-2 rounded-full bg-[#FFD600] absolute top-[10px] ltr:right-[10px] rtl:left-[10px]"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsInitialSection(undefined);
              setOpenSheet('settings');
            }}
            aria-label={t(language, 'settingsTitle')}
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] active:scale-[0.94] cursor-pointer transition-[color,background-color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
          >
            <Settings className="w-[21px] h-[21px]" strokeWidth={1.85} />
          </button>
        </div>
      </header>

      <OfflineStatusBar userId={user.id} />

      {/* Switch between preserved Student Home Screen, Insights, Community hub, and dedicated PATH LOCK dashboard */}
      {contentTab === 'groups' ? (
        <GroupsHub
          user={user}
          onUserUpdated={onUserUpdated}
          navRequest={communityNavRequest}
          onNavRequestConsumed={() => setCommunityNavRequest(null)}
        />
      ) : contentTab === 'lock' ? (
        <PathLockDashboard userId={user.id} />
      ) : contentTab === 'insights' ? (
        <InsightsView user={user} onEditGoals={onEditPersonalization} />
      ) : contentTab === 'planner' ? (
        <DailyPlannerView userId={user.id} onBack={() => updateContentTab('home')} />
      ) : (
      <main className="relative z-10 flex-1 w-full max-w-[680px] mx-auto px-6 sm:px-8 pt-4 sm:pt-8 pb-[calc(112px+env(safe-area-inset-bottom))] flex flex-col items-center justify-center text-center">
        {/* Time-of-day greeting grounded in authenticated student account */}
        <p className="text-[14px] text-[#9A9A9A] mb-3 tracking-[0.01em] rtl:tracking-normal">
          {greeting}{language === 'ar' ? '، ' : ', '}
          <span className="path-ltr text-[#EAEAEA] font-medium">@{user.username}</span>
        </p>

        {/* Primary headline */}
        <h1 className="font-display font-bold text-[clamp(2rem,8.4vw,3.1rem)] leading-[1.12] tracking-[-0.025em] rtl:tracking-normal text-[#FFD600] text-balance">
          {tx(language, 'Focus. Grow. Achieve.', 'ركّز. تطوّر. أنجز.')}
        </h1>

        <p className="mt-3 text-[clamp(0.95rem,3.6vw,1.08rem)] leading-[1.55] text-[#D4D4D4] max-w-[34ch]">
          {tx(language, 'Your personal productivity companion.', 'رفيقك الشخصي للإنتاجية والتركيز.')}
        </p>

        {/* Cinematic dark mountain silhouette illuminated by yellow glow with summit flag */}
        <div className="relative w-full max-w-[460px] aspect-[16/9] my-6 sm:my-8 flex items-center justify-center select-none">
          {/* Subtle animated warm golden backlight behind the peak */}
          <div
            aria-hidden="true"
            className="animate-mountain-glow pointer-events-none absolute -inset-x-8 -inset-y-6 rounded-full"
            style={{
              background:
                'radial-gradient(ellipse 56% 52% at 50% 56%, rgba(255, 214, 0, 0.24) 0%, rgba(255, 200, 0, 0.08) 44%, rgba(8, 8, 8, 0) 76%)',
            }}
          />

          {!imageFailed ? (
            <img
              src={mountainSummitImg}
              alt="Dark mountain silhouette illuminated in yellow with a yellow flag at the summit"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="path-mountain-mask relative z-10 w-full h-full object-contain pointer-events-none"
            />
          ) : (
            /* Zero-broken-image fallback silhouette matching the mountain concept */
            <svg
              viewBox="0 0 400 225"
              role="img"
              aria-label="Dark mountain silhouette illuminated in yellow with a yellow flag at the summit"
              className="relative z-10 w-full h-full"
            >
              <line x1="200" y1="34" x2="200" y2="62" stroke="#FFD600" strokeWidth="2.4" strokeLinecap="round" />
              <polygon points="200,35 224,44 200,53" fill="#FFD600" />
              <path
                d="M 48 212 L 138 118 L 166 144 L 200 62 L 236 146 L 266 116 L 352 212 Z"
                fill="#0D0D0D"
                stroke="#FFD600"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />
              <path
                d="M 200 62 L 184 134 L 206 168 L 176 212"
                fill="none"
                stroke="#FFD600"
                strokeOpacity="0.45"
                strokeWidth="1.4"
              />
            </svg>
          )}
        </div>

        {/* Main pill-shaped primary CTA button */}
        <div className="w-full max-w-[300px] sm:max-w-[320px] pt-1">
          <button
            type="button"
            onClick={() => {
              setOpenSheet(null);
              setActiveTab('home');
              updateContentTab('planner');
            }}
            className="group w-full min-h-[58px] px-8 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.97] text-black font-display font-bold text-[17px] tracking-[0.005em] flex items-center justify-center gap-2.5 whitespace-nowrap select-none cursor-pointer shadow-[0_10px_30px_rgba(255,214,0,0.22)] hover:shadow-[0_12px_36px_rgba(255,214,0,0.3)] transition-[transform,background-color,box-shadow] duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            <span>{tx(language, 'Start Your Day', 'ابدأ يومك')}</span>
            <ArrowRight
              className="w-5 h-5 transition-transform duration-180 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5"
              strokeWidth={2.4}
            />
          </button>
        </div>
      </main>
      )}

      {/* Fixed 5-item bottom navigation with exact centered PATH Lock */}
      <StudentBottomNav activeTab={activeTab} onSelectTab={handleSelectTab} />

      {/* Full Notification Centre */}
      {openSheet === 'notifications' && (
        <NotificationCentre
          userId={user.id}
          onClose={closeSheet}
          onUnreadCountChange={setUnreadNotificationsCount}
          onOpenTarget={(target) => handleOpenNotificationTarget(target)}
        />
      )}

      {/* Dedicated PATH Settings Screen */}
      {openSheet === 'settings' && (
        <SettingsView
          user={user}
          initialSection={settingsInitialSection}
          onClose={() => {
            setSettingsInitialSection(undefined);
            closeSheet();
          }}
          onUserUpdated={onUserUpdated}
          onEditPersonalization={onEditPersonalization}
          onOpenPathLock={() => {
            setOpenSheet(null);
            setActiveTab('lock');
            updateContentTab('lock');
          }}
          onLogout={onLogout}
        />
      )}

      {searchOpen && (
        <SmartSearchModal
          onClose={() => setSearchOpen(false)}
          onNavigate={(target) => {
            if (target.screen === 'settings') {
              setSettingsInitialSection(target.section);
              setOpenSheet('settings');
            } else if (target.screen === 'insights') {
              setActiveTab('insights');
              updateContentTab('insights');
            } else if (target.screen === 'planner') {
              setActiveTab('home');
              updateContentTab('planner');
            } else if (target.screen === 'community') {
              setActiveTab('groups');
              updateContentTab('groups');
              setCommunityNavRequest({
                id: `${Date.now()}`,
                section: 'classrooms',
                classroomId: target.classroomId ?? null,
                classroomTab:
                  target.subtab === 'homework' || target.subtab === 'exams'
                    ? target.subtab
                    : null,
                itemId: target.itemId ?? null,
              });
            }
          }}
        />
      )}

      {/* Minimal, honest modal bottom sheet for existing account controls & unbuilt destinations */}
      {openSheet && openSheet !== 'notifications' && openSheet !== 'settings' && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs p-0 sm:p-6"
          onClick={closeSheet}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-[440px] rounded-t-3xl sm:rounded-3xl bg-[#111111] border border-[#242424] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] text-start shadow-[0_-12px_48px_rgba(0,0,0,0.65)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="font-display font-bold text-[19px] text-white">
                {openSheet === 'insights' && t(language, 'navInsights')}
                {openSheet === 'lock' && <span className="font-brand-latin">PATH Lock</span>}
                {openSheet === 'groups' && t(language, 'navCommunity')}
                {openSheet === 'profile' && t(language, 'navProfile')}
              </h2>
              <button
                type="button"
                onClick={closeSheet}
                aria-label={t(language, 'close')}
                className="min-w-[40px] min-h-[40px] -me-2 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#1C1C1C] cursor-pointer transition-colors"
              >
                <X className="w-5 h-5" strokeWidth={2} />
              </button>
            </div>

            {openSheet === 'lock' && (
              <p className="text-[14px] leading-[1.6] text-[#A3A3A3]">
                {tx(
                  language,
                  'PATH Lock controls are not open yet. This screen will connect directly to the focus lock experience when it is ready.',
                  'عناصر تحكم PATH Lock غير متاحة بعد. ستتصل هذه الشاشة مباشرة بتجربة قفل التركيز عند جاهزيتها.',
                )}
              </p>
            )}

            {openSheet === 'groups' && (
              <p className="text-[14px] leading-[1.6] text-[#A3A3A3]">
                {tx(
                  language,
                  'Groups are not open yet. Once designed, you will find your study and accountability groups here.',
                  'المجموعات غير متاحة بعد. ستجد هنا مجموعات المذاكرة والمتابعة عند توفرها.',
                )}
              </p>
            )}

            {openSheet === 'insights' && (
              <div className="space-y-4">
                {user.actualScreenTimeMinutes !== null ? (
                  <dl className="border-t border-b border-[#222222] divide-y divide-[#1C1C1C] text-[14px]">
                    {user.estimatedScreenTimeMinutes !== null && (
                      <div className="py-3 flex items-center justify-between gap-4">
                        <dt className="text-[#8C8C8C]">
                          {tx(language, 'Your estimate', 'تقديرك')}
                        </dt>
                        <dd className="text-white font-medium tabular-nums">
                          {formatDurationLocalized(user.estimatedScreenTimeMinutes, language)}
                        </dd>
                      </div>
                    )}
                    <div className="py-3 flex items-center justify-between gap-4">
                      <dt className="text-[#8C8C8C]">
                        {tx(language, 'Actual daily average', 'المتوسط اليومي الفعلي')}
                      </dt>
                      <dd className="text-[#FFD600] font-semibold tabular-nums">
                        {formatDurationLocalized(user.actualScreenTimeMinutes, language)}
                      </dd>
                    </div>
                    {user.screenTimePeriod && (
                      <div className="py-3 flex items-center justify-between gap-4">
                        <dt className="text-[#8C8C8C]">
                          {tx(language, 'Period measured', 'الفترة المُقاسة')}
                        </dt>
                        <dd className="text-[#D4D4D4]" dir="auto">{user.screenTimePeriod}</dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <p className="text-[14px] leading-[1.6] text-[#A3A3A3]">
                    {tx(
                      language,
                      'No device screen-time statistics are available yet. ',
                      'لا تتوفر إحصاءات وقت الشاشة لهذا الجهاز بعد. ',
                    )}
                    {user.screenTimePermissionStatus === 'unavailable'
                      ? tx(
                          language,
                          'Automatic usage access requires the native Android or iPhone app.',
                          'يتطلب الوصول التلقائي لبيانات الاستخدام تطبيق Android أو iPhone الأصلي.',
                        )
                      : user.screenTimePermissionStatus === 'denied'
                        ? tx(
                            language,
                            'Usage permission was not granted on this device.',
                            'لم يتم منح إذن الاستخدام على هذا الجهاز.',
                          )
                        : tx(
                            language,
                            'You can connect screen-time access later from the mobile app.',
                            'يمكنك ربط بيانات وقت الشاشة لاحقًا من تطبيق الهاتف.',
                          )}
                  </p>
                )}
              </div>
            )}

            {openSheet === 'profile' && (
              <div className="space-y-5">
                <ProfileAvatarUploader
                  user={user}
                  compact
                  onUpdated={(updatedUser) => onUserUpdated(updatedUser)}
                />

                {/* Combined Total PATH Points (academic + bonus combined; never displays a bonus breakdown) */}
                <div className="rounded-2xl bg-[#141206] border border-[#FFD600]/45 px-5 py-4 text-center shadow-[0_0_28px_rgba(255,214,0,0.08)]">
                  <p className="text-[11px] font-display font-bold uppercase tracking-[0.14em] rtl:tracking-normal text-[#FFD600]">
                    {tx(language, 'My Total PATH Points', 'إجمالي نقاط PATH')}
                  </p>
                  <p className="mt-1 font-display font-bold text-[34px] leading-none text-white tabular-nums flex items-center justify-center gap-1.5">
                    <span>{totalPathPoints.toLocaleString('en-US')}</span>
                    <Zap className="w-6 h-6 text-[#FFD600] fill-[#FFD600]" strokeWidth={1.8} />
                  </p>
                </div>

                <dl className="border-t border-b border-[#222222] divide-y divide-[#1C1C1C] text-[14px]">
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[#8C8C8C]">{tx(language, 'Username', 'اسم المستخدم')}</dt>
                    <dd className="path-ltr text-white font-medium">@{user.username}</dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-[#8C8C8C]">{tx(language, 'Role', 'الدور')}</dt>
                    <dd className="text-[#FFD600] font-medium">{t(language, 'roleStudent')}</dd>
                  </div>
                  {individualGoalCount > 0 && (
                    <div className="py-3 flex items-center justify-between gap-4">
                      <dt className="text-[#8C8C8C]">{tx(language, 'Goals', 'الأهداف')}</dt>
                      <dd className="text-white tabular-nums">
                        {user.personalGoals.includes('all')
                          ? tx(language, 'All areas', 'جميع المجالات')
                          : tx(language, `${individualGoalCount} selected`, `${individualGoalCount} مختارة`)}
                      </dd>
                    </div>
                  )}
                  {user.discoverySource && (
                    <div className="py-3 flex items-center justify-between gap-4">
                      <dt className="text-[#8C8C8C]">{tx(language, 'Heard via', 'عرفتنا عبر')}</dt>
                      <dd className="text-white text-end">
                        {localizeDiscoverySource(
                          user.discoverySource,
                          DISCOVERY_SOURCE_LABELS[user.discoverySource].replace(/\.$/, ''),
                          language,
                        )}
                      </dd>
                    </div>
                  )}
                  {user.estimatedScreenTimeMinutes !== null && (
                    <div className="py-3 flex items-center justify-between gap-4">
                      <dt className="text-[#8C8C8C]">{tx(language, 'Daily guess', 'تقديرك اليومي')}</dt>
                      <dd className="text-white tabular-nums">
                        {formatDurationLocalized(user.estimatedScreenTimeMinutes, language)}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={() => setOpenSheet('settings')}
                    className="w-full min-h-[48px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center cursor-pointer transition-[transform,background-color] duration-150"
                  >
                    {tx(language, 'Open Settings', 'فتح الإعدادات')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setParentAccessOpen(true)}
                    className="w-full min-h-[46px] px-5 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-white text-[14px] font-medium flex items-center justify-center cursor-pointer transition-colors"
                  >
                    {tx(language, 'Parent Access', 'صلاحية ولي الأمر')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenSheet(null);
                      onEditPersonalization();
                    }}
                    className="w-full min-h-[46px] px-5 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-white text-[14px] font-medium flex items-center justify-center cursor-pointer transition-colors"
                  >
                    {tx(language, 'Update personalization', 'تحديث التخصيص')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="w-full min-h-[46px] px-5 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    <LogOut className="w-4 h-4 rtl:rotate-180" strokeWidth={2} />
                    <span>{isLoggingOut ? t(language, 'loggingOut') : t(language, 'logoutTitle')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {parentAccessOpen && (
        <StudentParentAccessModal onClose={() => setParentAccessOpen(false)} />
      )}
    </div>
  );
}
