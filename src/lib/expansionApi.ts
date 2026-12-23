import { apiFetch as coreApiFetch } from './apiClient';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

async function apiFetch<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await coreApiFetch(url, {
      credentials: 'include',
      ...init,
      headers: {
        ...(init?.body ? JSON_HEADERS : { 'X-Requested-With': 'PATH-Web' }),
        ...(init?.headers ?? {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: typeof body.error === 'string' ? body.error : `Request failed (${res.status}).`,
      };
    }
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, error: 'You appear to be offline. Please check your connection.' };
  }
}

// ─── HEATMAP ─────────────────────────────────────────────────────────────────
export interface HeatmapDay {
  date: string;
  status: 'future' | 'no_data' | 'zero_activity' | 'active';
  level: 0 | 1 | 2 | 3 | 4;
  focusMinutes: number;
  completedSessions: number;
  completedTasks: number;
  plannedTasks: number;
}

export interface HeatmapResponse {
  month: string;
  todayKey: string;
  trackingStartDate: string;
  summary: {
    activeDays: number;
    trackedDaysElapsed: number;
    consistencyPercent: number | null;
    totalFocusMinutes: number;
    totalCompletedSessions: number;
    totalCompletedTasks: number;
    longestMonthStreak: number;
    currentConsistencyStreak: number;
  };
  days: HeatmapDay[];
}

export interface HeatmapDayDetail {
  date: string;
  dayStatus: 'future' | 'no_data' | 'zero_activity' | 'active';
  trackingStartDate: string;
  focusSessions: Array<{
    id: string;
    subjectName: string;
    topicName: string | null;
    focusMinutes: number;
    breakMinutes: number;
    status: string;
    confirmed: boolean;
    startedAt: string;
    endedAt: string | null;
  }>;
  plannerTasks: Array<{
    id: string;
    title: string;
    category: string;
    startTime: string | null;
    durationMinutes: number | null;
    isRequired: boolean;
    isCompleted: boolean;
    completedAt: string | null;
    sourceType: string;
  }>;
}

export function fetchStudyHeatmap(month: string) {
  return apiFetch<HeatmapResponse>(`/api/insights/heatmap?month=${encodeURIComponent(month)}`);
}

export function fetchStudyHeatmapDay(date: string) {
  return apiFetch<HeatmapDayDetail>(`/api/insights/heatmap/day?date=${encodeURIComponent(date)}`);
}

