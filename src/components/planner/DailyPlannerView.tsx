import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  History,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Timer,
} from 'lucide-react';
import {
  acceptPlannerSuggestion,
  createPlannerTask,
  deletePlannerTask,
  dismissPlannerSuggestion,
  fetchPlannerDay,
  fetchPlannerWeek,
  formatDateHeading,
  formatShortTime,
  getLocalTodayKey,
  shiftDateKey,
  syncPlannerClassrooms,
  updatePlannerTask,
} from '../../lib/plannerApi';
import type {
  DailyChargeSummary,
  FreedomModeStatus,
  JoinedClassroomBrief,
  PlannerCategory,
  PlannerHistoryEntry,
  PlannerTask,
  PlannerWeekDay,
  SmartSuggestion,
} from '../../lib/plannerApi';
import { playPathSound, triggerPathHaptic } from '../../lib/pathAudio';
import {
  deactivatePathLockForFreedomMode,
  formatFreedomExpiryTime,
} from '../../lib/pathLockFreedom';
import type { FreedomUnlockResult } from '../../lib/pathLockFreedom';
import { PathIcon } from '../PathIcon';
import { PathLightningCheck } from './PathLightningCheck';
import { PathFullChargeOverlay } from './PathFullChargeOverlay';
import { PlannerTaskModal } from './PlannerTaskModal';
import type { PlannerModalMode } from './PlannerTaskModal';
import { fetchSettingsBundle } from '../../lib/settingsApi';
import { StudyPlanWizardModal } from './StudyPlanWizardModal';
import {
  PathFocusTimerModal,
  readStoredActiveFocus,
} from './PathFocusTimerModal';
import type { FocusTimerLaunchContext } from './PathFocusTimerModal';
import { fetchCurrentStudyPlan } from '../../lib/studyPlanApi';
import type { FocusSessionDTO } from '../../lib/studyPlanApi';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { SmartDeadlineCalendar } from './SmartDeadlineCalendar';
import { enqueueOfflineOp, readOfflineCache, saveOfflineCache } from '../../lib/offlineStore';
import { useVoltActionRefresh } from '../../lib/voltApi';

interface DailyPlannerViewProps {
  userId: string;
  onBack: () => void;
}

const WEEKDAY_SHORT_MON_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_SHORT_SUN_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_SHORT_MON_AR = ['إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت', 'أحد'];
const WEEKDAY_SHORT_SUN_AR = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const WEEKDAY_SHORT_MON_FR = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const WEEKDAY_SHORT_SUN_FR = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

const CATEGORY_LABELS: Record<PlannerCategory, { en: string; ar: string; fr: string }> = {
  study: { en: 'Study', ar: 'مذاكرة', fr: 'Étude' },
  homework: { en: 'Homework', ar: 'واجب', fr: 'Devoir' },
  exam: { en: 'Exam', ar: 'اختبار', fr: 'Examen' },
  goal: { en: 'Goal', ar: 'هدف', fr: 'Objectif' },
  break: { en: 'Break', ar: 'استراحة', fr: 'Pause' },
  personal: { en: 'Personal', ar: 'شخصي', fr: 'Personnel' },
};

const SUBMISSION_BADGE_LABELS: Record<string, { en: string; ar: string; fr: string }> = {
  not_started: { en: 'Not submitted', ar: 'لم يُسلَّم', fr: 'Non remis' },
  in_progress: { en: 'In progress', ar: 'قيد العمل', fr: 'En cours' },
  submitted: { en: 'Submitted', ar: 'تم التسليم', fr: 'Remis' },
  under_review: { en: 'Under review', ar: 'قيد المراجعة', fr: 'En révision' },
  marked: { en: 'Marked', ar: 'تم التصحيح', fr: 'Corrigé' },
  graded: { en: 'Graded', ar: 'مُقيَّم', fr: 'Noté' },
};

function getDayNumber(dateKey: string): string {
  const parts = dateKey.split('-');
  return String(Number(parts[2] ?? '1'));
}

