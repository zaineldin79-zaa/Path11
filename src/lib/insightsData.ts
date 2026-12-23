import type { PublicUser } from './authApi';
import { INDIVIDUAL_GOAL_IDS } from './personalization';
import type { PersonalGoalId } from './personalization';
import { loadPathLockState } from './pathLockStorage';

export type InsightsViewMode = 'time' | 'overall';
export type InsightsPeriod = 'daily' | 'weekly' | 'monthly';

export interface DailyScreenTimePoint {
  /** Local ISO date key: YYYY-MM-DD */
  dateKey: string;
  label: string;
  minutes: number | null;
}

export interface FocusSessionRecord {
  id: string;
  completedAt: string;
  durationMinutes: number;
  completed: boolean;
}

export interface LockSessionRecord {
  id: string;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  /** Only genuine successfully applied lock sessions count */
  appliedSuccessfully: boolean;
}

export interface InsightsLocalStore {
  version: 1;
  screenTimeHistory: Array<{ dateKey: string; minutes: number }>;
  focusSessions: FocusSessionRecord[];
  lockSessions: LockSessionRecord[];
}

export interface ComputedSeriesPoint {
  dateKey: string;
  label: string;
  value: number | null;
}

export interface ScreenTimeSummary {
  hasData: boolean;
  permissionNotice: string | null;
  averageDailyMinutes: number | null;
  previousPeriodAverageMinutes: number | null;
  /** Positive means reduced (fewer minutes than comparison baseline) */
  changeMinutes: number | null;
  baselineMinutes: number | null;
  points: ComputedSeriesPoint[];
}

export interface FocusSummary {
  hasData: boolean;
  totalMinutes: number;
  completedSessions: number;
  points: ComputedSeriesPoint[];
}

export interface LockUsageSummary {
  hasData: boolean;
  successfulSessions: number;
  totalActiveMinutes: number;
  consistencyDays: number;
  totalPeriodDays: number;
  points: ComputedSeriesPoint[];
}

export interface GoalProgressItem {
  id: PersonalGoalId;
  hasSupportingData: boolean;
  progressPercent: number | null;
  statusNote: string;
}

export interface PeriodInsights {
  period: InsightsPeriod;
  periodLabel: string;
  dateRangeLabel: string;
  screenTime: ScreenTimeSummary;
  focus: FocusSummary;
  lockUsage: LockUsageSummary;
  goals: GoalProgressItem[];
}

export interface OverallInsights {
  joinedDateLabel: string;
  daysSinceJoining: number;
  screenTime: {
    hasData: boolean;
    permissionNotice: string | null;
    baselineMinutes: number | null;
    latestMinutes: number | null;
    improvementMinutes: number | null;
    points: ComputedSeriesPoint[];
  };
  focus: {
    hasData: boolean;
    totalMinutes: number;
    completedSessions: number;
    points: ComputedSeriesPoint[];
  };
  lockUsage: {
    hasData: boolean;
    successfulSessions: number;
    totalActiveMinutes: number;
    points: ComputedSeriesPoint[];
  };
  goals: GoalProgressItem[];
}

function getInsightsStorageKey(userId: string): string {
  return `path_insights_v1_${userId}`;
}