// ─── SMART REVISION ──────────────────────────────────────────────────────────
export interface RevisionRecommendation {
  id: string;
  sourceKind: string;
  sourceId: string | null;
  subjectName: string;
  topicName: string;
  reason: string;
  suggestedMinutes: number;
  priority: 'high' | 'normal' | 'low';
  status: 'recommended' | 'accepted' | 'rejected' | 'completed';
  plannerTaskId: string | null;
  dueDate: string | null;
  studentNotes: string;
  isGoal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionSubjectProgress {
  subjectName: string;
  totalTopics: number;
  completedTopics: number;
  acceptedCount: number;
  recommendedCount: number;
}

export function fetchRevisionRecommendations() {
  return apiFetch<{
    recommendations: RevisionRecommendation[];
    subjectProgress: RevisionSubjectProgress[];
    disclaimer: string;
  }>('/api/revision/recommendations');
}

export function generateRevisionRecommendations() {
  return apiFetch<{ createdCount: number; recommendations: RevisionRecommendation[] }>(
    '/api/revision/generate',
    { method: 'POST', body: '{}' },
  );
}

export function createRevisionGoal(payload: {
  subjectName: string;
  topicName: string;
  studentNotes?: string;
  dueDate?: string | null;
  suggestedMinutes?: number;
  priority?: 'high' | 'normal' | 'low';
}) {
  return apiFetch<{ recommendation: RevisionRecommendation }>('/api/revision/goals', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateRevisionRecommendation(
  id: string,
  payload: Partial<{
    status: 'recommended' | 'accepted' | 'rejected' | 'completed';
    subjectName: string;
    topicName: string;
    studentNotes: string;
    dueDate: string | null;
    suggestedMinutes: number;
    addToPlannerDate: string;
  }>,
) {
  return apiFetch<{ recommendation: RevisionRecommendation }>(
    `/api/revision/recommendations/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
  );
}

export function deleteRevisionRecommendation(id: string) {
  return apiFetch<{ deleted: boolean }>(`/api/revision/recommendations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ─── SMART DEADLINE CALENDAR ─────────────────────────────────────────────────
export interface DeadlineCalendarItem {
  id: string;
  sourceType: 'planner_task' | 'homework' | 'exam' | 'smartmark';
  sourceId: string;
  date: string;
  time: string | null;
  title: string;
  subject: string | null;
  classroomId: string | null;
  classroomName: string | null;
  category: string;
  status: string;
  isCompleted: boolean;
  isRequired: boolean;
  durationMinutes: number | null;
  navTarget: { screen: string; section?: string; subtab?: string; classroomId?: string; itemId?: string };
}

export function fetchDeadlineCalendar(params: {
  start: string;
  end: string;
  classroomId?: string;
  subject?: string;
}) {
  const qs = new URLSearchParams({ start: params.start, end: params.end });
  if (params.classroomId) qs.set('classroomId', params.classroomId);
  if (params.subject) qs.set('subject', params.subject);
  return apiFetch<{
    start: string;
    end: string;
    items: DeadlineCalendarItem[];
    classrooms: Array<{ id: string; name: string; subject: string | null }>;
    subjects: string[];
  }>(`/api/planner/deadline-calendar?${qs.toString()}`);
}

// ─── TEACHER ANALYTICS ───────────────────────────────────────────────────────
export interface TeacherAnalyticsResponse {
  classrooms: Array<{ id: string; name: string; subject: string | null }>;
  selectedClassroomId: string;
  overview: {
    classroomCount: number;
    studentCount: number;
    assignmentCount: number;
    examCount: number;
    completionRatePercent: number | null;
    releasedAveragePercent: number | null;
    provisionalAveragePercent: number | null;
    releasedCount: number;
    provisionalCount: number;
    examAveragePercent: number | null;
  };
  trends: Array<{
    period: string;
    releasedAverage: number | null;
    provisionalAverage: number | null;
    releasedCount: number;
    provisionalCount: number;
  }>;
  questionAnalysis: Array<{
    assignmentId: string;
    assignmentTitle: string;
    questionLabel: string;
    attempts: number;
    missedCount: number;
    missRatePercent: number;
    avgScorePercent: number | null;
    needsExplanation: boolean;
    commonWrongAnswer: string | null;
    pendingReviewCount: number;
  }>;
  subjectBreakdown: Array<{
    subject: string;
    submissions: number;
    releasedAverage: number | null;
    provisionalAverage: number | null;
  }>;
  assignmentBreakdown: Array<{
    id: string;
    kind: 'smartmark' | 'homework' | 'exam';
    title: string;
    classroomName: string;
    typeLabel: string;
    submittedCount: number;
    totalStudents: number;
    completionRatePercent: number | null;
    releasedAveragePercent: number | null;
    provisionalAveragePercent: number | null;
  }>;
}

export function fetchTeacherAnalytics(classroomId?: string) {
  const qs = classroomId ? `?classroomId=${encodeURIComponent(classroomId)}` : '';
  return apiFetch<TeacherAnalyticsResponse>(`/api/teacher/analytics${qs}`);
}

// ─── QUESTION BANK ───────────────────────────────────────────────────────────
export interface QuestionBankItem {
  id: string;
  subject: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType: 'mcq' | 'theoretical' | 'file';
  prompt: string;
  options: string[];
  correctOptions: number[];
  allowMultiple: boolean;
  marks: number;
  markingCriteria: string;
  explanation: string;
  attachmentName: string | null;
  attachmentMime: string | null;
  attachmentDataUrl: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function fetchQuestionBank(params?: {
  subject?: string;
  difficulty?: string;
  type?: string;
  q?: string;
  includeDeleted?: boolean;
}) {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.difficulty) qs.set('difficulty', params.difficulty);
  if (params?.type) qs.set('type', params.type);
  if (params?.q) qs.set('q', params.q);
  if (params?.includeDeleted) qs.set('includeDeleted', '1');
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiFetch<{ items: QuestionBankItem[]; subjects: string[] }>(
    `/api/teacher/question-bank${suffix}`,
  );
}

export function createQuestionBankItem(payload: {
  subject: string;
  topic?: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType: 'mcq' | 'theoretical' | 'file';
  prompt: string;
  options?: string[];
  correctOptions?: number[];
  allowMultiple?: boolean;
  marks: number;
  markingCriteria?: string;
  explanation?: string;
  attachmentName?: string;
  attachmentMime?: string;
  attachmentDataUrl?: string;
  allowDuplicate?: boolean;
}) {
  return apiFetch<{ item: QuestionBankItem }>('/api/teacher/question-bank', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateQuestionBankItem(id: string, payload: Record<string, unknown>) {
  return apiFetch<{ item: QuestionBankItem }>(
    `/api/teacher/question-bank/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
  );
}

export function deleteQuestionBankItem(id: string) {
  return apiFetch<{ deleted: boolean; recoverable: boolean }>(
    `/api/teacher/question-bank/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export function attachQuestionToAssignment(questionId: string, assignmentId: string) {
  return apiFetch<{ attached: boolean; target: string }>(
    `/api/teacher/question-bank/${encodeURIComponent(questionId)}/attach`,
    { method: 'POST', body: JSON.stringify({ assignmentId }) },
  );
}

// ─── PARENT WEEKLY REPORTS ───────────────────────────────────────────────────
export interface WeeklyParentReport {
  studentId: string;
  studentName: string;
  weekStart: string;
  weekEnd: string;
  generatedAt: string;
  dataStatus: 'no_data' | 'zero_activity' | 'active';
  academicProgress: {
    releasedResultsCount: number;
    averagePercentage: number | null;
    results: Array<{
      kind: 'smartmark' | 'homework' | 'exam';
      title: string;
      subject: string;
      marksEarned: number;
      maxMarks: number;
      percentage: number;
      date: string;
    }>;
  };
  studyActivity: {
    completedFocusSessions: number;
    totalFocusMinutes: number;
    activeStudyDays: number;
    completedTasks: number;
    plannedTasks: number;
  };
  achievements: {
    topThree: Array<{
      leaderboardName: string;
      rankPosition: number;
      points: number;
      achievedAt: string;
    }>;
    badges: Array<{
      titleEn: string;
      titleAr: string;
      category: string;
      unlockedAt: string;
    }>;
  };
  alerts: {
    belowThresholdCount: number;
    belowThresholdItems: Array<{
      title: string;
      subject: string;
      percentage: number;
      note: string;
    }>;
    upcomingDeadlines: Array<{
      kind: 'homework' | 'exam';
      title: string;
      classroomName: string;
      dueAt: string;
    }>;
  };
}

export interface WeeklyReportHistoryEntry {
  reportId: string;
  weekStart: string;
  weekEnd: string;
  createdAt: string;
  dataStatus: string;
  averagePercentage: number | null;
  releasedResultsCount: number;
  totalFocusMinutes: number;
  belowThresholdCount: number;
}

export function fetchWeeklyParentReport(studentId: string, weekStart?: string, refresh = false) {
  const qs = new URLSearchParams({ studentId });
  if (weekStart) qs.set('weekStart', weekStart);
  if (refresh) qs.set('refresh', '1');
  return apiFetch<{ reportId: string; cached: boolean; report: WeeklyParentReport }>(
    `/api/parent/reports/weekly?${qs.toString()}`,
  );
}

export function fetchWeeklyParentReportHistory(studentId: string) {
  return apiFetch<{ history: WeeklyReportHistoryEntry[] }>(
    `/api/parent/reports/weekly/history?studentId=${encodeURIComponent(studentId)}`,
  );
}

// ─── ACHIEVEMENTS ────────────────────────────────────────────────────────────
export interface AchievementItem {
  code: string;
  category: string;
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  iconName: string;
  unlocked: boolean;
  unlockedAt: string | null;
}

export function fetchAchievements() {
  return apiFetch<{
    role: string | null;
    unlockedCount: number;
    totalCount: number;
    newlyUnlocked: AchievementItem[];
    achievements: AchievementItem[];
  }>('/api/achievements');
}

export function evaluateAchievements() {
  return apiFetch<{
    role: string | null;
    unlockedCount: number;
    totalCount: number;
    newlyUnlocked: AchievementItem[];
    achievements: AchievementItem[];
  }>('/api/achievements/evaluate', { method: 'POST', body: '{}' });
}

// ─── SMART SEARCH ────────────────────────────────────────────────────────────
export interface SmartSearchResult {
  id: string;
  category: string;
  title: string;
  subtitle: string;
  titleAr?: string;
  navTarget: { screen: string; section?: string; subtab?: string; classroomId?: string; itemId?: string };
}

export function fetchSmartSearch(query: string) {
  return apiFetch<{
    query: string;
    role: string | null;
    suggestions: SmartSearchResult[];
    results: SmartSearchResult[];
  }>(`/api/search?q=${encodeURIComponent(query)}`);
}

// ─── BACKUP & RECOVERY ───────────────────────────────────────────────────────
export interface BackupRecord {
  id: string;
  role: string;
  sha256Short: string;
  sizeBytes: number;
  counts: Record<string, number>;
  createdAt: string;
  expiresAt: string;
}

export function fetchBackups() {
  return apiFetch<{ backups: BackupRecord[] }>('/api/backups');
}

export function createBackup() {
  return apiFetch<{ backup: BackupRecord }>('/api/backups', { method: 'POST', body: '{}' });
}

export function verifyBackup(id: string) {
  return apiFetch<{ id: string; verified: boolean; sha256Short?: string; sizeBytes?: number; reason?: string }>(
    `/api/backups/${encodeURIComponent(id)}/verify`,
  );
}

export function restoreBackup(id: string) {
  return apiFetch<{ restored: boolean; restoredCount: number; verifiedSha256: string }>(
    `/api/backups/${encodeURIComponent(id)}/restore`,
    { method: 'POST', body: '{}' },
  );
}
