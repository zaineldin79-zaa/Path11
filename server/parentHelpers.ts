import crypto from 'node:crypto';
import { db } from './db.ts';
import { createNotification } from './notifications.ts';

export const LOW_MARK_THRESHOLD_PERCENT = 50;
export const PARENT_INVITE_EXPIRATION_MS = 24 * 60 * 60 * 1000;

export type ParentAssignmentKind = 'homework' | 'exam' | 'smartmark';

export type ParentAssignmentStatus =
  | 'assigned'
  | 'in_progress'
  | 'submitted'
  | 'marked'
  | 'overdue'
  | 'pending_manual_review';

export interface ParentAssignmentRecord {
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

function formatSmartMarkType(t: string): string {
  if (t === 'mcq') return 'MCQ';
  if (t === 'theoretical') return 'Theoretical Exam';
  return 'File Assignment';
}

export function loadChildAssignments(studentId: string): ParentAssignmentRecord[] {
  const nowMs = Date.now();
  const items: ParentAssignmentRecord[] = [];

  // 1. Homework assignments
  const hwRows = db
    .prepare(
      `SELECT a.id, a.classroom_id, a.title, a.max_marks, a.due_at, a.created_at,
              c.name AS classroom_name, c.subject AS classroom_subject,
              s.id AS sub_id, s.status AS sub_status, s.marks_awarded, s.feedback,
              s.submitted_at, s.graded_at, s.returned_at
       FROM homework_assignments a
       INNER JOIN classroom_members m
         ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
       INNER JOIN classrooms c ON c.id = a.classroom_id
       LEFT JOIN homework_submissions s
         ON s.assignment_id = a.id AND s.student_id = ?
       ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    )
    .all(studentId, studentId) as Array<{
    id: string;
    classroom_id: string;
    title: string;
    max_marks: number | null;
    due_at: string | null;
    created_at: string;
    classroom_name: string;
    classroom_subject: string | null;
    sub_id: string | null;
    sub_status: string | null;
    marks_awarded: number | null;
    feedback: string | null;
    submitted_at: string | null;
    graded_at: string | null;
    returned_at: string | null;
  }>;

  for (const hw of hwRows) {
    const dueMs = hw.due_at ? Date.parse(hw.due_at) : NaN;
    const isPastDue = !Number.isNaN(dueMs) && dueMs < nowMs;
    const isMarked = hw.sub_status === 'marked';
    let status: ParentAssignmentStatus = 'assigned';
    let submissionStatus = 'Not submitted';
    let markingStatus = 'Pending';

    if (isMarked) {
      status = 'marked';
      submissionStatus = 'Submitted';
      markingStatus = 'Marked';
    } else if (hw.sub_status === 'under_review') {
      status = 'pending_manual_review';
      submissionStatus = 'Submitted';
      markingStatus = 'Pending manual review';
    } else if (hw.sub_status === 'submitted') {
      status = 'submitted';
      submissionStatus = 'Submitted';
      markingStatus = 'Awaiting marking';
    } else if (hw.sub_status === 'in_progress') {
      status = isPastDue ? 'overdue' : 'in_progress';
      submissionStatus = 'In progress';
      markingStatus = 'Not submitted';
    } else if (isPastDue) {
      status = 'overdue';
      submissionStatus = 'Overdue';
      markingStatus = 'Not submitted';
    }

    const totalMarks = typeof hw.max_marks === 'number' ? round2(hw.max_marks) : null;
    const marksObtained = isMarked && typeof hw.marks_awarded === 'number' ? round2(hw.marks_awarded) : null;
    const percentage =
      marksObtained !== null && totalMarks !== null && totalMarks > 0
        ? round2((marksObtained / totalMarks) * 100)
        : null;

    items.push({
      id: hw.id,
      kind: 'homework',
      assignmentTypeLabel: 'Homework',
      title: hw.title,
      subject: hw.classroom_subject?.trim() || hw.classroom_name,
      classroomId: hw.classroom_id,
      classroomName: hw.classroom_name,
      totalMarks,
      deadline: hw.due_at,
      status,
      submissionStatus,
      markingStatus,
      submittedAt: hw.submitted_at,
      releasedAt: isMarked ? (hw.returned_at ?? hw.graded_at) : null,
      marksObtained,
      percentage,
      isBelowThreshold: percentage !== null && percentage < LOW_MARK_THRESHOLD_PERCENT,
      hasFeedback: isMarked && Boolean(hw.feedback && hw.feedback.trim()),
      feedback: isMarked && hw.feedback ? hw.feedback.trim() : null,
      isResultReleased: isMarked,
    });
  }

  // 2. Classroom Exams (NEVER exposes answer keys or unreleased marks)
  const examRows = db
    .prepare(
      `SELECT e.id, e.classroom_id, e.title, e.subject, e.total_marks, e.starts_at, e.ends_at,
              e.results_released, e.created_at,
              c.name AS classroom_name, c.subject AS classroom_subject,
              s.id AS sub_id, s.status AS sub_status, s.total_marks_awarded, s.feedback,
              s.submitted_at, s.graded_at
       FROM exams e
       INNER JOIN classroom_members m
         ON m.classroom_id = e.classroom_id AND m.user_id = ? AND m.role = 'student'
       INNER JOIN classrooms c ON c.id = e.classroom_id
       LEFT JOIN exam_submissions s
         ON s.exam_id = e.id AND s.student_id = ?
       ORDER BY COALESCE(e.ends_at, e.starts_at, e.created_at) DESC`,
    )
    .all(studentId, studentId) as Array<{
    id: string;
    classroom_id: string;
    title: string;
    subject: string | null;
    total_marks: number;
    starts_at: string | null;
    ends_at: string | null;
    results_released: number;
    created_at: string;
    classroom_name: string;
    classroom_subject: string | null;
    sub_id: string | null;
    sub_status: string | null;
    total_marks_awarded: number | null;
    feedback: string | null;
    submitted_at: string | null;
    graded_at: string | null;
  }>;

  for (const ex of examRows) {
    const deadline = ex.ends_at ?? ex.starts_at;
    const dueMs = ex.ends_at ? Date.parse(ex.ends_at) : NaN;
    const isPastDue = !Number.isNaN(dueMs) && dueMs < nowMs;
    const isReleased = ex.results_released === 1 && ex.sub_status === 'graded' && ex.total_marks_awarded !== null;

    let status: ParentAssignmentStatus = 'assigned';
    let submissionStatus = 'Not submitted';
    let markingStatus = 'Pending';

    if (isReleased) {
      status = 'marked';
      submissionStatus = 'Submitted';
      markingStatus = 'Marked';
    } else if (ex.sub_id) {
      status = ex.sub_status === 'submitted' ? 'pending_manual_review' : 'submitted';
      submissionStatus = 'Submitted';
      markingStatus = ex.sub_status === 'submitted' ? 'Pending manual review' : 'Results not released';
    } else if (isPastDue) {
      status = 'overdue';
      submissionStatus = 'Overdue';
      markingStatus = 'Not submitted';
    }

    const totalMarks = typeof ex.total_marks === 'number' ? round2(ex.total_marks) : null;
    const marksObtained = isReleased && typeof ex.total_marks_awarded === 'number' ? round2(ex.total_marks_awarded) : null;
    const percentage =
      marksObtained !== null && totalMarks !== null && totalMarks > 0
        ? round2((marksObtained / totalMarks) * 100)
        : null;

    items.push({
      id: ex.id,
      kind: 'exam',
      assignmentTypeLabel: 'Examination',
      title: ex.title,
      subject: ex.subject?.trim() || ex.classroom_subject?.trim() || ex.classroom_name,
      classroomId: ex.classroom_id,
      classroomName: ex.classroom_name,
      totalMarks,
      deadline,
      status,
      submissionStatus,
      markingStatus,
      submittedAt: ex.submitted_at,
      releasedAt: isReleased ? ex.graded_at : null,
      marksObtained,
      percentage,
      isBelowThreshold: percentage !== null && percentage < LOW_MARK_THRESHOLD_PERCENT,
      hasFeedback: isReleased && Boolean(ex.feedback && ex.feedback.trim()),
      feedback: isReleased && ex.feedback ? ex.feedback.trim() : null,
      isResultReleased: isReleased,
    });
  }

  // 3. SmartMark Assignments (NEVER exposes mark schemes, answer keys, or provisional AI marks)
  const smRows = db
    .prepare(
      `SELECT a.id, a.classroom_id, a.assignment_type, a.title, a.total_marks, a.due_at, a.created_at,
              c.name AS classroom_name, c.subject AS classroom_subject,
              s.id AS sub_id, s.status AS sub_status, s.official_total_marks, s.percentage,
              s.is_provisional, s.pending_review_count, s.overall_feedback, s.submitted_at, s.last_edited_at
       FROM smartmark_assignments a
       INNER JOIN classroom_members m
         ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
       INNER JOIN classrooms c ON c.id = a.classroom_id
       LEFT JOIN smartmark_submissions s
         ON s.assignment_id = a.id AND s.student_id = ?
       ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    )
    .all(studentId, studentId) as Array<{
    id: string;
    classroom_id: string;
    assignment_type: string;
    title: string;
    total_marks: number;
    due_at: string | null;
    created_at: string;
    classroom_name: string;
    classroom_subject: string | null;
    sub_id: string | null;
    sub_status: string | null;
    official_total_marks: number | null;
    percentage: number | null;
    is_provisional: number | null;
    pending_review_count: number | null;
    overall_feedback: string | null;
    submitted_at: string | null;
    last_edited_at: string | null;
  }>;

  for (const sm of smRows) {
    const dueMs = sm.due_at ? Date.parse(sm.due_at) : NaN;
    const isPastDue = !Number.isNaN(dueMs) && dueMs < nowMs;
    const isProvisional = Boolean(sm.is_provisional) || sm.sub_status === 'provisional';
    const isReleased =
      Boolean(sm.sub_id) &&
      !isProvisional &&
      (sm.sub_status === 'auto_marked' || sm.sub_status === 'teacher_reviewed') &&
      sm.official_total_marks !== null;

    let status: ParentAssignmentStatus = 'assigned';
    let submissionStatus = 'Not submitted';
    let markingStatus = 'Pending';

    if (isReleased) {
      status = 'marked';
      submissionStatus = 'Submitted';
      markingStatus = 'Marked';
    } else if (sm.sub_id && isProvisional) {
      status = 'pending_manual_review';
      submissionStatus = 'Submitted';
      markingStatus = 'Pending manual review';
    } else if (sm.sub_id) {
      status = 'submitted';
      submissionStatus = 'Submitted';
      markingStatus = 'Awaiting marking';
    } else if (isPastDue) {
      status = 'overdue';
      submissionStatus = 'Overdue';
      markingStatus = 'Not submitted';
    }

    const totalMarks = typeof sm.total_marks === 'number' ? round2(sm.total_marks) : null;
    const marksObtained =
      isReleased && typeof sm.official_total_marks === 'number'
        ? round2(sm.official_total_marks)
        : null;
    const percentage =
      marksObtained !== null && totalMarks !== null && totalMarks > 0
        ? round2((marksObtained / totalMarks) * 100)
        : null;

    items.push({
      id: sm.id,
      kind: 'smartmark',
      assignmentTypeLabel: formatSmartMarkType(sm.assignment_type),
      title: sm.title,
      subject: sm.classroom_subject?.trim() || sm.classroom_name,
      classroomId: sm.classroom_id,
      classroomName: sm.classroom_name,
      totalMarks,
      deadline: sm.due_at,
      status,
      submissionStatus,
      markingStatus,
      submittedAt: sm.submitted_at,
      releasedAt: isReleased ? (sm.last_edited_at ?? sm.submitted_at) : null,
      marksObtained,
      percentage,
      isBelowThreshold: percentage !== null && percentage < LOW_MARK_THRESHOLD_PERCENT,
      hasFeedback: isReleased && Boolean(sm.overall_feedback && sm.overall_feedback.trim()),
      feedback: isReleased && sm.overall_feedback ? sm.overall_feedback.trim() : null,
      isResultReleased: isReleased,
    });
  }

  return items.sort((a, b) => {
    const tA = Date.parse(a.releasedAt ?? a.deadline ?? a.submittedAt ?? '') || 0;
    const tB = Date.parse(b.releasedAt ?? b.deadline ?? b.submittedAt ?? '') || 0;
    return tB - tA;
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatOrdinal(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}

export function getStudentDisplayName(studentId: string): string {
  const row = db
    .prepare('SELECT display_name, username FROM users WHERE id = ?')
    .get(studentId) as { display_name: string | null; username: string } | undefined;
  return row?.display_name?.trim() || row?.username || 'Your child';
}

export function getClassroomMeta(classroomId: string): { name: string; subject: string | null } {
  const row = db
    .prepare('SELECT name, subject FROM classrooms WHERE id = ?')
    .get(classroomId) as { name: string; subject: string | null } | undefined;
  return {
    name: row?.name ?? 'Classroom',
    subject: row?.subject ?? null,
  };
}

/**
 * Returns ONLY parents whose connection has been explicitly approved by the student.
 */
export function getApprovedParentIdsForStudent(studentId: string): string[] {
  const rows = db
    .prepare(
      `SELECT l.parent_id
       FROM parent_student_links l
       INNER JOIN users u ON u.id = l.parent_id
       WHERE l.student_id = ? AND l.status = 'approved' AND u.user_type = 'parent'`,
    )
    .all(studentId) as Array<{ parent_id: string }>;
  return rows.map((r) => r.parent_id);
}

/**
 * Strict backend authorization guard used on every parent child-data route.
 */
export function isParentApprovedForStudent(parentId: string, studentId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS ok
       FROM parent_student_links l
       INNER JOIN users p ON p.id = l.parent_id
       INNER JOIN users s ON s.id = l.student_id
       WHERE l.parent_id = ? AND l.student_id = ?
         AND l.status = 'approved'
         AND p.user_type = 'parent'
         AND s.user_type = 'student'
       LIMIT 1`,
    )
    .get(parentId, studentId) as { ok: number } | undefined;
  return Boolean(row?.ok);
}

export function recordParentConnectionAudit(params: {
  linkId?: string | null;
  parentId?: string | null;
  studentId: string;
  actorId: string;
  eventType:
    | 'invite_created'
    | 'invite_revoked'
    | 'requested'
    | 'approved'
    | 'rejected'
    | 'revoked';
  method?: string | null;
  note?: string | null;
}): void {
  db.prepare(
    `INSERT INTO parent_connection_audit (
       id, link_id, parent_id, student_id, actor_id, event_type, method, note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    params.linkId ?? null,
    params.parentId ?? null,
    params.studentId,
    params.actorId,
    params.eventType,
    params.method ?? null,
    params.note ?? null,
    new Date().toISOString(),
  );
}

/**
 * Notifies approved parents when a classroom publishes a new assignment or exam.
 */
export function notifyParentsOfNewAssignment(params: {
  classroomId: string;
  assignmentKind: ParentAssignmentKind;
  assignmentId: string;
  title: string;
  dueAt?: string | null;
}): void {
  const students = db
    .prepare(
      `SELECT user_id FROM classroom_members
       WHERE classroom_id = ? AND role = 'student'`,
    )
    .all(params.classroomId) as Array<{ user_id: string }>;

  if (students.length === 0) return;

  const cls = getClassroomMeta(params.classroomId);
  const label =
    params.assignmentKind === 'exam'
      ? 'examination'
      : params.assignmentKind === 'smartmark'
        ? 'assignment'
        : 'homework';
  const subjectPart = cls.subject ? `${cls.subject} · ${cls.name}` : cls.name;
  const dueSuffix = params.dueAt
    ? ` Due ${new Date(params.dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.`
    : '';

  for (const s of students) {
    const parentIds = getApprovedParentIdsForStudent(s.user_id);
    if (parentIds.length === 0) continue;
    const childName = getStudentDisplayName(s.user_id);
    for (const parentId of parentIds) {
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey:
          params.assignmentKind === 'exam' ? 'parentExamReminders' : 'parentNewAssignments',
        title: `New ${label} · ${childName}`,
        message: `${params.title} (${subjectPart}).${dueSuffix}`,
        dedupeKey: `p_new_${params.assignmentKind}:${params.assignmentId}:${s.user_id}`,
        refType: `parent_${params.assignmentKind}`,
        refId: params.assignmentId,
        classroomId: params.classroomId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${s.user_id}`,
        targetSubtab: params.assignmentKind === 'exam' ? 'exams' : 'assignments',
        targetItemId: `${params.assignmentKind}:${params.assignmentId}`,
      });
    }
  }
}

/**
 * Notifies approved parents of important teacher announcements in a child's classroom.
 */
export function notifyParentsOfAnnouncement(params: {
  classroomId: string;
  messageId: string;
  snippet: string;
}): void {
  const students = db
    .prepare(
      `SELECT user_id FROM classroom_members
       WHERE classroom_id = ? AND role = 'student'`,
    )
    .all(params.classroomId) as Array<{ user_id: string }>;
  if (students.length === 0) return;

  const cls = getClassroomMeta(params.classroomId);
  const cleanSnippet = params.snippet.trim().slice(0, 180) || 'New teacher announcement.';

  for (const s of students) {
    const parentIds = getApprovedParentIdsForStudent(s.user_id);
    if (parentIds.length === 0) continue;
    const childName = getStudentDisplayName(s.user_id);
    for (const parentId of parentIds) {
      createNotification({
        userId: parentId,
        category: 'classrooms',
        preferenceKey: 'parentAcademicUpdates',
        title: `Announcement · ${cls.name}`,
        message: `${childName}: ${cleanSnippet}`,
        dedupeKey: `p_ann:${params.messageId}:${s.user_id}`,
        refType: 'parent_announcement',
        refId: params.messageId,
        classroomId: params.classroomId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${s.user_id}`,
        targetSubtab: 'assignments',
        targetItemId: params.classroomId,
      });
    }
  }
}

/**
 * Evaluates a released official result for a student, notifies approved parents of:
 * 1) Released result (or teacher correction if marks changed)
 * 2) Automatic Low-Mark Academic Alert when percentage < 50% (deduplicated per result)
 * 3) Alert status update if a teacher correction moves marks across the 50% threshold
 * Never fires for ungraded or provisional results.
 */
export function evaluateAndNotifyParentsOfResult(params: {
  studentId: string;
  classroomId: string;
  assignmentKind: ParentAssignmentKind;
  assignmentId: string;
  submissionId: string;
  assignmentTitle: string;
  subject?: string | null;
  marksEarned: number | null;
  maxMarks: number | null;
  feedback?: string | null;
  isProvisional?: boolean;
  isCorrection?: boolean;
}): void {
  if (params.isProvisional) return;
  if (
    typeof params.marksEarned !== 'number' ||
    typeof params.maxMarks !== 'number' ||
    !Number.isFinite(params.marksEarned) ||
    !Number.isFinite(params.maxMarks) ||
    params.maxMarks <= 0
  ) {
    return;
  }

  const parentIds = getApprovedParentIdsForStudent(params.studentId);
  if (parentIds.length === 0) return;

  const marks = round2(Math.max(0, params.marksEarned));
  const max = round2(params.maxMarks);
  const percentage = round2((marks / max) * 100);
  const roundedPct = Math.round(percentage);
  const isBelow50 = percentage < LOW_MARK_THRESHOLD_PERCENT;
  const cls = getClassroomMeta(params.classroomId);
  const subjectLabel = params.subject?.trim() || cls.subject || cls.name;
  const childName = getStudentDisplayName(params.studentId);
  const feedbackSnippet = params.feedback?.trim()
    ? ` Feedback: ${params.feedback.trim().slice(0, 110)}`
    : '';
  const nowIso = new Date().toISOString();

  const existingStmt = db.prepare(
    `SELECT id, marks_awarded, max_marks, percentage, is_below_threshold
     FROM parent_low_mark_alerts
     WHERE parent_id = ? AND student_id = ? AND assignment_kind = ? AND assignment_id = ?`,
  );

  const upsertStmt = db.prepare(
    `INSERT INTO parent_low_mark_alerts (
       id, parent_id, student_id, classroom_id, assignment_kind, assignment_id,
       submission_id, marks_awarded, max_marks, percentage, is_below_threshold, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(parent_id, student_id, assignment_kind, assignment_id) DO UPDATE SET
       submission_id = excluded.submission_id,
       marks_awarded = excluded.marks_awarded,
       max_marks = excluded.max_marks,
       percentage = excluded.percentage,
       is_below_threshold = excluded.is_below_threshold,
       updated_at = excluded.updated_at`,
  );

  const targetSubtab = params.assignmentKind === 'exam' ? 'exams' : 'assignments';
  const targetItemId = `${params.assignmentKind}:${params.assignmentId}`;
  const kindLabel = params.assignmentKind === 'exam' ? 'examination' : 'assignment';

  for (const parentId of parentIds) {
    const prev = existingStmt.get(
      parentId,
      params.studentId,
      params.assignmentKind,
      params.assignmentId,
    ) as
      | {
          id: string;
          marks_awarded: number;
          max_marks: number;
          percentage: number;
          is_below_threshold: number;
        }
      | undefined;

    const marksChanged =
      !prev ||
      round2(Number(prev.marks_awarded)) !== marks ||
      round2(Number(prev.max_marks)) !== max;

    // Prevent duplicate alerts when the exact same result is re-saved
    if (prev && !marksChanged) continue;

    const wasBelow50 = prev ? prev.is_below_threshold === 1 : false;

    upsertStmt.run(
      prev?.id ?? crypto.randomUUID(),
      parentId,
      params.studentId,
      params.classroomId,
      params.assignmentKind,
      params.assignmentId,
      params.submissionId,
      marks,
      max,
      percentage,
      isBelow50 ? 1 : 0,
      nowIso,
    );

    const scoreKey = `${marks}_${max}`;
    const isRealCorrection = Boolean(prev) || Boolean(params.isCorrection);

    if (isBelow50) {
      // Automatic Low-Mark Academic Alert (< 50%)
      const alertTitle = isRealCorrection && marksChanged
        ? `Academic Alert · Mark Updated`
        : `Academic Alert`;
      const alertMessage =
        isRealCorrection && wasBelow50
          ? `${childName}'s mark on ${params.assignmentTitle} (${subjectLabel}) was updated to ${marks}/${max} (${roundedPct}%).${feedbackSnippet}`
          : `${childName} scored ${roundedPct}% (${marks}/${max}) on their ${subjectLabel} ${kindLabel}: ${params.assignmentTitle}.${feedbackSnippet}`;

      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey: 'parentLowMarkAlerts',
        title: alertTitle,
        message: alertMessage,
        dedupeKey: `p_low:${params.assignmentKind}:${params.assignmentId}:${params.studentId}:${scoreKey}`,
        refType: 'parent_low_mark',
        refId: params.assignmentId,
        classroomId: params.classroomId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${params.studentId}`,
        targetSubtab,
        targetItemId,
      });
    } else if (isRealCorrection) {
      const clearedNote = wasBelow50 ? ' Low-mark alert cleared.' : '';
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey:
          params.assignmentKind === 'exam' ? 'parentExamCorrections' : 'parentAcademicUpdates',
        title: `Result updated · ${childName}`,
        message: `${params.assignmentTitle} (${subjectLabel}) is now ${marks}/${max} (${roundedPct}%).${clearedNote}${feedbackSnippet}`,
        dedupeKey: `p_corr:${params.assignmentKind}:${params.assignmentId}:${params.studentId}:${scoreKey}`,
        refType: `parent_${params.assignmentKind}`,
        refId: params.assignmentId,
        classroomId: params.classroomId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${params.studentId}`,
        targetSubtab,
        targetItemId,
      });
    } else {
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey:
          params.assignmentKind === 'exam' ? 'parentExamResults' : 'parentReleasedResults',
        title:
          params.assignmentKind === 'exam'
            ? `Exam result released · ${childName}`
            : `Result released · ${childName}`,
        message: `${params.assignmentTitle} (${subjectLabel}): ${marks}/${max} (${roundedPct}%).${feedbackSnippet}`,
        dedupeKey: `p_res:${params.assignmentKind}:${params.assignmentId}:${params.studentId}:${scoreKey}`,
        refType: `parent_${params.assignmentKind}`,
        refId: params.assignmentId,
        classroomId: params.classroomId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${params.studentId}`,
        targetSubtab,
        targetItemId,
      });
    }
  }
}

/**
 * Records genuine top-three Classroom Summit achievements for approved parents
 * and sends deduplicated in-app + push notifications via the existing PATH pipeline.
 */
export function recordAndNotifyParentTopThree(params: {
  studentId: string;
  classroomId: string;
  classroomName: string;
  rank: number;
  points: number;
  eventId: string;
  achievedAtIso: string;
}): void {
  if (params.rank < 1 || params.rank > 3) return;
  const parentIds = getApprovedParentIdsForStudent(params.studentId);
  if (parentIds.length === 0) return;

  const childName = getStudentDisplayName(params.studentId);
  const leaderboardName = `${params.classroomName} Summit`;
  const ordinal = formatOrdinal(params.rank);
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO parent_top_three_achievements (
       id, parent_id, student_id, leaderboard_scope, classroom_id,
       leaderboard_name, rank_position, points, event_id, achieved_at
     ) VALUES (?, ?, ?, 'classroom_summit', ?, ?, ?, ?, ?, ?)`,
  );

  for (const parentId of parentIds) {
    const res = insertStmt.run(
      crypto.randomUUID(),
      parentId,
      params.studentId,
      params.classroomId,
      leaderboardName,
      params.rank,
      round2(params.points),
      params.eventId,
      params.achievedAtIso,
    );
    if (Number(res.changes ?? 0) === 0) continue;

    createNotification({
      userId: parentId,
      category: 'classrooms',
      preferenceKey: 'parentTopThreeAchievements',
      title: `${childName} reached ${ordinal} place!`,
      message: `${childName} is now ${ordinal} on the ${leaderboardName} leaderboard with ${round2(params.points)} pts.`,
      dedupeKey: `p_top3:${params.eventId}:${params.studentId}`,
      refType: 'parent_achievement',
      refId: params.eventId,
      classroomId: params.classroomId,
      targetScreen: 'parent_dashboard',
      targetSection: `child:${params.studentId}`,
      targetSubtab: 'achievements',
      targetItemId: params.classroomId,
    });
  }
}

/**
 * Generates real, deduplicated upcoming deadline reminders (next 24h) for a parent's
 * approved children only.
 */
export function syncParentUpcomingDeadlines(parentId: string): void {
  const children = db
    .prepare(
      `SELECT l.student_id, u.display_name, u.username
       FROM parent_student_links l
       INNER JOIN users u ON u.id = l.student_id
       WHERE l.parent_id = ? AND l.status = 'approved' AND u.user_type = 'student'`,
    )
    .all(parentId) as Array<{ student_id: string; display_name: string | null; username: string }>;

  if (children.length === 0) return;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const soonIso = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();

  for (const child of children) {
    const childName = child.display_name?.trim() || child.username;

    const dueHw = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.title, a.due_at, c.name AS classroom_name
         FROM homework_assignments a
         INNER JOIN classroom_members m
           ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = a.classroom_id
         LEFT JOIN homework_submissions s
           ON s.assignment_id = a.id AND s.student_id = ?
         WHERE a.due_at IS NOT NULL
           AND a.due_at >= ? AND a.due_at <= ?
           AND (s.status IS NULL OR s.status = 'in_progress')`,
      )
      .all(child.student_id, child.student_id, nowIso, soonIso) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      due_at: string;
      classroom_name: string;
    }>;

    for (const hw of dueHw) {
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey: 'parentAssignmentDeadlines',
        title: `Upcoming deadline · ${childName}`,
        message: `${hw.title} (${hw.classroom_name}) is due within 24 hours.`,
        dedupeKey: `p_hw_due:${hw.id}:${child.student_id}:${hw.due_at.slice(0, 10)}`,
        refType: 'parent_homework',
        refId: hw.id,
        classroomId: hw.classroom_id,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${child.student_id}`,
        targetSubtab: 'assignments',
        targetItemId: `homework:${hw.id}`,
      });
    }

    const dueSm = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.title, a.due_at, c.name AS classroom_name
         FROM smartmark_assignments a
         INNER JOIN classroom_members m
           ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = a.classroom_id
         LEFT JOIN smartmark_submissions s
           ON s.assignment_id = a.id AND s.student_id = ?
         WHERE a.due_at IS NOT NULL
           AND a.due_at >= ? AND a.due_at <= ?
           AND s.id IS NULL`,
      )
      .all(child.student_id, child.student_id, nowIso, soonIso) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      due_at: string;
      classroom_name: string;
    }>;

    for (const sm of dueSm) {
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey: 'parentAssignmentDeadlines',
        title: `Upcoming deadline · ${childName}`,
        message: `${sm.title} (${sm.classroom_name}) is due within 24 hours.`,
        dedupeKey: `p_sm_due:${sm.id}:${child.student_id}:${sm.due_at.slice(0, 10)}`,
        refType: 'parent_smartmark',
        refId: sm.id,
        classroomId: sm.classroom_id,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${child.student_id}`,
        targetSubtab: 'assignments',
        targetItemId: `smartmark:${sm.id}`,
      });
    }

    const upcomingExams = db
      .prepare(
        `SELECT e.id, e.classroom_id, e.title, e.starts_at, c.name AS classroom_name
         FROM exams e
         INNER JOIN classroom_members m
           ON m.classroom_id = e.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = e.classroom_id
         LEFT JOIN exam_submissions s
           ON s.exam_id = e.id AND s.student_id = ?
         WHERE e.starts_at IS NOT NULL
           AND e.starts_at >= ? AND e.starts_at <= ?
           AND s.id IS NULL`,
      )
      .all(child.student_id, child.student_id, nowIso, soonIso) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      starts_at: string;
      classroom_name: string;
    }>;

    for (const ex of upcomingExams) {
      createNotification({
        userId: parentId,
        category: 'academic',
        preferenceKey: 'parentExamReminders',
        title: `Upcoming exam · ${childName}`,
        message: `${ex.title} (${ex.classroom_name}) starts within 24 hours.`,
        dedupeKey: `p_exam_due:${ex.id}:${child.student_id}:${ex.starts_at.slice(0, 10)}`,
        refType: 'parent_exam',
        refId: ex.id,
        classroomId: ex.classroom_id,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${child.student_id}`,
        targetSubtab: 'exams',
        targetItemId: `exam:${ex.id}`,
      });
    }
  }
}
