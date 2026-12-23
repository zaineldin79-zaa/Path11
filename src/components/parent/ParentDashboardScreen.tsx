import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Bell,
  BookOpen,
  CalendarClock,
  ChevronRight,
  GraduationCap,
  LogOut,
  Plus,
  Search,
  Settings,
  Trash2,
  Trophy,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { PathIcon } from '../PathIcon';
import { BackButton } from '../BackButton';
import { ParentBottomNav } from './ParentBottomNav';
import { ConnectChildModal } from './ConnectChildModal';
import { ParentAssignmentDetailModal } from './ParentAssignmentDetailModal';
import { ResultTrendChart, SubjectProgressBars } from './ParentProgressCharts';
import { WeeklyParentReportPanel } from './WeeklyParentReportPanel';
import { AchievementsPanel } from '../achievements/AchievementsPanel';
import { SmartSearchModal } from '../search/SmartSearchModal';
import { SettingsView } from '../settings/SettingsView';
import { ProfileAvatarUploader, UserAvatarCircle } from '../settings/ProfileAvatarUploader';
import { logoutAccount } from '../../lib/authApi';
import type { PublicUser } from '../../lib/authApi';
import type { ParentContentTab } from '../../lib/navPersistence';
import {
  cancelParentLink,
  fetchChildAssignments,
  fetchChildExams,
  fetchParentConnections,
  fetchParentChildrenActivity,
  fetchParentOverview,
  fetchParentProgress,
} from '../../lib/parentApi';
import type {
  ParentAssignmentItem,
  ParentAssignmentKind,
  ParentChildActivityStatus,
  ParentChildSummary,
  ParentConnectionsData,
  ParentOverviewData,
  ParentProgressData,
} from '../../lib/parentApi';
import {
  fetchNotifications,
  fetchUnreadNotificationCount,
  getPushPermissionState,
  markAllNotificationsRead,
  markNotificationRead,
  requestPushPermission,
  deleteNotification,
  updateNotificationPreferences,
} from '../../lib/notificationsApi';
import { useVoltActionRefresh } from '../../lib/voltApi';
import type {
  NotificationItem,
  NotificationPreferences,
  NotificationTarget,
} from '../../lib/notificationsApi';
import { playPathSound } from '../../lib/pathAudio';

import {
  ASSIGNMENT_STATUS_LABELS_AR,
  ASSIGNMENT_STATUS_LABELS_FR,
  formatLocalizedDate,
  formatRelativeTimeLocalized,
  formatRoleLabel,
  formatStudentActivityStatus,
  t,
  tx,
} from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

interface ParentDashboardScreenProps {
  user: PublicUser;
  initialTab?: ParentContentTab;
  initialInviteToken?: string | null;
  onConsumeInviteToken?: () => void;
  onTabChange?: (tab: ParentContentTab) => void;
  onUserUpdated: (user: PublicUser) => void;
  onEditPersonalization: () => void;
  onLogout: () => void;
}

const ASSIGNMENT_STATUS_LABELS: Record<string, string> = {
  assigned: 'Assigned',
  in_progress: 'In progress',
  submitted: 'Submitted',
  marked: 'Marked',
  overdue: 'Overdue',
  pending_manual_review: 'Pending manual review',
};

function getStatusLabel(status: string, lang: 'en' | 'ar' | 'fr'): string {
  if (lang === 'ar') return ASSIGNMENT_STATUS_LABELS_AR[status] ?? ASSIGNMENT_STATUS_LABELS[status] ?? status;
  if (lang === 'fr') return ASSIGNMENT_STATUS_LABELS_FR[status] ?? ASSIGNMENT_STATUS_LABELS[status] ?? status;
  return ASSIGNMENT_STATUS_LABELS[status] ?? status;
}

function formatShortDate(iso: string | null, lang: 'en' | 'ar' | 'fr'): string {
  if (!iso) return tx(lang, 'No deadline', 'بلا موعد نهائي');
  return formatLocalizedDate(iso, lang, { month: 'short', day: 'numeric' });
}

function formatOrdinal(rank: number, lang: 'en' | 'ar' | 'fr'): string {
  if (lang === 'ar') {
    if (rank === 1) return 'المركز الأول';
    if (rank === 2) return 'المركز الثاني';
    if (rank === 3) return 'المركز الثالث';
    return `المركز ${rank}`;
  }
  if (lang === 'fr') {
    if (rank === 1) return '1re place';
    return `${rank}e place`;
  }
  if (rank === 1) return '1st place';
  if (rank === 2) return '2nd place';
  if (rank === 3) return '3rd place';
  return `${rank}th place`;
}

function RankBadge({ rank }: { rank: number }) {
  const tone =
    rank === 1
      ? 'text-[#FFD600] bg-[#FFD600]/15 border-[#FFD600]/40'
      : rank === 2
        ? 'text-[#E5E7EB] bg-white/[0.08] border-white/[0.2]'
        : 'text-[#F5B076] bg-amber-500/10 border-amber-400/30';
  return (
    <span
      className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 font-display font-bold text-[14px] tabular-nums ${tone}`}
    >
      #{rank}
    </span>
  );
}

function StudentActivityBadge({
  activity,
  language,
  nowMs,
}: {
  activity: ParentChildActivityStatus | undefined;
  language: 'en' | 'ar' | 'fr';
  nowMs: number;
}) {
  const info = formatStudentActivityStatus(activity, language, nowMs);
  return (
    <div
      className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] leading-snug"
      role="status"
      aria-live="polite"
    >
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          info.isActive
            ? 'bg-emerald-500 ring-2 ring-emerald-500/20'
            : 'bg-[#737373]'
        }`}
        aria-hidden="true"
      />
      <span
        className={
          info.isActive
            ? 'text-emerald-400 font-medium'
            : 'text-[#A3A3A3] font-medium'
        }
      >
        {info.label}
      </span>
      {info.detail && (
        <>
          <span className="text-[#525252]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#8E8E8E]">{info.detail}</span>
        </>
      )}
    </div>
  );
}

