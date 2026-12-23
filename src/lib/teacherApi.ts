import { apiFetch } from './apiClient';

export type UnifiedAssignmentType =
  | 'homework'
  | 'quiz'
  | 'test'
  | 'examination'
  | 'written'
  | 'practical';

export interface TeacherDashboardStats {
  activeClassrooms: number;
  totalStudents: number;
  pendingAssignments: number;
  upcomingExams: number;
}

export interface TeacherClassroomBrief {
  id: string;
  name: string;
  subject: string | null;
  memberCount?: number;
  studentCount: number;
}

export interface TeacherActivityItem {
  id: string;
  kind:
    | 'student_joined'
    | 'submission_review'
    | 'exam_submission'
    | 'upcoming_exam'
    | 'announcement';
  title: string;
  subtitle: string;
  classroomId: string;
  classroomName: string;
  timestamp: string;
  targetTab: 'classes' | 'assignments';
  classroomTab: 'chat' | 'homework' | 'exams' | 'members';
  itemId: string | null;
}

export interface TeacherDashboardData {
  stats: TeacherDashboardStats;
  classrooms: TeacherClassroomBrief[];
  recentActivity: TeacherActivityItem[];
}

export interface UnifiedTeacherAssignment {
  id: string;
  source: 'homework' | 'exam';
  assignmentType: UnifiedAssignmentType;
  classroomId: string;
  classroomName: string;
  title: string;
  dueAt: string | null;
  startsAt: string | null;
  totalMarks: number | null;
  totalStudents: number;
  submittedCount: number;
  pendingReviewCount: number;
  gradedCount: number;
  resultsReleased: boolean;
  createdAt: string;
}

export const ASSIGNMENT_TYPE_META: Record<
  UnifiedAssignmentType,
  { label: string; shortLabel: string; source: 'homework' | 'exam'; description: string }
> = {
  homework: {
    label: 'Homework',
    shortLabel: 'Homework',
    source: 'homework',
    description: 'Regular take-home or practice work.',
  },
  written: {
    label: 'Written Assignment',
    shortLabel: 'Written',
    source: 'homework',
    description: 'Essays, reports, and written submissions.',
  },
  practical: {
    label: 'Practical Assignment',
    shortLabel: 'Practical',
    source: 'homework',
    description: 'Lab work, projects, or hands-on tasks.',
  },
  quiz: {
    label: 'Quiz',
    shortLabel: 'Quiz',
    source: 'exam',
    description: 'Short formative check-in assessment.',
  },
  test: {
    label: 'Test',
    shortLabel: 'Test',
    source: 'exam',
    description: 'Unit or chapter graded test.',
  },
  examination: {
    label: 'Examination',
    shortLabel: 'Exam',
    source: 'exam',
    description: 'Formal scheduled exam.',
  },
};

const HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

async function requestJson<T>(
  url: string,
  options?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(url, {
      ...options,
      credentials: 'include',
      headers: { ...HEADERS, ...(options?.headers ?? {}) },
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

export async function fetchTeacherDashboard() {
  return requestJson<TeacherDashboardData>('/api/teacher/dashboard');
}

export async function fetchTeacherAssignments() {
  return requestJson<{
    classrooms: TeacherClassroomBrief[];
    assignments: UnifiedTeacherAssignment[];
  }>('/api/teacher/assignments');
}

export async function createTeacherAssignment(payload: {
  classroomId: string;
  assignmentType: UnifiedAssignmentType;
  title: string;
  instructions?: string;
  maxMarks?: number | null;
  startsAt?: string | null;
  dueAt?: string | null;
}) {
  return requestJson<{
    id: string;
    source: 'homework' | 'exam';
    assignmentType: UnifiedAssignmentType;
    createdAt: string;
  }>('/api/teacher/assignments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
