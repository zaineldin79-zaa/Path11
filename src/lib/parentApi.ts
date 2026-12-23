import { apiFetch } from './apiClient';

export type ParentAssignmentKind = 'homework' | 'exam' | 'smartmark';

export type ParentAssignmentStatus =
  | 'assigned'
  | 'in_progress'
  | 'submitted'
  | 'marked'
  | 'overdue'
  | 'pending_manual_review';

export interface ParentAssignmentItem {
  id: string;
  kind: ParentAssignmentKind;
  assignmentTypeLabel: string;
  title: string;
  subject: string;
  classroomId: string;
  classroomName: string;
  totalMarks: number | null;
  deadline: string | null;
  status: ParentAssignmentStatus;
  submissionStatus: string;
  markingStatus: string;
  submittedAt: string | null;
  releasedAt: string | null;
  marksObtained: number | null;
  percentage: number | null;
  isBelowThreshold: boolean;
  hasFeedback: boolean;
  feedback: string | null;
  isResultReleased: boolean;
}

export interface ParentAssignmentDetail extends ParentAssignmentItem {
  instructions: string | null;
  questionFeedback: Array<{
    label: string;
    marksAwarded: number | null;
    maxMarks: number;
    feedback: string;
  }>;
}

export interface ParentChildStanding {
  classroomId: string;
  classroomName: string;
  subject: string | null;
  rank: number | null;
  totalPoints: number;
  hasMarks: boolean;
  totalStudents: number;
  isTopThree: boolean;
}

export interface ParentAchievementItem {
  id: string;
  scope?: string;
  classroomId: string | null;
  leaderboardName: string;
  rankPosition: number;
  points: number;
  achievedAt: string;
  studentId?: string;
  studentName?: string;
  studentAvatarUrl?: string | null;
}

export interface ParentChildActivityStatus {
  status: 'active' | 'offline';
  lastActiveAt: string | null;
}

export interface ParentChildSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  activityStatus?: ParentChildActivityStatus;
  totalPathPoints: number;
  classroomsCount: number;
  totalAssignmentsCount: number;
  completedAssignmentsCount: number;
  pendingAssignmentsCount: number;
  overdueCount: number;
  lowMarkCount: number;
  averagePercentage: number | null;
  standings: ParentChildStanding[];
  recentExamResults: ParentAssignmentItem[];
  recentResults: ParentAssignmentItem[];
  achievements: ParentAchievementItem[];
}

export interface ParentNotificationSummary {
  id: string;
  category: string;
  title: string;
  message: string;
  isRead: boolean;
  refType: string | null;
  refId: string | null;
  target: {
    screen: string | null;
    section: string | null;
    subtab: string | null;
    itemId: string | null;
    classroomId: string | null;
  };
  createdAt: string;
}

export interface ParentOverviewData {
  children: ParentChildSummary[];
  pendingConnectionsCount: number;
  totals: {
    connectedChildren: number;
    pendingAssignments: number;
    lowMarkAlerts: number;
    overallAveragePercentage: number | null;
  };
  recentResults: Array<ParentAssignmentItem & { studentId: string; studentName: string }>;
  recentAchievements: ParentAchievementItem[];
  recentNotifications: ParentNotificationSummary[];
}

export interface ParentProgressData {
  children: Array<{
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  }>;
  selectedChildId: string | null;
  statusCounts: Record<ParentAssignmentStatus, number>;
  subjectBreakdown: Array<{
    subject: string;
    averagePercentage: number;
    gradedCount: number;
    lowMarkCount: number;
  }>;
  trendPoints: Array<{
    id: string;
    kind: ParentAssignmentKind;
    studentId: string;
    studentName: string;
    title: string;
    subject: string;
    percentage: number;
    marksObtained: number | null;
    totalMarks: number | null;
    date: string;
    isExam: boolean;
  }>;
  examResults: Array<ParentAssignmentItem & { studentId: string; studentName: string }>;
  achievements: ParentAchievementItem[];
}

export interface StudentParentAccessData {
  activeInvitation: {
    id: string;
    code: string;
    createdAt: string;
    expiresAt: string;
    usedCount: number;
  } | null;
  pendingRequests: Array<{
    id: string;
    parentId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    initiatedBy: string;
    requestedAt: string;
  }>;
  approvedParents: Array<{
    id: string;
    parentId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    initiatedBy: string;
    connectedAt: string;
  }>;
  auditHistory: Array<{
    id: string;
    eventType: string;
    method: string | null;
    note: string | null;
    actorName: string;
    createdAt: string;
  }>;
}

