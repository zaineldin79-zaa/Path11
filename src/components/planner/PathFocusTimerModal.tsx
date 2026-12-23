import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/apiClient';
import {
  Bell,
  CheckCircle2,
  Coffee,
  Flame,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS,
  FOCUS_EXTENDED_BREAK_SECONDS,
  FOCUS_MAX_STUDY_HOURS,
  confirmFocusActivityApi,
  formatSecondsHMS,
  startFocusSessionApi,
  updateFocusSessionApi,
} from '../../lib/studyPlanApi';
import type { FocusBreakKind, FocusSessionDTO } from '../../lib/studyPlanApi';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { readCachedFocusAlertPreferences } from '../../lib/settingsApi';
import {
  playPathSound,
  setFocusSessionAudioActive,
  triggerPathHaptic,
} from '../../lib/pathAudio';

export interface FocusTimerLaunchContext {
  subjectName: string;
  topicName?: string | null;
  plannerTaskId?: string | null;
  planId?: string | null;
  planItemId?: string | null;
  taskTitle?: string | null;
  resumeSession?: FocusSessionDTO | null;
}

interface StoredFocusState {
  sessionId: string;
  subjectName: string;
  topicName: string | null;
  plannerTaskId: string | null;
  planId: string | null;
  planItemId: string | null;
  taskTitle: string | null;
  phase: 'focus' | 'break';
  breakKind: FocusBreakKind;
  targetFocusSeconds: number;
  targetBreakSeconds: number;
  plannedGoalSeconds: number;
  extendedBreaksCompleted: number;
  extendedBreakReady: boolean;
  cycleNumber: number;
  accumulatedFocusSeconds: number;
  accumulatedBreakSeconds: number;
  phaseElapsedSeconds: number;
  status: 'running' | 'paused';
  savedAtMs: number;
}

const DEFAULT_FOCUS_MINUTES = 50;
const DEFAULT_BREAK_MINUTES = 10;
const DEFAULT_GOAL_HOURS = 4;

export function getActiveFocusStorageKey(userId: string): string {
  return `path_active_focus_${userId}`;
}

export function readStoredActiveFocus(userId: string): StoredFocusState | null {
  try {
    const raw = window.localStorage.getItem(getActiveFocusStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredFocusState>;
    if (!parsed?.sessionId) return null;
    const focusSec = Math.max(0, Math.floor(Number(parsed.accumulatedFocusSeconds ?? 0)));
    const breakSec = Math.max(0, Math.floor(Number(parsed.accumulatedBreakSeconds ?? 0)));
    const extDone = Math.max(0, Math.floor(Number(parsed.extendedBreaksCompleted ?? 0)));
    const earnedExt = Math.floor(focusSec / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS);
    return {
      sessionId: parsed.sessionId,
      subjectName: parsed.subjectName || 'General Study',
      topicName: parsed.topicName ?? null,
      plannerTaskId: parsed.plannerTaskId ?? null,
      planId: parsed.planId ?? null,
      planItemId: parsed.planItemId ?? null,
      taskTitle: parsed.taskTitle ?? null,
      phase: parsed.phase === 'break' ? 'break' : 'focus',
      breakKind: parsed.breakKind === 'extended' ? 'extended' : 'standard',
      targetFocusSeconds:
        Number(parsed.targetFocusSeconds) > 0
          ? Number(parsed.targetFocusSeconds)
          : DEFAULT_FOCUS_MINUTES * 60,
      targetBreakSeconds:
        Number(parsed.targetBreakSeconds) > 0
          ? Number(parsed.targetBreakSeconds)
          : DEFAULT_BREAK_MINUTES * 60,
      plannedGoalSeconds: Math.max(
        DEFAULT_FOCUS_MINUTES * 60,
        Math.min(
          FOCUS_MAX_STUDY_HOURS * 3600,
          Number(parsed.plannedGoalSeconds) || DEFAULT_GOAL_HOURS * 3600,
        ),
      ),
      extendedBreaksCompleted: extDone,
      extendedBreakReady: Boolean(parsed.extendedBreakReady) || earnedExt > extDone,
      cycleNumber: Math.max(1, Math.floor(Number(parsed.cycleNumber ?? 1))),
      accumulatedFocusSeconds: focusSec,
      accumulatedBreakSeconds: breakSec,
      phaseElapsedSeconds: Math.max(0, Math.floor(Number(parsed.phaseElapsedSeconds ?? 0))),
      status: parsed.status === 'running' ? 'running' : 'paused',
      savedAtMs: Number(parsed.savedAtMs) || Date.now(),
    };
  } catch {
    return null;
  }
}

function writeStoredActiveFocus(userId: string, state: StoredFocusState | null): void {
  try {
    const key = getActiveFocusStorageKey(userId);
    if (!state) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(state));
    }
  } catch {
    // ignore storage quota failures
  }
}

function triggerBrowserNotification(title: string, body: string): void {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'granted') {
    try {
      new Notification(title, { body });
    } catch {
      // ignore notification errors
    }
  }
}

function getInitialPhaseElapsed(session: FocusSessionDTO): number {
  if (typeof session.phaseElapsedSeconds === 'number' && session.phaseElapsedSeconds >= 0) {
    const maxSec =
      session.phase === 'focus'
        ? (session.targetFocusMinutes ?? DEFAULT_FOCUS_MINUTES) * 60
        : session.breakKind === 'extended'
          ? FOCUS_EXTENDED_BREAK_SECONDS
          : (session.targetBreakMinutes ?? DEFAULT_BREAK_MINUTES) * 60;
    return Math.min(maxSec, session.phaseElapsedSeconds);
  }
  if (session.phase === 'focus') {
    const targetSec = (session.targetFocusMinutes ?? DEFAULT_FOCUS_MINUTES) * 60;
    return session.actualFocusSeconds % Math.max(1, targetSec);
  }
  const breakTarget =
    session.breakKind === 'extended'
      ? FOCUS_EXTENDED_BREAK_SECONDS
      : (session.targetBreakMinutes ?? DEFAULT_BREAK_MINUTES) * 60;
  return session.actualBreakSeconds % Math.max(1, breakTarget);
}

interface PathFocusTimerModalProps {
  userId: string;
  context: FocusTimerLaunchContext;
  onClose: () => void;
  onActivityConfirmed: () => void;
  onSessionUpdated: () => void;
}