function formatHistoryDate(dateKey: string, language: 'en' | 'ar' | 'fr'): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString(
    language === 'ar' ? 'ar-EG-u-nu-latn' : language === 'fr' ? 'fr-FR' : undefined,
    {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDateHeadingLocalized(dateKey: string, todayKey: string, language: 'en' | 'ar' | 'fr'): string {
  if (language === 'en') return formatDateHeading(dateKey, todayKey);
  if (dateKey === todayKey) return 'اليوم';
  const yesterday = shiftDateKey(todayKey, -1);
  if (dateKey === yesterday) return 'أمس';
  const tomorrow = shiftDateKey(todayKey, 1);
  if (dateKey === tomorrow) return 'غداً';
  return formatHistoryDate(dateKey, 'ar');
}

export function DailyPlannerView({ userId, onBack }: DailyPlannerViewProps) {
  const { language } = useLanguage();
  const [todayKey, setTodayKey] = useState<string>(() => getLocalTodayKey());
  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalTodayKey());
  const [weekDays, setWeekDays] = useState<PlannerWeekDay[]>([]);
  const [weekStartPref, setWeekStartPref] = useState<'monday' | 'sunday'>('monday');
  const [showCompletedPref, setShowCompletedPref] = useState(true);
  const [compactViewPref, setCompactViewPref] = useState(false);
  const [tasks, setTasks] = useState<PlannerTask[]>([]);
  const [charge, setCharge] = useState<DailyChargeSummary>({
    requiredTotal: 0,
    requiredCompleted: 0,
    optionalTotal: 0,
    optionalCompleted: 0,
    percent: 0,
  });
  const [freedomMode, setFreedomMode] = useState<FreedomModeStatus | null>(null);
  const [suggestions, setSuggestions] = useState<SmartSuggestion[]>([]);
  const [classrooms, setClassrooms] = useState<JoinedClassroomBrief[]>([]);
  const [history, setHistory] = useState<PlannerHistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [suggestionBusyKey, setSuggestionBusyKey] = useState<string | null>(null);

  const [modalMode, setModalMode] = useState<PlannerModalMode | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [showStudyPlanWizard, setShowStudyPlanWizard] = useState(false);
  const [focusTimerContext, setFocusTimerContext] = useState<FocusTimerLaunchContext | null>(null);
  const [activeFocusSession, setActiveFocusSession] = useState<FocusSessionDTO | null>(null);
  const [hasStoredLocalFocus, setHasStoredLocalFocus] = useState(false);
  const [planSavedBanner, setPlanSavedBanner] = useState<string | null>(null);
  const [showDeadlineCalendar, setShowDeadlineCalendar] = useState(false);

  const [showFullCharge, setShowFullCharge] = useState(false);
  const [showFreedomMessage, setShowFreedomMessage] = useState(false);
  const [pendingFreedomInfo, setPendingFreedomInfo] = useState<{
    unlockResult: FreedomUnlockResult;
    expiresAt: string;
  } | null>(null);
  const pendingFreedomInfoRef = useRef<{
    unlockResult: FreedomUnlockResult;
    expiresAt: string;
  } | null>(null);
  const lastLoadedPercentRef = useRef<number>(0);

  const handleFullChargeComplete = useCallback(() => {
    setShowFullCharge(false);
    if (pendingFreedomInfoRef.current) {
      setShowFreedomMessage(true);
    }
  }, []);

  const loadWeek = useCallback(async (anchor: string) => {
    const res = await fetchPlannerWeek(anchor);
    if (res.ok) {
      setWeekDays(res.data.days);
      setTodayKey(res.data.todayKey);
      if (res.data.weekStartPreference === 'sunday' || res.data.weekStartPreference === 'monday') {
        setWeekStartPref(res.data.weekStartPreference);
      }
    }
  }, []);

  const loadDay = useCallback(async (dateKey: string, silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await fetchPlannerDay(dateKey);
    if (!res.ok) {
      const cached = readOfflineCache<{
        todayKey: string;
        tasks: PlannerTask[];
        charge: DailyChargeSummary;
        suggestions: SmartSuggestion[];
        classrooms: JoinedClassroomBrief[];
        history: PlannerHistoryEntry[];
      }>(userId, `planner_day:${dateKey}`);
      if (cached) {
        setTodayKey(cached.data.todayKey);
        setTasks(cached.data.tasks);
        setCharge(cached.data.charge);
        setSuggestions(cached.data.suggestions);
        setClassrooms(cached.data.classrooms);
        setHistory(cached.data.history);
      } else {
        setError(res.error);
      }
      if (!silent) setLoading(false);
      return;
    }
    saveOfflineCache(userId, `planner_day:${dateKey}`, {
      todayKey: res.data.todayKey,
      tasks: res.data.tasks,
      charge: res.data.charge,
      suggestions: res.data.suggestions,
      classrooms: res.data.classrooms,
      history: res.data.history,
    });
    setTodayKey(res.data.todayKey);
    setTasks(res.data.tasks);
    setCharge(res.data.charge);
    setFreedomMode(res.data.freedomMode?.active ? res.data.freedomMode : null);
    lastLoadedPercentRef.current = res.data.charge.percent;
    setSuggestions(res.data.suggestions);
    setClassrooms(res.data.classrooms);
    setHistory(res.data.history);
    if (!silent) setLoading(false);
  }, [userId]);

  useEffect(() => {
    void loadDay(selectedDate);
    void loadWeek(selectedDate);
  }, [selectedDate, loadDay, loadWeek]);

  useEffect(() => {
    let active = true;
    void fetchSettingsBundle().then((res) => {
      if (!active || !res.ok) return;
      setShowCompletedPref(res.data.settings.plannerShowCompleted);
      setCompactViewPref(res.data.settings.plannerCompactView);
      setWeekStartPref(res.data.settings.plannerWeekStart);
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshActiveFocus = useCallback(() => {
    setHasStoredLocalFocus(Boolean(readStoredActiveFocus(userId)));
    void fetchCurrentStudyPlan().then((res) => {
      if (res.ok) {
        setActiveFocusSession(res.data.activeFocusSession);
      }
    });
  }, [userId]);

  useEffect(() => {
    refreshActiveFocus();
  }, [refreshActiveFocus]);

  useVoltActionRefresh(['planner', 'study_plan', 'settings'], (detail) => {
    const scopes = Array.isArray(detail.refreshScopes) ? detail.refreshScopes : [];
    if (scopes.includes('planner') || scopes.includes('study_plan')) {
      void loadDay(selectedDate, true);
      void loadWeek(selectedDate);
    }
    if (scopes.includes('study_plan')) {
      refreshActiveFocus();
    }
    if (scopes.includes('settings')) {
      void fetchSettingsBundle().then((res) => {
        if (!res.ok) return;
        setShowCompletedPref(res.data.settings.plannerShowCompleted);
        setCompactViewPref(res.data.settings.plannerCompactView);
        setWeekStartPref(res.data.settings.plannerWeekStart);
      });
    }
  });

  // Exact local midnight rollover & timezone-change safeguard (ends Freedom Mode cleanly without auto-locking)
  useEffect(() => {
    const handleMidnightCheck = () => {
      const freshToday = getLocalTodayKey();
      if (freshToday !== todayKey) {
        const wasOnOldToday = selectedDate === todayKey;
        setFreedomMode(null);
        setShowFreedomMessage(false);
        setPendingFreedomInfo(null);
        pendingFreedomInfoRef.current = null;
        setTodayKey(freshToday);
        if (wasOnOldToday) {
          setSelectedDate(freshToday);
        } else {
          void loadWeek(selectedDate);
        }
      }
    };

    const interval = window.setInterval(handleMidnightCheck, 30_000);
    let expiryTimer: number | null = null;
    if (freedomMode?.active) {
      const msLeft = Math.max(0, Date.parse(freedomMode.expiresAt) - Date.now());
      expiryTimer = window.setTimeout(() => {
        setFreedomMode(null);
        handleMidnightCheck();
      }, Math.min(msLeft + 300, 2_147_000_000));
    }

    return () => {
      window.clearInterval(interval);
      if (expiryTimer !== null) window.clearTimeout(expiryTimer);
    };
  }, [todayKey, selectedDate, freedomMode, loadWeek]);

  const handleManualSync = async () => {
    setSyncing(true);
    await syncPlannerClassrooms();
    await Promise.all([loadDay(selectedDate, true), loadWeek(selectedDate)]);
    setSyncing(false);
  };

  const applyChargeAndCheckFull = (nextCharge: DailyChargeSummary, triggeredByCompletion: boolean) => {
    const prevPercent = lastLoadedPercentRef.current;
    setCharge(nextCharge);
    lastLoadedPercentRef.current = nextCharge.percent;

    // Trigger spectacular full-screen PATH charging animation ONLY when reaching 100% on required tasks
    if (
      triggeredByCompletion &&
      nextCharge.requiredTotal > 0 &&
      nextCharge.requiredCompleted === nextCharge.requiredTotal &&
      nextCharge.percent === 100 &&
      prevPercent < 100
    ) {
      setShowFullCharge(true);
    }
  };

  const handleToggleTask = async (task: PlannerTask) => {
    if (togglingId) return;
    const nextCompleted = !task.isCompleted;
    setTogglingId(task.id);
    setError(null);

    if (!navigator.onLine) {
      enqueueOfflineOp(userId, {
        type: 'planner_toggle_task',
        payload: { taskId: task.id, isCompleted: nextCompleted },
      });
      setTasks((prev) =>
        prev.map((item) => (item.id === task.id ? { ...item, isCompleted: nextCompleted } : item)),
      );
      setTogglingId(null);
      setPlanSavedBanner(
        tx(language, 'Saved offline. Will sync when you reconnect.', 'تم الحفظ دون اتصال وسيتم المزامنة لاحقاً.'),
      );
      return;
    }

    const res = await updatePlannerTask(task.id, { isCompleted: nextCompleted });
    setTogglingId(null);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    setTasks((prev) =>
      prev.map((item) => (item.id === task.id ? { ...item, ...res.task } : item)),
    );
    if (res.freedomMode?.active) {
      setFreedomMode(res.freedomMode);
    }

    const earnedFreedomNow = res.freedomNewlyActivated && Boolean(res.freedomMode?.active);
    if (earnedFreedomNow && res.freedomMode) {
      const expiresAt = res.freedomMode.expiresAt;
      // Trigger honest PATH LOCK release in parallel with the full-screen charging animation
      void deactivatePathLockForFreedomMode(userId).then((unlockResult) => {
        const info = { unlockResult, expiresAt };
        pendingFreedomInfoRef.current = info;
        setPendingFreedomInfo(info);
      });
    }

    if (nextCompleted) {
      playPathSound(earnedFreedomNow ? 'ui_success' : 'task_complete');
      triggerPathHaptic(earnedFreedomNow ? [18, 40, 28] : 14);
    } else {
      playPathSound('ui_click');
    }

    applyChargeAndCheckFull(
      res.charge,
      nextCompleted && task.isRequired,
    );
    void loadWeek(selectedDate);
  };

  const handleSaveNew = async (payload: {
    taskDate: string;
    title: string;
    notes: string;
    category: PlannerCategory;
    startTime: string | null;
    durationMinutes: number | null;
    isRequired: boolean;
  }) => {
    setModalBusy(true);
    setModalError(null);
    const res = await createPlannerTask(payload);
    setModalBusy(false);

    if (!res.ok) {
      setModalError(res.error);
      return;
    }

    setModalMode(null);
    if (payload.taskDate === selectedDate) {
      await loadDay(selectedDate, true);
    } else {
      setSelectedDate(payload.taskDate);
    }
    void loadWeek(payload.taskDate);
  };

  const handleSaveEdit = async (
    taskId: string,
    payload: {
      taskDate?: string;
      title?: string;
      notes: string;
      category?: PlannerCategory;
      startTime?: string | null;
      durationMinutes: number | null;
      isRequired?: boolean;
    },
  ) => {
    setModalBusy(true);
    setModalError(null);
    const res = await updatePlannerTask(taskId, payload);
    setModalBusy(false);

    if (!res.ok) {
      setModalError(res.error);
      return;
    }

    setModalMode(null);
    await Promise.all([loadDay(selectedDate, true), loadWeek(selectedDate)]);
  };

  const handleDeleteTask = async (taskId: string) => {
    setModalBusy(true);
    setModalError(null);
    const res = await deletePlannerTask(taskId);
    setModalBusy(false);

    if (!res.ok) {
      setModalError(res.error);
      return;
    }

    setModalMode(null);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    applyChargeAndCheckFull(res.charge, false);
    void loadWeek(selectedDate);
  };

  const handleAcceptSuggestion = async (
    suggestion: SmartSuggestion,
    override?: {
      taskDate: string;
      title: string;
      notes: string;
      category: PlannerCategory;
      startTime: string | null;
      durationMinutes: number | null;
      isRequired: boolean;
    },
  ) => {
    const isModal = Boolean(override);
    if (isModal) {
      setModalBusy(true);
      setModalError(null);
    } else {
      setSuggestionBusyKey(suggestion.suggestionKey);
    }

    const res = await acceptPlannerSuggestion({
      suggestionKey: suggestion.suggestionKey,
      taskDate: override?.taskDate ?? suggestion.taskDate,
      title: override?.title ?? suggestion.title,
      notes: override?.notes ?? suggestion.notes,
      category: override?.category ?? suggestion.category,
      startTime: override ? override.startTime : suggestion.suggestedStartTime,
      durationMinutes: override
        ? override.durationMinutes
        : suggestion.suggestedDurationMinutes,
      isRequired: override?.isRequired ?? suggestion.isRequired,
      classroomId: suggestion.classroomId,
      goalId: suggestion.goalId,
    });

    if (isModal) {
      setModalBusy(false);
    } else {
      setSuggestionBusyKey(null);
    }

    if (!res.ok) {
      if (isModal) setModalError(res.error);
      else setError(res.error);
      return;
    }

    if (isModal) setModalMode(null);
    setSuggestions((prev) => prev.filter((s) => s.suggestionKey !== suggestion.suggestionKey));
    const targetDate = override?.taskDate ?? suggestion.taskDate;
    if (targetDate === selectedDate) {
      await loadDay(selectedDate, true);
    } else {
      setSelectedDate(targetDate);
    }
    void loadWeek(targetDate);
  };

  const handleDismissSuggestion = async (suggestionKey: string) => {
    setSuggestionBusyKey(suggestionKey);
    const res = await dismissPlannerSuggestion(suggestionKey);
    setSuggestionBusyKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSuggestions((prev) => prev.filter((s) => s.suggestionKey !== suggestionKey));
  };

  const visibleTasks = showCompletedPref ? tasks : tasks.filter((t) => !t.isCompleted);
  const requiredTasks = visibleTasks.filter((t) => t.isRequired);
  const optionalTasks = visibleTasks.filter((t) => !t.isRequired);
  const isFullCharge = charge.requiredTotal > 0 && charge.percent === 100;
  const isPastDay = selectedDate < todayKey;
  const isViewingCurrentWeek = weekDays.some((d) => d.date === todayKey);

  const renderTaskCard = (task: PlannerTask) => {
    const meta = task.classroomMeta;
    const isToggling = togglingId === task.id;
    const subLabel = meta?.submissionStatus
      ? SUBMISSION_BADGE_LABELS[meta.submissionStatus]?.[language] ?? meta.submissionStatus
      : null;

    return (
      <div
        key={task.id}
        onClick={() => {
          setModalError(null);
          setModalMode({ kind: 'edit', task });
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setModalError(null);
            setModalMode({ kind: 'edit', task });
          }
        }}
        className={`w-full rounded-2xl border px-3.5 py-3.5 flex items-start gap-3 text-start cursor-pointer transition-[background-color,border-color,transform] duration-150 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
          task.isCompleted
            ? 'bg-[#12120E] border-[#332E14]'
            : 'bg-[#111111] border-[#222222] hover:border-[#323232]'
        }`}
      >
        <PathLightningCheck
          completed={task.isCompleted}
          disabled={isToggling}
          label={
            task.isCompleted
              ? language === 'ar'
                ? `تحديد "${task.title}" كغير مكتملة`
                : `Mark "${task.title}" incomplete`
              : language === 'ar'
                ? `تحديد "${task.title}" كمكتملة`
                : `Mark "${task.title}" completed`
          }
          onToggle={() => void handleToggleTask(task)}
        />

        <div className="flex-1 min-w-0 pt-0.5">
          <div className="flex items-start justify-between gap-2">
            <p
              dir="auto"
              className={`text-[15px] font-semibold leading-snug break-words transition-colors ${
                task.isCompleted ? 'text-[#E8DFB0]' : 'text-white'
              }`}
            >
              {task.title}
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              {!task.isCompleted && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const subjectGuess =
                      meta?.classroomSubject ||
                      meta?.classroomName ||
                      (task.title.includes(':')
                        ? task.title.split(':')[0].trim()
                        : CATEGORY_LABELS[task.category][language]);
                    setFocusTimerContext({
                      subjectName: subjectGuess,
                      topicName: task.title,
                      plannerTaskId: task.id,
                      taskTitle: task.title,
                    });
                  }}
                  aria-label={
                    language === 'ar'
                      ? `بدء مؤقت التركيز 50/10 لـ "${task.title}"`
                      : `Start 50/10 focus timer for "${task.title}"`
                  }
                  title={tx(language, 'Start 50/10 focus timer', 'بدء مؤقت التركيز 50/10')}
                  className="w-7 h-7 rounded-lg bg-[#1A1A12] border border-[#3A3519] flex items-center justify-center text-[#FFD600] hover:bg-[#FFD600] hover:text-black cursor-pointer transition-colors"
                >
                  <Play className="w-3 h-3 fill-current" />
                </button>
              )}
              {task.isClassroomLocked && (
                <Lock
                  className="w-3.5 h-3.5 text-[#8E8E8E] shrink-0"
                  strokeWidth={2}
                  aria-label={tx(language, 'Linked to classroom', 'مرتبطة بصف دراسي')}
                />
              )}
            </div>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[#9A9A9A]">
            {task.startTime && (
              <span className="inline-flex items-center gap-1 tabular-nums text-[#CFCFCF]">
                <Clock className="w-3 h-3 text-[#FFD600]" strokeWidth={2} />
                <span className="path-ltr">{formatShortTime(task.startTime)}</span>
              </span>
            )}
            {task.durationMinutes && (
              <span className="tabular-nums">
                {task.durationMinutes} {tx(language, 'min', 'د')}
              </span>
            )}
            <span className="text-[#BDBDBD]">{CATEGORY_LABELS[task.category][language]}</span>
            {meta?.classroomName && (
              <span className="text-[#FFD600] font-medium truncate max-w-[160px]" dir="auto">
                {meta.classroomName}
              </span>
            )}
          </div>

          {(subLabel || (!task.isRequired && task.sourceType !== 'classroom_homework')) && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {subLabel && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    meta?.submissionStatus === 'submitted' ||
                    meta?.submissionStatus === 'marked' ||
                    meta?.submissionStatus === 'graded'
                      ? 'bg-[#FFD600]/16 text-[#FFD600]'
                      : 'bg-[#1D1D1D] text-[#A8A8A8]'
                  }`}
                >
                  {subLabel}
                </span>
              )}
              {!task.isRequired && (
                <span className="rounded-full bg-[#1B1B1B] px-2.5 py-0.5 text-[11px] font-medium text-[#8C8C8C]">
                  {tx(language, 'Optional', 'اختيارية')}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="animate-screen-enter relative flex-1 w-full max-w-[680px] mx-auto px-4 sm:px-8 pt-2 pb-[calc(112px+env(safe-area-inset-bottom))] flex flex-col gap-5 overflow-x-hidden text-start">
      {/* Top Planner Heading */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label={tx(language, 'Back to Home', 'العودة إلى الرئيسية')}
            className="min-w-[40px] min-h-[40px] -ms-1.5 mt-0.5 rounded-xl flex items-center justify-center text-[#CFCFCF] hover:text-white hover:bg-[#161616] cursor-pointer active:scale-[0.94] transition-[color,background-color,transform] shrink-0"
          >
            <ArrowLeft className="w-5 h-5 rtl:rotate-180" strokeWidth={2} />
          </button>
          <div className="min-w-0">
            <h1 className="font-display font-bold text-[26px] sm:text-[28px] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
              {tx(language, 'My Daily Plan', 'خطتي اليومية')}
            </h1>
            <p className="mt-0.5 text-[13.5px] text-[#9A9A9A]">
              {tx(language, 'Make every day count.', 'اجعل لكل يوم قيمة.')}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleManualSync()}
          disabled={syncing}
          aria-label={tx(language, 'Sync classrooms', 'مزامنة الصفوف الدراسية')}
          title={
            classrooms.length > 0
              ? language === 'ar'
                ? `متزامن مع ${classrooms.length} صف دراسي`
                : `Synced with ${classrooms.length} classroom${classrooms.length === 1 ? '' : 's'}`
              : tx(language, 'Sync classrooms', 'مزامنة الصفوف الدراسية')
          }
          className="min-w-[42px] min-h-[42px] mt-0.5 rounded-xl bg-[#141414] border border-[#242424] flex items-center justify-center text-[#CFCFCF] hover:text-[#FFD600] hover:border-[#3A3520] cursor-pointer active:scale-[0.94] disabled:opacity-60 transition-[color,border-color,transform] shrink-0"
        >
          <RefreshCw
            className={`w-[18px] h-[18px] ${syncing ? 'animate-spin text-[#FFD600]' : ''}`}
            strokeWidth={2}
          />
        </button>
      </div>

      {/* Prominent YOUR DAILY CHARGE bar */}
      <section
        aria-label={tx(language, 'Your Daily Charge', 'شحنك اليومي')}
        className={`relative rounded-3xl border px-5 py-5 overflow-hidden transition-colors duration-300 ${
          isFullCharge
            ? 'bg-[#14120A] border-[#FFD600]/65 shadow-[0_0_40px_rgba(255,214,0,0.16)]'
            : 'bg-[#111111] border-[#242424]'
        }`}
      >
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="font-display font-bold text-[12px] tracking-[0.14em] rtl:tracking-normal uppercase text-[#FFD600]">
              {tx(language, 'Your Daily Charge', 'شحنك اليومي')}
            </p>
            <p className="mt-1 text-[12px] text-[#9A9A9A]">
              {tx(language, 'Daily plan completion', 'إنجاز خطة اليوم')}
            </p>
          </div>

          <div className="text-end shrink-0">
            <span
              className="font-display font-black text-[38px] sm:text-[42px] leading-none tracking-[-0.03em] tabular-nums text-white path-ltr"
            >
              {charge.percent}
              <span className="text-[#FFD600] text-[24px] sm:text-[26px] ms-0.5">%</span>
            </span>
          </div>
        </div>

        {/* Horizontal yellow charging bar */}
        <div
          role="progressbar"
          aria-valuenow={charge.percent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={tx(language, 'Daily plan completion percentage', 'نسبة إنجاز الخطة اليومية')}
          className="relative mt-4 h-3.5 w-full rounded-full bg-[#1C1C1A] border border-[#2B2B26] overflow-hidden"
        >
          <div
            className="relative h-full rounded-full transition-[width,box-shadow] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] overflow-hidden"
            style={{
              width: `${charge.percent}%`,
              background:
                'linear-gradient(90deg, #E6BE00 0%, #FFD600 62%, #FFF08A 100%)',
              boxShadow:
                charge.percent > 0
                  ? isFullCharge
                    ? '0 0 22px rgba(255,214,0,0.8)'
                    : '0 0 14px rgba(255,214,0,0.45)'
                  : 'none',
            }}
          >
            {charge.percent > 0 && charge.percent < 100 && (
              <span
                aria-hidden="true"
                className="animate-charge-bar-shimmer absolute inset-y-0 w-16 bg-gradient-to-r from-transparent via-white/45 to-transparent"
              />
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 text-[12.5px] text-[#A3A3A3]">
          <span className="tabular-nums">
            {charge.requiredTotal === 0
              ? tx(language, 'No required tasks scheduled yet', 'لا توجد مهام مطلوبة مجدولة بعد')
              : language === 'ar'
                ? `تم إنجاز ${charge.requiredCompleted} من ${charge.requiredTotal} مهام مطلوبة`
                : `${charge.requiredCompleted} of ${charge.requiredTotal} required task${
                    charge.requiredTotal === 1 ? '' : 's'
                  } completed`}
          </span>
          {charge.optionalTotal > 0 && (
            <span className="text-[#808080] tabular-nums">
              {language === 'ar'
                ? `+${charge.optionalTotal} اختيارية`
                : `+${charge.optionalTotal} optional`}
            </span>
          )}
        </div>
      </section>

      {/* Subtle persistent PATH FREEDOM MODE status strip while active until midnight */}
      {freedomMode?.active && selectedDate === todayKey && (
        <section
          aria-label="PATH Freedom Mode"
          role="status"
          className="rounded-2xl bg-[#151206] border border-[#FFD600]/55 px-4 py-3.5 flex items-center gap-3 shadow-[0_0_28px_rgba(255,214,0,0.12)]"
        >
          <div className="w-9 h-9 shrink-0 rounded-xl bg-[#FFD600]/12 flex items-center justify-center">
            <PathIcon
              size="24"
              transparent
              subtleGlow
              className="w-6 h-6 block"
              title="PATH Freedom Mode"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-display font-bold text-[12px] tracking-[0.14em] rtl:tracking-normal uppercase text-[#FFD600]">
              {language === 'ar' ? (
                <>
                  وضع الحرية من <span className="font-brand-latin">PATH</span>
                </>
              ) : (
                'Path Freedom Mode'
              )}
            </p>
            <p className="text-[12.5px] text-[#EAEAEA] leading-snug">
              {language === 'ar'
                ? `نشط حتى ${formatFreedomExpiryTime(freedomMode.expiresAt)} · القيود المحفوظة مؤمّنة.`
                : `Active until ${formatFreedomExpiryTime(freedomMode.expiresAt)} · Saved restrictions preserved.`}
            </p>
          </div>
        </section>
      )}

      {/* Smart Study Plan & 50/10 Focus Timer Quick Actions */}
      <section aria-label={tx(language, 'Study planning and focus tools', 'أدوات التخطيط والتركيز')} className="space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setPlanSavedBanner(null);
              setShowStudyPlanWizard(true);
            }}
            className="min-h-[48px] px-4 rounded-2xl bg-[#15130B] border border-[#FFD600]/45 hover:border-[#FFD600] text-white flex items-center justify-between gap-2.5 cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2.2} />
              <span className="font-display font-bold text-[13.5px] truncate">
                {tx(language, 'Create My Study Plan', 'إنشاء خطتي الدراسية')}
              </span>
            </span>
            <span className="text-[11px] font-semibold text-[#FFD600] shrink-0">
              {tx(language, 'Guided', 'موجَّه')}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              setFocusTimerContext({
                subjectName: activeFocusSession?.subjectName || tx(language, 'Study Session', 'جلسة مذاكرة'),
                topicName: activeFocusSession?.topicName || '',
                resumeSession: activeFocusSession,
              })
            }
            className="min-h-[48px] px-4 rounded-2xl bg-[#111111] border border-[#262626] hover:border-[#FFD600]/55 text-white flex items-center justify-between gap-2.5 cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Timer className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2.2} />
              <span className="font-display font-bold text-[13.5px] truncate">
                {activeFocusSession || hasStoredLocalFocus
                  ? tx(language, 'Resume Focus Timer', 'استئناف مؤقت التركيز')
                  : language === 'ar'
                    ? (
                        <>
                          مؤقت التركيز (<span className="path-ltr tabular-nums">50/10</span>)
                        </>
                      )
                    : 'Focus Timer (50/10)'}
              </span>
            </span>
            {(activeFocusSession || hasStoredLocalFocus) && (
              <span className="rounded-full bg-[#FFD600]/18 px-2 py-0.5 text-[10.5px] font-semibold text-[#FFD600] shrink-0">
                {tx(language, 'Paused', 'متوقف مؤقتاً')}
              </span>
            )}
          </button>
        </div>

        {planSavedBanner && (
          <div className="rounded-xl bg-[#17160E] border border-[#4D4416] px-3.5 py-2.5 text-[12.5px] text-[#E8DFB0] flex items-center justify-between gap-2">
            <span>{planSavedBanner}</span>
            <button
              type="button"
              onClick={() => setPlanSavedBanner(null)}
              className="text-[11.5px] font-semibold text-[#FFD600] cursor-pointer shrink-0"
            >
              {tx(language, 'Dismiss', 'إغلاق')}
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowDeadlineCalendar((v) => !v)}
          className="w-full min-h-[42px] px-4 rounded-2xl bg-[#111111] border border-[#242424] hover:border-[#FFD600]/45 text-[13px] font-semibold text-[#E5E5E5] flex items-center justify-between gap-2 cursor-pointer transition-colors"
        >
          <span className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#FFD600]" />
            <span>{tx(language, 'Smart Deadline Calendar', 'تقويم المواعيد الذكي')}</span>
          </span>
          <span className="text-[11.5px] text-[#FFD600]">
            {showDeadlineCalendar ? tx(language, 'Hide', 'إخفاء') : tx(language, 'Open', 'عرض')}
          </span>
        </button>

        {showDeadlineCalendar && (
          <SmartDeadlineCalendar
            onSelectDate={(dateKey) => {
              setSelectedDate(dateKey);
            }}
          />
        )}
      </section>

      {/* Week Navigator */}
      <section aria-label={tx(language, 'Days of the week', 'أيام الأسبوع')} className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2} />
            <span className="font-display font-bold text-[15px] text-white truncate">
              {formatDateHeadingLocalized(selectedDate, todayKey, language)}
            </span>
            {isPastDay && (
              <span className="text-[11px] font-medium text-[#9A9A9A] bg-[#191919] border border-[#272727] rounded-full px-2 py-0.5 shrink-0">
                {tx(language, 'History', 'سجل')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {!isViewingCurrentWeek || selectedDate !== todayKey ? (
              <button
                type="button"
                onClick={() => setSelectedDate(todayKey)}
                className="min-h-[34px] px-2.5 rounded-lg text-[12px] font-semibold text-[#FFD600] hover:bg-[#191913] cursor-pointer transition-colors me-1"
              >
                {tx(language, 'Today', 'اليوم')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDateKey(d, -7))}
              aria-label={tx(language, 'Previous week', 'الأسبوع السابق')}
              className="min-w-[36px] min-h-[36px] rounded-xl bg-[#131313] border border-[#242424] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4 rtl:rotate-180" strokeWidth={2.2} />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDateKey(d, 7))}
              aria-label={tx(language, 'Next week', 'الأسبوع التالي')}
              className="min-w-[36px] min-h-[36px] rounded-xl bg-[#131313] border border-[#242424] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer"
            >
              <ChevronRight className="w-4 h-4 rtl:rotate-180" strokeWidth={2.2} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
          {(() => {
            const labels =
              language === 'ar'
                ? weekStartPref === 'sunday'
                  ? WEEKDAY_SHORT_SUN_AR
                  : WEEKDAY_SHORT_MON_AR
                : language === 'fr'
                  ? weekStartPref === 'sunday'
                    ? WEEKDAY_SHORT_SUN_FR
                    : WEEKDAY_SHORT_MON_FR
                  : weekStartPref === 'sunday'
                    ? WEEKDAY_SHORT_SUN_EN
                    : WEEKDAY_SHORT_MON_EN;
            const list =
              weekDays.length === 7
                ? weekDays
                : labels.map((_, i) => ({
                    date: shiftDateKey(selectedDate, i),
                    isToday: false,
                    taskCount: 0,
                    hasExam: false,
                    hasHomework: false,
                    charge: {
                      requiredTotal: 0,
                      requiredCompleted: 0,
                      optionalTotal: 0,
                      optionalCompleted: 0,
                      percent: 0,
                    },
                  }));
            return list.map((day, index) => {
              const isSelected = day.date === selectedDate;
              const dayFull = day.charge.requiredTotal > 0 && day.charge.percent === 100;
              const hasActivity = day.taskCount > 0;
              return (
                <button
                  key={day.date}
                  type="button"
                  onClick={() => setSelectedDate(day.date)}
                  aria-pressed={isSelected}
                  aria-label={`${labels[index]} ${getDayNumber(day.date)}${
                    day.isToday ? `, ${tx(language, 'Today', 'اليوم')}` : ''
                  }`}
                  className={`min-h-[68px] py-2 rounded-2xl flex flex-col items-center justify-center gap-1 cursor-pointer transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
                    isSelected
                      ? 'bg-[#FFD600] text-black border border-[#FFD600] shadow-[0_6px_20px_rgba(255,214,0,0.25)]'
                      : day.isToday
                        ? 'bg-[#17160F] text-white border border-[#504618]'
                        : 'bg-[#111111] text-[#CFCFCF] border border-[#222222] hover:border-[#343434]'
                  }`}
                >
                  <span
                    className={`text-[10.5px] font-semibold uppercase tracking-[0.04em] rtl:tracking-normal ${
                      isSelected ? 'text-black/75' : 'text-[#8C8C8C]'
                    }`}
                  >
                    {labels[index]}
                  </span>
                <span className="font-display font-bold text-[16px] leading-none tabular-nums">
                  {getDayNumber(day.date)}
                </span>
                <span className="h-1.5 flex items-center justify-center gap-0.5 mt-0.5">
                  {hasActivity && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isSelected
                          ? dayFull
                            ? 'bg-black'
                            : 'bg-black/55'
                          : dayFull
                            ? 'bg-[#FFD600] shadow-[0_0_6px_rgba(255,214,0,0.9)]'
                            : day.hasExam
                              ? 'bg-[#FFD600]/80'
                              : 'bg-[#6F6F6F]'
                      }`}
                    />
                  )}
                </span>
              </button>
              );
            });
          })()}
        </div>
      </section>

      {error && (
        <div className="rounded-2xl bg-[#261414] border border-[#4D2424] px-4 py-3 text-[13.5px] text-[#FF9B92]" dir="auto">
          {error}
        </div>
      )}

      {/* Smart Suggestions */}
      {!loading && suggestions.length > 0 && (
        <section aria-label={tx(language, 'Smart Suggestions', 'اقتراحات ذكية')} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
              <h2 className="font-display font-bold text-[15.5px] text-white">
                {tx(language, 'Smart Suggestions', 'اقتراحات ذكية')}
              </h2>
            </div>
            <span className="text-[11.5px] text-[#8A8A8A]">
              {tx(language, 'Your choice', 'باختيارك')}
            </span>
          </div>

          <div className="space-y-2.5">
            {suggestions.map((suggestion) => {
              const busy = suggestionBusyKey === suggestion.suggestionKey;
              return (
                <div
                  key={suggestion.suggestionKey}
                  className="rounded-2xl bg-[#111111] border border-[#2B281B] px-4 py-3.5 space-y-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[14.5px] font-semibold text-white leading-snug" dir="auto">
                        {suggestion.title}
                      </p>
                      <span className="shrink-0 text-[12px] font-semibold text-[#FFD600] tabular-nums path-ltr">
                        {formatShortTime(suggestion.suggestedStartTime)}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[#9A9A9A] leading-relaxed" dir="auto">
                      {suggestion.reason} · {suggestion.suggestedDurationMinutes}{' '}
                      {tx(language, 'min', 'د')}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAcceptSuggestion(suggestion)}
                      className="min-h-[38px] px-4 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.97] text-black text-[12.5px] font-display font-bold cursor-pointer disabled:opacity-55 transition-[transform,background-color]"
                    >
                      {tx(language, 'Accept', 'قبول')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setModalError(null);
                        setModalMode({ kind: 'suggestion', suggestion });
                      }}
                      className="min-h-[38px] px-3.5 rounded-full bg-[#1B1B1B] hover:bg-[#242424] border border-[#2E2E2E] text-white text-[12.5px] font-semibold cursor-pointer disabled:opacity-55 transition-colors"
                    >
                      {tx(language, 'Modify', 'تعديل')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDismissSuggestion(suggestion.suggestionKey)}
                      className="min-h-[38px] px-3 rounded-full text-[#9A9A9A] hover:text-white text-[12.5px] font-medium cursor-pointer disabled:opacity-55 transition-colors ms-auto"
                    >
                      {tx(language, 'Ignore', 'تجاهل')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Daily Tasks Section */}
      <section aria-label={tx(language, 'Scheduled tasks', 'المهام المجدولة')} className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display font-bold text-[17px] text-white">
            {tx(language, 'Schedule', 'الجدول')}
          </h2>
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setModalMode({ kind: 'create', defaultDate: selectedDate });
            }}
            className="min-h-[40px] px-4 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.96] text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer transition-[transform,background-color]"
          >
            <Plus className="w-4 h-4" strokeWidth={2.5} />
            <span>{tx(language, 'Add Task', 'إضافة مهمة')}</span>
          </button>
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-[78px] rounded-2xl bg-[#121212] border border-[#1E1E1E] animate-pulse"
              />
            ))}
          </div>
        ) : tasks.length === 0 ? (
          <div className="rounded-3xl bg-[#111111] border border-dashed border-[#2A2A2A] px-6 py-9 text-center space-y-2">
            <p className="font-display font-bold text-[16px] text-white">
              {isPastDay
                ? tx(language, 'No tasks recorded for this day', 'لا توجد مهام مسجلة لهذا اليوم')
                : tx(language, 'Your plan is clear', 'خطتك فارغة حالياً')}
            </p>
            <p className="text-[13.5px] text-[#9A9A9A] max-w-[32ch] mx-auto leading-relaxed">
              {isPastDay
                ? tx(
                    language,
                    'Select another day to review your saved tasks and daily charge history.',
                    'اختر يوماً آخر لمراجعة مهامك المحفوظة وسجل الشحن اليومي.',
                  )
                : classrooms.length > 0
                  ? tx(
                      language,
                      'Add a personal task or accept a smart suggestion to start charging your day.',
                      'أضف مهمة شخصية أو اقبل اقتراحاً ذكياً لبدء شحن يومك.',
                    )
                  : tx(
                      language,
                      'Add your first task to start building your day. Classroom homework and exams sync automatically when you join a class.',
                      'أضف مهمتك الأولى لبناء يومك. تتم مزامنة واجبات واختبارات الصف تلقائياً عند انضمامك لصف.',
                    )}
            </p>
          </div>
        ) : (
          <div className={compactViewPref ? 'space-y-2.5' : 'space-y-4'}>
            {requiredTasks.length > 0 && (
              <div className={compactViewPref ? 'space-y-1.5' : 'space-y-2.5'}>
                {optionalTasks.length > 0 && (
                  <p className="text-[11.5px] font-semibold uppercase tracking-[0.1em] rtl:tracking-normal text-[#9A9A9A] px-1">
                    {tx(
                      language,
                      'Required · Counts toward Daily Charge',
                      'مطلوبة · تُحتسب ضمن الشحن اليومي',
                    )}
                  </p>
                )}
                {requiredTasks.map(renderTaskCard)}
              </div>
            )}

            {optionalTasks.length > 0 && (
              <div className={compactViewPref ? 'space-y-1.5' : 'space-y-2.5'}>
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.1em] rtl:tracking-normal text-[#808080] px-1">
                  {tx(
                    language,
                    'Optional · Excluded from Daily Charge',
                    'اختيارية · مستثناة من الشحن اليومي',
                  )}
                </p>
                {optionalTasks.map(renderTaskCard)}
              </div>
            )}
            {!showCompletedPref && visibleTasks.length === 0 && tasks.length > 0 && (
              <p className="rounded-2xl bg-[#111111] border border-[#232323] px-4 py-4 text-center text-[13.5px] text-[#9A9A9A]">
                {tx(
                  language,
                  'All tasks for this day are completed and hidden by your Planner Preferences.',
                  'جميع مهام هذا اليوم مكتملة ومخفية حسب تفضيلات المخطط.',
                )}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Previous Days History */}
      {history.length > 0 && (
        <section aria-label={tx(language, 'Daily Charge History', 'سجل الشحن اليومي')} className="pt-1">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="w-full min-h-[46px] px-4 rounded-2xl bg-[#111111] border border-[#222222] hover:border-[#303030] flex items-center justify-between gap-3 cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2 text-[13.5px] font-semibold text-white">
              <History className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
              {tx(language, 'Previous Days History', 'سجل الأيام السابقة')}
            </span>
            <span className="text-[12px] text-[#9A9A9A] tabular-nums">
              {showHistory
                ? tx(language, 'Hide', 'إخفاء')
                : language === 'ar'
                  ? `${history.length} محفوظ`
                  : `${history.length} saved`}
            </span>
          </button>

          {showHistory && (
            <div className="mt-2.5 space-y-2">
              {history.map((entry) => (
                <button
                  key={entry.date}
                  type="button"
                  onClick={() => setSelectedDate(entry.date)}
                  className="w-full rounded-2xl bg-[#111111] border border-[#222222] hover:border-[#FFD600]/45 px-4 py-3 flex items-center justify-between gap-3 text-start cursor-pointer transition-colors"
                >
                  <div>
                    <p className="text-[14px] font-semibold text-white">
                      {formatHistoryDate(entry.date, language)}
                    </p>
                    <p className="text-[12px] text-[#8C8C8C] tabular-nums">
                      {language === 'ar'
                        ? `تم إنجاز ${entry.requiredCompleted} من ${entry.requiredTotal} مهام مطلوبة`
                        : `${entry.requiredCompleted} of ${entry.requiredTotal} required completed`}
                    </p>
                  </div>
                  <span
                    className={`font-display font-bold text-[16px] tabular-nums path-ltr ${
                      entry.percent === 100 ? 'text-[#FFD600]' : 'text-[#CFCFCF]'
                    }`}
                  >
                    {entry.percent}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Task create / edit / classroom details / modify suggestion modal */}
      {modalMode && (
        <PlannerTaskModal
          mode={modalMode}
          busy={modalBusy}
          error={modalError}
          onClose={() => {
            if (!modalBusy) {
              setModalMode(null);
              setModalError(null);
            }
          }}
          onSaveNew={(p) => void handleSaveNew(p)}
          onSaveEdit={(id, p) => void handleSaveEdit(id, p)}
          onAcceptSuggestion={(s, p) => void handleAcceptSuggestion(s, p)}
          onDelete={(id) => void handleDeleteTask(id)}
        />
      )}

      {/* Guided Study Plan Creator Wizard */}
      {showStudyPlanWizard && (
        <StudyPlanWizardModal
          onClose={() => setShowStudyPlanWizard(false)}
          onApproved={(affectedDates) => {
            setShowStudyPlanWizard(false);
            const target = affectedDates[0] ?? selectedDate;
            setPlanSavedBanner(
              language === 'ar'
                ? `تم تأكيد الخطة الدراسية وإضافتها عبر ${affectedDates.length} أيام دون استبدال المهام الحالية.`
                : `Study plan confirmed and added across ${affectedDates.length} day${affectedDates.length === 1 ? '' : 's'} without overwriting existing tasks.`,
            );
            if (target !== selectedDate) {
              setSelectedDate(target);
            } else {
              void loadDay(selectedDate, true);
            }
            void loadWeek(target);
          }}
        />
      )}

      {/* Integrated 50/10 Pomodoro PATH Focus Timer */}
      {focusTimerContext && (
        <PathFocusTimerModal
          userId={userId}
          context={focusTimerContext}
          onClose={() => {
            setFocusTimerContext(null);
            refreshActiveFocus();
          }}
          onSessionUpdated={() => {
            refreshActiveFocus();
          }}
          onActivityConfirmed={() => {
            void loadDay(selectedDate, true);
            void loadWeek(selectedDate);
            refreshActiveFocus();
          }}
        />
      )}

      {/* Pure full-screen PATH lightning charging animation at 100% */}
      <PathFullChargeOverlay
        active={showFullCharge}
        onComplete={handleFullChargeComplete}
      />

      {/* Brief PATH FREEDOM MODE reward message after charging completes */}
      {showFreedomMessage && pendingFreedomInfo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="freedom-mode-title"
          className="animate-screen-enter fixed inset-0 z-[95] flex items-center justify-center bg-black/92 backdrop-blur-xs px-6"
          onClick={() => {
            setShowFreedomMessage(false);
            setPendingFreedomInfo(null);
            pendingFreedomInfoRef.current = null;
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] rounded-3xl bg-[#0F0F0C] border border-[#FFD600]/55 px-6 py-8 text-center shadow-[0_0_64px_rgba(255,214,0,0.2)] space-y-5"
          >
            <div className="w-16 h-16 mx-auto flex items-center justify-center">
              <PathIcon
                size="100%"
                transparent
                className="w-full h-full block"
                title="PATH Freedom Mode"
              />
            </div>

            <div className="space-y-2">
              <p className="font-display font-bold text-[11.5px] tracking-[0.18em] rtl:tracking-normal uppercase text-[#FFD600]">
                {language === 'ar' ? (
                  <>
                    وضع الحرية من <span className="font-brand-latin">PATH</span>
                  </>
                ) : (
                  'Path Freedom Mode'
                )}
              </p>
              <h2
                id="freedom-mode-title"
                className="font-display font-black text-[26px] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white"
              >
                {tx(language, 'YOU EARNED YOUR FREEDOM!', 'لقد استحققت وقت حريتك!')}
              </h2>
              <p className="text-[14.5px] leading-[1.55] text-[#D4D4D4]">
                {tx(
                  language,
                  "Today's goals are complete. Enjoy your free time!",
                  'اكتملت أهداف اليوم. استمتع بوقتك الحر!',
                )}
              </p>
            </div>

            <div className="rounded-2xl bg-[#161510] border border-[#2B281B] px-4 py-3 text-[12.5px] leading-[1.5] text-[#C8C8C8] space-y-1.5">
              <p dir="auto">{pendingFreedomInfo.unlockResult.message}</p>
              <p className="text-[#9A9A9A]">
                {language === 'ar'
                  ? `نشط حتى ${formatFreedomExpiryTime(pendingFreedomInfo.expiresAt)}. تبقى وظائف الهاتف الأساسية والطوارئ متاحة.`
                  : `Active until ${formatFreedomExpiryTime(pendingFreedomInfo.expiresAt)}. Essential phone functions and emergency access stay available.`}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowFreedomMessage(false);
                setPendingFreedomInfo(null);
                pendingFreedomInfoRef.current = null;
              }}
              className="w-full min-h-[52px] rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15.5px] cursor-pointer transition-[transform,background-color] duration-150"
            >
              {tx(language, 'Continue', 'متابعة')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
