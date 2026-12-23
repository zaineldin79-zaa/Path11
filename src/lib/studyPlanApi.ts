import { apiFetch } from './apiClient';
import type { DailyChargeSummary } from './plannerApi';
import { getLocalTodayKey } from './plannerApi';

export interface StudyPlanTopicDTO {
  id: string;
  subjectId: string;
  topicName: string;
  isCompleted: boolean;
  completedAt: string | null;
  sortOrder: number;
}

export interface StudyPlanSubjectDTO {
  id: string;
  subjectName: string;
  isCustom: boolean;
  sortOrder: number;
  topics: StudyPlanTopicDTO[];
}

export type StudyPlanItemSourceKind =
  | 'topic'
  | 'personal'
  | 'classroom_homework'
  | 'classroom_exam'
  | 'classroom_smartmark';

export interface StudyPlanItemDTO {
  id: string;
  subjectId: string | null;
  topicId: string | null;
  subjectName: string | null;
  topicName: string | null;
  title: string;
  notes: string;
  taskDate: string;
  startTime: string;
  durationMinutes: number;
  breakMinutes: number;
  sourceKind: StudyPlanItemSourceKind;
  classroomRefId: string | null;
  classroomId: string | null;
  isRequired: boolean;
  status: 'suggested' | 'approved' | 'rejected';
  plannerTaskId: string | null;
  sortOrder: number;
}

export interface StudyPlanDTO {
  id: string;
  title: string;
  includePersonalTasks: boolean;
  includeClassroomTasks: boolean;
  dailyStudyMinutes: number;
  preferredStartTime: string;
  commitmentsText: string;
  startDate: string;
  endDate: string;
  personalTasks: string[];
  status: 'draft' | 'approved' | 'archived';
  timetableSource: 'ai' | 'rule_based' | null;
  timetableNotice: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  subjects: StudyPlanSubjectDTO[];
  items: StudyPlanItemDTO[];
}

export interface ClassroomDeadlineDTO {
  refId: string;
  sourceKind: 'classroom_homework' | 'classroom_exam' | 'classroom_smartmark';
  classroomId: string;
  classroomName: string;
  subject: string | null;
  title: string;
  dueDate: string | null;
  dueAt: string | null;
  status: string | null;
}

export type FocusBreakKind = 'standard' | 'extended';

export const FOCUS_MAX_STUDY_HOURS = 12;
export const FOCUS_EXTENDED_BREAK_INTERVAL_SECONDS = 4 * 3600;
export const FOCUS_EXTENDED_BREAK_MINUTES = 60;
export const FOCUS_EXTENDED_BREAK_SECONDS = FOCUS_EXTENDED_BREAK_MINUTES * 60;

export interface FocusSessionDTO {
  id: string;
  planId: string | null;
  planItemId: string | null;
  plannerTaskId: string | null;
  subjectName: string;
  topicName: string | null;
  sessionDate: string;
  phase: 'focus' | 'break';
  breakKind?: FocusBreakKind;
  targetFocusMinutes: number;
  targetBreakMinutes: number;
  plannedGoalMinutes?: number;
  phaseElapsedSeconds?: number;
  extendedBreaksCompleted?: number;
  extendedBreakReady?: boolean;
  cycleNumber: number;
  actualFocusSeconds: number;
  actualBreakSeconds: number;
  status: 'in_progress' | 'paused' | 'completed' | 'interrupted';
  activityConfirmed: boolean;
  activityConfirmedAt: string | null;
  startedAt: string;
  endedAt: string | null;
  interruptedReason: string | null;
  updatedAt: string;
}

export interface FocusInsightsSubjectDTO {
  subjectName: string;
  focusSeconds: number;
  focusMinutes: number;
  completedSessions: number;
  interruptedSessions: number;
  topicsStudied: string[];
}

export interface FocusInsightsResponse {
  period: 'daily' | 'weekly' | 'monthly';
  todayKey: string;
  totalFocusSeconds: number;
  dailyFocusHours: number;
  weeklyFocusHours: number;
  monthlyFocusHours: number;
  periodFocusSeconds: number;
  periodFocusMinutes: number;
  completedSessions: number;
  interruptedSessions: number;
  totalCompletedSessions: number;
  totalInterruptedSessions: number;
  bySubject: FocusInsightsSubjectDTO[];
  seriesPoints: Array<{ label: string; value: number; date: string }>;
  history: FocusSessionDTO[];
}

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function requestJson<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await apiFetch(url, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      ...init,
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      return { ok: false, error: body.error || `Request failed (${res.status})` };
    }
    return { ok: true, data: body };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchCurrentStudyPlan(): Promise<
  ApiResult<{
    plan: StudyPlanDTO | null;
    classroomDeadlines: ClassroomDeadlineDTO[];
    defaultSubjects: string[];
    activeFocusSession: FocusSessionDTO | null;
    aiConfigured: boolean;
  }>