export function loadInsightsStore(userId: string): InsightsLocalStore {
  const empty: InsightsLocalStore = {
    version: 1,
    screenTimeHistory: [],
    focusSessions: [],
    lockSessions: [],
  };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(getInsightsStorageKey(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<InsightsLocalStore>;
    if (!parsed || parsed.version !== 1) return empty;

    return {
      version: 1,
      screenTimeHistory: Array.isArray(parsed.screenTimeHistory)
        ? parsed.screenTimeHistory.filter(
            (item): item is { dateKey: string; minutes: number } =>
              Boolean(item) &&
              typeof item.dateKey === 'string' &&
              typeof item.minutes === 'number' &&
              Number.isFinite(item.minutes) &&
              item.minutes >= 0 &&
              item.minutes <= 1440,
          )
        : [],
      focusSessions: Array.isArray(parsed.focusSessions)
        ? parsed.focusSessions.filter(
            (s): s is FocusSessionRecord =>
              Boolean(s) &&
              s.completed === true &&
              typeof s.completedAt === 'string' &&
              typeof s.durationMinutes === 'number' &&
              Number.isFinite(s.durationMinutes) &&
              s.durationMinutes > 0,
          )
        : [],
      lockSessions: Array.isArray(parsed.lockSessions)
        ? parsed.lockSessions.filter(
            (l): l is LockSessionRecord =>
              Boolean(l) &&
              l.appliedSuccessfully === true &&
              typeof l.startedAt === 'string' &&
              typeof l.durationMinutes === 'number' &&
              Number.isFinite(l.durationMinutes) &&
              l.durationMinutes >= 0,
          )
        : [],
    };
  } catch {
    return empty;
  }
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDateRange(daysBack: number, offsetDays = 0): Date[] {
  const result: Date[] = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = daysBack - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setDate(today.getDate() - i - offsetDays);
    result.push(d);
  }
  return result;
}

function getPermissionNotice(user: PublicUser): string | null {
  if (user.actualScreenTimeMinutes !== null) return null;
  switch (user.screenTimePermissionStatus) {
    case 'unavailable':
      return 'Automatic phone screen-time tracking requires the native Android or iPhone app with OS permissions.';
    case 'denied':
      return 'Screen-time permission was not granted. Enable access in device settings on mobile to track daily usage.';
    case 'skipped':
      return 'Screen-time access was skipped during setup. Connect permission on mobile when you are ready.';
    default:
      return 'No device screen-time permission is active yet on this device.';
  }
}

function averageOfValues(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

function resolveUserGoals(user: PublicUser): PersonalGoalId[] {
  if (user.personalGoals.includes('all')) {
    return [...INDIVIDUAL_GOAL_IDS];
  }
  return user.personalGoals.filter((g) => g !== 'all');
}

function buildGoalProgress(
  user: PublicUser,
  totalFocusSessions: number,
  totalLockSessions: number,
  screenTimeImprovementMinutes: number | null,
): GoalProgressItem[] {
  const goals = resolveUserGoals(user);
  return goals.map((goalId) => {
    if (goalId === 'reduce_scrolling') {
      if (screenTimeImprovementMinutes !== null && screenTimeImprovementMinutes > 0) {
        return {
          id: goalId,
          hasSupportingData: true,
          progressPercent: null,
          statusNote: `Down ${screenTimeImprovementMinutes}m/day from your recorded baseline.`,
        };
      }
      if (totalLockSessions > 0) {
        return {
          id: goalId,
          hasSupportingData: true,
          progressPercent: null,
          statusNote: `${totalLockSessions} successful PATH LOCK ${totalLockSessions === 1 ? 'session' : 'sessions'} recorded.`,
        };
      }
      return {
        id: goalId,
        hasSupportingData: false,
        progressPercent: null,
        statusNote: 'Waiting for screen-time or PATH LOCK records.',
      };
    }

    if (goalId === 'focus_concentration') {
      if (totalFocusSessions > 0) {
        return {
          id: goalId,
          hasSupportingData: true,
          progressPercent: null,
          statusNote: `${totalFocusSessions} completed focus ${totalFocusSessions === 1 ? 'session' : 'sessions'} logged.`,
        };
      }
      return {
        id: goalId,
        hasSupportingData: false,
        progressPercent: null,
        statusNote: 'Complete a focus session to start tracking progress.',
      };
    }

    if (totalFocusSessions > 0 || totalLockSessions > 0) {
      return {
        id: goalId,
        hasSupportingData: true,
        progressPercent: null,
        statusNote: 'Building consistency from your recorded PATH activity.',
      };
    }

    return {
      id: goalId,
      hasSupportingData: false,
      progressPercent: null,
      statusNote: 'Your goals will take shape as you make progress.',
    };
  });
}

function getAllGenuineLockSessions(userId: string, store: InsightsLocalStore): LockSessionRecord[] {
  const sessions = [...store.lockSessions];
  // Read-only check of PATH LOCK local state — counts ONLY if genuinely active & applied
  const lockState = loadPathLockState(userId);
  if (
    lockState.lockStatus === 'active' &&
    lockState.lastActivationAt &&
    lockState.runtimeResults.some((r) => r.status === 'active')
  ) {
    const startMs = Date.parse(lockState.lastActivationAt);
    const alreadyLogged = sessions.some((s) => s.startedAt === lockState.lastActivationAt);
    if (!Number.isNaN(startMs) && !alreadyLogged) {
      sessions.push({
        id: `active-${lockState.lastActivationAt}`,
        startedAt: lockState.lastActivationAt,
        endedAt: null,
        durationMinutes: Math.max(1, Math.round((Date.now() - startMs) / 60000)),
        appliedSuccessfully: true,
      });
    }
  }
  return sessions;
}

export function computePeriodInsights(
  user: PublicUser,
  period: InsightsPeriod,
): PeriodInsights {
  const store = loadInsightsStore(user.id);
  const lockSessions = getAllGenuineLockSessions(user.id, store);
  const focusSessions = store.focusSessions;

  const daysCount = period === 'daily' ? 1 : period === 'weekly' ? 7 : 30;
  const currentDates = getDateRange(daysCount, 0);
  const previousDates = getDateRange(daysCount, daysCount);

  const screenMap = new Map<string, number>();
  for (const item of store.screenTimeHistory) {
    screenMap.set(item.dateKey, item.minutes);
  }

  const currentKeySet = new Set(currentDates.map(toLocalDateKey));
  const previousKeySet = new Set(previousDates.map(toLocalDateKey));

  const activeDocLang =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr'
        : 'en';
  const activeLocale =
    activeDocLang === 'ar' ? 'ar-EG-u-nu-latn' : activeDocLang === 'fr' ? 'fr-FR' : undefined;

  const screenPoints: ComputedSeriesPoint[] = currentDates.map((d) => {
    const key = toLocalDateKey(d);
    const label =
      period === 'daily'
        ? d.toLocaleDateString(activeLocale, { month: 'short', day: 'numeric' })
        : period === 'weekly'
          ? d.toLocaleDateString(activeLocale, { weekday: 'short' })
          : d.toLocaleDateString(activeLocale, { day: 'numeric' });
    return {
      dateKey: key,
      label,
      value: screenMap.has(key) ? screenMap.get(key)! : null,
    };
  });

  const currentScreenValues = screenPoints
    .map((p) => p.value)
    .filter((v): v is number => v !== null);

  const prevScreenValues = Array.from(screenMap.entries())
    .filter(([key]) => previousKeySet.has(key))
    .map(([, val]) => val);

  const avgCurrent = averageOfValues(currentScreenValues);
  const avgPrev = averageOfValues(prevScreenValues);
  const baselineMinutes = user.actualScreenTimeMinutes;

  const screenHasData = currentScreenValues.length > 0 || baselineMinutes !== null;
  const changeMinutes =
    avgCurrent !== null && avgPrev !== null
      ? avgPrev - avgCurrent
      : avgCurrent !== null && baselineMinutes !== null
        ? baselineMinutes - avgCurrent
        : null;

  // Focus time in period
  const focusByDay = new Map<string, number>();
  let focusSessionsCount = 0;
  let focusTotalMinutes = 0;
  for (const fs of focusSessions) {
    const key = toLocalDateKey(new Date(fs.completedAt));
    if (currentKeySet.has(key)) {
      focusByDay.set(key, (focusByDay.get(key) ?? 0) + fs.durationMinutes);
      focusSessionsCount += 1;
      focusTotalMinutes += fs.durationMinutes;
    }
  }
  const focusPoints: ComputedSeriesPoint[] = currentDates.map((d) => {
    const key = toLocalDateKey(d);
    return {
      dateKey: key,
      label:
        period === 'weekly'
          ? d.toLocaleDateString(activeLocale, { weekday: 'short' })
          : d.toLocaleDateString(activeLocale, { month: 'short', day: 'numeric' }),
      value: focusByDay.get(key) ?? 0,
    };
  });

  // Lock usage in period (only appliedSuccessfully === true)
  const lockByDay = new Map<string, number>();
  let lockCount = 0;
  let lockMinutes = 0;
  for (const ls of lockSessions) {
    const key = toLocalDateKey(new Date(ls.startedAt));
    if (currentKeySet.has(key)) {
      lockByDay.set(key, (lockByDay.get(key) ?? 0) + ls.durationMinutes);
      lockCount += 1;
      lockMinutes += ls.durationMinutes;
    }
  }
  const lockPoints: ComputedSeriesPoint[] = currentDates.map((d) => {
    const key = toLocalDateKey(d);
    return {
      dateKey: key,
      label:
        period === 'weekly'
          ? d.toLocaleDateString(activeLocale, { weekday: 'short' })
          : d.toLocaleDateString(activeLocale, { month: 'short', day: 'numeric' }),
      value: lockByDay.get(key) ?? 0,
    };
  });

  const firstDate = currentDates[0];
  const lastDate = currentDates[currentDates.length - 1];
  const fmt = (d: Date) =>
    d.toLocaleDateString(activeLocale, { month: 'short', day: 'numeric' });
  const dateRangeLabel =
    period === 'daily'
      ? activeDocLang === 'fr'
        ? `Aujourd’hui · ${fmt(lastDate)}`
        : `Today · ${fmt(lastDate)}`
      : period === 'weekly'
        ? activeDocLang === 'fr'
          ? `7 derniers jours · ${fmt(firstDate)} – ${fmt(lastDate)}`
          : `Previous 7 days · ${fmt(firstDate)} – ${fmt(lastDate)}`
        : activeDocLang === 'fr'
          ? `30 derniers jours · ${fmt(firstDate)} – ${fmt(lastDate)}`
          : `Past 30 days · ${fmt(firstDate)} – ${fmt(lastDate)}`;

  const periodLabel =
    period === 'daily' ? 'Daily' : period === 'weekly' ? 'Weekly' : 'Monthly';

  return {
    period,
    periodLabel,
    dateRangeLabel,
    screenTime: {
      hasData: screenHasData,
      permissionNotice: getPermissionNotice(user),
      averageDailyMinutes: avgCurrent ?? baselineMinutes,
      previousPeriodAverageMinutes: avgPrev,
      changeMinutes,
      baselineMinutes,
      points: screenPoints,
    },
    focus: {
      hasData: focusSessionsCount > 0,
      totalMinutes: Math.round(focusTotalMinutes),
      completedSessions: focusSessionsCount,
      points: focusPoints,
    },
    lockUsage: {
      hasData: lockCount > 0,
      successfulSessions: lockCount,
      totalActiveMinutes: Math.round(lockMinutes),
      consistencyDays: lockByDay.size,
      totalPeriodDays: daysCount,
      points: lockPoints,
    },
    goals: buildGoalProgress(user, focusSessionsCount, lockCount, changeMinutes),
  };
}

export function computeOverallInsights(user: PublicUser): OverallInsights {
  const store = loadInsightsStore(user.id);
  const lockSessions = getAllGenuineLockSessions(user.id, store);
  const focusSessions = store.focusSessions;

  const joinedDate = new Date(user.createdAt);
  const safeJoined = Number.isNaN(joinedDate.getTime()) ? new Date() : joinedDate;
  const daysSinceJoining = Math.max(
    1,
    Math.floor((Date.now() - safeJoined.getTime()) / (24 * 60 * 60 * 1000)) + 1,
  );
  const activeLocale =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar-EG-u-nu-latn'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr-FR'
        : undefined;
  const joinedDateLabel = safeJoined.toLocaleDateString(activeLocale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  const sortedHistory = [...store.screenTimeHistory].sort((a, b) =>
    a.dateKey.localeCompare(b.dateKey),
  );
  const baselineMinutes =
    user.actualScreenTimeMinutes ??
    (sortedHistory.length > 0 ? sortedHistory[0].minutes : null);
  const latestMinutes =
    sortedHistory.length > 0
      ? sortedHistory[sortedHistory.length - 1].minutes
      : user.actualScreenTimeMinutes;

  const improvementMinutes =
    baselineMinutes !== null &&
    latestMinutes !== null &&
    sortedHistory.length > 0
      ? baselineMinutes - latestMinutes
      : null;

  const totalFocusMinutes = Math.round(
    focusSessions.reduce((sum, s) => sum + s.durationMinutes, 0),
  );
  const totalLockMinutes = Math.round(
    lockSessions.reduce((sum, s) => sum + s.durationMinutes, 0),
  );

  // Aggregate lifetime history by month (never resets)
  const monthlyFocus = new Map<string, number>();
  for (const s of focusSessions) {
    const d = new Date(s.completedAt);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthlyFocus.set(key, (monthlyFocus.get(key) ?? 0) + s.durationMinutes);
  }
  const monthlyLock = new Map<string, number>();
  for (const l of lockSessions) {
    const d = new Date(l.startedAt);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthlyLock.set(key, (monthlyLock.get(key) ?? 0) + l.durationMinutes);
  }

  return {
    joinedDateLabel,
    daysSinceJoining,
    screenTime: {
      hasData: sortedHistory.length > 0 || user.actualScreenTimeMinutes !== null,
      permissionNotice: getPermissionNotice(user),
      baselineMinutes,
      latestMinutes,
      improvementMinutes,
      points: sortedHistory.slice(-12).map((item) => ({
        dateKey: item.dateKey,
        label: item.dateKey.slice(5),
        value: item.minutes,
      })),
    },
    focus: {
      hasData: focusSessions.length > 0,
      totalMinutes: totalFocusMinutes,
      completedSessions: focusSessions.length,
      points: Array.from(monthlyFocus.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, val]) => ({ dateKey: key, label: key, value: Math.round(val) })),
    },
    lockUsage: {
      hasData: lockSessions.length > 0,
      successfulSessions: lockSessions.length,
      totalActiveMinutes: totalLockMinutes,
      points: Array.from(monthlyLock.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, val]) => ({ dateKey: key, label: key, value: Math.round(val) })),
    },
    goals: buildGoalProgress(
      user,
      focusSessions.length,
      lockSessions.length,
      improvementMinutes,
    ),
  };
}