export function PathFocusTimerModal({
  userId,
  context,
  onClose,
  onActivityConfirmed,
  onSessionUpdated,
}: PathFocusTimerModalProps) {
  const { language } = useLanguage();
  const [phaseMode, setPhaseMode] = useState<'setup' | 'active' | 'confirm' | 'summary'>(() => {
    if (context.resumeSession) return 'active';
    const stored = readStoredActiveFocus(userId);
    if (stored) return 'active';
    return 'setup';
  });

  const [subjectName, setSubjectName] = useState(
    context.resumeSession?.subjectName ||
      context.subjectName ||
      tx(language, 'Mathematics', 'الرياضيات', 'Mathématiques'),
  );
  const [topicName, setTopicName] = useState(
    context.resumeSession?.topicName || context.topicName || '',
  );
  const [goalHours, setGoalHours] = useState<number>(() => {
    if (context.resumeSession?.plannedGoalMinutes) {
      return Math.max(
        1,
        Math.min(
          FOCUS_MAX_STUDY_HOURS,
          Math.round((context.resumeSession.plannedGoalMinutes / 60) * 2) / 2,
        ),
      );
    }
    return DEFAULT_GOAL_HOURS;
  });

  const [sessionId, setSessionId] = useState<string | null>(context.resumeSession?.id ?? null);
  const [phase, setPhase] = useState<'focus' | 'break'>(context.resumeSession?.phase ?? 'focus');
  const [breakKind, setBreakKind] = useState<FocusBreakKind>(
    context.resumeSession?.breakKind === 'extended' ? 'extended' : 'standard',
  );
  const [cycleNumber, setCycleNumber] = useState(context.resumeSession?.cycleNumber ?? 1);
  const [status, setStatus] = useState<'running' | 'paused'>('paused');
  const [targetFocusSeconds] = useState(
    (context.resumeSession?.targetFocusMinutes ?? DEFAULT_FOCUS_MINUTES) * 60,
  );
  const [targetBreakSeconds] = useState(
    (context.resumeSession?.targetBreakMinutes ?? DEFAULT_BREAK_MINUTES) * 60,
  );
  const [plannedGoalSeconds, setPlannedGoalSeconds] = useState(
    Math.max(
      DEFAULT_FOCUS_MINUTES * 60,
      Math.min(
        FOCUS_MAX_STUDY_HOURS * 3600,
        (context.resumeSession?.plannedGoalMinutes ?? DEFAULT_GOAL_HOURS * 60) * 60,
      ),
    ),
  );

  const [extendedBreaksCompleted, setExtendedBreaksCompleted] = useState(() => {
    return context.resumeSession?.extendedBreaksCompleted ?? 0;
  });
  const [extendedBreakReady, setExtendedBreakReady] = useState(() => {
    if (!context.resumeSession) return false;
    const earned = Math.floor(
      (context.resumeSession.actualFocusSeconds ?? 0) / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS,
    );
    const done = context.resumeSession.extendedBreaksCompleted ?? 0;
    return Boolean(context.resumeSession.extendedBreakReady) || earned > done;
  });

  const [accumulatedFocusSeconds, setAccumulatedFocusSeconds] = useState(
    context.resumeSession?.actualFocusSeconds ?? 0,
  );
  const [accumulatedBreakSeconds, setAccumulatedBreakSeconds] = useState(
    context.resumeSession?.actualBreakSeconds ?? 0,
  );
  const [phaseElapsedSeconds, setPhaseElapsedSeconds] = useState(() => {
    if (context.resumeSession) {
      return getInitialPhaseElapsed(context.resumeSession);
    }
    return 0;
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [summaryKind, setSummaryKind] = useState<'completed' | 'interrupted' | null>(null);
  const [markTopicCovered, setMarkTopicCovered] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission),
  );

  const lastHeartbeatRef = useRef<number>(Date.now());
  const completingPhaseRef = useRef<boolean>(false);
  const stateRef = useRef({
    sessionId,
    phase,
    breakKind,
    status,
    cycleNumber,
    plannedGoalSeconds,
    extendedBreaksCompleted,
    extendedBreakReady,
    accumulatedFocusSeconds,
    accumulatedBreakSeconds,
    phaseElapsedSeconds,
    subjectName,
    topicName,
  });

  useEffect(() => {
    stateRef.current = {
      sessionId,
      phase,
      breakKind,
      status,
      cycleNumber,
      plannedGoalSeconds,
      extendedBreaksCompleted,
      extendedBreakReady,
      accumulatedFocusSeconds,
      accumulatedBreakSeconds,
      phaseElapsedSeconds,
      subjectName,
      topicName,
    };
  }, [
    sessionId,
    phase,
    breakKind,
    status,
    cycleNumber,
    plannedGoalSeconds,
    extendedBreaksCompleted,
    extendedBreakReady,
    accumulatedFocusSeconds,
    accumulatedBreakSeconds,
    phaseElapsedSeconds,
    subjectName,
    topicName,
  ]);

  const getCurrentBreakTarget = useCallback(
    (kind: FocusBreakKind) =>
      kind === 'extended' ? FOCUS_EXTENDED_BREAK_SECONDS : targetBreakSeconds,
    [targetBreakSeconds],
  );

  useEffect(() => {
    if (context.resumeSession) {
      setStatus('paused');
      setBanner(
        tx(
          language,
          'Session restored as paused. Resume whenever you are ready.',
          'تمت استعادة الجلسة متوقفة مؤقتاً. استأنفها متى كنت جاهزاً.',
          'Session restaurée en pause. Reprenez quand vous êtes prêt.',
        ),
      );
      return;
    }
    const stored = readStoredActiveFocus(userId);
    if (stored) {
      setSessionId(stored.sessionId);
      setSubjectName(stored.subjectName);
      setTopicName(stored.topicName ?? '');
      setPhase(stored.phase);
      setBreakKind(stored.breakKind);
      setCycleNumber(stored.cycleNumber);
      setPlannedGoalSeconds(stored.plannedGoalSeconds);
      setGoalHours(
        Math.max(
          1,
          Math.min(FOCUS_MAX_STUDY_HOURS, Math.round((stored.plannedGoalSeconds / 3600) * 2) / 2),
        ),
      );
      setExtendedBreaksCompleted(stored.extendedBreaksCompleted);
      setExtendedBreakReady(stored.extendedBreakReady);
      setAccumulatedFocusSeconds(stored.accumulatedFocusSeconds);
      setAccumulatedBreakSeconds(stored.accumulatedBreakSeconds);
      setPhaseElapsedSeconds(stored.phaseElapsedSeconds);
      setStatus('paused');
      setPhaseMode('active');
      setBanner(
        tx(
          language,
          'Your active session was paused while you were away. Unattended time was not counted as study time.',
          'تم إيقاف جلستك مؤقتاً أثناء غيابك. لم يُحتسب الوقت غير المراقب ضمن وقت الدراسة.',
          'Votre session a été mise en pause pendant votre absence. Le temps inactif n’a pas été compté.',
        ),
      );
    }
  }, [userId, context.resumeSession, language]);

  const persistLocalSnapshot = useCallback(
    (override?: Partial<StoredFocusState>) => {
      const cur = stateRef.current;
      const id = override?.sessionId ?? cur.sessionId;
      if (!id) return;
      writeStoredActiveFocus(userId, {
        sessionId: id,
        subjectName: override?.subjectName ?? cur.subjectName,
        topicName: override?.topicName ?? (cur.topicName || null),
        plannerTaskId: context.plannerTaskId ?? null,
        planId: context.planId ?? null,
        planItemId: context.planItemId ?? null,
        taskTitle: context.taskTitle ?? null,
        phase: override?.phase ?? cur.phase,
        breakKind: override?.breakKind ?? cur.breakKind,
        targetFocusSeconds,
        targetBreakSeconds,
        plannedGoalSeconds: override?.plannedGoalSeconds ?? cur.plannedGoalSeconds,
        extendedBreaksCompleted:
          override?.extendedBreaksCompleted ?? cur.extendedBreaksCompleted,
        extendedBreakReady: override?.extendedBreakReady ?? cur.extendedBreakReady,
        cycleNumber: override?.cycleNumber ?? cur.cycleNumber,
        accumulatedFocusSeconds:
          override?.accumulatedFocusSeconds ?? cur.accumulatedFocusSeconds,
        accumulatedBreakSeconds:
          override?.accumulatedBreakSeconds ?? cur.accumulatedBreakSeconds,
        phaseElapsedSeconds: override?.phaseElapsedSeconds ?? cur.phaseElapsedSeconds,
        status: override?.status ?? cur.status,
        savedAtMs: Date.now(),
      });
    },
    [userId, context, targetFocusSeconds, targetBreakSeconds],
  );

  const sendBackendSync = useCallback(
    async (
      id: string,
      payload: {
        phase?: 'focus' | 'break';
        breakKind?: FocusBreakKind;
        phaseElapsedSeconds?: number;
        extendedBreaksCompleted?: number;
        extendedBreakReady?: boolean;
        cycleNumber?: number;
        actualFocusSeconds: number;
        actualBreakSeconds: number;
        status: 'in_progress' | 'paused' | 'completed' | 'interrupted';
        interruptedReason?: string;
      },
    ) => {
      const res = await updateFocusSessionApi(id, payload);
      if (res.ok) {
        onSessionUpdated();
      }
      return res;
    },
    [onSessionUpdated],
  );

  // Auto-pause and persist when app is backgrounded or closed so restarting never loses or duplicates time
  useEffect(() => {
    const pauseAndPersist = () => {
      const cur = stateRef.current;
      if (!cur.sessionId || cur.status !== 'running') return;
      stateRef.current = { ...cur, status: 'paused' };
      setStatus('paused');
      persistLocalSnapshot({ status: 'paused' });
      try {
        void apiFetch(`/api/focus-sessions/${encodeURIComponent(cur.sessionId)}`, {
          method: 'PATCH',
          credentials: 'include',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phase: cur.phase,
            breakKind: cur.breakKind,
            phaseElapsedSeconds: cur.phaseElapsedSeconds,
            extendedBreaksCompleted: cur.extendedBreaksCompleted,
            extendedBreakReady: cur.extendedBreakReady,
            cycleNumber: cur.cycleNumber,
            actualFocusSeconds: cur.accumulatedFocusSeconds,
            actualBreakSeconds: cur.accumulatedBreakSeconds,
            status: 'paused',
          }),
        });
      } catch {
        // localStorage snapshot already saved
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        pauseAndPersist();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', pauseAndPersist);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', pauseAndPersist);
    };
  }, [persistLocalSnapshot]);

  // Suppress ordinary UI clicks & ambient notifications during active focused study
  useEffect(() => {
    const activeFocus =
      status === 'running' &&
      phase === 'focus' &&
      (phaseMode === 'active' || phaseMode === 'confirm');
    setFocusSessionAudioActive(activeFocus);
    return () => {
      setFocusSessionAudioActive(false);
    };
  }, [status, phase, phaseMode]);

  const handleStartExtendedBreak = useCallback(async () => {
    const cur = stateRef.current;
    completingPhaseRef.current = false;
    stateRef.current = {
      ...cur,
      phase: 'break',
      breakKind: 'extended',
      phaseElapsedSeconds: 0,
      extendedBreakReady: false,
      status: 'running',
    };
    setPhase('break');
    setBreakKind('extended');
    setPhaseElapsedSeconds(0);
    setExtendedBreakReady(false);
    setStatus('running');
    setPhaseMode('active');
    setBanner(
      tx(
        language,
        '1-hour extended break started. Your study time is safely saved and break time is not counted as study time.',
        'بدأت الاستراحة الممتدة لمدة ساعة. تم حفظ وقت دراستك بأمان ولا يُحتسب وقت الاستراحة كوقت دراسة.',
        'Pause prolongée d’1 heure commencée. Votre temps d’étude est sauvegardé et la pause n’est pas comptée comme étude.',
      ),
    );
    playPathSound('break_start', { bypassFocusMute: true });
    triggerPathHaptic([100, 60, 100]);
    if (cur.sessionId) {
      persistLocalSnapshot({
        phase: 'break',
        breakKind: 'extended',
        phaseElapsedSeconds: 0,
        extendedBreakReady: false,
        status: 'running',
      });
      await sendBackendSync(cur.sessionId, {
        phase: 'break',
        breakKind: 'extended',
        phaseElapsedSeconds: 0,
        extendedBreaksCompleted: cur.extendedBreaksCompleted,
        extendedBreakReady: false,
        cycleNumber: cur.cycleNumber,
        actualFocusSeconds: cur.accumulatedFocusSeconds,
        actualBreakSeconds: cur.accumulatedBreakSeconds,
        status: 'in_progress',
      });
    }
  }, [language, persistLocalSnapshot, sendBackendSync]);

  const handleFinishExtendedBreakEarly = useCallback(async () => {
    const cur = stateRef.current;
    const nextExtDone = Math.max(
      cur.extendedBreaksCompleted + 1,
      Math.floor(cur.accumulatedFocusSeconds / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS),
    );
    const nextCycle = cur.cycleNumber + 1;
    stateRef.current = {
      ...cur,
      phase: 'focus',
      breakKind: 'standard',
      cycleNumber: nextCycle,
      phaseElapsedSeconds: 0,
      extendedBreaksCompleted: nextExtDone,
      extendedBreakReady: false,
      status: 'paused',
    };
    setPhase('focus');
    setBreakKind('standard');
    setCycleNumber(nextCycle);
    setPhaseElapsedSeconds(0);
    setExtendedBreaksCompleted(nextExtDone);
    setExtendedBreakReady(false);
    setStatus('paused');
    setBanner(
      tx(
        language,
        `Extended break ended. Ready for Cycle ${nextCycle} (50 min focus).`,
        `انتهت الاستراحة الممتدة. جاهز للدورة ${nextCycle} (50 دقيقة تركيز).`,
        `Pause prolongée terminée. Prêt pour le cycle ${nextCycle} (50 min de concentration).`,
      ),
    );
    if (cur.sessionId) {
      persistLocalSnapshot({
        phase: 'focus',
        breakKind: 'standard',
        cycleNumber: nextCycle,
        phaseElapsedSeconds: 0,
        extendedBreaksCompleted: nextExtDone,
        extendedBreakReady: false,
        status: 'paused',
      });
      await sendBackendSync(cur.sessionId, {
        phase: 'focus',
        breakKind: 'standard',
        phaseElapsedSeconds: 0,
        extendedBreaksCompleted: nextExtDone,
        extendedBreakReady: false,
        cycleNumber: nextCycle,
        actualFocusSeconds: cur.accumulatedFocusSeconds,
        actualBreakSeconds: cur.accumulatedBreakSeconds,
        status: 'paused',
      });
    }
  }, [language, persistLocalSnapshot, sendBackendSync]);

  const handlePhaseComplete = useCallback(async () => {
    if (completingPhaseRef.current) return;
    completingPhaseRef.current = true;
    try {
      const cur = stateRef.current;
      const focusPrefs = readCachedFocusAlertPreferences();
      if (focusPrefs.soundEnabled) {
        if (cur.phase === 'focus') {
          playPathSound('focus_complete', { bypassFocusMute: true });
          window.setTimeout(() => {
            playPathSound('break_start', { bypassFocusMute: true });
          }, 650);
        } else {
          playPathSound('focus_start', { bypassFocusMute: true });
        }
      }
      if (focusPrefs.vibrationEnabled) {
        triggerPathHaptic([120, 80, 120]);
      }

      if (cur.phase === 'focus') {
        const nextFocus = cur.accumulatedFocusSeconds;
        const earnedExt = Math.floor(nextFocus / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS);
        const shouldOfferExtended = earnedExt > cur.extendedBreaksCompleted;

        if (shouldOfferExtended) {
          stateRef.current = {
            ...cur,
            phase: 'focus',
            breakKind: 'standard',
            phaseElapsedSeconds: 0,
            extendedBreakReady: true,
            status: 'paused',
          };
          setExtendedBreakReady(true);
          setPhaseElapsedSeconds(0);
          setStatus('paused');
          setBanner(
            tx(
              language,
              '4-hour study milestone reached! A 1-hour extended break is now available.',
              'أكملت 4 ساعات من الدراسة! الاستراحة الممتدة لمدة ساعة متاحة الآن.',
              'Palier de 4 heures atteint ! Une pause prolongée d’1 heure est maintenant disponible.',
            ),
          );
          if (focusPrefs.breakRemindersEnabled) {
            triggerBrowserNotification(
              tx(
                language,
                '1-Hour Extended Break Ready',
                'الاستراحة الممتدة لمدة ساعة جاهزة',
                'Pause prolongée d’1 heure disponible',
              ),
              tx(
                language,
                `Great work on ${cur.subjectName}! Take your 1-hour extended break.`,
                `عمل رائع في ${cur.subjectName}! خذ استراحتك الممتدة لمدة ساعة.`,
                `Bravo pour ${cur.subjectName} ! Prenez votre pause prolongée d’1 heure.`,
              ),
            );
          }
          if (cur.sessionId) {
            persistLocalSnapshot({
              phase: 'focus',
              breakKind: 'standard',
              phaseElapsedSeconds: 0,
              extendedBreakReady: true,
              accumulatedFocusSeconds: nextFocus,
              status: 'paused',
            });
            await sendBackendSync(cur.sessionId, {
              phase: 'focus',
              breakKind: 'standard',
              phaseElapsedSeconds: 0,
              extendedBreaksCompleted: cur.extendedBreaksCompleted,
              extendedBreakReady: true,
              cycleNumber: cur.cycleNumber,
              actualFocusSeconds: nextFocus,
              actualBreakSeconds: cur.accumulatedBreakSeconds,
              status: 'paused',
            });
          }
          setPhaseMode('confirm');
          return;
        }

        stateRef.current = {
          ...cur,
          phase: 'break',
          breakKind: 'standard',
          phaseElapsedSeconds: 0,
          status: 'running',
        };
        setPhase('break');
        setBreakKind('standard');
        setPhaseElapsedSeconds(0);
        setStatus('running');
        setBanner(
          tx(
            language,
            'Focus block complete! Take a 10-minute break and confirm your study activity.',
            'اكتملت فترة التركيز! خذ استراحة لمدة 10 دقائق وأكّد نشاطك الدراسي.',
            'Bloc de concentration terminé ! Prenez une pause de 10 minutes et confirmez votre activité.',
          ),
        );
        if (focusPrefs.breakRemindersEnabled) {
          triggerBrowserNotification(
            tx(
              language,
              'PATH Focus Complete',
              'اكتملت جلسة التركيز في PATH',
              'Session de concentration PATH terminée',
            ),
            tx(
              language,
              `50 minutes done on ${cur.subjectName}. Enjoy your 10-minute break!`,
              `أنهيت 50 دقيقة في ${cur.subjectName}. استمتع باستراحة 10 دقائق!`,
              `50 minutes terminées sur ${cur.subjectName}. Profitez de votre pause de 10 minutes !`,
            ),
          );
        }
        if (cur.sessionId) {
          persistLocalSnapshot({
            phase: 'break',
            breakKind: 'standard',
            phaseElapsedSeconds: 0,
            accumulatedFocusSeconds: nextFocus,
            status: 'running',
          });
          await sendBackendSync(cur.sessionId, {
            phase: 'break',
            breakKind: 'standard',
            phaseElapsedSeconds: 0,
            extendedBreaksCompleted: cur.extendedBreaksCompleted,
            extendedBreakReady: cur.extendedBreakReady,
            cycleNumber: cur.cycleNumber,
            actualFocusSeconds: nextFocus,
            actualBreakSeconds: cur.accumulatedBreakSeconds,
            status: 'in_progress',
          });
        }
        setPhaseMode('confirm');
      } else {
        const wasExtended = cur.breakKind === 'extended';
        const nextExtDone = wasExtended
          ? Math.max(
              cur.extendedBreaksCompleted + 1,
              Math.floor(cur.accumulatedFocusSeconds / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS),
            )
          : cur.extendedBreaksCompleted;
        const nextCycle = cur.cycleNumber + 1;

        stateRef.current = {
          ...cur,
          phase: 'focus',
          breakKind: 'standard',
          cycleNumber: nextCycle,
          phaseElapsedSeconds: 0,
          extendedBreaksCompleted: nextExtDone,
          extendedBreakReady: false,
          status: 'paused',
        };
        setPhase('focus');
        setBreakKind('standard');
        setCycleNumber(nextCycle);
        setPhaseElapsedSeconds(0);
        setExtendedBreaksCompleted(nextExtDone);
        setExtendedBreakReady(false);
        setStatus('paused');
        setBanner(
          wasExtended
            ? tx(
                language,
                `1-hour extended break complete! Ready for Cycle ${nextCycle} (50 min focus).`,
                `انتهت الاستراحة الممتدة! جاهز للدورة ${nextCycle} (50 دقيقة تركيز).`,
                `Pause prolongée d’1 heure terminée ! Prêt pour le cycle ${nextCycle} (50 min).`,
              )
            : tx(
                language,
                `Break finished! Ready for Cycle ${nextCycle} (50 min focus).`,
                `انتهت الاستراحة! جاهز للدورة ${nextCycle} (50 دقيقة تركيز).`,
                `Pause terminée ! Prêt pour le cycle ${nextCycle} (50 min de concentration).`,
              ),
        );
        if (focusPrefs.breakRemindersEnabled) {
          triggerBrowserNotification(
            tx(
              language,
              'PATH Break Finished',
              'انتهت الاستراحة في PATH',
              'Pause PATH terminée',
            ),
            tx(
              language,
              `Ready to start Cycle ${nextCycle} for ${cur.subjectName}.`,
              `جاهز لبدء الدورة ${nextCycle} لمادة ${cur.subjectName}.`,
              `Prêt à démarrer le cycle ${nextCycle} pour ${cur.subjectName}.`,
            ),
          );
        }
        if (cur.sessionId) {
          persistLocalSnapshot({
            phase: 'focus',
            breakKind: 'standard',
            cycleNumber: nextCycle,
            phaseElapsedSeconds: 0,
            extendedBreaksCompleted: nextExtDone,
            extendedBreakReady: false,
            status: 'paused',
          });
          await sendBackendSync(cur.sessionId, {
            phase: 'focus',
            breakKind: 'standard',
            phaseElapsedSeconds: 0,
            extendedBreaksCompleted: nextExtDone,
            extendedBreakReady: false,
            cycleNumber: nextCycle,
            actualFocusSeconds: cur.accumulatedFocusSeconds,
            actualBreakSeconds: cur.accumulatedBreakSeconds,
            status: 'paused',
          });
        }
      }
    } finally {
      completingPhaseRef.current = false;
    }
  }, [persistLocalSnapshot, sendBackendSync, language]);

  useEffect(() => {
    if (status !== 'running' || (phaseMode !== 'active' && phaseMode !== 'confirm')) return;

    lastHeartbeatRef.current = Date.now();
    const timer = window.setInterval(() => {
      const cur = stateRef.current;
      const targetSec =
        cur.phase === 'focus' ? targetFocusSeconds : getCurrentBreakTarget(cur.breakKind);
      const nextPhaseElapsed = cur.phaseElapsedSeconds + 1;

      if (cur.phase === 'focus') {
        const nextFocusTotal = cur.accumulatedFocusSeconds + 1;
        const earnedExt = Math.floor(nextFocusTotal / FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS);
        const justUnlockedExtended =
          !cur.extendedBreakReady && earnedExt > cur.extendedBreaksCompleted;
        const nextExtReady = cur.extendedBreakReady || justUnlockedExtended;

        stateRef.current = {
          ...cur,
          accumulatedFocusSeconds: nextFocusTotal,
          phaseElapsedSeconds: nextPhaseElapsed,
          extendedBreakReady: nextExtReady,
        };
        setAccumulatedFocusSeconds(nextFocusTotal);
        setPhaseElapsedSeconds(nextPhaseElapsed);
        if (justUnlockedExtended) {
          setExtendedBreakReady(true);
          const milestoneHours = earnedExt * 4;
          setBanner(
            tx(
              language,
              `${milestoneHours} hours of study completed! A 1-hour extended break is now available.`,
              `أكملت ${milestoneHours} ساعات من الدراسة! يمكنك الآن أخذ استراحة ممتدة لمدة ساعة.`,
              `${milestoneHours} heures d’étude accomplies ! Une pause prolongée d’1 heure est disponible.`,
            ),
          );
          const focusPrefs = readCachedFocusAlertPreferences();
          if (focusPrefs.soundEnabled) {
            playPathSound('focus_complete', { bypassFocusMute: true });
          }
          if (focusPrefs.vibrationEnabled) {
            triggerPathHaptic([120, 60, 120]);
          }
        }
        persistLocalSnapshot({
          accumulatedFocusSeconds: nextFocusTotal,
          phaseElapsedSeconds: nextPhaseElapsed,
          extendedBreakReady: nextExtReady,
          status: 'running',
        });
        if (
          (justUnlockedExtended || Date.now() - lastHeartbeatRef.current >= 15_000) &&
          cur.sessionId
        ) {
          lastHeartbeatRef.current = Date.now();
          void sendBackendSync(cur.sessionId, {
            phase: 'focus',
            breakKind: 'standard',
            phaseElapsedSeconds: nextPhaseElapsed,
            extendedBreaksCompleted: cur.extendedBreaksCompleted,
            extendedBreakReady: nextExtReady,
            cycleNumber: cur.cycleNumber,
            actualFocusSeconds: nextFocusTotal,
            actualBreakSeconds: cur.accumulatedBreakSeconds,
            status: 'in_progress',
          });
        }
      } else {
        const nextBreakTotal = cur.accumulatedBreakSeconds + 1;
        stateRef.current = {
          ...cur,
          accumulatedBreakSeconds: nextBreakTotal,
          phaseElapsedSeconds: nextPhaseElapsed,
        };
        setAccumulatedBreakSeconds(nextBreakTotal);
        setPhaseElapsedSeconds(nextPhaseElapsed);
        persistLocalSnapshot({
          accumulatedBreakSeconds: nextBreakTotal,
          phaseElapsedSeconds: nextPhaseElapsed,
          status: 'running',
        });
        if (Date.now() - lastHeartbeatRef.current >= 20_000 && cur.sessionId) {
          lastHeartbeatRef.current = Date.now();
          void sendBackendSync(cur.sessionId, {
            phase: 'break',
            breakKind: cur.breakKind,
            phaseElapsedSeconds: nextPhaseElapsed,
            extendedBreaksCompleted: cur.extendedBreaksCompleted,
            extendedBreakReady: cur.extendedBreakReady,
            cycleNumber: cur.cycleNumber,
            actualFocusSeconds: cur.accumulatedFocusSeconds,
            actualBreakSeconds: nextBreakTotal,
            status: 'in_progress',
          });
        }
      }

      if (nextPhaseElapsed >= targetSec) {
        void handlePhaseComplete();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    status,
    phaseMode,
    targetFocusSeconds,
    getCurrentBreakTarget,
    persistLocalSnapshot,
    sendBackendSync,
    handlePhaseComplete,
    language,
  ]);

  const handleRequestNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
    } catch {
      // ignore
    }
  };

  const handleStartNewSession = async () => {
    const cleanSubject =
      subjectName.trim() || tx(language, 'General Study', 'مذاكرة عامة', 'Étude générale');
    const clampedGoalHours = Math.max(1, Math.min(FOCUS_MAX_STUDY_HOURS, goalHours));
    const goalMinutes = Math.round(clampedGoalHours * 60);
    const goalSeconds = goalMinutes * 60;

    setBusy(true);
    setError(null);
    const res = await startFocusSessionApi({
      subjectName: cleanSubject,
      topicName: topicName.trim() || null,
      plannerTaskId: context.plannerTaskId ?? null,
      planId: context.planId ?? null,
      planItemId: context.planItemId ?? null,
      targetFocusMinutes: DEFAULT_FOCUS_MINUTES,
      targetBreakMinutes: DEFAULT_BREAK_MINUTES,
      plannedGoalMinutes: goalMinutes,
      cycleNumber: 1,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }

    const s = res.data.session;
    completingPhaseRef.current = false;
    stateRef.current = {
      sessionId: s.id,
      subjectName: s.subjectName,
      topicName: s.topicName ?? '',
      phase: 'focus',
      breakKind: 'standard',
      status: 'running',
      cycleNumber: 1,
      plannedGoalSeconds: goalSeconds,
      extendedBreaksCompleted: 0,
      extendedBreakReady: false,
      accumulatedFocusSeconds: 0,
      accumulatedBreakSeconds: 0,
      phaseElapsedSeconds: 0,
    };
    setSessionId(s.id);
    setSubjectName(s.subjectName);
    setTopicName(s.topicName ?? '');
    setPhase('focus');
    setBreakKind('standard');
    setCycleNumber(1);
    setPlannedGoalSeconds(goalSeconds);
    setExtendedBreaksCompleted(0);
    setExtendedBreakReady(false);
    setAccumulatedFocusSeconds(0);
    setAccumulatedBreakSeconds(0);
    setPhaseElapsedSeconds(0);
    setStatus('running');
    setBanner(null);
    setPhaseMode('active');

    writeStoredActiveFocus(userId, {
      sessionId: s.id,
      subjectName: s.subjectName,
      topicName: s.topicName,
      plannerTaskId: context.plannerTaskId ?? null,
      planId: context.planId ?? null,
      planItemId: context.planItemId ?? null,
      taskTitle: context.taskTitle ?? null,
      phase: 'focus',
      breakKind: 'standard',
      targetFocusSeconds,
      targetBreakSeconds,
      plannedGoalSeconds: goalSeconds,
      extendedBreaksCompleted: 0,
      extendedBreakReady: false,
      cycleNumber: 1,
      accumulatedFocusSeconds: 0,
      accumulatedBreakSeconds: 0,
      phaseElapsedSeconds: 0,
      status: 'running',
      savedAtMs: Date.now(),
    });
    playPathSound('focus_start', { bypassFocusMute: true });
    triggerPathHaptic(16);
    onSessionUpdated();
  };

  const handlePauseResume = async () => {
    if (!sessionId) return;
    const nextStatus: 'running' | 'paused' = status === 'running' ? 'paused' : 'running';
    stateRef.current = { ...stateRef.current, status: nextStatus };
    setStatus(nextStatus);
    persistLocalSnapshot({ status: nextStatus });
    await sendBackendSync(sessionId, {
      phase,
      breakKind,
      phaseElapsedSeconds,
      extendedBreaksCompleted,
      extendedBreakReady,
      cycleNumber,
      actualFocusSeconds: accumulatedFocusSeconds,
      actualBreakSeconds: accumulatedBreakSeconds,
      status: nextStatus === 'running' ? 'in_progress' : 'paused',
    });
    if (nextStatus === 'paused') {
      setBanner(
        tx(
          language,
          'Timer paused. Paused time is never counted toward your study stats.',
          'تم إيقاف المؤقت مؤقتاً. لا يُحتسب وقت التوقف ضمن إحصائيات دراستك.',
          'Minuteur en pause. Le temps de pause n’est jamais compté dans vos statistiques.',
        ),
      );
    } else {
      setBanner(null);
      if (phase === 'break') {
        playPathSound('break_start', { bypassFocusMute: true });
      } else {
        playPathSound('focus_start', { bypassFocusMute: true });
      }
    }
  };

  const handleEndSession = async () => {
    if (!sessionId) {
      writeStoredActiveFocus(userId, null);
      onClose();
      return;
    }
    setBusy(true);
    const reachedTarget = accumulatedFocusSeconds >= Math.floor(targetFocusSeconds * 0.95);
    const finalStatus: 'completed' | 'interrupted' = reachedTarget ? 'completed' : 'interrupted';

    const res = await sendBackendSync(sessionId, {
      phase,
      breakKind,
      phaseElapsedSeconds,
      extendedBreaksCompleted,
      extendedBreakReady,
      cycleNumber,
      actualFocusSeconds: accumulatedFocusSeconds,
      actualBreakSeconds: accumulatedBreakSeconds,
      status: finalStatus,
      interruptedReason: finalStatus === 'interrupted' ? 'Ended early by student' : undefined,
    });
    setBusy(false);
    writeStoredActiveFocus(userId, null);

    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus('paused');
    setSummaryKind(res.data.session.status === 'completed' ? 'completed' : 'interrupted');
    if (res.data.session.status === 'completed') {
      setPhaseMode('confirm');
    } else {
      setPhaseMode('summary');
    }
  };

  const handleConfirmActivity = async (confirmed: boolean) => {
    if (!sessionId) {
      onClose();
      return;
    }
    setBusy(true);
    const res = await confirmFocusActivityApi(sessionId, {
      confirmed,
      markTopicCovered,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (confirmed) {
      playPathSound('task_complete', { bypassFocusMute: true });
      onActivityConfirmed();
    }
    if (extendedBreakReady) {
      setPhaseMode('active');
      setBanner(
        tx(
          language,
          'You completed 4 hours of study! Start your 1-hour extended break whenever you are ready.',
          'أكملت 4 ساعات من الدراسة! ابدأ استراحتك الممتدة لمدة ساعة عندما تكون جاهزاً.',
          'Vous avez accompli 4 heures d’étude ! Lancez votre pause prolongée d’1 heure quand vous êtes prêt.',
        ),
      );
      return;
    }
    if (phase === 'break' && status === 'running') {
      setPhaseMode('active');
      setBanner(
        confirmed
          ? tx(
              language,
              'Activity confirmed and synced to your Daily Plan. Enjoy your break!',
              'تم تأكيد النشاط ومزامنته مع خطتك اليومية. استمتع باستراحتك!',
              'Activité confirmée et synchronisée avec votre planning. Profitez de votre pause !',
            )
          : tx(
              language,
              'Got it — topic kept open so you can continue later.',
              'حسناً — سيبقى الموضوع مفتوحاً لتكمله لاحقاً.',
              'Compris — le sujet reste ouvert pour continuer plus tard.',
            ),
      );
    } else {
      writeStoredActiveFocus(userId, null);
      setSummaryKind('completed');
      setPhaseMode('summary');
    }
  };

  const isExtendedBreak = phase === 'break' && breakKind === 'extended';
  const targetSec = phase === 'focus' ? targetFocusSeconds : getCurrentBreakTarget(breakKind);
  const remainingSec = Math.max(0, targetSec - phaseElapsedSeconds);
  const progress = Math.min(1, Math.max(0, phaseElapsedSeconds / Math.max(1, targetSec)));
  const radius = 104;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - progress);
  const showsHours = remainingSec >= 3600;

  const nextMilestoneSeconds =
    (extendedBreaksCompleted + 1) * FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS;
  const secondsUntilExtendedBreak = Math.max(0, nextMilestoneSeconds - accumulatedFocusSeconds);
  const segmentProgress = extendedBreakReady
    ? 1
    : Math.min(
        1,
        Math.max(
          0,
          (accumulatedFocusSeconds - extendedBreaksCompleted * FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS) /
            FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS,
        ),
      );

  const ringColor = isExtendedBreak ? '#34D399' : phase === 'focus' ? '#FFD600' : '#E8DFB0';
  const expectedExtendedBreaks = Math.floor(goalHours / 4);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="path-focus-timer-title"
      className="fixed inset-0 z-[92] flex items-center justify-center bg-black/90 backdrop-blur-sm p-4"
      onClick={() => {
        if (phaseMode === 'setup' || phaseMode === 'summary') onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] max-h-[92vh] overflow-y-auto rounded-3xl bg-[#0D0D0D] border border-[#2B2614] shadow-[0_0_80px_rgba(255,214,0,0.08)] flex flex-col"
      >
        {/* Top bar */}
        <div className="px-5 py-4 border-b border-[#1E1E1E] flex items-center justify-between gap-3 sticky top-0 bg-[#0D0D0D] z-10">
          <div className="flex items-center gap-2 min-w-0">
            {phase === 'break' && phaseMode === 'active' ? (
              <Coffee
                className={`w-4 h-4 shrink-0 ${isExtendedBreak ? 'text-[#34D399]' : 'text-[#FFD600]'}`}
              />
            ) : (
              <Flame className="w-4 h-4 text-[#FFD600] shrink-0" />
            )}
            <h2
              id="path-focus-timer-title"
              className="font-display font-bold text-[16px] text-white truncate"
            >
              {language === 'ar' ? (
                <>
                  مؤقت التركيز <span className="font-brand-latin">PATH</span> ·{' '}
                  <span className="path-ltr tabular-nums">50/10</span>
                </>
              ) : language === 'fr' ? (
                'Minuteur PATH · 50/10'
              ) : (
                'PATH Focus Timer · 50/10'
              )}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (status === 'running' && sessionId) {
                stateRef.current = { ...stateRef.current, status: 'paused' };
                persistLocalSnapshot({ status: 'paused' });
                void sendBackendSync(sessionId, {
                  phase,
                  breakKind,
                  phaseElapsedSeconds,
                  extendedBreaksCompleted,
                  extendedBreakReady,
                  cycleNumber,
                  actualFocusSeconds: accumulatedFocusSeconds,
                  actualBreakSeconds: accumulatedBreakSeconds,
                  status: 'paused',
                });
              }
              onClose();
            }}
            aria-label={tx(
              language,
              'Minimize focus timer',
              'تصغير مؤقت التركيز',
              'Réduire le minuteur',
            )}
            className="w-8 h-8 rounded-xl bg-[#171717] border border-[#262626] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div
              className="rounded-2xl bg-[#261414] border border-[#4D2424] px-3.5 py-2.5 text-[12.5px] text-[#FF9B92]"
              dir="auto"
            >
              {error}
            </div>
          )}

          {/* SETUP */}
          {phaseMode === 'setup' && (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <p className="font-display font-bold text-[22px] text-white">
                  {tx(
                    language,
                    '50 min Focus / 10 min Break',
                    '50 دقيقة تركيز / 10 دقائق استراحة',
                    '50 min concentration / 10 min pause',
                  )}
                </p>
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    language,
                    'Paused and break times are never counted. Only genuine study time is logged.',
                    'لا يُحتسب وقت التوقف أو الاستراحة أبداً. يُسجّل وقت الدراسة الفعلي فقط.',
                    'Les pauses ne sont jamais comptées. Seul le temps d’étude réel est enregistré.',
                  )}
                </p>
              </div>

              <div className="space-y-3 text-start">
                <label className="block space-y-1">
                  <span className="text-[12px] font-semibold text-[#CFCFCF]">
                    {tx(language, 'Subject', 'المادة', 'Matière')}
                  </span>
                  <input
                    type="text"
                    value={subjectName}
                    onChange={(e) => setSubjectName(e.target.value)}
                    dir="auto"
                    placeholder={tx(
                      language,
                      'e.g. Mathematics',
                      'مثال: الرياضيات',
                      'ex. Mathématiques',
                    )}
                    className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#141414] border border-[#262626] text-[14px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[12px] font-semibold text-[#CFCFCF]">
                    {tx(language, 'Topic or Activity', 'الموضوع أو النشاط', 'Sujet ou activité')}
                  </span>
                  <input
                    type="text"
                    value={topicName}
                    onChange={(e) => setTopicName(e.target.value)}
                    dir="auto"
                    placeholder={tx(
                      language,
                      'e.g. Quadratic Equations',
                      'مثال: المعادلات التربيعية',
                      'ex. Équations quadratiques',
                    )}
                    className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#141414] border border-[#262626] text-[14px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                  />
                </label>

                {/* Study plan duration up to 12 hours */}
                <div className="rounded-2xl bg-[#141414] border border-[#262626] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#CFCFCF]">
                      {tx(
                        language,
                        'Study plan duration',
                        'مدة خطة الدراسة',
                        'Durée du plan d’étude',
                      )}
                    </span>
                    <span className="font-display font-bold text-[14px] text-[#FFD600] tabular-nums path-ltr">
                      {goalHours}h / {FOCUS_MAX_STUDY_HOURS}h
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={FOCUS_MAX_STUDY_HOURS}
                    step={0.5}
                    value={goalHours}
                    onChange={(e) => setGoalHours(Number(e.target.value))}
                    aria-label={tx(
                      language,
                      'Study plan duration in hours',
                      'مدة خطة الدراسة بالساعات',
                      'Durée du plan d’étude en heures',
                    )}
                    className="w-full accent-[#FFD600]"
                  />
                  <div
                    className="flex items-center justify-between text-[10.5px] text-[#7D7D7D] tabular-nums"
                    dir="ltr"
                  >
                    <span>1h</span>
                    <span>4h</span>
                    <span>8h</span>
                    <span>12h</span>
                  </div>
                  <p className="text-[11.5px] text-[#9A9A9A] leading-relaxed">
                    {expectedExtendedBreaks > 0
                      ? tx(
                          language,
                          `Includes ${expectedExtendedBreaks} extended 1-hour break${expectedExtendedBreaks > 1 ? 's' : ''} (every 4 hours of study).`,
                          `يتضمن ${expectedExtendedBreaks === 1 ? 'استراحة ممتدة واحدة' : expectedExtendedBreaks === 2 ? 'استراحتين ممتدتين' : `${expectedExtendedBreaks} استراحات ممتدة`} لمدة ساعة (بعد كل 4 ساعات دراسة).`,
                          `Inclut ${expectedExtendedBreaks} pause${expectedExtendedBreaks > 1 ? 's' : ''} prolongée${expectedExtendedBreaks > 1 ? 's' : ''} d’1 h (toutes les 4 h d’étude).`,
                        )
                      : tx(
                          language,
                          'A 1-hour extended break unlocks automatically after every 4 hours of study.',
                          'تُفتح استراحة ممتدة لمدة ساعة تلقائياً بعد كل 4 ساعات من الدراسة.',
                          'Une pause prolongée d’1 h se débloque automatiquement toutes les 4 h d’étude.',
                        )}
                  </p>
                </div>
              </div>

              {notifPermission === 'default' && (
                <button
                  type="button"
                  onClick={() => void handleRequestNotifications()}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-[#17160E] border border-[#3B3314] text-[12.5px] font-medium text-[#E8DFB0] flex items-center justify-center gap-2 cursor-pointer hover:border-[#FFD600]/50"
                >
                  <Bell className="w-3.5 h-3.5 text-[#FFD600]" />
                  <span>
                    {tx(
                      language,
                      'Enable transition alerts (Focus ↔ Break)',
                      'تفعيل تنبيهات الانتقال (تركيز ↔ استراحة)',
                      'Activer les alertes (Concentration ↔ Pause)',
                    )}
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStartNewSession()}
                className="w-full min-h-[48px] rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>
                  {busy
                    ? tx(language, 'Starting…', 'جارٍ البدء…', 'Démarrage…')
                    : tx(
                        language,
                        'Start Focus Session',
                        'بدء جلسة التركيز',
                        'Démarrer la session',
                      )}
                </span>
              </button>
            </div>
          )}

          {/* ACTIVE TIMER */}
          {phaseMode === 'active' && (
            <div className="space-y-5">
              <div className="text-center space-y-1.5">
                <div className="inline-flex items-center gap-1.5 justify-center">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isExtendedBreak
                        ? 'bg-[#34D399]'
                        : phase === 'break'
                          ? 'bg-[#E8DFB0]'
                          : 'bg-[#FFD600]'
                    }`}
                  />
                  <p
                    className={`text-[11.5px] font-semibold uppercase tracking-[0.08em] rtl:tracking-normal ${
                      isExtendedBreak
                        ? 'text-[#34D399]'
                        : phase === 'break'
                          ? 'text-[#E8DFB0]'
                          : 'text-[#FFD600]'
                    }`}
                  >
                    {isExtendedBreak
                      ? tx(
                          language,
                          'Extended Break · 1 Hour',
                          'استراحة ممتدة · ساعة واحدة',
                          'Pause prolongée · 1 heure',
                        )
                      : phase === 'break'
                        ? tx(
                            language,
                            `Cycle ${cycleNumber} · Short Break (10m)`,
                            `الدورة ${cycleNumber} · استراحة قصيرة (10 د)`,
                            `Cycle ${cycleNumber} · Pause courte (10 min)`,
                          )
                        : tx(
                            language,
                            `Cycle ${cycleNumber} · Focused Study`,
                            `الدورة ${cycleNumber} · مذاكرة مركّزة`,
                            `Cycle ${cycleNumber} · Étude concentrée`,
                          )}
                  </p>
                </div>
                <h3 className="font-display font-bold text-[20px] text-white truncate" dir="auto">
                  {subjectName}
                </h3>
                {topicName && (
                  <p className="text-[13px] text-[#A8A8A8] truncate" dir="auto">
                    {topicName}
                  </p>
                )}
              </div>

              {banner && (
                <div
                  className={`rounded-xl px-3 py-2 text-[12px] text-center border ${
                    isExtendedBreak
                      ? 'bg-[#10201A] border-[#1F4A3A] text-[#A7F3D0]'
                      : 'bg-[#18160E] border-[#3B3314] text-[#E8DFB0]'
                  }`}
                >
                  {banner}
                </div>
              )}

              {/* Extended break available prompt */}
              {extendedBreakReady && phase !== 'break' && (
                <div className="rounded-2xl bg-[#10201A] border border-[#245A45] p-3.5 space-y-2.5 text-start">
                  <div className="flex items-start gap-2.5">
                    <Sparkles className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-[13px] font-display font-bold text-[#A7F3D0]">
                        {tx(
                          language,
                          '1-Hour Extended Break Available',
                          'الاستراحة الممتدة لمدة ساعة متاحة الآن',
                          'Pause prolongée d’1 heure disponible',
                        )}
                      </p>
                      <p className="text-[11.5px] text-[#86EFAC]/85 mt-0.5">
                        {tx(
                          language,
                          'You earned a full hour to recharge after 4 hours of study. Your progress is safely saved.',
                          'استحققت استراحة كاملة لمدة ساعة بعد 4 ساعات من الدراسة. تقدمك محفوظ بأمان.',
                          'Vous avez mérité 1 heure de pause après 4 h d’étude. Votre progression est sauvegardée.',
                        )}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartExtendedBreak()}
                    className="w-full min-h-[40px] rounded-full bg-[#34D399] hover:bg-[#2CC58E] text-[#052E16] font-display font-bold text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Coffee className="w-4 h-4" />
                    <span>
                      {tx(
                        language,
                        'Take 1-Hour Extended Break',
                        'بدء الاستراحة الممتدة (ساعة)',
                        'Prendre la pause prolongée (1 h)',
                      )}
                    </span>
                  </button>
                </div>
              )}

              {/* Circular SVG Progress Ring */}
              <div
                className="relative w-[240px] h-[240px] mx-auto flex items-center justify-center"
                dir="ltr"
              >
                <svg className="w-full h-full -rotate-90" viewBox="0 0 240 240">
                  <circle
                    cx="120"
                    cy="120"
                    r={radius}
                    fill="none"
                    stroke="#1D1D1D"
                    strokeWidth="12"
                  />
                  <circle
                    cx="120"
                    cy="120"
                    r={radius}
                    fill="none"
                    stroke={ringColor}
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    className="transition-[stroke-dashoffset] duration-700 ease-linear"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center px-3">
                  <span
                    className={`font-display font-bold leading-none text-white tabular-nums tracking-[-0.03em] ${
                      showsHours ? 'text-[36px]' : 'text-[44px]'
                    }`}
                  >
                    {formatSecondsHMS(remainingSec)}
                  </span>
                  <span
                    className="mt-2 text-[12px] font-semibold text-[#9A9A9A] tabular-nums text-center"
                    dir={language === 'ar' ? 'rtl' : 'ltr'}
                  >
                    {isExtendedBreak
                      ? tx(
                          language,
                          'Extended break remaining',
                          'المتبقي من الاستراحة الممتدة',
                          'Pause prolongée restante',
                        )
                      : tx(
                          language,
                          'Study logged:',
                          'الدراسة المسجّلة:',
                          'Étude enregistrée :',
                        )}
                    {!isExtendedBreak && (
                      <>
                        {' '}
                        <span className="path-ltr text-white">
                          {formatSecondsHMS(accumulatedFocusSeconds)}
                        </span>
                      </>
                    )}
                  </span>
                </div>
              </div>

              {/* Accumulated study progress & next 4-hour extended break indicator */}
              <div className="rounded-2xl bg-[#141414] border border-[#232323] p-3 space-y-2 text-start">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="text-[#9A9A9A]">
                    {tx(
                      language,
                      'Accumulated study time',
                      'إجمالي وقت الدراسة',
                      'Temps d’étude cumulé',
                    )}
                  </span>
                  <span className="font-semibold text-white tabular-nums path-ltr">
                    {formatSecondsHMS(accumulatedFocusSeconds)} /{' '}
                    {formatSecondsHMS(plannedGoalSeconds)}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[#242424] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      extendedBreakReady ? 'bg-[#34D399]' : 'bg-[#FFD600]'
                    }`}
                    style={{ width: `${Math.round(segmentProgress * 100)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#8A8A8A]">
                  <span>
                    {extendedBreakReady
                      ? tx(
                          language,
                          'Next 1-hr break ready',
                          'الاستراحة الممتدة جاهزة',
                          'Pause d’1 h disponible',
                        )
                      : tx(
                          language,
                          'Next 1-hr break in',
                          'الاستراحة الممتدة بعد',
                          'Prochaine pause d’1 h dans',
                        )}
                  </span>
                  <span className="tabular-nums path-ltr text-[#CFCFCF]">
                    {extendedBreakReady ? '00:00' : formatSecondsHMS(secondsUntilExtendedBreak)}
                  </span>
                </div>
              </div>

              {/* Controls */}
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePauseResume()}
                  className={`flex-1 min-h-[46px] rounded-full font-display font-bold text-[14px] flex items-center justify-center gap-2 cursor-pointer ${
                    isExtendedBreak
                      ? 'bg-[#34D399] hover:bg-[#2CC58E] text-[#052E16]'
                      : 'bg-[#FFD600] hover:bg-[#F5CE00] text-black'
                  }`}
                >
                  {status === 'running' ? (
                    <>
                      <Pause className="w-4 h-4 fill-current" />
                      <span>{tx(language, 'Pause', 'إيقاف مؤقت', 'Pause')}</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4 fill-current" />
                      <span>{tx(language, 'Resume', 'استئناف', 'Reprendre')}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleEndSession()}
                  className="min-h-[46px] px-4 rounded-full bg-[#1C1C1C] hover:bg-[#262626] border border-[#2F2F2F] text-white text-[13.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>{tx(language, 'End', 'إنهاء', 'Terminer')}</span>
                </button>
              </div>

              {isExtendedBreak && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleFinishExtendedBreakEarly()}
                  className="w-full min-h-[38px] rounded-full bg-[#161616] hover:bg-[#1F1F1F] border border-[#2A2A2A] text-[12.5px] font-semibold text-[#CFCFCF] cursor-pointer"
                >
                  {tx(
                    language,
                    'End extended break & return to study',
                    'إنهاء الاستراحة الممتدة والعودة للدراسة',
                    'Terminer la pause et reprendre l’étude',
                  )}
                </button>
              )}

              <p className="text-center text-[11.5px] text-[#7A7A7A]">
                {tx(
                  language,
                  'Closing the app pauses the timer and preserves your exact progress without counting break or offline time.',
                  'إغلاق التطبيق يوقف المؤقت مؤقتاً ويحفظ تقدمك بدقة دون احتساب وقت الاستراحة أو الغياب.',
                  'Fermer l’application met le minuteur en pause et conserve votre progression exacte.',
                )}
              </p>
            </div>
          )}

          {/* CONFIRM ACTIVITY */}
          {phaseMode === 'confirm' && (
            <div className="space-y-4 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[#1F1C0E] border border-[#FFD600]/45 mx-auto flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6 text-[#FFD600]" />
              </div>
              <div className="space-y-1">
                <h3 className="font-display font-bold text-[20px] text-white">
                  {tx(
                    language,
                    'Did you complete your study activity?',
                    'هل أنهيت نشاطك الدراسي؟',
                    'Avez-vous terminé votre activité d’étude ?',
                  )}
                </h3>
                <p className="text-[13px] text-[#9A9A9A]">
                  <span dir="auto">{topicName || subjectName}</span> ·{' '}
                  <span className="path-ltr tabular-nums">
                    {formatSecondsHMS(accumulatedFocusSeconds)}
                  </span>{' '}
                  {tx(language, 'studied', 'دراسة', 'étudié')}
                </p>
                <p className="text-[12px] text-[#808080]">
                  {language === 'ar' ? (
                    <>
                      لن يحدّد <span className="font-brand-latin">PATH</span> هذا الموضوع كمُتقن إلا
                      بعد تأكيدك.
                    </>
                  ) : language === 'fr' ? (
                    'PATH ne marquera ce sujet comme maîtrisé qu’après votre confirmation.'
                  ) : (
                    'PATH will not mark this topic mastered unless you confirm.'
                  )}
                </p>
              </div>

              {extendedBreakReady && (
                <div className="rounded-xl bg-[#10201A] border border-[#245A45] px-3 py-2 text-[12px] text-[#A7F3D0]">
                  {tx(
                    language,
                    'After confirming, you can start your 1-hour extended break.',
                    'بعد التأكيد يمكنك بدء استراحتك الممتدة لمدة ساعة.',
                    'Après confirmation, vous pourrez lancer votre pause prolongée d’1 heure.',
                  )}
                </div>
              )}

              {context.planItemId && (
                <label className="flex items-center justify-center gap-2 text-[12.5px] text-[#CFCFCF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markTopicCovered}
                    onChange={(e) => setMarkTopicCovered(e.target.checked)}
                    className="w-4 h-4 accent-[#FFD600]"
                  />
                  <span>
                    {tx(
                      language,
                      'Also mark this planned topic as covered',
                      'تحديد هذا الموضوع المخطط كمُنجز أيضاً',
                      'Marquer aussi ce sujet planifié comme couvert',
                    )}
                  </span>
                </label>
              )}

              <div className="grid grid-cols-1 gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmActivity(true)}
                  className="min-h-[44px] rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14px] cursor-pointer"
                >
                  {tx(language, 'Yes, I completed it', 'نعم، أنهيته', 'Oui, c’est terminé')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmActivity(false)}
                  className="min-h-[44px] rounded-full bg-[#1B1B1B] border border-[#2D2D2D] text-white text-[13.5px] font-semibold cursor-pointer"
                >
                  {tx(
                    language,
                    'Not yet — keep it open',
                    'ليس بعد — أبقه مفتوحاً',
                    'Pas encore — laisser ouvert',
                  )}
                </button>
              </div>
            </div>
          )}

          {/* SESSION SUMMARY */}
          {phaseMode === 'summary' && (
            <div className="space-y-4 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[#191919] border border-[#2E2E2E] mx-auto flex items-center justify-center">
                {summaryKind === 'completed' ? (
                  <CheckCircle2 className="w-6 h-6 text-[#FFD600]" />
                ) : (
                  <RotateCcw className="w-6 h-6 text-[#E8DFB0]" />
                )}
              </div>
              <div className="space-y-1">
                <h3 className="font-display font-bold text-[20px] text-white">
                  {summaryKind === 'completed'
                    ? tx(language, 'Session Completed', 'اكتملت الجلسة', 'Session terminée')
                    : tx(
                        language,
                        'Session Recorded as Interrupted',
                        'تم حفظ الجلسة كجلسة متوقفة',
                        'Session enregistrée comme interrompue',
                      )}
                </h3>
                <p className="text-[13px] text-[#9A9A9A]">
                  {summaryKind === 'completed'
                    ? language === 'ar' ? (
                        <>
                          عمل رائع! تمت إضافة جلستك المكتملة إلى إحصائيات{' '}
                          <span className="font-brand-latin">PATH</span>.
                        </>
                      ) : language === 'fr' ? (
                        'Bravo ! Votre session terminée a été ajoutée aux statistiques PATH.'
                      ) : (
                        'Great work! Your completed session has been added to PATH Insights.'
                      )
                    : tx(
                        language,
                        'Saved separately from completed sessions. Only genuine elapsed study time was logged.',
                        'حُفظت بشكل منفصل عن الجلسات المكتملة. تم تسجيل وقت الدراسة الفعلي فقط.',
                        'Enregistrée séparément des sessions terminées. Seul le temps d’étude réel a été compté.',
                      )}
                </p>
              </div>

              <div className="rounded-2xl bg-[#141414] border border-[#252525] p-3.5 grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[11.5px] text-[#8C8C8C]">
                    {tx(language, 'Study Logged', 'الدراسة المسجّلة', 'Étude enregistrée')}
                  </p>
                  <p className="font-display font-bold text-[18px] text-[#FFD600] tabular-nums path-ltr">
                    {formatSecondsHMS(accumulatedFocusSeconds)}
                  </p>
                </div>
                <div>
                  <p className="text-[11.5px] text-[#8C8C8C]">
                    {tx(language, 'Subject', 'المادة', 'Matière')}
                  </p>
                  <p className="font-display font-bold text-[15px] text-white truncate" dir="auto">
                    {subjectName}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14px] cursor-pointer"
              >
                {tx(
                  language,
                  'Back to Daily Planner',
                  'العودة إلى المخطط اليومي',
                  'Retour au planning quotidien',
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
