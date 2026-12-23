import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  ChevronRight,
  ClipboardCheck,
  FileCheck2,
  GraduationCap,
  LogOut,
  Megaphone,
  Search,
  Settings,
  UserPlus,
  Users,
} from 'lucide-react';
import { PathIcon } from '../PathIcon';
import { TeacherBottomNav } from './TeacherBottomNav';
import type { TeacherNavTab } from './TeacherBottomNav';
import { TeacherAssignmentsView } from './TeacherAssignmentsView';
import { ClassPerformanceAnalytics } from './ClassPerformanceAnalytics';
import { AchievementsPanel } from '../achievements/AchievementsPanel';
import { SmartSearchModal } from '../search/SmartSearchModal';
import { ClassroomsHub } from '../classrooms/ClassroomsHub';
import { NotificationCentre } from '../notifications/NotificationCentre';
import { SettingsView } from '../settings/SettingsView';
import { ProfileAvatarUploader } from '../settings/ProfileAvatarUploader';
import { logoutAccount } from '../../lib/authApi';
import type { PublicUser } from '../../lib/authApi';
import {
  fetchUnreadNotificationCount,
  markNotificationRead,
  registerNotificationServiceWorker,
} from '../../lib/notificationsApi';
import type { NotificationTarget } from '../../lib/notificationsApi';
import { fetchTeacherDashboard } from '../../lib/teacherApi';
import type { TeacherActivityItem, TeacherDashboardData } from '../../lib/teacherApi';
import { playPathSound } from '../../lib/pathAudio';
import {
  formatRelativeTimeLocalized,
  getTimeGreeting,
  t,
  tx,
} from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { useVoltActionRefresh } from '../../lib/voltApi';
import mountainSummitImg from '../../assets/images/path_mountain_summit_1797694010360.jpg';

interface TeacherHomeScreenProps {
  user: PublicUser;
  initialTab?: TeacherNavTab;
  onTabChange?: (tab: TeacherNavTab) => void;
  onUserUpdated: (user: PublicUser) => void;
  onEditPersonalization: () => void;
  onLogout: () => void;
}

function getActivityIcon(kind: TeacherActivityItem['kind']) {
  switch (kind) {
    case 'student_joined':
      return UserPlus;
    case 'submission_review':
      return ClipboardCheck;
    case 'exam_submission':
    case 'upcoming_exam':
      return FileCheck2;
    case 'announcement':
      return Megaphone;
  }
}