> {
  const tzOffset = new Date().getTimezoneOffset();
  return requestJson(`/api/study-plan/current?tzOffset=${tzOffset}`);
}

export async function createStudyPlan(payload: {
  title?: string;
  includePersonalTasks?: boolean;
  includeClassroomTasks?: boolean;
  dailyStudyMinutes?: number;
  preferredStartTime?: string;
  commitmentsText?: string;
  startDate?: string;
  endDate?: string;
  personalTasks?: string[];
}): Promise<ApiResult<{ plan: StudyPlanDTO }>> {
  return requestJson('/api/study-plan', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      tzOffset: new Date().getTimezoneOffset(),
    }),
  });
}

export async function saveStudyPlanSubjectsTopics(
  planId: string,
  subjects: Array<{ subjectName: string; isCustom: boolean; topics: string[] }>,
): Promise<ApiResult<{ plan: StudyPlanDTO }>> {
  return requestJson(`/api/study-plan/${encodeURIComponent(planId)}/subjects-topics`, {
    method: 'PUT',
    body: JSON.stringify({ subjects }),
  });
}

export async function generateStudyTimetable(
  planId: string,
  payload: {
    includePersonalTasks: boolean;
    includeClassroomTasks: boolean;
    dailyStudyMinutes: number;
    preferredStartTime: string;
    commitmentsText: string;
    startDate: string;
    endDate: string;
    personalTasks: string[];
    selectedClassroomRefs: string[];
  },
): Promise<ApiResult<{ plan: StudyPlanDTO }>> {
  return requestJson(`/api/study-plan/${encodeURIComponent(planId)}/generate-timetable`, {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      tzOffset: new Date().getTimezoneOffset(),
    }),
  });
}

export async function updateStudyPlanItems(
  planId: string,
  items: Array<Partial<StudyPlanItemDTO> & { title: string; taskDate: string; startTime: string }>,
): Promise<ApiResult<{ plan: StudyPlanDTO }>> {
  return requestJson(`/api/study-plan/${encodeURIComponent(planId)}/items`, {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

export async function approveStudyPlan(
  planId: string,
): Promise<
  ApiResult<{
    plan: StudyPlanDTO;
    addedCount: number;
    updatedCount: number;
    affectedDates: string[];
  }>
> {
  return requestJson(`/api/study-plan/${encodeURIComponent(planId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function startFocusSessionApi(payload: {
  subjectName: string;
  topicName?: string | null;
  plannerTaskId?: string | null;
  planId?: string | null;
  planItemId?: string | null;
  targetFocusMinutes?: number;
  targetBreakMinutes?: number;
  plannedGoalMinutes?: number;
  cycleNumber?: number;
}): Promise<ApiResult<{ session: FocusSessionDTO }>> {
  return requestJson('/api/focus-sessions', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      sessionDate: getLocalTodayKey(),
      tzOffset: new Date().getTimezoneOffset(),
    }),
  });
}

export async function updateFocusSessionApi(
  sessionId: string,
  payload: {
    phase?: 'focus' | 'break';
    breakKind?: FocusBreakKind;
    phaseElapsedSeconds?: number;
    extendedBreaksCompleted?: number;
    extendedBreakReady?: boolean;
    cycleNumber?: number;
    actualFocusSeconds?: number;
    actualBreakSeconds?: number;
    status?: 'in_progress' | 'paused' | 'completed' | 'interrupted';
    interruptedReason?: string;
  },
): Promise<ApiResult<{ session: FocusSessionDTO }>> {
  return requestJson(`/api/focus-sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function confirmFocusActivityApi(
  sessionId: string,
  payload: { confirmed: boolean; markTopicCovered?: boolean },
): Promise<ApiResult<{ session: FocusSessionDTO; charge: DailyChargeSummary | null }>> {
  return requestJson(`/api/focus-sessions/${encodeURIComponent(sessionId)}/confirm-activity`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchFocusInsightsApi(
  period: 'daily' | 'weekly' | 'monthly',
): Promise<ApiResult<FocusInsightsResponse>> {
  const date = getLocalTodayKey();
  const tzOffset = new Date().getTimezoneOffset();
  return requestJson(
    `/api/focus-sessions/insights?period=${period}&date=${encodeURIComponent(date)}&tzOffset=${tzOffset}`,
  );
}

export function formatSecondsHMS(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
