import { apiFetch, isNativeMobileAuthActive } from './apiClient';
import type { GroupAvatarStyle } from './socialApi';

export interface AttachmentPayload {
  filename: string;
  mimeType: string;
  dataUrl: string;
}

export interface StoredAttachment extends AttachmentPayload {
  id: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ClassroomSummary {
  id: string;
  name: string;
  subject: string | null;
  description: string | null;
  avatarUrl: string | null;
  avatarStyle: GroupAvatarStyle;
  role: 'teacher' | 'student';
  memberCount: number;
  maxMembers: number;
  remainingSpots: number;
  isFull: boolean;
  unreadCount: number;
  allowStudentMessages: boolean;
  allowStudentAttachments: boolean;
  recentActivityAt: string;
  createdAt: string;
}

export interface ClassroomInvitation {
  id: string;
  code: string;
  token: string;
  inviteUrl: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface ClassroomMember {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: 'teacher' | 'student';
  joinedAt: string;
  isSelf: boolean;
}

export interface ClassroomPreview {
  classroomId: string;
  name: string;
  subject: string | null;
  description: string | null;
  avatarUrl: string | null;
  avatarStyle: GroupAvatarStyle;
  memberCount: number;
  maxMembers: number;
  remainingSpots: number;
}

export interface ClassroomMessage {
  id: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName: string;
  senderAvatarUrl: string | null;
  senderRole: 'teacher' | 'student';
  isSelf: boolean;
  body: string;
  isAnnouncement: boolean;
  isPinned: boolean;
  replyTo: {
    id: string;
    senderName: string;
    bodySnippet: string;
  } | null;
  attachments: StoredAttachment[];
  createdAt: string;
}

export type HomeworkStatus =
  | 'not_started'
  | 'in_progress'
  | 'submitted'
  | 'under_review'
  | 'marked';

export interface HomeworkAssignment {
  id: string;
  title: string;
  instructions: string;
  maxMarks: number | null;
  dueAt: string | null;
  createdAt: string;
  attachments: StoredAttachment[];
  teacherStats: {
    totalStudents: number;
    submittedCount: number;
    markedCount: number;
  } | null;
  mySubmission: {
    id: string;
    answerText: string;
    status: Exclude<HomeworkStatus, 'not_started'>;
    marksAwarded: number | null;
    feedback: string | null;
    submittedAt: string | null;
    returnedAt: string | null;
    updatedAt: string;
    attachments: StoredAttachment[];
  } | null;
}

export interface TeacherHomeworkSubmission {
  studentId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  submissionId: string | null;
  status: HomeworkStatus;
  answerText: string;
  marksAwarded: number | null;
  feedback: string;
  submittedAt: string | null;
  returnedAt: string | null;
  attachments: StoredAttachment[];
}

export type ExamQuestionType =
  | 'multiple_choice'
  | 'true_false'
  | 'short_answer'
  | 'written';

export interface ExamQuestion {
  id: string;
  questionType: ExamQuestionType;
  prompt: string;
  options: string[];
  marks: number;
  correctAnswer: string | null;
}

export interface ExamItem {
  id: string;
  title: string;
  subject: string | null;
  instructions: string | null;
  totalMarks: number;
  startsAt: string | null;
  endsAt: string | null;
  timeLimitMinutes: number | null;
  resultsReleased: boolean;
  createdAt: string;
  questions: ExamQuestion[];
  teacherStats: {
    submittedCount: number;
    gradedCount: number;
  } | null;
  mySubmission: {
    id: string;
    status: 'submitted' | 'graded';
    answers: Record<string, string>;
    questionMarks: Record<string, number> | null;
    autoMarks: number | null;
    manualMarks: number | null;
    totalMarksAwarded: number | null;
    feedback: string | null;
    submittedAt: string;
    gradedAt: string | null;
  } | null;
}

export interface TeacherExamSubmission {
  id: string;
  studentId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  answers: Record<string, string>;
  questionMarks: Record<string, number>;
  autoMarks: number | null;
  manualMarks: number | null;
  totalMarksAwarded: number | null;
  feedback: string;
  status: 'submitted' | 'graded';
  submittedAt: string;
  gradedAt: string | null;
}

export interface ClassroomLeaderboardEntry {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isSelf: boolean;
  homeworkCompleted: number;
  homeworkTotal: number;
  homeworkMarks: number;
  homeworkMaxMarks: number;
  examsCompleted: number;
  examsTotal: number;
  examMarks: number;
  examMaxMarks: number;
  smartmarkCompleted?: number;
  smartmarkMarks?: number;
  smartmarkMaxMarks?: number;
  totalPoints: number;
  pathScore: number | null;
  hasMarks: boolean;
  rank: number | null;
}

export interface SummitRankEvent {
  id: string;
  userId: string;
  fromRank: number | null;
  toRank: number;
  points: number;
  eventType: 'climbed' | 'summit' | 'overtaken';
  eventSeq: number;
  createdAt: string;
}

const ALLOWED_FILE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
]);