export function TeacherHomeScreen({
  user,
  initialTab = 'home',
  onTabChange,
  onUserUpdated,
  onEditPersonalization,
  onLogout,
}: TeacherHomeScreenProps) {
  const [activeTab, setActiveTab] = useState<TeacherNavTab>(initialTab);
  const [openOverlay, setOpenOverlay] = useState<null | 'notifications' | 'settings'>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<string | undefined>(undefined);
  const [imageFailed, setImageFailed] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);

  const [dashboard, setDashboard] = useState<TeacherDashboardData | null>(null);
  const [dashLoading, setDashLoading] = useState(true);
  const [dashError, setDashError] = useState<string | null>(null);

  // Direct classroom navigation target from Recent Activity / Notifications
  const [classroomNav, setClassroomNav] = useState<{
    classroomId: string;
    tab: 'chat' | 'homework' | 'exams' | 'members' | 'leaderboard';
  } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const selectTab = useCallback(
    (tab: TeacherNavTab) => {
      setActiveTab(tab);
      setOpenOverlay(null);
      onTabChange?.(tab);
    },
    [onTabChange],
  );

  const loadDashboard = useCallback(async () => {
    setDashError(null);
    const res = await fetchTeacherDashboard();
    setDashLoading(false);
    if (!res.ok) {
      setDashError(res.error);
      return;
    }
    setDashboard(res.data);
  }, []);

  useEffect(() => {
    if (activeTab === 'home') {
      void loadDashboard();
    }
  }, [activeTab, loadDashboard]);

  const handleOpenNotificationTarget = useCallback(
    (target: NotificationTarget) => {
      setOpenOverlay(null);
      if (target.screen === 'settings') {
        setOpenOverlay('settings');
        return;
      }
      if (target.classroomId) {
        const validTab =
          target.subtab === 'homework' ||
          target.subtab === 'exams' ||
          target.subtab === 'members' ||
          target.subtab === 'leaderboard'
            ? target.subtab
            : 'chat';
        setClassroomNav({ classroomId: target.classroomId, tab: validTab });
        selectTab('classes');
        return;
      }
      selectTab('classes');
    },
    [selectTab],
  );

  const lastUnreadRef = useRef<number | null>(null);

  useVoltActionRefresh(['notifications', 'classrooms', 'smartmark'], (detail) => {
    const scopes = Array.isArray(detail.refreshScopes) ? detail.refreshScopes : [];
    if (scopes.includes('notifications')) {
      void fetchUnreadNotificationCount().then((count) => {
        if (count !== null) {
          lastUnreadRef.current = count;
          setUnreadNotificationsCount(count);
        }
      });
    }
    if ((scopes.includes('classrooms') || scopes.includes('smartmark')) && activeTab === 'home') {
      void loadDashboard();
    }
  });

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

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        notificationId?: string | null;
        target?: NotificationTarget;
      } | null;
      if (data?.type === 'PATH_NOTIFICATION_CLICK' && data.target) {
        if (data.notificationId) {
          void markNotificationRead(data.notificationId).then((res) => {
            if (!cancelled && res.ok) setUnreadNotificationsCount(res.unreadCount);
          });
        }
        handleOpenNotificationTarget(data.target);
      }
    };

    navigator.serviceWorker?.addEventListener('message', handleSwMessage);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      navigator.serviceWorker?.removeEventListener('message', handleSwMessage);
    };
  }, [user.id, handleOpenNotificationTarget]);

  const { language } = useLanguage();
  const greeting = useMemo(() => getTimeGreeting(language), [language]);

  const handleOpenActivity = (item: TeacherActivityItem) => {
    setClassroomNav({ classroomId: item.classroomId, tab: item.classroomTab });
    selectTab('classes');
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    await logoutAccount();
    setIsLoggingOut(false);
    onLogout();
  };

  const stats = dashboard?.stats ?? {
    activeClassrooms: 0,
    totalStudents: 0,
    pendingAssignments: 0,
    upcomingExams: 0,
  };

  return (
    <div className="animate-screen-enter relative min-h-[100dvh] w-full bg-[#080808] text-white overflow-x-hidden flex flex-col">
      {/* Shared PATH header: logo + wordmark + notification bell + settings */}
      <header className="relative z-20 w-full max-w-[720px] mx-auto px-5 sm:px-8 pt-[max(1rem,env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-4">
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
            onClick={() => setOpenOverlay('notifications')}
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
              setOpenOverlay('settings');
            }}
            aria-label={t(language, 'settingsTitle')}
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#D4D4D4] hover:text-white hover:bg-[#141414] active:scale-[0.94] cursor-pointer transition-[color,background-color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
          >
            <Settings className="w-[21px] h-[21px]" strokeWidth={1.85} />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'classes' ? (
        <main className="relative z-10 flex-1 w-full max-w-[720px] mx-auto px-5 sm:px-8 pt-3 pb-[calc(104px+env(safe-area-inset-bottom))] space-y-5">
          <div className="space-y-0.5 text-start">
            <h1 className="font-display font-bold text-[clamp(1.75rem,5.5vw,2.15rem)] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
              {t(language, 'navClasses')}
            </h1>
            <p className="text-[14px] text-[#9A9A9A]">
              {tx(
                language,
                'Manage your classrooms, students, chats, and invitations.',
                'أدِر فصولك وطلابك والمحادثات والدعوات.',
              )}
            </p>
          </div>
          <ClassroomsHub
            user={user}
            initialClassroomId={classroomNav?.classroomId ?? null}
            initialDetailTab={classroomNav?.tab ?? null}
            onInitialNavigationConsumed={() => setClassroomNav(null)}
          />
        </main>
      ) : activeTab === 'assignments' ? (
        <main className="relative z-10 flex-1 w-full max-w-[720px] mx-auto px-5 sm:px-8 pt-3 pb-[calc(104px+env(safe-area-inset-bottom))]">
          <TeacherAssignmentsView onOpenCreateClassroom={() => selectTab('classes')} />
        </main>
      ) : activeTab === 'profile' ? (
        <main className="relative z-10 flex-1 w-full max-w-[540px] mx-auto px-5 sm:px-8 pt-4 pb-[calc(104px+env(safe-area-inset-bottom))] space-y-6">
          <div className="space-y-0.5 text-start">
            <h1 className="font-display font-bold text-[clamp(1.75rem,5.5vw,2.15rem)] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
              {t(language, 'navProfile')}
            </h1>
            <p className="text-[14px] text-[#9A9A9A]">
              {tx(
                language,
                'Manage your teacher account and preferences.',
                'أدِر حساب المعلم وتفضيلاتك.',
              )}
            </p>
          </div>

          <div className="rounded-3xl bg-[#111111] border border-[#242424] p-6 space-y-5">
            <ProfileAvatarUploader
              user={user}
              onUpdated={(updatedUser) => onUserUpdated(updatedUser)}
            />

            <dl className="border-t border-b border-[#222222] divide-y divide-[#1C1C1C] text-[14px]">
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#8C8C8C]">{tx(language, 'Username', 'اسم المستخدم')}</dt>
                <dd className="path-ltr text-white font-medium">@{user.username}</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#8C8C8C]">{tx(language, 'Role', 'الدور')}</dt>
                <dd className="text-[#FFD600] font-semibold">{t(language, 'roleTeacher')}</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#8C8C8C]">{tx(language, 'Active Classrooms', 'الفصول النشطة')}</dt>
                <dd className="text-white tabular-nums">{stats.activeClassrooms}</dd>
              </div>
            </dl>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => setOpenOverlay('settings')}
                className="w-full min-h-[48px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center cursor-pointer transition-[transform,background-color]"
              >
                {tx(language, 'Open Settings', 'فتح الإعدادات')}
              </button>
              <button
                type="button"
                onClick={onEditPersonalization}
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
        </main>
      ) : (
        <main className="relative z-10 flex-1 w-full max-w-[720px] mx-auto px-5 sm:px-8 pt-4 sm:pt-6 pb-[calc(108px+env(safe-area-inset-bottom))] space-y-8">
          {/* Hero Section (sister design to Student Home) */}
          <section className="flex flex-col items-center text-center">
            <p className="text-[14px] text-[#9A9A9A] mb-3 tracking-[0.01em] rtl:tracking-normal">
              {greeting}{language === 'ar' ? '، ' : ', '}
              <span className="path-ltr text-[#EAEAEA] font-medium">@{user.username}</span>
            </p>

            <h1 className="font-display font-bold text-[clamp(2rem,8vw,3rem)] leading-[1.12] tracking-[-0.025em] rtl:tracking-normal text-[#FFD600] text-balance">
              {tx(language, 'Teach. Guide. Inspire.', 'علّم. وجّه. ألهم.')}
            </h1>

            <p className="mt-3 text-[clamp(0.95rem,3.6vw,1.08rem)] leading-[1.55] text-[#D4D4D4] max-w-[36ch]">
              {tx(language, 'Empower students. Build their future.', 'مكّن طلابك. ابنِ مستقبلهم.')}
            </p>

            {/* Same glowing mountain illustration as Student Home */}
            <div className="relative w-full max-w-[440px] aspect-[16/9] my-5 sm:my-7 flex items-center justify-center select-none">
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
                <svg
                  viewBox="0 0 400 225"
                  role="img"
                  aria-label="Dark mountain silhouette illuminated in yellow with a yellow flag at the summit"
                  className="relative z-10 w-full h-full"
                >
                  <line
                    x1="200"
                    y1="34"
                    x2="200"
                    y2="62"
                    stroke="#FFD600"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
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

            <div className="w-full max-w-[300px] sm:max-w-[320px]">
              <button
                type="button"
                onClick={() => selectTab('classes')}
                className="group w-full min-h-[56px] px-7 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.97] text-black font-display font-bold text-[16.5px] tracking-[0.005em] flex items-center justify-center gap-2.5 whitespace-nowrap select-none cursor-pointer shadow-[0_10px_30px_rgba(255,214,0,0.22)] hover:shadow-[0_12px_36px_rgba(255,214,0,0.3)] transition-[transform,background-color,box-shadow] duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
              >
                <span>{tx(language, 'Open My Classrooms', 'فتح فصولي')}</span>
                <ArrowRight
                  className="w-5 h-5 transition-transform duration-180 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5"
                  strokeWidth={2.4}
                />
              </button>
            </div>
          </section>

          {dashError && (
            <p role="alert" className="text-[13px] text-[#FF7A7A] text-center">
              {dashError}
            </p>
          )}

          {/* Teacher Dashboard: 4 real DB statistic cards */}
          <section className="space-y-3 text-start" aria-label={tx(language, 'Teacher overview', 'نظرة عامة للمعلم')}>
            <h2 className="font-display font-bold text-[17px] text-white px-0.5">
              {tx(language, 'Teaching Overview', 'نظرة عامة على التدريس')}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  {
                    label: tx(language, 'Active Classrooms', 'الفصول النشطة'),
                    value: stats.activeClassrooms,
                    Icon: GraduationCap,
                    onClick: () => selectTab('classes'),
                  },
                  {
                    label: tx(language, 'Total Students', 'إجمالي الطلاب'),
                    value: stats.totalStudents,
                    Icon: Users,
                    onClick: () => selectTab('classes'),
                  },
                  {
                    label: tx(language, 'Pending Assignments', 'واجبات قيد الانتظار'),
                    value: stats.pendingAssignments,
                    Icon: ClipboardCheck,
                    onClick: () => selectTab('assignments'),
                  },
                  {
                    label: tx(language, 'Upcoming Exams', 'امتحانات قادمة'),
                    value: stats.upcomingExams,
                    Icon: FileCheck2,
                    onClick: () => selectTab('assignments'),
                  },
                ] as const
              ).map(({ label, value, Icon, onClick }) => (
                <button
                  key={label}
                  type="button"
                  onClick={onClick}
                  className="rounded-2xl bg-[#111111] hover:bg-[#161616] border border-[#242424] hover:border-[#FFD600]/45 p-4 text-start flex flex-col gap-3 cursor-pointer active:scale-[0.98] transition-[transform,background-color,border-color]"
                >
                  <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/30 flex items-center justify-center text-[#FFD600]">
                    <Icon className="w-[18px] h-[18px]" strokeWidth={2} />
                  </div>
                  <div className="space-y-0.5">
                    <p className="font-display font-bold text-[26px] leading-none text-white tabular-nums">
                      {dashLoading ? '—' : value}
                    </p>
                    <p className="text-[12px] leading-[1.3] text-[#9A9A9A]">{label}</p>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {/* Recent Activity */}
          <section className="space-y-3 text-start" aria-label={tx(language, 'Recent activity', 'النشاط الأخير')}>
            <h2 className="font-display font-bold text-[17px] text-white px-0.5">
              {tx(language, 'Recent Activity', 'النشاط الأخير')}
            </h2>
            {dashLoading ? (
              <p className="py-6 text-center text-[13.5px] text-[#8C8C8C]">
                {tx(language, 'Loading activity…', 'جارٍ تحميل النشاط…')}
              </p>
            ) : !dashboard || dashboard.recentActivity.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-8 text-center space-y-2.5">
                <p className="font-display font-semibold text-[15px] text-white">
                  {stats.activeClassrooms === 0
                    ? tx(language, 'Welcome to your Teacher Hub', 'مرحبًا بك في مركز المعلم')
                    : tx(language, 'All caught up', 'لا توجد أنشطة جديدة')}
                </p>
                <p className="text-[13px] text-[#9A9A9A] max-w-[36ch] mx-auto leading-[1.5]">
                  {stats.activeClassrooms === 0
                    ? tx(
                        language,
                        'Create your first classroom to see new student joins, assignment submissions, and upcoming exams here.',
                        'أنشئ فصلك الأول لعرض انضمام الطلاب الجدد وتسليمات الواجبات والامتحانات القادمة هنا.',
                      )
                    : tx(
                        language,
                        'New student joins, submissions awaiting review, upcoming exams, and classroom updates will appear here.',
                        'ستظهر هنا عمليات انضمام الطلاب الجديدة والتسليمات التي تنتظر المراجعة والامتحانات القادمة وتحديثات الفصول.',
                      )}
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {dashboard.recentActivity.map((item) => {
                  const Icon = getActivityIcon(item.kind);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleOpenActivity(item)}
                        className="group w-full rounded-2xl bg-[#111111] hover:bg-[#161616] border border-[#222222] hover:border-[#343434] p-3.5 flex items-center justify-between gap-3 text-start cursor-pointer active:scale-[0.99] transition-[transform,background-color,border-color]"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/30 flex items-center justify-center text-[#FFD600] shrink-0 mt-0.5">
                            <Icon className="w-4 h-4" strokeWidth={2} />
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[14px] font-semibold text-white truncate" dir="auto">
                              {item.title}
                            </p>
                            <p className="text-[12.5px] text-[#9A9A9A] truncate" dir="auto">
                              {item.subtitle}
                            </p>
                            <p className="text-[11px] text-[#737373]">
                              {formatRelativeTimeLocalized(item.timestamp, language)}
                            </p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#737373] group-hover:text-[#FFD600] shrink-0 rtl:rotate-180" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <ClassPerformanceAnalytics />
          <AchievementsPanel />
        </main>
      )}

      {/* Dedicated 4-item Teacher Bottom Navigation (no PATH Lock) */}
      <TeacherBottomNav activeTab={activeTab} onSelectTab={selectTab} />

      {/* Existing Notification Centre */}
      {openOverlay === 'notifications' && (
        <NotificationCentre
          userId={user.id}
          onClose={() => setOpenOverlay(null)}
          onUnreadCountChange={setUnreadNotificationsCount}
          onOpenTarget={(target) => handleOpenNotificationTarget(target)}
        />
      )}

      {/* Existing Settings Screen */}
      {openOverlay === 'settings' && (
        <SettingsView
          user={user}
          initialSection={settingsInitialSection}
          onClose={() => {
            setSettingsInitialSection(undefined);
            setOpenOverlay(null);
          }}
          onUserUpdated={onUserUpdated}
          onEditPersonalization={onEditPersonalization}
          onLogout={onLogout}
        />
      )}

      {searchOpen && (
        <SmartSearchModal
          onClose={() => setSearchOpen(false)}
          onNavigate={(target) => {
            if (target.screen === 'settings') {
              setSettingsInitialSection(target.section);
              setOpenOverlay('settings');
            } else if (target.screen === 'classes' && target.classroomId) {
              setClassroomNav({
                classroomId: target.classroomId,
                tab: target.subtab === 'members' ? 'members' : 'chat',
              });
              selectTab('classes');
            } else if (target.screen === 'assignments') {
              selectTab('assignments');
            }
          }}
        />
      )}
    </div>
  );
}