export function ParentDashboardScreen({
  user,
  initialTab = 'home',
  initialInviteToken = null,
  onConsumeInviteToken,
  onTabChange,
  onUserUpdated,
  onEditPersonalization,
  onLogout,
}: ParentDashboardScreenProps) {
  const { language } = useLanguage();
  const [activeTab, setActiveTab] = useState<ParentContentTab>(initialTab);
  const [overview, setOverview] = useState<ParentOverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [activityMap, setActivityMap] = useState<Record<string, ParentChildActivityStatus>>({});
  const [activityNowMs, setActivityNowMs] = useState<number>(() => Date.now());
  const serverOffsetMsRef = useRef<number>(0);

  const [selectedChildId, setSelectedChildId] = useState<string | null>(null);
  const [childSubtab, setChildSubtab] = useState<'overview' | 'assignments' | 'exams' | 'achievements'>('overview');
  const [childAssignments, setChildAssignments] = useState<ParentAssignmentItem[]>([]);
  const [assignmentFilter, setAssignmentFilter] = useState<string>('all');
  const [childExams, setChildExams] = useState<{
    releasedExams: ParentAssignmentItem[];
    upcomingOrPendingExams: ParentAssignmentItem[];
  }>({ releasedExams: [], upcomingOrPendingExams: [] });
  const [childDataLoading, setChildDataLoading] = useState(false);

  const [progressData, setProgressData] = useState<ParentProgressData | null>(null);
  const [progressFilterChildId, setProgressFilterChildId] = useState<string | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);

  const [connections, setConnections] = useState<ParentConnectionsData | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifLoading, setNotifLoading] = useState(false);
  const [pushPerm, setPushPerm] = useState(getPushPermissionState());

  const [connectModalOpen, setConnectModalOpen] = useState(Boolean(initialInviteToken));
  const [connectToken, setConnectToken] = useState<string | null>(initialInviteToken);
  const [detailModal, setDetailModal] = useState<{
    studentId: string;
    studentName: string;
    kind: ParentAssignmentKind;
    assignmentId: string;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<string | undefined>(undefined);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);

  useEffect(() => {
    if (initialInviteToken) {
      setConnectToken(initialInviteToken);
      setConnectModalOpen(true);
    }
  }, [initialInviteToken]);

  const switchTab = useCallback(
    (tab: ParentContentTab) => {
      setActiveTab(tab);
      onTabChange?.(tab);
    },
    [onTabChange],
  );

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    const res = await fetchParentOverview();
    setOverviewLoading(false);
    if (!res.ok) {
      setOverviewError(res.error);
      return;
    }
    setOverview(res.data);
  }, []);

  const loadConnections = useCallback(async () => {
    const res = await fetchParentConnections();
    if (res.ok) setConnections(res.data);
  }, []);

  const loadNotifications = useCallback(async () => {
    setNotifLoading(true);
    const res = await fetchNotifications();
    setNotifLoading(false);
    if (res.ok) {
      setNotifications(res.notifications);
      setUnreadCount(res.unreadCount);
      setNotifPrefs(res.preferences);
    }
  }, []);

  const loadProgress = useCallback(async (childId: string | null) => {
    setProgressLoading(true);
    const res = await fetchParentProgress(childId);
    setProgressLoading(false);
    if (res.ok) setProgressData(res.data);
  }, []);

  const loadChildDetails = useCallback(async (childId: string) => {
    setChildDataLoading(true);
    const [aRes, eRes] = await Promise.all([
      fetchChildAssignments(childId),
      fetchChildExams(childId),
    ]);
    setChildDataLoading(false);
    if (aRes.ok) setChildAssignments(aRes.assignments);
    if (eRes.ok) {
      setChildExams({
        releasedExams: eRes.releasedExams,
        upcomingOrPendingExams: eRes.upcomingOrPendingExams,
      });
    }
  }, []);

  const lastUnreadRef = useRef<number | null>(null);

  const refreshActivity = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const res = await fetchParentChildrenActivity();
    if (!res.ok) return;
    const serverMs = Date.parse(res.serverTime);
    if (Number.isFinite(serverMs)) {
      serverOffsetMsRef.current = serverMs - Date.now();
      setActivityNowMs(serverMs);
    } else {
      setActivityNowMs(Date.now() + serverOffsetMsRef.current);
    }
    const next: Record<string, ParentChildActivityStatus> = {};
    for (const item of res.children) {
      next[item.studentId] = {
        status: item.status,
        lastActiveAt: item.lastActiveAt,
      };
    }
    setActivityMap(next);
  }, []);

  const getChildActivity = useCallback(
    (child: ParentChildSummary): ParentChildActivityStatus | undefined =>
      activityMap[child.id] ?? child.activityStatus,
    [activityMap],
  );

  useEffect(() => {
    let cancelled = false;
    void loadOverview();
    void loadConnections();
    const refreshCount = async () => {
      const c = await fetchUnreadNotificationCount();
      if (!cancelled && typeof c === 'number') {
        if (lastUnreadRef.current !== null && c > lastUnreadRef.current) {
          playPathSound('notification');
        }
        lastUnreadRef.current = c;
        setUnreadCount(c);
      }
    };
    void refreshCount();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshCount();
      }
    }, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [loadOverview, loadConnections]);

  // Automatic presence polling for linked children only (no heavy overview reload)
  useEffect(() => {
    void refreshActivity();
    const pollInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void refreshActivity();
      }
    }, 25_000);

    const tickInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setActivityNowMs(Date.now() + serverOffsetMsRef.current);
      }
    }, 30_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void refreshActivity();
      }
    };

    const handleOnline = () => {
      if (document.visibilityState === 'visible') {
        void refreshActivity();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(pollInterval);
      window.clearInterval(tickInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshActivity]);

  useEffect(() => {
    if (activeTab === 'progress') {
      void loadProgress(progressFilterChildId);
    } else if (activeTab === 'notifications') {
      void loadNotifications();
      setPushPerm(getPushPermissionState());
    } else if (activeTab === 'profile') {
      void loadConnections();
    } else if (activeTab === 'children' && selectedChildId) {
      void loadChildDetails(selectedChildId);
    }
  }, [
    activeTab,
    progressFilterChildId,
    selectedChildId,
    loadProgress,
    loadNotifications,
    loadConnections,
    loadChildDetails,
  ]);

  useVoltActionRefresh(['notifications'], () => {
    if (activeTab === 'notifications') {
      void fetchNotifications().then((res) => {
        if (res.ok) {
          setNotifications(res.notifications);
          setUnreadCount(res.unreadCount);
          lastUnreadRef.current = res.unreadCount;
          setNotifPrefs(res.preferences);
        }
      });
      return;
    }
    void fetchUnreadNotificationCount().then((c) => {
      if (typeof c === 'number') {
        lastUnreadRef.current = c;
        setUnreadCount(c);
      }
    });
  });

  const selectedChild: ParentChildSummary | null = useMemo(() => {
    if (!overview || !selectedChildId) return null;
    return overview.children.find((c) => c.id === selectedChildId) ?? null;
  }, [overview, selectedChildId]);

  const openChildDashboard = (
    childId: string,
    subtab: 'overview' | 'assignments' | 'exams' | 'achievements' = 'overview',
  ) => {
    setSelectedChildId(childId);
    setChildSubtab(subtab);
    setAssignmentFilter('all');
    switchTab('children');
    void loadChildDetails(childId);
  };

  const handleOpenNotificationTarget = async (target: NotificationTarget, notifId?: string) => {
    if (notifId) {
      const res = await markNotificationRead(notifId);
      if (res.ok) {
        setUnreadCount(res.unreadCount);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notifId ? { ...n, isRead: true } : n)),
        );
      }
    }

    const section = target.section ?? '';
    if (section.startsWith('child:')) {
      const childId = section.slice('child:'.length);
      const childName =
        overview?.children.find((c) => c.id === childId)?.displayName ?? 'Your child';
      const itemId = target.itemId ?? '';
      if (
        (itemId.startsWith('homework:') ||
          itemId.startsWith('exam:') ||
          itemId.startsWith('smartmark:')) &&
        childId
      ) {
        const [kind, assignmentId] = itemId.split(':') as [ParentAssignmentKind, string];
        openChildDashboard(
          childId,
          target.subtab === 'exams' ? 'exams' : 'assignments',
        );
        setDetailModal({ studentId: childId, studentName: childName, kind, assignmentId });
        return;
      }
      if (target.subtab === 'achievements') {
        openChildDashboard(childId, 'achievements');
        return;
      }
      if (target.subtab === 'exams') {
        openChildDashboard(childId, 'exams');
        return;
      }
      openChildDashboard(childId, target.subtab === 'assignments' ? 'assignments' : 'overview');
      return;
    }
    if (section === 'children') {
      switchTab('children');
    }
  };

  const handleEnablePush = async () => {
    const state = await requestPushPermission(user.id);
    setPushPerm(state);
    if (state === 'granted') {
      const res = await updateNotificationPreferences({ pushEnabled: true });
      if (res.ok) setNotifPrefs(res.preferences);
    }
  };

  const handleCancelOrDisconnect = async (linkId: string) => {
    setBusyLinkId(linkId);
    const res = await cancelParentLink(linkId);
    setBusyLinkId(null);
    if (res.ok) {
      if (selectedChildId && connections?.approvedChildren.some((c) => c.linkId === linkId && c.studentId === selectedChildId)) {
        setSelectedChildId(null);
      }
      void loadConnections();
      void loadOverview();
    }
  };

  const handleLogout = async () => {
    setIsLoggingOut(true);
    await logoutAccount();
    setIsLoggingOut(false);
    onLogout();
  };

  const filteredAssignments = useMemo(() => {
    if (assignmentFilter === 'all') return childAssignments;
    if (assignmentFilter === 'low_mark') return childAssignments.filter((a) => a.isBelowThreshold);
    if (assignmentFilter === 'pending') {
      return childAssignments.filter(
        (a) => a.status === 'assigned' || a.status === 'in_progress' || a.status === 'overdue',
      );
    }
    return childAssignments.filter((a) => a.status === assignmentFilter);
  }, [childAssignments, assignmentFilter]);

  const hasChildren = (overview?.children.length ?? 0) > 0;

  return (
    <div className="min-h-[100dvh] w-full bg-[#080808] text-white pb-[88px]">
      {/* Clean single-row top bar */}
      <header className="sticky top-0 z-30 bg-[#080808]/92 backdrop-blur-md border-b border-white/[0.06]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-[56px] flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => switchTab('home')}
            className="flex items-center gap-2.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <span className="w-7 h-7 block">
              <PathIcon size="100%" transparent title="PATH" className="w-full h-full block" />
            </span>
            <span className="font-display font-brand-latin font-black text-[16px] tracking-[0.12em] text-white">
              PATH
            </span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label={tx(language, 'Search PATH', 'البحث في PATH')}
              className="min-w-[38px] min-h-[38px] rounded-xl bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-[#E5E5E5] cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setConnectToken(null);
                setConnectModalOpen(true);
              }}
              className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[12.5px] flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150"
            >
              <UserPlus className="w-3.5 h-3.5" strokeWidth={2.4} />
              <span>{tx(language, 'Connect Child', 'ربط ابن/ابنة')}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7 space-y-6">
        {/* ================= HOME TAB ================= */}
        {activeTab === 'home' && (
          <div className="space-y-6">
            <section className="space-y-1.5 text-start">
              <h1 className="font-display font-bold text-[clamp(1.65rem,4vw,2.25rem)] leading-[1.15] tracking-[-0.02em] rtl:tracking-normal text-white">
                {tx(language, 'Welcome, Parent!', 'مرحبًا بك!')}
              </h1>
              <p className="text-[14px] sm:text-[15px] text-[#9A9A9A]">
                {tx(
                  language,
                  "Stay connected with your children's learning journey.",
                  'ابقَ على اطلاع دائم برحلة أبنائك التعليمية.',
                )}
              </p>
            </section>

            {overviewError && (
              <div className="rounded-2xl bg-red-500/10 border border-red-400/25 px-4 py-3 text-[13px] text-red-200">
                {overviewError}
              </div>
            )}

            {overviewLoading && !overview ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-28 rounded-2xl bg-[#121212] border border-white/[0.06] animate-pulse"
                  />
                ))}
              </div>
            ) : !hasChildren ? (
              <section className="rounded-3xl bg-[#111111] border border-white/[0.08] p-7 sm:p-10 text-center space-y-5 shadow-[0_0_50px_rgba(255,214,0,0.04)]">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-[#FFD600]/10 border border-[#FFD600]/30 flex items-center justify-center">
                  <Users className="w-7 h-7 text-[#FFD600]" strokeWidth={2} />
                </div>
                <div className="max-w-md mx-auto space-y-2">
                  <h2 className="font-display font-bold text-[20px] text-white">
                    {tx(language, 'No connected children yet', 'لا يوجد أبناء مرتبطون بعد')}
                  </h2>
                  <p className="text-[14px] text-[#9A9A9A] leading-relaxed">
                    {tx(
                      language,
                      "Scan your child's QR code, enter their invitation code, or search their PATH username to send a connection request. Access begins only after they approve.",
                      'امسح رمز QR الخاص بابنك، أو أدخل رمز الدعوة، أو ابحث عن اسم مستخدم PATH لإرسال طلب ربط. يبدأ الوصول فقط بعد موافقته.',
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setConnectToken(null);
                    setConnectModalOpen(true);
                  }}
                  className="min-h-[48px] px-6 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] inline-flex items-center gap-2 cursor-pointer shadow-[0_0_24px_rgba(255,214,0,0.18)]"
                >
                  <Plus className="w-4 h-4" strokeWidth={2.5} />
                  <span>{tx(language, 'Connect Child', 'ربط ابن/ابنة')}</span>
                </button>
                {overview && overview.pendingConnectionsCount > 0 && (
                  <p className="text-[13px] text-[#FFD600]">
                    {tx(
                      language,
                      `${overview.pendingConnectionsCount} pending ${overview.pendingConnectionsCount === 1 ? 'request' : 'requests'} waiting for student approval.`,
                      `${overview.pendingConnectionsCount} طلبات بانتظار موافقة الطالب.`,
                    )}
                  </p>
                )}
              </section>
            ) : overview ? (
              <>
                {/* Summary KPI Strip */}
                <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 text-start">
                  <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-4 space-y-1">
                    <p className="text-[12px] text-[#8E8E8E]">{tx(language, 'Academic progress', 'التقدم الدراسي')}</p>
                    <p className="font-display font-bold text-[26px] leading-none text-[#FFD600] tabular-nums">
                      {overview.totals.overallAveragePercentage !== null
                        ? `${Math.round(overview.totals.overallAveragePercentage)}%`
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-4 space-y-1">
                    <p className="text-[12px] text-[#8E8E8E]">{tx(language, 'My children', 'أبنائي')}</p>
                    <p className="font-display font-bold text-[26px] leading-none text-white tabular-nums">
                      {overview.totals.connectedChildren}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-4 space-y-1">
                    <p className="text-[12px] text-[#8E8E8E]">{tx(language, 'Pending assignments', 'واجبات قيد الانتظار')}</p>
                    <p className="font-display font-bold text-[26px] leading-none text-white tabular-nums">
                      {overview.totals.pendingAssignments}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-4 space-y-1">
                    <p className="text-[12px] text-[#8E8E8E]">{tx(language, 'Results below 50%', 'نتائج أقل من 50%')}</p>
                    <p
                      className={`font-display font-bold text-[26px] leading-none tabular-nums ${
                        overview.totals.lowMarkAlerts > 0 ? 'text-red-300' : 'text-white'
                      }`}
                    >
                      {overview.totals.lowMarkAlerts}
                    </p>
                  </div>
                </section>

                {/* My Children Row */}
                <section className="space-y-3 text-start">
                  <div className="flex items-center justify-between gap-4">
                    <h2 className="font-display font-bold text-[18px] text-white">
                      {t(language, 'navMyChildren')}
                    </h2>
                    <button
                      type="button"
                      onClick={() => switchTab('children')}
                      className="text-[13px] font-medium text-[#FFD600] hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <span>{tx(language, 'View all', 'عرض الكل')}</span>
                      <ChevronRight className="w-4 h-4 rtl:rotate-180" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {overview.children.map((child) => (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => openChildDashboard(child.id, 'overview')}
                        className="text-start rounded-2xl bg-[#121212] hover:bg-[#171717] border border-white/[0.08] hover:border-[#FFD600]/35 p-4 space-y-3.5 cursor-pointer transition-all duration-150"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <UserAvatarCircle name={child.displayName} avatarUrl={child.avatarUrl} size="md" />
                            <div className="min-w-0">
                              <p className="font-display font-bold text-[15px] text-white truncate" dir="auto">
                                {child.displayName}
                              </p>
                              <p className="text-[12px] text-[#8E8E8E] truncate">
                                <span className="path-ltr">@{child.username}</span> · {child.classroomsCount}{' '}
                                {tx(
                                  language,
                                  child.classroomsCount === 1 ? 'class' : 'classes',
                                  child.classroomsCount === 1 ? 'فصل' : 'فصول',
                                  child.classroomsCount === 1 ? 'classe' : 'classes',
                                )}
                              </p>
                              <div className="mt-1">
                                <StudentActivityBadge
                                  activity={getChildActivity(child)}
                                  language={language}
                                  nowMs={activityNowMs}
                                />
                              </div>
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 text-[#737373] shrink-0 rtl:rotate-180" />
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-white/[0.06] text-start">
                          <div>
                            <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Average', 'المتوسط')}</p>
                            <p className="font-display font-bold text-[15px] text-[#FFD600] tabular-nums">
                              {child.averagePercentage !== null ? `${Math.round(child.averagePercentage)}%` : '—'}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Pending', 'قيد الانتظار')}</p>
                            <p className="font-display font-bold text-[15px] text-white tabular-nums">
                              {child.pendingAssignmentsCount}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Points', 'النقاط')}</p>
                            <p className="font-display font-bold text-[15px] text-white tabular-nums">
                              {child.totalPathPoints.toLocaleString('en-US')}
                            </p>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>

                {/* Two-column main grid */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-start">
                  {/* Recent Results */}
                  <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-display font-bold text-[16px] text-white">
                        {tx(language, 'Recent Results', 'أحدث النتائج')}
                      </h2>
                      <button
                        type="button"
                        onClick={() => switchTab('progress')}
                        className="text-[12px] font-medium text-[#FFD600] hover:underline cursor-pointer"
                      >
                        {tx(language, 'See progress', 'عرض التقدم')}
                      </button>
                    </div>
                    {overview.recentResults.length > 0 ? (
                      <div className="divide-y divide-white/[0.06]">
                        {overview.recentResults.map((res) => (
                          <button
                            key={`${res.studentId}-${res.kind}-${res.id}`}
                            type="button"
                            onClick={() =>
                              setDetailModal({
                                studentId: res.studentId,
                                studentName: res.studentName,
                                kind: res.kind,
                                assignmentId: res.id,
                              })
                            }
                            className="w-full py-3 flex items-center justify-between gap-3 text-start hover:bg-white/[0.02] rounded-lg px-1 cursor-pointer transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="text-[14px] font-medium text-white truncate" dir="auto">{res.title}</p>
                              <p className="text-[12px] text-[#8E8E8E] truncate" dir="auto">
                                {res.studentName} · {res.subject} · {res.assignmentTypeLabel}
                              </p>
                            </div>
                            <div className="text-end shrink-0 tabular-nums">
                              <p
                                className={`font-display font-bold text-[15px] ${
                                  res.isBelowThreshold ? 'text-red-300' : 'text-[#FFD600]'
                                }`}
                              >
                                {res.percentage !== null ? `${Math.round(res.percentage)}%` : '—'}
                              </p>
                              <p className="text-[11px] text-[#8E8E8E] path-ltr">
                                {res.marksObtained}/{res.totalMarks}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[13px] text-[#8E8E8E] py-4">
                        {tx(
                          language,
                          'No released results yet. Graded assignments and released exams will appear here automatically.',
                          'لا توجد نتائج منشورة بعد. ستظهر الواجبات المصححة والامتحانات المنشورة هنا تلقائيًا.',
                        )}
                      </p>
                    )}
                  </section>

                  {/* Important Notifications */}
                  <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-display font-bold text-[16px] text-white">
                        {tx(language, 'Important Notifications', 'أهم الإشعارات')}
                      </h2>
                      <button
                        type="button"
                        onClick={() => switchTab('notifications')}
                        className="text-[12px] font-medium text-[#FFD600] hover:underline cursor-pointer"
                      >
                        {tx(language, 'Open all', 'عرض الكل')}
                      </button>
                    </div>
                    {overview.recentNotifications.length > 0 ? (
                      <div className="divide-y divide-white/[0.06]">
                        {overview.recentNotifications.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => void handleOpenNotificationTarget(n.target, n.id)}
                            className="w-full py-3 flex items-start justify-between gap-3 text-start hover:bg-white/[0.02] rounded-lg px-1 cursor-pointer transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="text-[13.5px] font-semibold text-white truncate" dir="auto">
                                {n.title}
                              </p>
                              <p className="mt-0.5 text-[12px] text-[#9A9A9A] line-clamp-2" dir="auto">
                                {n.message}
                              </p>
                            </div>
                            <span className="text-[11px] text-[#737373] shrink-0 tabular-nums">
                              {formatRelativeTimeLocalized(n.createdAt, language)}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[13px] text-[#8E8E8E] py-4">
                        {tx(
                          language,
                          "You're all caught up. Alerts for new assignments, exams, grades under 50%, and top-three rankings will show here.",
                          'لا توجد إشعارات جديدة. ستظهر هنا تنبيهات الواجبات الجديدة والامتحانات والدرجات الأقل من 50% والمراكز الثلاثة الأولى.',
                        )}
                      </p>
                    )}
                  </section>
                </div>

                {/* Recent Achievements */}
                <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4 text-start">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-display font-bold text-[16px] text-white flex items-center gap-2">
                      <Trophy className="w-4 h-4 text-[#FFD600]" />
                      <span>{tx(language, 'Recent Achievements', 'أحدث الإنجازات')}</span>
                    </h2>
                  </div>
                  {overview.recentAchievements.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {overview.recentAchievements.map((ach) => (
                        <button
                          key={ach.id}
                          type="button"
                          onClick={() => {
                            if (ach.studentId) openChildDashboard(ach.studentId, 'achievements');
                          }}
                          className="rounded-2xl bg-[#16150C] border border-[#FFD600]/25 hover:border-[#FFD600]/50 p-3.5 flex items-center gap-3 text-start cursor-pointer transition-colors"
                        >
                          <RankBadge rank={ach.rankPosition} />
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-semibold text-white truncate" dir="auto">
                              {ach.studentName} · {formatOrdinal(ach.rankPosition, language)}
                            </p>
                            <p className="text-[12px] text-[#A3A3A3] truncate" dir="auto">
                              {ach.leaderboardName} · {ach.points} {tx(language, 'pts', 'نقطة')}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#8E8E8E]">
                      {tx(
                        language,
                        'When a connected child reaches 1st, 2nd, or 3rd place on a Classroom Summit leaderboard, the achievement will be recorded and celebrated here.',
                        'عندما يحقق أحد أبنائك المرتبطين المركز الأول أو الثاني أو الثالث في قائمة قمة الفصل، سيُسجَّل الإنجاز ويُحتفى به هنا.',
                      )}
                    </p>
                  )}
                </section>

                <WeeklyParentReportPanel
                  childrenList={overview.children.map((c) => ({ id: c.id, displayName: c.displayName }))}
                />
                <AchievementsPanel />
              </>
            ) : null}
          </div>
        )}

        {/* ================= MY CHILDREN TAB ================= */}
        {activeTab === 'children' && (
          <div className="space-y-6 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display font-bold text-[24px] text-white">
                  {t(language, 'navMyChildren')}
                </h1>
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    language,
                    'Switch between connected children to monitor assignments, exams, and rankings.',
                    'بدّل بين الأبناء المرتبطين لمتابعة الواجبات والامتحانات والترتيب.',
                  )}
                </p>
              </div>
              {overview && overview.children.length > 0 && selectedChild && (
                <BackButton
                  onClick={() => setSelectedChildId(null)}
                  showLabel
                  label={tx(language, 'All children', 'جميع الأبناء', 'Tous les enfants')}
                  className="bg-white/[0.06] hover:bg-white/[0.12] px-3.5 text-white"
                />
              )}
            </div>

            {!overview || overview.children.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-8 text-center space-y-4">
                <p className="text-[14px] text-[#A3A3A3]">
                  {tx(
                    language,
                    'No connected children yet. Send a request using QR code, invitation code, or username.',
                    'لا يوجد أبناء مرتبطون بعد. أرسل طلب ربط باستخدام رمز QR أو رمز الدعوة أو اسم المستخدم.',
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setConnectToken(null);
                    setConnectModalOpen(true);
                  }}
                  className="min-h-[44px] px-5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[14px] cursor-pointer"
                >
                  {tx(language, 'Connect Child', 'ربط ابن/ابنة')}
                </button>
              </div>
            ) : !selectedChild ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {overview.children.map((child) => (
                  <div
                    key={child.id}
                    className="rounded-2xl bg-[#121212] border border-white/[0.08] p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatarCircle name={child.displayName} avatarUrl={child.avatarUrl} size="md" />
                        <div className="min-w-0">
                          <h2 className="font-display font-bold text-[17px] text-white truncate" dir="auto">
                            {child.displayName}
                          </h2>
                          <p className="text-[12px] text-[#8E8E8E] truncate">
                            <span className="path-ltr">@{child.username}</span> · {child.classroomsCount}{' '}
                            {tx(language, 'classrooms', 'فصول', 'classes')}
                          </p>
                          <div className="mt-1">
                            <StudentActivityBadge
                              activity={getChildActivity(child)}
                              language={language}
                              nowMs={activityNowMs}
                            />
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openChildDashboard(child.id, 'overview')}
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[12.5px] whitespace-nowrap cursor-pointer"
                      >
                        {tx(language, 'Open', 'فتح')}
                      </button>
                    </div>

                    <div className="grid grid-cols-4 gap-2 pt-3 border-t border-white/[0.06] text-start">
                      <div>
                        <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Progress', 'التقدم')}</p>
                        <p className="font-display font-bold text-[15px] text-[#FFD600] tabular-nums">
                          {child.averagePercentage !== null ? `${Math.round(child.averagePercentage)}%` : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Pending', 'قيد الانتظار')}</p>
                        <p className="font-display font-bold text-[15px] text-white tabular-nums">
                          {child.pendingAssignmentsCount}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Exams', 'الامتحانات')}</p>
                        <p className="font-display font-bold text-[15px] text-white tabular-nums">
                          {child.recentExamResults.length}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Top 3', 'الأوائل')}</p>
                        <p className="font-display font-bold text-[15px] text-white tabular-nums">
                          {child.achievements.length}
                        </p>
                      </div>
                    </div>

                    {child.recentExamResults.length > 0 && (
                      <div className="text-[12px] text-[#A3A3A3] pt-1">
                        {tx(language, 'Latest exam:', 'أحدث امتحان:')}{' '}
                        <span className="text-white" dir="auto">{child.recentExamResults[0].title}</span>{' '}
                        ({Math.round(child.recentExamResults[0].percentage ?? 0)}%)
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              /* Individual Child Dashboard */
              <div className="space-y-5">
                {/* Quick Child Switcher */}
                {overview.children.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {overview.children.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => openChildDashboard(c.id, childSubtab)}
                        className={`min-h-[38px] px-3.5 rounded-xl text-[13px] font-medium whitespace-nowrap shrink-0 cursor-pointer border transition-colors ${
                          c.id === selectedChild.id
                            ? 'bg-[#FFD600] text-black border-[#FFD600] font-display font-bold'
                            : 'bg-[#141414] text-[#D4D4D4] border-white/[0.08] hover:border-white/[0.2]'
                        }`}
                      >
                        <span dir="auto">{c.displayName}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <UserAvatarCircle name={selectedChild.displayName} avatarUrl={selectedChild.avatarUrl} size="lg" />
                    <div className="min-w-0">
                      <h2 className="font-display font-bold text-[22px] text-white truncate" dir="auto">
                        {selectedChild.displayName}
                      </h2>
                      <p className="text-[13px] text-[#8E8E8E]">
                        <span className="path-ltr">@{selectedChild.username}</span> · {selectedChild.classroomsCount}{' '}
                        {tx(language, 'classrooms', 'فصول', 'classes')} ·{' '}
                        <span className="text-[#FFD600] font-semibold tabular-nums">
                          {selectedChild.totalPathPoints.toLocaleString('en-US')} {tx(language, 'pts', 'نقطة', 'pts')}
                        </span>
                      </p>
                      <div className="mt-1.5">
                        <StudentActivityBadge
                          activity={getChildActivity(selectedChild)}
                          language={language}
                          nowMs={activityNowMs}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-5 text-start">
                    <div>
                      <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Average', 'المتوسط')}</p>
                      <p className="font-display font-bold text-[20px] text-[#FFD600] tabular-nums">
                        {selectedChild.averagePercentage !== null ? `${Math.round(selectedChild.averagePercentage)}%` : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Pending', 'قيد الانتظار')}</p>
                      <p className="font-display font-bold text-[20px] text-white tabular-nums">
                        {selectedChild.pendingAssignmentsCount}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#8E8E8E]">{tx(language, 'Below 50%', 'أقل من 50%')}</p>
                      <p className={`font-display font-bold text-[20px] tabular-nums ${selectedChild.lowMarkCount > 0 ? 'text-red-300' : 'text-white'}`}>
                        {selectedChild.lowMarkCount}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Child Sub-tabs */}
                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#141414] border border-white/[0.06] overflow-x-auto">
                  {(
                    [
                      ['overview', tx(language, 'Overview', 'نظرة عامة')],
                      ['assignments', t(language, 'navAssignments')],
                      ['exams', tx(language, 'Exams', 'الامتحانات')],
                      ['achievements', tx(language, 'Achievements', 'الإنجازات')],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setChildSubtab(id)}
                      className={`min-h-[38px] px-4 rounded-lg text-[13px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        childSubtab === id
                          ? 'bg-[#FFD600] text-black font-display font-bold'
                          : 'text-[#A3A3A3] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {childDataLoading ? (
                  <p className="text-[13px] text-[#8E8E8E] py-4">
                    {tx(language, 'Loading child records…', 'جارٍ تحميل السجلات…')}
                  </p>
                ) : childSubtab === 'overview' ? (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-3">
                      <h3 className="font-display font-bold text-[15px] text-white flex items-center gap-2">
                        <BookOpen className="w-4 h-4 text-[#FFD600]" />
                        <span>{tx(language, 'Classroom standings', 'الترتيب في الفصول')}</span>
                      </h3>
                      {selectedChild.standings.length > 0 ? (
                        <div className="divide-y divide-white/[0.06]">
                          {selectedChild.standings.map((st) => (
                            <div key={st.classroomId} className="py-2.5 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-[14px] font-medium text-white truncate" dir="auto">{st.classroomName}</p>
                                <p className="text-[12px] text-[#8E8E8E]" dir="auto">
                                  {st.subject || tx(language, 'Classroom', 'فصل دراسي')} · {st.totalStudents}{' '}
                                  {tx(language, 'students', 'طالب')}
                                </p>
                              </div>
                              <div className="text-end shrink-0 tabular-nums">
                                <p className={`text-[14px] font-display font-bold ${st.isTopThree ? 'text-[#FFD600]' : 'text-white'}`}>
                                  {st.rank !== null ? formatOrdinal(st.rank, language) : tx(language, 'Unranked', 'غير مصنّف')}
                                </p>
                                <p className="text-[11px] text-[#8E8E8E]">
                                  {st.totalPoints} {tx(language, 'pts', 'نقطة')}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[13px] text-[#8E8E8E]">
                          {tx(language, 'Not enrolled in any classrooms yet.', 'غير مسجل في أي فصل بعد.')}
                        </p>
                      )}
                    </div>

                    <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-3">
                      <h3 className="font-display font-bold text-[15px] text-white flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-red-300" />
                        <span>{tx(language, 'Recent alerts & pending', 'التنبيهات والمهام المعلقة')}</span>
                      </h3>
                      {childAssignments.filter((a) => a.isBelowThreshold || a.status === 'overdue').length > 0 ? (
                        <div className="divide-y divide-white/[0.06]">
                          {childAssignments
                            .filter((a) => a.isBelowThreshold || a.status === 'overdue')
                            .slice(0, 6)
                            .map((a) => (
                              <button
                                key={`${a.kind}-${a.id}`}
                                type="button"
                                onClick={() =>
                                  setDetailModal({
                                    studentId: selectedChild.id,
                                    studentName: selectedChild.displayName,
                                    kind: a.kind,
                                    assignmentId: a.id,
                                  })
                                }
                                className="w-full py-2.5 flex items-center justify-between gap-3 text-start cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <p className="text-[13.5px] font-medium text-white truncate" dir="auto">{a.title}</p>
                                  <p className="text-[12px] text-[#8E8E8E] truncate" dir="auto">
                                    {a.subject} · {a.isBelowThreshold ? tx(language, 'Below 50%', 'أقل من 50%') : tx(language, 'Overdue', 'متأخر')}
                                  </p>
                                </div>
                                <span className="text-[13px] font-display font-bold text-red-300 shrink-0 tabular-nums">
                                  {a.isBelowThreshold ? `${Math.round(a.percentage ?? 0)}%` : formatShortDate(a.deadline, language)}
                                </span>
                              </button>
                            ))}
                        </div>
                      ) : (
                        <p className="text-[13px] text-[#8E8E8E]">
                          {tx(
                            language,
                            'No overdue assignments or results below 50%.',
                            'لا توجد واجبات متأخرة أو نتائج أقل من 50%.',
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                ) : childSubtab === 'assignments' ? (
                  <div className="space-y-4">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                      {(
                        [
                          ['all', tx(language, 'All', 'الكل')],
                          ['pending', tx(language, 'Pending', 'قيد الانتظار')],
                          ['submitted', tx(language, 'Submitted', 'تم التسليم')],
                          ['pending_manual_review', tx(language, 'Pending Review', 'بانتظار المراجعة')],
                          ['marked', tx(language, 'Marked', 'تم التصحيح')],
                          ['overdue', tx(language, 'Overdue', 'متأخر')],
                          ['low_mark', tx(language, 'Below 50%', 'أقل من 50%')],
                        ] as const
                      ).map(([fId, fLabel]) => (
                        <button
                          key={fId}
                          type="button"
                          onClick={() => setAssignmentFilter(fId)}
                          className={`min-h-[34px] px-3 rounded-lg text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer border transition-colors ${
                            assignmentFilter === fId
                              ? 'bg-white text-black border-white font-semibold'
                              : 'bg-[#141414] text-[#A3A3A3] border-white/[0.08] hover:text-white'
                          }`}
                        >
                          {fLabel}
                        </button>
                      ))}
                    </div>

                    {filteredAssignments.length > 0 ? (
                      <div className="divide-y divide-white/[0.07] rounded-2xl bg-[#111111] border border-white/[0.08]">
                        {filteredAssignments.map((a) => (
                          <button
                            key={`${a.kind}-${a.id}`}
                            type="button"
                            onClick={() =>
                              setDetailModal({
                                studentId: selectedChild.id,
                                studentName: selectedChild.displayName,
                                kind: a.kind,
                                assignmentId: a.id,
                              })
                            }
                            className="w-full p-4 flex items-center justify-between gap-4 text-start hover:bg-white/[0.02] cursor-pointer transition-colors"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-[14.5px] font-semibold text-white truncate" dir="auto">{a.title}</p>
                              <p className="text-[12px] text-[#8E8E8E] truncate" dir="auto">
                                {a.subject} · {a.classroomName} · {a.assignmentTypeLabel}
                              </p>
                              <p className="text-[12px] text-[#A3A3A3]">
                                <span
                                  className={
                                    a.isBelowThreshold || a.status === 'overdue'
                                      ? 'text-red-300 font-medium'
                                      : a.status === 'marked'
                                        ? 'text-[#FFD600] font-medium'
                                        : 'text-[#D4D4D4]'
                                  }
                                >
                                  {getStatusLabel(a.status, language)}
                                </span>
                                {tx(language, ' · Due ', ' · الاستحقاق: ')}
                                {formatShortDate(a.deadline, language)}
                                {a.hasFeedback ? tx(language, ' · Feedback available', ' · توجد ملاحظات') : ''}
                              </p>
                            </div>
                            <div className="text-end shrink-0 tabular-nums">
                              {a.isResultReleased && a.marksObtained !== null ? (
                                <>
                                  <p
                                    className={`font-display font-bold text-[16px] ${
                                      a.isBelowThreshold ? 'text-red-300' : 'text-[#FFD600]'
                                    }`}
                                  >
                                    {a.percentage !== null ? `${Math.round(a.percentage)}%` : '—'}
                                  </p>
                                  <p className="text-[11px] text-[#8E8E8E] path-ltr">
                                    {a.marksObtained}/{a.totalMarks}
                                  </p>
                                </>
                              ) : (
                                <p className="text-[12px] text-[#8E8E8E]">
                                  {a.totalMarks !== null
                                    ? tx(language, `${a.totalMarks} marks`, `${a.totalMarks} درجة`)
                                    : '—'}
                                </p>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[13px] text-[#8E8E8E] rounded-2xl bg-[#111111] border border-white/[0.08] p-6 text-center">
                        {tx(language, 'No assignments match this filter.', 'لا توجد واجبات تطابق هذا الفلتر.')}
                      </p>
                    )}
                  </div>
                ) : childSubtab === 'exams' ? (
                  <div className="space-y-5">
                    <div className="space-y-3">
                      <h3 className="font-display font-bold text-[15px] text-white flex items-center gap-2">
                        <GraduationCap className="w-4 h-4 text-[#FFD600]" />
                        <span>{tx(language, 'Released examination results', 'نتائج الامتحانات المنشورة')}</span>
                      </h3>
                      {childExams.releasedExams.length > 0 ? (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                          {childExams.releasedExams.map((ex) => (
                            <button
                              key={`${ex.kind}-${ex.id}`}
                              type="button"
                              onClick={() =>
                                setDetailModal({
                                  studentId: selectedChild.id,
                                  studentName: selectedChild.displayName,
                                  kind: ex.kind,
                                  assignmentId: ex.id,
                                })
                              }
                              className="rounded-2xl bg-[#121212] hover:bg-[#171717] border border-white/[0.08] p-4 text-start space-y-2.5 cursor-pointer transition-colors"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="font-display font-bold text-[15px] text-white truncate" dir="auto">{ex.title}</p>
                                  <p className="text-[12px] text-[#8E8E8E]" dir="auto">
                                    {ex.subject} · {formatShortDate(ex.releasedAt ?? ex.deadline, language)}
                                  </p>
                                </div>
                                <span
                                  className={`font-display font-bold text-[20px] shrink-0 tabular-nums ${
                                    ex.isBelowThreshold ? 'text-red-300' : 'text-[#FFD600]'
                                  }`}
                                >
                                  {Math.round(ex.percentage ?? 0)}%
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-[12px] text-[#A3A3A3] pt-2 border-t border-white/[0.06]">
                                <span className="tabular-nums path-ltr">
                                  {tx(language, 'Marks:', 'الدرجة:')} {ex.marksObtained} / {ex.totalMarks}
                                </span>
                                <span>
                                  {ex.hasFeedback
                                    ? tx(language, 'View feedback', 'عرض الملاحظات')
                                    : tx(language, 'Details', 'التفاصيل')}
                                </span>
                              </div>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[13px] text-[#8E8E8E] rounded-2xl bg-[#111111] border border-white/[0.08] p-5">
                          {tx(language, 'No released examination results yet.', 'لا توجد نتائج امتحانات منشورة بعد.')}
                        </p>
                      )}
                    </div>

                    {childExams.upcomingOrPendingExams.length > 0 && (
                      <div className="space-y-3">
                        <h3 className="font-display font-semibold text-[14px] text-[#9A9A9A] flex items-center gap-2">
                          <CalendarClock className="w-4 h-4" />
                          <span>{tx(language, 'Upcoming or awaiting release', 'قادمة أو بانتظار إعلان النتيجة')}</span>
                        </h3>
                        <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#111111] border border-white/[0.08]">
                          {childExams.upcomingOrPendingExams.map((ex) => (
                            <div key={`${ex.kind}-${ex.id}`} className="p-3.5 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-[14px] font-medium text-white truncate" dir="auto">{ex.title}</p>
                                <p className="text-[12px] text-[#8E8E8E]" dir="auto">
                                  {ex.subject} · {getStatusLabel(ex.status, language)}
                                </p>
                              </div>
                              <span className="text-[12px] text-[#8E8E8E] shrink-0 tabular-nums">
                                {formatShortDate(ex.deadline, language)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Child Achievements tab */
                  <div className="space-y-4">
                    {selectedChild.achievements.length > 0 ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {selectedChild.achievements.map((ach) => (
                          <div
                            key={ach.id}
                            className="rounded-2xl bg-[#16150C] border border-[#FFD600]/30 p-4 flex items-center gap-3.5"
                          >
                            <RankBadge rank={ach.rankPosition} />
                            <div className="min-w-0">
                              <p className="font-display font-bold text-[15px] text-white">
                                {formatOrdinal(ach.rankPosition, language)}
                              </p>
                              <p className="text-[13px] text-[#D4D4D4] truncate" dir="auto">
                                {ach.leaderboardName}
                              </p>
                              <p className="text-[12px] text-[#8E8E8E] tabular-nums">
                                {ach.points} {tx(language, 'pts', 'نقطة')} · {formatShortDate(ach.achievedAt, language)}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-6 text-center space-y-2">
                        <Award className="w-7 h-7 text-[#FFD600] mx-auto" />
                        <p className="text-[14px] font-medium text-white">
                          {tx(language, 'No top-three achievements recorded yet', 'لا توجد إنجازات في المراكز الثلاثة الأولى بعد')}
                        </p>
                        <p className="text-[13px] text-[#8E8E8E]">
                          {tx(
                            language,
                            'Positions 1st, 2nd, and 3rd on Classroom Summit leaderboards will appear here automatically.',
                            'ستظهر المراكز الأول والثاني والثالث في قوائم قمة الفصل هنا تلقائيًا.',
                          )}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================= PROGRESS TAB ================= */}
        {activeTab === 'progress' && (
          <div className="space-y-6 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display font-bold text-[24px] text-white">
                  {tx(language, 'Academic Progress', 'التقدم الأكاديمي')}
                </h1>
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    language,
                    'Released marks, examination trends, and subject performance across connected children.',
                    'الدرجات المنشورة واتجاهات الامتحانات والأداء حسب المادة لجميع الأبناء المرتبطين.',
                  )}
                </p>
              </div>
              {progressData && progressData.children.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  <button
                    type="button"
                    onClick={() => setProgressFilterChildId(null)}
                    className={`min-h-[36px] px-3.5 rounded-xl text-[12.5px] font-medium cursor-pointer whitespace-nowrap border ${
                      progressFilterChildId === null
                        ? 'bg-[#FFD600] text-black border-[#FFD600] font-display font-bold'
                        : 'bg-[#141414] text-[#A3A3A3] border-white/[0.08]'
                    }`}
                  >
                    {tx(language, 'All children', 'جميع الأبناء')}
                  </button>
                  {progressData.children.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setProgressFilterChildId(c.id)}
                      className={`min-h-[36px] px-3.5 rounded-xl text-[12.5px] font-medium cursor-pointer whitespace-nowrap border ${
                        progressFilterChildId === c.id
                          ? 'bg-[#FFD600] text-black border-[#FFD600] font-display font-bold'
                          : 'bg-[#141414] text-[#A3A3A3] border-white/[0.08]'
                      }`}
                    >
                      <span dir="auto">{c.displayName}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {progressLoading && !progressData ? (
              <p className="text-[13px] text-[#8E8E8E]">{tx(language, 'Loading progress…', 'جارٍ تحميل التقدم…')}</p>
            ) : !progressData || progressData.children.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-8 text-center space-y-3">
                <p className="text-[14px] text-[#A3A3A3]">
                  {tx(
                    language,
                    'Connect a child to start tracking released results and academic progress.',
                    'اربط ابنًا/ابنة لبدء متابعة النتائج المنشورة والتقدم الأكاديمي.',
                  )}
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  <section className="lg:col-span-2 rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-3">
                    <h2 className="font-display font-bold text-[16px] text-white">
                      {tx(language, 'Results trend', 'اتجاه النتائج')}
                    </h2>
                    <ResultTrendChart points={progressData.trendPoints} />
                  </section>

                  <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4">
                    <h2 className="font-display font-bold text-[16px] text-white">
                      {tx(language, 'Subject averages', 'متوسط المواد')}
                    </h2>
                    <SubjectProgressBars subjects={progressData.subjectBreakdown} />
                  </section>
                </div>

                {/* Examination Results section */}
                <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4">
                  <h2 className="font-display font-bold text-[16px] text-white flex items-center gap-2">
                    <GraduationCap className="w-4 h-4 text-[#FFD600]" />
                    <span>{tx(language, 'Examination Results', 'نتائج الامتحانات')}</span>
                  </h2>
                  {progressData.examResults.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                      {progressData.examResults.map((ex) => (
                        <button
                          key={`${ex.studentId}-${ex.kind}-${ex.id}`}
                          type="button"
                          onClick={() =>
                            setDetailModal({
                              studentId: ex.studentId,
                              studentName: ex.studentName,
                              kind: ex.kind,
                              assignmentId: ex.id,
                            })
                          }
                          className="rounded-2xl bg-[#161616] hover:bg-[#1C1C1C] border border-white/[0.08] p-4 text-start space-y-2 cursor-pointer transition-colors"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[14px] font-semibold text-white truncate" dir="auto">{ex.title}</p>
                              <p className="text-[12px] text-[#8E8E8E] truncate" dir="auto">
                                {ex.studentName} · {ex.subject}
                              </p>
                            </div>
                            <span
                              className={`font-display font-bold text-[18px] shrink-0 tabular-nums ${
                                ex.isBelowThreshold ? 'text-red-300' : 'text-[#FFD600]'
                              }`}
                            >
                              {Math.round(ex.percentage ?? 0)}%
                            </span>
                          </div>
                          <p className="text-[12px] text-[#A3A3A3] tabular-nums">
                            <span className="path-ltr">{ex.marksObtained}/{ex.totalMarks}</span> · {formatShortDate(ex.releasedAt ?? ex.deadline, language)}
                          </p>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#8E8E8E]">
                      {tx(
                        language,
                        'Released examination results will appear here once teachers publish grades.',
                        'ستظهر نتائج الامتحانات هنا بمجرد نشر الدرجات من المعلمين.',
                      )}
                    </p>
                  )}
                </section>

                {/* Top 3 Leaderboard Achievements */}
                <section className="rounded-2xl bg-[#111111] border border-white/[0.08] p-5 space-y-4">
                  <h2 className="font-display font-bold text-[16px] text-white flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-[#FFD600]" />
                    <span>{tx(language, 'Top Three Achievements', 'إنجازات المراكز الثلاثة الأولى')}</span>
                  </h2>
                  {progressData.achievements.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {progressData.achievements.map((ach) => (
                        <div
                          key={ach.id}
                          className="rounded-2xl bg-[#16150C] border border-[#FFD600]/25 p-3.5 flex items-center gap-3"
                        >
                          <RankBadge rank={ach.rankPosition} />
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-semibold text-white truncate" dir="auto">
                              {ach.studentName} · {formatOrdinal(ach.rankPosition, language)}
                            </p>
                            <p className="text-[12px] text-[#A3A3A3] truncate" dir="auto">
                              {ach.leaderboardName} · {ach.points} {tx(language, 'pts', 'نقطة')}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#8E8E8E]">
                      {tx(language, 'No top-three leaderboard achievements yet.', 'لا توجد إنجازات في المراكز الثلاثة الأولى بعد.')}
                    </p>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {/* ================= NOTIFICATIONS TAB ================= */}
        {activeTab === 'notifications' && (
          <div className="space-y-5 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display font-bold text-[24px] text-white">
                  {t(language, 'navNotifications')}
                </h1>
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    language,
                    'Assignments, deadlines, results, under-50% alerts, and top-three achievements.',
                    'الواجبات والمواعيد والنتائج وتنبيهات الدرجات أقل من 50% وإنجازات المراكز الثلاثة الأولى.',
                  )}
                </p>
              </div>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await markAllNotificationsRead();
                    if (res.ok) {
                      setUnreadCount(0);
                      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
                    }
                  }}
                  className="min-h-[38px] px-3.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-[12.5px] font-medium text-white cursor-pointer"
                >
                  {tx(language, 'Mark all read', 'تحديد الكل كمقروء')}
                </button>
              )}
            </div>

            {pushPerm !== 'granted' && pushPerm !== 'unsupported' && (
              <div className="rounded-2xl bg-[#16150C] border border-[#FFD600]/30 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Bell className="w-5 h-5 text-[#FFD600] shrink-0" />
                  <p className="text-[13px] text-[#E8DFB0]">
                    {tx(
                      language,
                      'Enable notifications for instant alerts when marks are released or your child reaches the top three.',
                      'فعّل الإشعارات لتلقّي تنبيهات فورية عند إعلان الدرجات أو وصول ابنك للمراكز الثلاثة الأولى.',
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleEnablePush()}
                  className="min-h-[38px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] whitespace-nowrap cursor-pointer"
                >
                  {tx(language, 'Enable alerts', 'تفعيل التنبيهات')}
                </button>
              </div>
            )}

            {notifPrefs && !notifPrefs.pushEnabled && pushPerm === 'granted' && (
              <div className="rounded-2xl bg-[#121212] border border-white/[0.08] p-4 flex items-center justify-between gap-3">
                <p className="text-[13px] text-[#A3A3A3]">
                  {tx(
                    language,
                    'Browser permission granted. Turn on push delivery in Notification settings to receive device alerts.',
                    'تم منح إذن المتصفح. فعّل إشعارات الجهاز من إعدادات الإشعارات لتلقّي التنبيهات.',
                  )}
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await updateNotificationPreferences({ pushEnabled: true });
                    if (res.ok) setNotifPrefs(res.preferences);
                  }}
                  className="min-h-[36px] px-3.5 rounded-lg bg-[#FFD600] text-black font-display font-bold text-[12px] cursor-pointer whitespace-nowrap"
                >
                  {tx(language, 'Turn on', 'تفعيل')}
                </button>
              </div>
            )}

            {notifLoading && notifications.length === 0 ? (
              <p className="text-[13px] text-[#8E8E8E]">
                {tx(language, 'Loading notifications…', 'جارٍ تحميل الإشعارات…')}
              </p>
            ) : notifications.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-white/[0.08] p-8 text-center">
                <p className="text-[14px] text-[#8E8E8E]">
                  {tx(language, 'No notifications yet.', 'لا توجد إشعارات بعد.')}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.07] rounded-2xl bg-[#111111] border border-white/[0.08]">
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 flex items-start justify-between gap-3 transition-colors ${
                      n.isRead ? '' : 'bg-[#FFD600]/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenNotificationTarget(n.target, n.id)}
                      className="flex-1 min-w-0 text-start space-y-1 cursor-pointer"
                    >
                      <p className="text-[14px] font-semibold text-white" dir="auto">
                        {n.title}
                      </p>
                      <p className="text-[13px] text-[#A3A3A3] leading-relaxed" dir="auto">{n.message}</p>
                      <p className="text-[11px] text-[#737373] tabular-nums">
                        {formatRelativeTimeLocalized(n.createdAt, language)}
                        {!n.isRead ? tx(language, ' · Unread', ' · غير مقروء') : ''}
                      </p>
                    </button>
                    <button
                      type="button"
                      aria-label={tx(language, 'Delete notification', 'حذف الإشعار')}
                      onClick={async () => {
                        const res = await deleteNotification(n.id);
                        if (res.ok) {
                          setUnreadCount(res.unreadCount);
                          setNotifications((prev) => prev.filter((item) => item.id !== n.id));
                        }
                      }}
                      className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-white/[0.08] flex items-center justify-center text-[#737373] hover:text-white cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================= PROFILE TAB ================= */}
        {activeTab === 'profile' && (
          <div className="max-w-2xl space-y-6 text-start">
            <section className="rounded-2xl bg-[#121212] border border-white/[0.08] p-5 space-y-4">
              <ProfileAvatarUploader
                user={user}
                compact
                onUpdated={(updated) => onUserUpdated(updated)}
              />
              <dl className="divide-y divide-white/[0.07] border-t border-white/[0.07] text-[14px]">
                <div className="py-3 flex items-center justify-between">
                  <dt className="text-[#8E8E8E]">{tx(language, 'Username', 'اسم المستخدم')}</dt>
                  <dd className="path-ltr text-white font-medium">@{user.username}</dd>
                </div>
                <div className="py-3 flex items-center justify-between">
                  <dt className="text-[#8E8E8E]">{tx(language, 'Role', 'الدور')}</dt>
                  <dd className="text-[#FFD600] font-medium">{formatRoleLabel(language, 'parent')}</dd>
                </div>
                <div className="py-3 flex items-center justify-between">
                  <dt className="text-[#8E8E8E]">{tx(language, 'Connected children', 'الأبناء المرتبطون')}</dt>
                  <dd className="text-white tabular-nums">{connections?.approvedChildren.length ?? 0}</dd>
                </div>
              </dl>
            </section>

            {/* Manage connections */}
            <section className="rounded-2xl bg-[#121212] border border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display font-bold text-[16px] text-white">
                  {tx(language, 'Connected Children', 'الأبناء المرتبطون')}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setConnectToken(null);
                    setConnectModalOpen(true);
                  }}
                  className="min-h-[36px] px-3 rounded-lg bg-[#FFD600] text-black font-display font-bold text-[12px] cursor-pointer"
                >
                  {tx(language, 'Add child', 'إضافة ابن/ابنة')}
                </button>
              </div>

              {connections && connections.approvedChildren.length > 0 ? (
                <div className="divide-y divide-white/[0.07]">
                  {connections.approvedChildren.map((c) => (
                    <div key={c.linkId} className="py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatarCircle name={c.displayName} avatarUrl={c.avatarUrl} size="sm" />
                        <div className="min-w-0">
                          <p className="text-[14px] font-medium text-white truncate" dir="auto">{c.displayName}</p>
                          <p className="text-[12px] text-[#8E8E8E] truncate path-ltr">@{c.username}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyLinkId === c.linkId}
                        onClick={() => void handleCancelOrDisconnect(c.linkId)}
                        className="min-h-[36px] px-3 rounded-lg bg-white/[0.06] hover:bg-red-500/20 text-[#D4D4D4] hover:text-red-200 text-[12px] flex items-center gap-1.5 cursor-pointer"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                        <span>{tx(language, 'Remove', 'إزالة')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[13px] text-[#8E8E8E]">
                  {tx(language, 'No approved connections yet.', 'لا توجد روابط معتمدة بعد.')}
                </p>
              )}

              {connections && connections.pendingRequests.length > 0 && (
                <div className="pt-3 border-t border-white/[0.07] space-y-2">
                  <p className="text-[12px] font-medium text-[#FFD600]">
                    {tx(
                      language,
                      `Pending student approval (${connections.pendingRequests.length})`,
                      `بانتظار موافقة الطالب (${connections.pendingRequests.length})`,
                    )}
                  </p>
                  {connections.pendingRequests.map((p) => (
                    <div key={p.linkId} className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="text-white truncate" dir="auto">
                        {p.displayName} <span className="text-[#8E8E8E] path-ltr">@{p.username}</span>
                      </span>
                      <button
                        type="button"
                        disabled={busyLinkId === p.linkId}
                        onClick={() => void handleCancelOrDisconnect(p.linkId)}
                        className="text-[12px] text-[#A3A3A3] hover:text-red-200 cursor-pointer"
                      >
                        {t(language, 'cancel')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="w-full min-h-[48px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer"
              >
                <Settings className="w-4 h-4" />
                <span>{tx(language, 'Open Settings', 'فتح الإعدادات')}</span>
              </button>
              <button
                type="button"
                onClick={onEditPersonalization}
                className="w-full min-h-[46px] px-5 rounded-xl bg-[#161616] hover:bg-[#1E1E1E] border border-white/[0.08] text-white text-[14px] font-medium cursor-pointer"
              >
                {tx(language, 'Update personalization', 'تحديث التخصيص')}
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={isLoggingOut}
                className="w-full min-h-[46px] px-5 rounded-xl bg-[#161616] hover:bg-[#1E1E1E] border border-white/[0.08] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <LogOut className="w-4 h-4 rtl:rotate-180" />
                <span>{isLoggingOut ? t(language, 'loggingOut') : t(language, 'logoutTitle')}</span>
              </button>
            </section>
          </div>
        )}
      </main>

      <ParentBottomNav
        activeTab={activeTab}
        unreadCount={unreadCount}
        onSelectTab={switchTab}
      />

      {connectModalOpen && (
        <ConnectChildModal
          initialToken={connectToken}
          onClose={() => {
            setConnectModalOpen(false);
            setConnectToken(null);
            onConsumeInviteToken?.();
          }}
          onRequestSent={() => {
            void loadOverview();
            void loadConnections();
          }}
        />
      )}

      {detailModal && (
        <ParentAssignmentDetailModal
          studentId={detailModal.studentId}
          studentName={detailModal.studentName}
          kind={detailModal.kind}
          assignmentId={detailModal.assignmentId}
          onClose={() => setDetailModal(null)}
        />
      )}

      {settingsOpen && (
        <SettingsView
          user={user}
          initialSection={settingsInitialSection}
          onClose={() => {
            setSettingsInitialSection(undefined);
            setSettingsOpen(false);
          }}
          onUserUpdated={onUserUpdated}
          onEditPersonalization={() => {
            setSettingsOpen(false);
            onEditPersonalization();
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
              setSettingsOpen(true);
            } else if (target.screen === 'children' && target.section) {
              openChildDashboard(target.section, target.subtab === 'exams' ? 'exams' : 'overview');
            } else if (target.screen === 'notifications') {
              switchTab('notifications');
            }
          }}
        />
      )}
    </div>
  );
}
