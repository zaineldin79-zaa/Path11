import crypto from 'node:crypto';
import { db } from './db.ts';

export type AssignmentKind = 'homework' | 'exam' | 'smartmark';

export const FIRST_SUBMISSION_BONUS_POINTS = 10;

function roundPoints(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes academic PATH points on a 0–100 scale:
 *   PATH Points = (Marks Earned / Total Marks) × 100
 * Example: 45/50 = 90, 38/50 = 76, 18/20 = 90, 72/100 = 72.
 */
export function calculateAcademicPoints(
  marksEarned: number | null | undefined,
  totalMarks: number | null | undefined,
): number {
  if (
    typeof marksEarned !== 'number' ||
    typeof totalMarks !== 'number' ||
    !Number.isFinite(marksEarned) ||
    !Number.isFinite(totalMarks) ||
    totalMarks <= 0
  ) {
    return 0;
  }
  const ratio = (marksEarned / totalMarks) * 100;
  return roundPoints(Math.max(0, Math.min(100, ratio)));
}

/**
 * Recomputes and syncs a student's combined total PATH points onto users.score.
 * Includes academic points + eligible first-submission bonuses across all classrooms.
 */
export function syncStudentTotalScore(studentId: string): number {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(total_points), 0) AS total FROM student_point_ledger WHERE student_id = ?',
    )
    .get(studentId) as { total: number } | undefined;
  const total = roundPoints(Number(row?.total ?? 0));
  db.prepare('UPDATE users SET score = ? WHERE id = ?').run(total, studentId);
  return total;
}

function getEligibleBonusForStudent(
  assignmentKind: AssignmentKind,
  assignmentId: string,
  studentId: string,
): number {
  const row = db
    .prepare(
      `SELECT student_id, bonus_points
       FROM first_submission_bonuses
       WHERE assignment_kind = ? AND assignment_id = ?`,
    )
    .get(assignmentKind, assignmentId) as
    | { student_id: string; bonus_points: number }
    | undefined;
  if (!row || row.student_id !== studentId) return 0;
  return roundPoints(Number(row.bonus_points ?? FIRST_SUBMISSION_BONUS_POINTS));
}