export interface ParentConnectionsData {
  approvedChildren: Array<{
    linkId: string;
    studentId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    initiatedBy: string;
    connectedAt: string;
  }>;
  pendingRequests: Array<{
    linkId: string;
    studentId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    initiatedBy: string;
    requestedAt: string;
    invitationExpiresAt?: string | null;
    invitationRevokedAt?: string | null;
    invitationValid?: boolean | null;
  }>;
  history: Array<{
    linkId: string;
    studentId: string;
    username: string;
    displayName: string;
    status: string;
    updatedAt: string;
  }>;
}

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

const GET_HEADERS: Record<string, string> = {
  'X-Requested-With': 'PATH-Web',
};

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// -------- Student endpoints --------

export async function fetchStudentParentAccess(): Promise<
  { ok: true; data: StudentParentAccessData } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent-links/student', {
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<StudentParentAccessData & { error?: string }>(res);
    if (!res.ok || !data) {
      return { ok: false, error: data?.error ?? 'Could not load parent access settings.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function generateParentInvitation(): Promise<
  | {
      ok: true;
      invitation: {
        id: string;
        code: string;
        inviteUrl: string;
        createdAt: string;
        expiresAt: string;
      };
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent-links/student/invitations', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{
      invitation?: {
        id: string;
        code: string;
        inviteUrl: string;
        createdAt: string;
        expiresAt: string;
      };
      error?: string;
    }>(res);
    if (!res.ok || !data?.invitation) {
      return { ok: false, error: data?.error ?? 'Could not create invitation.' };
    }
    return { ok: true, invitation: data.invitation };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function revokeParentInvitation(invitationId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/parent-links/student/invitations/${encodeURIComponent(invitationId)}/revoke`,
      { method: 'POST', credentials: 'include', headers: JSON_HEADERS },
    );
    const data = await readJsonSafe<{ error?: string }>(res);
    if (!res.ok) return { ok: false, error: data?.error ?? 'Could not revoke invitation.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function respondToParentRequest(
  linkId: string,
  action: 'approve' | 'reject',
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/parent-links/student/requests/${encodeURIComponent(linkId)}/${action}`,
      { method: 'POST', credentials: 'include', headers: JSON_HEADERS },
    );
    const data = await readJsonSafe<{ error?: string }>(res);
    if (!res.ok) return { ok: false, error: data?.error ?? `Could not ${action} request.` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function disconnectParentLink(linkId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/parent-links/student/parents/${encodeURIComponent(linkId)}`,
      { method: 'DELETE', credentials: 'include', headers: JSON_HEADERS },
    );
    const data = await readJsonSafe<{ error?: string }>(res);
    if (!res.ok) return { ok: false, error: data?.error ?? 'Could not disconnect parent.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

// -------- Parent connection endpoints --------

export async function fetchParentConnections(): Promise<
  { ok: true; data: ParentConnectionsData } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent-links/parent', {
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<ParentConnectionsData & { error?: string }>(res);
    if (!res.ok || !data) {
      return { ok: false, error: data?.error ?? 'Could not load connections.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function connectChildByCodeOrToken(input: {
  code?: string;
  token?: string;
  source?: 'qr' | 'code';
}): Promise<
  | { ok: true; message: string; student: { id: string; username: string; displayName: string } }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent-links/parent/connect-code', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      message?: string;
      student?: { id: string; username: string; displayName: string };
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data.student) {
      return { ok: false, error: data?.error ?? 'Could not submit connection request.' };
    }
    return {
      ok: true,
      message: data.message ?? 'Connection request sent.',
      student: data.student,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function searchStudentsByUsername(query: string): Promise<
  | {
      ok: true;
      students: Array<{
        id: string;
        username: string;
        displayName: string;
        avatarUrl: string | null;
        connectionStatus: string;
      }>;
    }
  | { ok: false; error: string }
> {
  try {
    const qs = new URLSearchParams({ username: query.trim() });
    const res = await apiFetch(`/api/parent-links/parent/search-student?${qs.toString()}`, {
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<{
      students?: Array<{
        id: string;
        username: string;
        displayName: string;
        avatarUrl: string | null;
        connectionStatus: string;
      }>;
      error?: string;
    }>(res);
    if (!res.ok || !data?.students) {
      return { ok: false, error: data?.error ?? 'Could not search students.' };
    }
    return { ok: true, students: data.students };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function requestStudentByUsername(username: string): Promise<
  | { ok: true; message: string; student: { id: string; username: string; displayName: string } }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent-links/parent/request-username', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify({ username }),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      message?: string;
      student?: { id: string; username: string; displayName: string };
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data.student) {
      return { ok: false, error: data?.error ?? 'Could not send request.' };
    }
    return {
      ok: true,
      message: data.message ?? 'Connection request sent.',
      student: data.student,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function cancelParentLink(linkId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await apiFetch(
      `/api/parent-links/parent/requests/${encodeURIComponent(linkId)}`,
      { method: 'DELETE', credentials: 'include', headers: JSON_HEADERS },
    );
    const data = await readJsonSafe<{ error?: string }>(res);
    if (!res.ok) return { ok: false, error: data?.error ?? 'Could not update connection.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

// -------- Parent monitoring endpoints --------

export async function fetchParentOverview(): Promise<
  { ok: true; data: ParentOverviewData } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent/overview', {
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<ParentOverviewData & { error?: string }>(res);
    if (!res.ok || !data) {
      return { ok: false, error: data?.error ?? 'Could not load dashboard overview.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchParentChildrenActivity(): Promise<
  | {
      ok: true;
      children: Array<{
        studentId: string;
        status: 'active' | 'offline';
        lastActiveAt: string | null;
      }>;
      serverTime: string;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/parent/children/activity', {
      credentials: 'include',
      cache: 'no-store',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<{
      children?: Array<{
        studentId: string;
        status: 'active' | 'offline';
        lastActiveAt: string | null;
      }>;
      serverTime?: string;
      error?: string;
    }>(res);
    if (!res.ok || !Array.isArray(data?.children)) {
      return { ok: false, error: data?.error ?? 'Could not load activity status.' };
    }
    return {
      ok: true,
      children: data.children,
      serverTime: typeof data.serverTime === 'string' ? data.serverTime : new Date().toISOString(),
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchChildAssignments(studentId: string): Promise<
  { ok: true; assignments: ParentAssignmentItem[] } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(
      `/api/parent/children/${encodeURIComponent(studentId)}/assignments`,
      { credentials: 'include', headers: GET_HEADERS },
    );
    const data = await readJsonSafe<{ assignments?: ParentAssignmentItem[]; error?: string }>(res);
    if (!res.ok || !data?.assignments) {
      return { ok: false, error: data?.error ?? 'Could not load assignments.' };
    }
    return { ok: true, assignments: data.assignments };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchChildAssignmentDetail(
  studentId: string,
  kind: ParentAssignmentKind,
  assignmentId: string,
): Promise<{ ok: true; assignment: ParentAssignmentDetail } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/parent/children/${encodeURIComponent(studentId)}/assignments/${encodeURIComponent(kind)}/${encodeURIComponent(assignmentId)}`,
      { credentials: 'include', headers: GET_HEADERS },
    );
    const data = await readJsonSafe<{ assignment?: ParentAssignmentDetail; error?: string }>(res);
    if (!res.ok || !data?.assignment) {
      return { ok: false, error: data?.error ?? 'Could not load assignment details.' };
    }
    return { ok: true, assignment: data.assignment };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchChildExams(studentId: string): Promise<
  | {
      ok: true;
      releasedExams: ParentAssignmentItem[];
      upcomingOrPendingExams: ParentAssignmentItem[];
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(
      `/api/parent/children/${encodeURIComponent(studentId)}/exams`,
      { credentials: 'include', headers: GET_HEADERS },
    );
    const data = await readJsonSafe<{
      releasedExams?: ParentAssignmentItem[];
      upcomingOrPendingExams?: ParentAssignmentItem[];
      error?: string;
    }>(res);
    if (!res.ok || !data?.releasedExams) {
      return { ok: false, error: data?.error ?? 'Could not load exam results.' };
    }
    return {
      ok: true,
      releasedExams: data.releasedExams,
      upcomingOrPendingExams: data.upcomingOrPendingExams ?? [],
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchParentProgress(studentId?: string | null): Promise<
  { ok: true; data: ParentProgressData } | { ok: false; error: string }
> {
  try {
    const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
    const res = await apiFetch(`/api/parent/progress${qs}`, {
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<ParentProgressData & { error?: string }>(res);
    if (!res.ok || !data) {
      return { ok: false, error: data?.error ?? 'Could not load academic progress.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}