async function requestJson<T>(
  url: string,
  options?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(url, {
      ...options,
      credentials: isNativeMobileAuthActive() ? 'omit' : 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'PATH-Web',
        ...(options?.headers ?? {}),
      },
    });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        error:
          typeof payload.error === 'string'
            ? payload.error
            : 'Something went wrong. Please try again.',
      };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, error: 'Could not reach the server. Please try again.' };
  }
}

export async function readSafeAttachmentFile(
  file: File,
): Promise<{ ok: true; attachment: AttachmentPayload } | { ok: false; error: string }> {
  const mime = file.type.toLowerCase();
  if (!ALLOWED_FILE_MIMES.has(mime)) {
    return {
      ok: false,
      error: 'Please choose a PNG, JPEG, WebP image, PDF, or plain text file.',
    };
  }
  if (file.size > 580_000) {
    return {
      ok: false,
      error: 'Each file must be under 580 KB.',
    };
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith(`data:${mime};base64,`)) {
        resolve({ ok: false, error: 'Could not read that file safely.' });
        return;
      }
      resolve({
        ok: true,
        attachment: {
          filename: file.name || 'attachment',
          mimeType: mime,
          dataUrl: result,
        },
      });
    };
    reader.onerror = () => resolve({ ok: false, error: 'Failed to read file.' });
    reader.readAsDataURL(file);
  });
}