function upsertLedgerEntry(params: {
  studentId: string;
  classroomId: string;
  assignmentKind: AssignmentKind;
  assignmentId: string;
  academicPoints: number;
  bonusPoints: number;
  marksEarned: number | null;
  totalMarks: number | null;
  submissionTimestamp: string | null;
  eventType: 'bonus_awarded' | 'grade_awarded' | 'grade_corrected';
}): number {
  const nowIso = new Date().toISOString();
  const academic = roundPoints(params.academicPoints);
  const bonus = roundPoints(params.bonusPoints);
  const total = roundPoints(academic + bonus);

  const existing = db
    .prepare(
      `SELECT id, academic_points, bonus_points, total_points, marks_earned
       FROM student_point_ledger
       WHERE student_id = ? AND assignment_kind = ? AND assignment_id = ?`,
    )
    .get(params.studentId, params.assignmentKind, params.assignmentId) as
    | {
        id: string;
        academic_points: number;
        bonus_points: number;
        total_points: number;
        marks_earned: number | null;
      }
    | undefined;

  let ledgerId: string;
  let prevAcademic: number | null = null;
  let prevBonus: number | null = null;
  let prevTotal: number | null = null;
  let effectiveEventType = params.eventType;

  if (existing) {
    ledgerId = existing.id;
    prevAcademic = Number(existing.academic_points);
    prevBonus = Number(existing.bonus_points);
    prevTotal = Number(existing.total_points);

    // Skip audit & write if values are completely unchanged
    if (prevAcademic === academic && prevBonus === bonus && prevTotal === total) {
      return syncStudentTotalScore(params.studentId);
    }

    if (
      params.eventType === 'grade_awarded' &&
      existing.marks_earned !== null &&
      prevAcademic !== academic
    ) {
      effectiveEventType = 'grade_corrected';
    }

    db.prepare(
      `UPDATE student_point_ledger
       SET academic_points = ?,
           bonus_points = ?,
           total_points = ?,
           marks_earned = COALESCE(?, marks_earned),
           total_marks = COALESCE(?, total_marks),
           submission_timestamp = COALESCE(?, submission_timestamp),
           updated_at = ?
       WHERE id = ?`,
    ).run(
      academic,
      bonus,
      total,
      params.marksEarned,
      params.totalMarks,
      params.submissionTimestamp,
      nowIso,
      ledgerId,
    );
  } else {
    ledgerId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO student_point_ledger (
         id, student_id, classroom_id, assignment_kind, assignment_id,
         academic_points, bonus_points, total_points,
         marks_earned, total_marks, submission_timestamp,
         calculated_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ledgerId,
      params.studentId,
      params.classroomId,
      params.assignmentKind,
      params.assignmentId,
      academic,
      bonus,
      total,
      params.marksEarned,
      params.totalMarks,
      params.submissionTimestamp,
      nowIso,
      nowIso,
    );
  }

  db.prepare(
    `INSERT INTO student_point_audit (
       id, ledger_id, student_id, classroom_id, assignment_kind, assignment_id,
       event_type, prev_academic_points, new_academic_points,
       prev_bonus_points, new_bonus_points,
       prev_total_points, new_total_points, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    ledgerId,
    params.studentId,
    params.classroomId,
    params.assignmentKind,
    params.assignmentId,
    effectiveEventType,
    prevAcademic,
    academic,
    prevBonus,
    bonus,
    prevTotal,
    total,
    nowIso,
  );

  return syncStudentTotalScore(params.studentId);
}

/**
 * Automatically attempts to award the +10 First Submission Bonus.
 * - Uses server-recorded submission timestamp.
 * - Strictly ONE winner per assignment (enforced by PRIMARY KEY on first_submission_bonuses).
 * - Late, empty, or invalid submissions never qualify.
 * - Repeated submissions cannot earn additional bonuses.
 */
export function tryAwardFirstSubmissionBonus(params: {
  classroomId: string;
  assignmentKind: AssignmentKind;
  assignmentId: string;
  studentId: string;
  submissionId: string;
  submittedAtIso: string;
  deadlineIso: string | null;
  isValidSubmission: boolean;
}): boolean {
  if (!params.isValidSubmission) return false;

  const submittedMs = Date.parse(params.submittedAtIso);
  if (Number.isNaN(submittedMs)) return false;

  // Reject late submissions if assignment has a deadline
  if (params.deadlineIso) {
    const deadlineMs = Date.parse(params.deadlineIso);
    if (!Number.isNaN(deadlineMs) && submittedMs > deadlineMs) {
      return false;
    }
  }

  const nowIso = new Date().toISOString();
  const insertRes = db
    .prepare(
      `INSERT OR IGNORE INTO first_submission_bonuses (
         assignment_kind, assignment_id, classroom_id, student_id,
         submission_id, bonus_points, submitted_at, awarded_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.assignmentKind,
      params.assignmentId,
      params.classroomId,
      params.studentId,
      params.submissionId,
      FIRST_SUBMISSION_BONUS_POINTS,
      params.submittedAtIso,
      nowIso,
    );

  if (Number(insertRes.changes ?? 0) === 0) {
    // Another student already won the first submission bonus for this assignment (or duplicate submit)
    return false;
  }

  // Preserve any existing academic points on the ledger row if already graded
  const existingLedger = db
    .prepare(
      `SELECT academic_points, marks_earned, total_marks
       FROM student_point_ledger
       WHERE student_id = ? AND assignment_kind = ? AND assignment_id = ?`,
    )
    .get(params.studentId, params.assignmentKind, params.assignmentId) as
    | { academic_points: number; marks_earned: number | null; total_marks: number | null }
    | undefined;

  upsertLedgerEntry({
    studentId: params.studentId,
    classroomId: params.classroomId,
    assignmentKind: params.assignmentKind,
    assignmentId: params.assignmentId,
    academicPoints: existingLedger?.academic_points ?? 0,
    bonusPoints: FIRST_SUBMISSION_BONUS_POINTS,
    marksEarned: existingLedger?.marks_earned ?? null,
    totalMarks: existingLedger?.total_marks ?? null,
    submissionTimestamp: params.submittedAtIso,
    eventType: 'bonus_awarded',
  });

  return true;
}

/**
 * Automatically awards or recalculates academic PATH points for a released grade.
 * Preserves the student's valid +10 First Submission Bonus if they earned it.
 */
export function recordAcademicGradePoints(params: {
  classroomId: string;
  assignmentKind: AssignmentKind;
  assignmentId: string;
  studentId: string;
  marksEarned: number | null;
  totalMarks: number | null;
  submissionTimestamp: string | null;
}): number {
  const academicPoints = calculateAcademicPoints(params.marksEarned, params.totalMarks);
  const bonusPoints = getEligibleBonusForStudent(
    params.assignmentKind,
    params.assignmentId,
    params.studentId,
  );

  return upsertLedgerEntry({
    studentId: params.studentId,
    classroomId: params.classroomId,
    assignmentKind: params.assignmentKind,
    assignmentId: params.assignmentId,
    academicPoints,
    bonusPoints,
    marksEarned: params.marksEarned,
    totalMarks: params.totalMarks,
    submissionTimestamp: params.submissionTimestamp,
    eventType: 'grade_awarded',
  });
}

/**
 * Returns the student's combined classroom points total ONLY (no bonus breakdown).
 */
export function getStudentTotalPoints(studentId: string): number {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(total_points), 0) AS total FROM student_point_ledger WHERE student_id = ?',
    )
    .get(studentId) as { total: number } | undefined;
  return roundPoints(Number(row?.total ?? 0));
}

/**
 * Returns combined classroom points (academic + bonus) for a student inside one classroom.
 */
export function getStudentClassroomPoints(classroomId: string, studentId: string): {
  totalPoints: number;
  hasLedgerPoints: boolean;
} {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_points), 0) AS total
       FROM student_point_ledger
       WHERE classroom_id = ? AND student_id = ?`,
    )
    .get(classroomId, studentId) as { cnt: number; total: number } | undefined;
  const cnt = Number(row?.cnt ?? 0);
  return {
    totalPoints: roundPoints(Number(row?.total ?? 0)),
    hasLedgerPoints: cnt > 0,
  };
}
