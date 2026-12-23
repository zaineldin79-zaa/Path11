import { apiFetch } from './apiClient';
import type { PersonalGoalId } from './personalization';

export type PlannerCategory =
  | 'study'
  | 'homework'
  | 'exam'
  | 'goal'
  | 'break'
  | 'personal';

export type PlannerSourceType =
  | 'personal'
  | 'classroom_homework'
  | 'classroom_exam'
  | 'classroom_announcement'
  | 'smart_suggestion';

export interface ClassroomMeta {
  kind: 'homework' | 'exam' | 'announcement';
  classroomId: string;
  classroomName: string;
  classroomSubject: string | null;
  officialTitle: string;
  officialInstructions: string | null;
  officialDueAt?: string | null;
  examStartsAt?: string | null;
  examEndsAt?: string | null;
  timeLimitMinutes?: number | null;
  maxMarks?: number | null;
  submissionStatus?: 'not_started' | 'in_progress' | 'submitted' | 'under_review' | 'marked' | 'graded';
  marksAwarded?: number | null;
  feedback?: string | null;
  announcedAt?: string;
}

export interface PlannerTask {
  id: string;
  taskDate: string;
  title: string;
  notes: string;
  category: PlannerCategory;
  startTime: string | null;
  durationMinutes: number | null;
  isRequired: boolean;
  isCompleted: boolean;
  completedAt: string | null;
  sourceType: PlannerSourceType;
  sourceId: string | null;
  classroomId: string | null;
  goalId: string | null;
  isClassroomLocked: boolean;
  classroomMeta: ClassroomMeta | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyChargeSummary {
  requiredTotal: number;
  requiredCompleted: number;
  optionalTotal: number;
  optionalCompleted: number;
  percent: number;
}

export interface FreedomModeStatus {
  active: boolean;
  rewardDate: string;
  activatedAt: string;
  expiresAt: string;
  requiredCompleted: number;
  requiredTotal: number;
}

export interface SmartSuggestion {
  suggestionKey: string;
  title: string;
  notes: string;
  category: PlannerCategory;
  taskDate: string;
  suggestedStartTime: string;
  suggestedDurationMinutes: number;
  reason: string;
  sourceType: 'homework' | 'exam' | 'announcement' | 'goal' | 'break';
  sourceTitle: string | null;
  classroomId: string | null;
  classroomName: string | null;
  goalId: PersonalGoalId | null;
  isRequired: boolean;
}

export interface PlannerWeekDay {
  date: string;
  isToday: boolean;
  taskCount: number;
  hasExam: boolean;
  hasHomework: boolean;
  charge: DailyChargeSummary;
}

export interface PlannerHistoryEntry {
  date: string;
  requiredTotal: number;
  requiredCompleted: number;
  optionalTotal: number;
  optionalCompleted: number;
  percent: number;
  updatedAt: string;
}

export interface JoinedClassroomBrief {
  id: string;
  name: string;
  subject: string | null;
}

export interface PlannerDayResponse {
  date: string;
  todayKey: string;
  tasks: PlannerTask[];
  charge: DailyChargeSummary;
  freedomMode: FreedomModeStatus | null;
  suggestions: SmartSuggestion[];
  classrooms: JoinedClassroomBrief[];
  history: PlannerHistoryEntry[];
  lastSyncedAt: string;
}

export interface PlannerWeekResponse {
  weekStart: string;
  weekEnd: string;
  weekStartPreference?: 'monday' | 'sunday';
  todayKey: string;
  days: PlannerWeekDay[];
}

const DEFAULT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

function getTzOffset(): number {
  return new Date().getTimezoneOffset();
}

async function parseJsonSafe<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function getLocalTodayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function formatShortTime(timeKey: string | null): string {
  if (!timeKey) return '';
  const [hStr, mStr] = timeKey.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return timeKey;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatDateHeading(dateKey: string, todayKey: string): string {
  const docLang =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr'
        : 'en';
  if (dateKey === todayKey) {
    return docLang === 'fr' ? 'Aujourd’hui' : docLang === 'ar' ? 'اليوم' : 'Today';
  }
  if (dateKey === shiftDateKey(todayKey, 1)) {
    return docLang === 'fr' ? 'Demain' : docLang === 'ar' ? 'غدًا' : 'Tomorrow';
  }
  if (dateKey === shiftDateKey(todayKey, -1)) {
    return docLang === 'fr' ? 'Hier' : docLang === 'ar' ? 'أمس' : 'Yesterday';
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const locale =
    docLang === 'fr' ? 'fr-FR' : docLang === 'ar' ? 'ar-EG-u-nu-latn' : undefined;
  return dt.toLocaleDateString(locale, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export async function fetchPlannerWeek(
  anchorDate: string,
): Promise<{ ok: true; data: PlannerWeekResponse } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/planner/week?anchor=${encodeURIComponent(anchorDate)}&tzOffset=${getTzOffset()}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'PATH-Web' },
      },
    );
    const data = await parseJsonSafe<PlannerWeekResponse & { error?: string }>(res);
    if (!res.ok || !data?.days) {
      return { ok: false, error: data?.error ?? 'Could not load your weekly schedule.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchPlannerDay(
  dateKey: string,
): Promise<{ ok: true; data: PlannerDayResponse } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/planner/day?date=${encodeURIComponent(dateKey)}&tzOffset=${getTzOffset()}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'PATH-Web' },
      },
    );
    const data = await parseJsonSafe<PlannerDayResponse & { error?: string }>(res);
    if (!res.ok || !data?.tasks) {
      return { ok: false, error: data?.error ?? 'Could not load your daily plan.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchFreedomModeStatus(): Promise<{
  ok: true;
  todayKey: string;
  freedomMode: FreedomModeStatus | null;
} | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/planner/freedom-status?tzOffset=${getTzOffset()}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'PATH-Web' },
      },
    );
    const data = await parseJsonSafe<{
      todayKey?: string;
      freedomMode?: FreedomModeStatus | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.todayKey) {
      return { ok: false, error: data?.error ?? 'Could not check Freedom Mode status.' };
    }
    return {
      ok: true,
      todayKey: data.todayKey,
      freedomMode: data.freedomMode ?? null,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function syncPlannerClassrooms(): Promise<
  { ok: true; syncedCount: number; classroomCount: number } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/planner/sync', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ tzOffset: getTzOffset() }),
    });
    const data = await parseJsonSafe<{
      ok?: boolean;
      syncedCount?: number;
      classroomCount?: number;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not sync classrooms.' };
    }
    return {
      ok: true,
      syncedCount: data.syncedCount ?? 0,
      classroomCount: data.classroomCount ?? 0,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function createPlannerTask(payload: {
  taskDate: string;
  title: string;
  notes?: string;
  category: PlannerCategory;
  startTime?: string | null;
  durationMinutes?: number | null;
  isRequired: boolean;
}): Promise<
  { ok: true; task: PlannerTask; charge: DailyChargeSummary } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/planner/tasks', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe<{
      task?: PlannerTask;
      charge?: DailyChargeSummary;
      error?: string;
    }>(res);
    if (!res.ok || !data?.task || !data.charge) {
      return { ok: false, error: data?.error ?? 'Could not add task.' };
    }
    return { ok: true, task: data.task, charge: data.charge };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updatePlannerTask(
  taskId: string,
  payload: Partial<{
    taskDate: string;
    title: string;
    notes: string;
    category: PlannerCategory;
    startTime: string | null;
    durationMinutes: number | null;
    isRequired: boolean;
    isCompleted: boolean;
  }>,
): Promise<
  | {
      ok: true;
      task: PlannerTask;
      charge: DailyChargeSummary;
      freedomMode: FreedomModeStatus | null;
      freedomNewlyActivated: boolean;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(`/api/planner/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ ...payload, tzOffset: getTzOffset() }),
    });
    const data = await parseJsonSafe<{
      task?: PlannerTask;
      charge?: DailyChargeSummary;
      freedomMode?: FreedomModeStatus | null;
      freedomNewlyActivated?: boolean;
      error?: string;
    }>(res);
    if (!res.ok || !data?.task || !data.charge) {
      return { ok: false, error: data?.error ?? 'Could not update task.' };
    }
    return {
      ok: true,
      task: data.task,
      charge: data.charge,
      freedomMode: data.freedomMode ?? null,
      freedomNewlyActivated: Boolean(data.freedomNewlyActivated),
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function deletePlannerTask(
  taskId: string,
): Promise<{ ok: true; charge: DailyChargeSummary } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(`/api/planner/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
    });
    const data = await parseJsonSafe<{
      ok?: boolean;
      charge?: DailyChargeSummary;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data.charge) {
      return { ok: false, error: data?.error ?? 'Could not delete task.' };
    }
    return { ok: true, charge: data.charge };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function acceptPlannerSuggestion(payload: {
  suggestionKey: string;
  taskDate: string;
  title: string;
  notes?: string;
  category: PlannerCategory;
  startTime?: string | null;
  durationMinutes?: number | null;
  isRequired: boolean;
  classroomId?: string | null;
  goalId?: string | null;
}): Promise<
  { ok: true; task: PlannerTask; charge: DailyChargeSummary } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/planner/suggestions/accept', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe<{
      task?: PlannerTask;
      charge?: DailyChargeSummary;
      error?: string;
    }>(res);
    if (!res.ok || !data?.task || !data.charge) {
      return { ok: false, error: data?.error ?? 'Could not accept suggestion.' };
    }
    return { ok: true, task: data.task, charge: data.charge };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function dismissPlannerSuggestion(
  suggestionKey: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/planner/suggestions/dismiss', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ suggestionKey }),
    });
    const data = await parseJsonSafe<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not dismiss suggestion.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}