export function formatHomeworkStatus(status: HomeworkStatus): string {
  switch (status) {
    case 'in_progress':
      return 'In progress';
    case 'submitted':
      return 'Submitted';
    case 'under_review':
      return 'Under review';
    case 'marked':
      return 'Marked';
    default:
      return 'Not started';
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function fetchClassrooms() {
  const res = await requestJson<{ classrooms: ClassroomSummary[] }>('/api/classrooms');
  if (!res.ok) return res;
  return { ok: true as const, classrooms: res.data.classrooms };
}

export async function createClassroom(payload: {
  name: string;
  subject?: string;
  description?: string;
  avatarStyle?: string;
}) {
  const res = await requestJson<{
    classroom: ClassroomSummary;
    invitation: ClassroomInvitation;
  }>('/api/classrooms', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function previewClassroomInvite(params: {
  input?: string;
  token?: string;
  code?: string;
}) {
  const qs = new URLSearchParams();
  if (params.token) qs.set('token', params.token);
  if (params.code) qs.set('code', params.code);
  if (params.input) qs.set('input', params.input);
  const res = await requestJson<{
    status:
      | 'valid'
      | 'full'
      | 'invalid'
      | 'expired'
      | 'revoked'
      | 'already_member'
      | 'teacher_blocked';
    preview?: ClassroomPreview;
    message?: string;
  }>(`/api/classrooms/invite-preview?${qs.toString()}`);
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function joinClassroom(payload: {
  input?: string;
  token?: string;
  code?: string;
  confirmed: boolean;
}) {
  const res = await requestJson<{
    alreadyMember: boolean;
    classroom: ClassroomSummary;
  }>('/api/classrooms/join', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function fetchClassroomDetail(classroomId: string) {
  const res = await requestJson<{
    classroom: ClassroomSummary;
    members: ClassroomMember[];
    invitation: ClassroomInvitation | null;
  }>(`/api/classrooms/${encodeURIComponent(classroomId)}`);
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function updateClassroomSettings(
  classroomId: string,
  payload: { allowStudentMessages?: boolean; allowStudentAttachments?: boolean },
) {
  return requestJson<{ allowStudentMessages: boolean; allowStudentAttachments: boolean }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/settings`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function removeClassroomMember(classroomId: string, memberId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/members/${encodeURIComponent(memberId)}`,
    { method: 'DELETE' },
  );
}

export async function regenerateClassroomInvite(classroomId: string) {
  const res = await requestJson<{ invitation: ClassroomInvitation }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/invitations/regenerate`,
    { method: 'POST' },
  );
  if (!res.ok) return res;
  return { ok: true as const, invitation: res.data.invitation };
}

export async function revokeClassroomInvite(classroomId: string, inviteId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/invitations/${encodeURIComponent(inviteId)}/revoke`,
    { method: 'POST' },
  );
}

export async function fetchClassroomMessages(classroomId: string) {
  const res = await requestJson<{ messages: ClassroomMessage[] }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/messages`,
  );
  if (!res.ok) return res;
  return { ok: true as const, messages: res.data.messages };
}

export async function sendClassroomMessage(
  classroomId: string,
  payload: {
    body: string;
    isAnnouncement?: boolean;
    replyToId?: string | null;
    attachments?: AttachmentPayload[];
  },
) {
  return requestJson<{ id: string; createdAt: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function togglePinClassroomMessage(classroomId: string, messageId: string) {
  return requestJson<{ isPinned: boolean }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/messages/${encodeURIComponent(messageId)}/pin`,
    { method: 'POST' },
  );
}

export async function fetchClassroomHomework(classroomId: string) {
  const res = await requestJson<{ assignments: HomeworkAssignment[] }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/homework`,
  );
  if (!res.ok) return res;
  return { ok: true as const, assignments: res.data.assignments };
}

export async function createHomework(
  classroomId: string,
  payload: {
    title: string;
    instructions: string;
    maxMarks?: number | null;
    dueAt?: string | null;
    attachments?: AttachmentPayload[];
  },
) {
  return requestJson<{ id: string; createdAt: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/homework`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function submitHomework(
  classroomId: string,
  homeworkId: string,
  payload: {
    answerText: string;
    status: 'in_progress' | 'submitted';
    attachments?: AttachmentPayload[];
  },
) {
  return requestJson<{ id: string; status: string; updatedAt: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/homework/${encodeURIComponent(homeworkId)}/submit`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchHomeworkSubmissions(classroomId: string, homeworkId: string) {
  const res = await requestJson<{
    assignment: { id: string; title: string; maxMarks: number | null };
    submissions: TeacherHomeworkSubmission[];
  }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/homework/${encodeURIComponent(homeworkId)}/submissions`,
  );
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function gradeHomeworkSubmission(
  classroomId: string,
  homeworkId: string,
  submissionId: string,
  payload: {
    status: 'under_review' | 'marked';
    marksAwarded: number | null;
    feedback: string;
  },
) {
  return requestJson<{ ok: boolean; status: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/homework/${encodeURIComponent(homeworkId)}/submissions/${encodeURIComponent(submissionId)}/grade`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchClassroomExams(classroomId: string) {
  const res = await requestJson<{ exams: ExamItem[] }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams`,
  );
  if (!res.ok) return res;
  return { ok: true as const, exams: res.data.exams };
}

export async function createClassroomExam(
  classroomId: string,
  payload: {
    title: string;
    subject?: string;
    instructions?: string;
    startsAt?: string | null;
    endsAt?: string | null;
    timeLimitMinutes?: number | null;
    questions: Array<{
      questionType: ExamQuestionType;
      prompt: string;
      options?: string[];
      correctAnswer?: string;
      marks: number;
    }>;
  },
) {
  return requestJson<{ id: string; totalMarks: number; createdAt: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function submitClassroomExam(
  classroomId: string,
  examId: string,
  answers: Record<string, string>,
) {
  return requestJson<{ id: string; status: string; submittedAt: string }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams/${encodeURIComponent(examId)}/submit`,
    {
      method: 'POST',
      body: JSON.stringify({ answers }),
    },
  );
}

export async function fetchExamSubmissions(classroomId: string, examId: string) {
  const res = await requestJson<{ submissions: TeacherExamSubmission[] }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams/${encodeURIComponent(examId)}/submissions`,
  );
  if (!res.ok) return res;
  return { ok: true as const, submissions: res.data.submissions };
}

export async function gradeExamSubmission(
  classroomId: string,
  examId: string,
  submissionId: string,
  payload: {
    manualQuestionMarks: Record<string, number>;
    feedback: string;
  },
) {
  return requestJson<{
    ok: boolean;
    autoMarks: number;
    manualMarks: number;
    totalMarksAwarded: number;
  }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams/${encodeURIComponent(examId)}/submissions/${encodeURIComponent(submissionId)}/grade`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function releaseExamResults(classroomId: string, examId: string) {
  return requestJson<{ ok: boolean; resultsReleased: boolean }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/exams/${encodeURIComponent(examId)}/release`,
    { method: 'POST' },
  );
}

export async function fetchClassroomLeaderboard(classroomId: string) {
  const res = await requestJson<{
    scoringConfigured: boolean;
    entries: ClassroomLeaderboardEntry[];
    unseenEvents?: SummitRankEvent[];
  }>(`/api/classrooms/${encodeURIComponent(classroomId)}/leaderboard`);
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function ackClassroomRankEvents(classroomId: string, eventIds: string[]) {
  return requestJson<{ ok: boolean; marked: number }>(
    `/api/classrooms/${encodeURIComponent(classroomId)}/leaderboard/events/ack`,
    {
      method: 'POST',
      body: JSON.stringify({ eventIds }),
    },
  );
}
