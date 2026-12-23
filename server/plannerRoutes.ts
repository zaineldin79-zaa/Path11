import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import { parseStoredGoals } from './personalization.ts';
import type { PersonalGoalId } from './personalization.ts';

interface PlannerRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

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

interface PlannerTaskRow {
  id: string;
  user_id: string;
  task_date: string;
  title: string;
  notes: string | null;
  category: PlannerCategory;
  start_time: string | null;
  duration_minutes: number | null;
  is_required: number;
  is_completed: number;
  completed_at: string | null;
  source_type: PlannerSourceType;
  source_id: string | null;
  classroom_id: string | null;
  goal_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface ClassroomSummaryRow {
  id: string;
  name: string;
  subject: string | null;
}

interface HomeworkSyncRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  classroom_subject: string | null;
  title: string;
  instructions: string;
  max_marks: number | null;
  due_at: string | null;
  created_at: string;
  updated_at: string;
  submission_status: 'in_progress' | 'submitted' | 'under_review' | 'marked' | null;
  submitted_at: string | null;
  marks_awarded: number | null;
  feedback: string | null;
}

interface ExamSyncRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  classroom_subject: string | null;
  title: string;
  subject: string | null;
  instructions: string | null;
  total_marks: number;
  starts_at: string | null;
  ends_at: string | null;
  time_limit_minutes: number | null;
  results_released: number;
  created_at: string;
  updated_at: string;
  submission_status: 'submitted' | 'graded' | null;
  total_marks_awarded: number | null;
}

interface AnnouncementSyncRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  classroom_subject: string | null;
  body: string;
  created_at: string;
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

function computeNextLocalMidnightIso(dateKey: string, tzOffsetMinutes: number): string {
  const nextDayKey = addDaysToDateKey(dateKey, 1);
  const [y, m, d] = nextDayKey.split('-').map(Number);
  // getTimezoneOffset() returns UTC - local in minutes (e.g., +480 for UTC-8)
  const utcMs = Date.UTC(y, m - 1, d, 0, 0, 0) + tzOffsetMinutes * 60_000;
  return new Date(utcMs).toISOString();
}

function getActiveFreedomMode(
  userId: string,
  todayKey: string,
  tzOffsetMinutes: number,
): FreedomModeStatus | null {
  const row = db
    .prepare(
      `SELECT reward_date, activated_at, expires_at, required_completed, required_total
       FROM planner_freedom_rewards
       WHERE user_id = ? AND reward_date = ?`,
    )
    .get(userId, todayKey) as
    | {
        reward_date: string;
        activated_at: string;
        expires_at: string;
        required_completed: number;
        required_total: number;
      }
    | undefined;

  if (!row) return null;

  const currentLocalMidnightIso = computeNextLocalMidnightIso(todayKey, tzOffsetMinutes);
  const nowMs = Date.now();
  const storedExpiryMs = Date.parse(row.expires_at);
  const effectiveExpiryMs = Math.min(storedExpiryMs, Date.parse(currentLocalMidnightIso));

  if (Number.isNaN(effectiveExpiryMs) || nowMs >= effectiveExpiryMs) {
    return null;
  }

  return {
    active: true,
    rewardDate: row.reward_date,
    activatedAt: row.activated_at,
    expiresAt: new Date(effectiveExpiryMs).toISOString(),
    requiredCompleted: row.required_completed,
    requiredTotal: row.required_total,
  };
}

function tryActivateFreedomMode(
  userId: string,
  taskDate: string,
  todayKey: string,
  tzOffsetMinutes: number,
  charge: DailyChargeSummary,
): { newlyActivated: boolean; freedomMode: FreedomModeStatus | null } {
  const existing = getActiveFreedomMode(userId, todayKey, tzOffsetMinutes);

  // Only genuine 100% completion of TODAY's required tasks activates Freedom Mode
  if (
    taskDate !== todayKey ||
    charge.requiredTotal <= 0 ||
    charge.requiredCompleted !== charge.requiredTotal ||
    charge.percent !== 100
  ) {
    return { newlyActivated: false, freedomMode: existing };
  }

  // Never trigger repeatedly for the same completed day
  const alreadyRecorded = db
    .prepare(
      'SELECT 1 FROM planner_freedom_rewards WHERE user_id = ? AND reward_date = ?',
    )
    .get(userId, todayKey);
  if (alreadyRecorded) {
    return { newlyActivated: false, freedomMode: existing };
  }

  const nowIso = new Date().toISOString();
  const expiresAt = computeNextLocalMidnightIso(todayKey, tzOffsetMinutes);

  const insertResult = db
    .prepare(
      `INSERT OR IGNORE INTO planner_freedom_rewards (
         user_id, reward_date, activated_at, expires_at,
         tz_offset_minutes, required_completed, required_total
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      todayKey,
      nowIso,
      expiresAt,
      tzOffsetMinutes,
      charge.requiredCompleted,
      charge.requiredTotal,
    );

  const current = getActiveFreedomMode(userId, todayKey, tzOffsetMinutes);
  return {
    newlyActivated: insertResult.changes > 0 && Boolean(current?.active),
    freedomMode: current,
  };
}

const VALID_CATEGORIES = new Set<PlannerCategory>([
  'study',
  'homework',
  'exam',
  'goal',
  'break',
  'personal',
]);

const GOAL_SUGGESTION_META: Record<
  Exclude<PersonalGoalId, 'all'>,
  { title: string; notes: string; duration: number; reason: string }
> = {
  reduce_scrolling: {
    title: 'Phone-free focus block',
    notes: 'Set distractions aside and work in a calm, uninterrupted session.',
    duration: 30,
    reason: 'Aligned with your goal to reduce scrolling.',
  },
  study_teaching_productivity: {
    title: 'Focused study session',
    notes: 'Pick one high-impact topic and complete active practice or notes.',
    duration: 45,
    reason: 'Supports your study productivity goal.',
  },
  focus_concentration: {
    title: 'Deep concentration sprint',
    notes: 'Single-task on your most demanding subject with no tab switching.',
    duration: 40,
    reason: 'Aligned with your goal to strengthen focus.',
  },
  better_habits: {
    title: 'Daily habit check-in',
    notes: 'Review your routine, prepare materials for tomorrow, and wind down cleanly.',
    duration: 20,
    reason: 'Helps reinforce your daily habits goal.',
  },
  time_management: {
    title: 'Plan tomorrow priorities',
    notes: 'List your top 3 priorities and realistic time slots for the next day.',
    duration: 15,
    reason: 'Supports your time management goal.',
  },
};

const ACADEMIC_KEYWORDS = [
  'deadline',
  'due',
  'exam',
  'examination',
  'test',
  'quiz',
  'assessment',
  'midterm',
  'final',
  'mock',
  'presentation',
  'submit',
  'submission',
  'homework',
  'assignment',
  'revision',
];

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isValidTimeKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) {
    return false;
  }
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

function parseTzOffsetMinutes(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-840, Math.min(840, Math.round(num)));
}

function isoToLocalDateKey(iso: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return isoToLocalDateKey(new Date().toISOString(), tzOffsetMinutes);
  // JS getTimezoneOffset() is UTC - local (e.g., +480 for PST UTC-8)
  const localMs = ms - tzOffsetMinutes * 60_000;
  const dt = new Date(localMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoToLocalTimeKey(iso: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '09:00';
  const localMs = ms - tzOffsetMinutes * 60_000;
  const dt = new Date(localMs);
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function addDaysToDateKey(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function diffDays(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split('-').map(Number);
  const [ty, tm, td] = toKey.split('-').map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / 86_400_000);
}

function getMondayOfWeek(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const offset = day === 0 ? -6 : 1 - day;
  return addDaysToDateKey(dateKey, offset);
}

function getDayOfWeek(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function timeToMinutes(timeKey: string): number {
  const [h, m] = timeKey.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(total: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(total)));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function computeCharge(rows: Array<{ is_required: number; is_completed: number }>): DailyChargeSummary {
  let requiredTotal = 0;
  let requiredCompleted = 0;
  let optionalTotal = 0;
  let optionalCompleted = 0;

  for (const row of rows) {
    if (row.is_required === 1) {
      requiredTotal += 1;
      if (row.is_completed === 1) requiredCompleted += 1;
    } else {
      optionalTotal += 1;
      if (row.is_completed === 1) optionalCompleted += 1;
    }
  }

  let percent = 0;
  if (requiredTotal > 0) {
    if (requiredCompleted === requiredTotal) {
      percent = 100;
    } else {
      percent = Math.min(99, Math.round((requiredCompleted / requiredTotal) * 100));
    }
  }

  return {
    requiredTotal,
    requiredCompleted,
    optionalTotal,
    optionalCompleted,
    percent,
  };
}

function persistDailyHistory(userId: string, taskDate: string): DailyChargeSummary {
  const rows = db
    .prepare('SELECT is_required, is_completed FROM planner_tasks WHERE user_id = ? AND task_date = ?')
    .all(userId, taskDate) as Array<{ is_required: number; is_completed: number }>;

  const charge = computeCharge(rows);
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO planner_daily_history (
       user_id, task_date, required_total, required_completed,
       optional_total, optional_completed, charge_percent, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, task_date) DO UPDATE SET
       required_total = excluded.required_total,
       required_completed = excluded.required_completed,
       optional_total = excluded.optional_total,
       optional_completed = excluded.optional_completed,
       charge_percent = excluded.charge_percent,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    taskDate,
    charge.requiredTotal,
    charge.requiredCompleted,
    charge.optionalTotal,
    charge.optionalCompleted,
    charge.percent,
    nowIso,
  );

  return charge;
}

/**
 * Extracts a scheduled date from a teacher announcement only when it clearly
 * mentions both an academic/deadline keyword and a concrete date reference.
 */
function extractAnnouncementDateKey(
  body: string,
  createdAtIso: string,
  tzOffsetMinutes: number,
): string | null {
  const lower = body.toLowerCase();
  const hasKeyword = ACADEMIC_KEYWORDS.some((kw) => lower.includes(kw));
  if (!hasKeyword) return null;

  const baseDateKey = isoToLocalDateKey(createdAtIso, tzOffsetMinutes);
  const [baseYear] = baseDateKey.split('-').map(Number);

  // Explicit ISO date: YYYY-MM-DD
  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(body);
  if (isoMatch && isValidDateKey(isoMatch[1])) {
    return isoMatch[1];
  }

  // Day + Month name: e.g. "20 Dec" or "20th December"
  const dayMonthMatch = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\b/.exec(body);
  if (dayMonthMatch) {
    const day = Number(dayMonthMatch[1]);
    const month = MONTH_MAP[dayMonthMatch[2].toLowerCase()];
    if (month !== undefined && day >= 1 && day <= 31) {
      const candidate = `${baseYear}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (isValidDateKey(candidate)) {
        return diffDays(baseDateKey, candidate) < -30
          ? `${baseYear + 1}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
          : candidate;
      }
    }
  }

  // Month name + Day: e.g. "Dec 20" or "December 20th"
  const monthDayMatch = /\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(body);
  if (monthDayMatch) {
    const month = MONTH_MAP[monthDayMatch[1].toLowerCase()];
    const day = Number(monthDayMatch[2]);
    if (month !== undefined && day >= 1 && day <= 31) {
      const candidate = `${baseYear}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (isValidDateKey(candidate)) {
        return diffDays(baseDateKey, candidate) < -30
          ? `${baseYear + 1}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
          : candidate;
      }
    }
  }

  if (lower.includes('tomorrow')) {
    return addDaysToDateKey(baseDateKey, 1);
  }

  for (const [name, targetDay] of Object.entries(WEEKDAY_MAP)) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(body)) {
      const baseDow = getDayOfWeek(baseDateKey);
      let delta = targetDay - baseDow;
      if (delta <= 0) delta += 7;
      return addDaysToDateKey(baseDateKey, delta);
    }
  }

  return null;
}

function getStudentClassrooms(userId: string): ClassroomSummaryRow[] {
  return db
    .prepare(
      `SELECT c.id, c.name, c.subject
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       WHERE m.user_id = ? AND m.role = 'student'
       ORDER BY c.name ASC`,
    )
    .all(userId) as unknown as ClassroomSummaryRow[];
}

function getClassroomHomeworkForUser(userId: string): HomeworkSyncRow[] {
  return db
    .prepare(
      `SELECT h.id, h.classroom_id, c.name AS classroom_name, c.subject AS classroom_subject,
              h.title, h.instructions, h.max_marks, h.due_at, h.created_at, h.updated_at,
              s.status AS submission_status, s.submitted_at, s.marks_awarded, s.feedback
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN homework_assignments h ON h.classroom_id = c.id
       LEFT JOIN homework_submissions s ON s.assignment_id = h.id AND s.student_id = ?
       WHERE m.user_id = ? AND m.role = 'student'
       ORDER BY COALESCE(h.due_at, h.created_at) ASC`,
    )
    .all(userId, userId) as unknown as HomeworkSyncRow[];
}

function getClassroomExamsForUser(userId: string): ExamSyncRow[] {
  return db
    .prepare(
      `SELECT e.id, e.classroom_id, c.name AS classroom_name, c.subject AS classroom_subject,
              e.title, e.subject, e.instructions, e.total_marks, e.starts_at, e.ends_at,
              e.time_limit_minutes, e.results_released, e.created_at, e.updated_at,
              s.status AS submission_status, s.total_marks_awarded
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN exams e ON e.classroom_id = c.id
       LEFT JOIN exam_submissions s ON s.exam_id = e.id AND s.student_id = ?
       WHERE m.user_id = ? AND m.role = 'student'
       ORDER BY COALESCE(e.starts_at, e.created_at) ASC`,
    )
    .all(userId, userId) as unknown as ExamSyncRow[];
}

function getClassroomAnnouncementsForUser(userId: string): AnnouncementSyncRow[] {
  return db
    .prepare(
      `SELECT msg.id, msg.classroom_id, c.name AS classroom_name, c.subject AS classroom_subject,
              msg.body, msg.created_at
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN classroom_messages msg ON msg.classroom_id = c.id
       WHERE m.user_id = ? AND m.role = 'student' AND msg.is_announcement = 1
       ORDER BY msg.created_at DESC
       LIMIT 80`,
    )
    .all(userId) as unknown as AnnouncementSyncRow[];
}

function syncClassroomItemsForUser(
  userId: string,
  tzOffsetMinutes: number,
): {
  syncedCount: number;
  classrooms: ClassroomSummaryRow[];
  homeworkMap: Map<string, HomeworkSyncRow>;
  examMap: Map<string, ExamSyncRow>;
  announcementMap: Map<string, AnnouncementSyncRow>;
} {
  const classrooms = getStudentClassrooms(userId);
  const homeworkRows = getClassroomHomeworkForUser(userId);
  const examRows = getClassroomExamsForUser(userId);
  const announcementRows = getClassroomAnnouncementsForUser(userId);

  const homeworkMap = new Map<string, HomeworkSyncRow>();
  const examMap = new Map<string, ExamSyncRow>();
  const announcementMap = new Map<string, AnnouncementSyncRow>();

  const touchedDates = new Set<string>();
  const nowIso = new Date().toISOString();
  let syncedCount = 0;

  const findExistingStmt = db.prepare(
    `SELECT id, task_date, title, start_time, is_completed
     FROM planner_tasks
     WHERE user_id = ? AND source_type = ? AND source_id = ?`,
  );

  const insertSyncStmt = db.prepare(
    `INSERT OR IGNORE INTO planner_tasks (
       id, user_id, task_date, title, notes, category, start_time, duration_minutes,
       is_required, is_completed, completed_at, source_type, source_id, classroom_id,
       goal_id, sort_order, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, ?, ?, ?, NULL, 0, ?, ?)`,
  );

  const updateHomeworkStmt = db.prepare(
    `UPDATE planner_tasks
     SET task_date = ?, title = ?, classroom_id = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  );

  const updateExamStmt = db.prepare(
    `UPDATE planner_tasks
     SET task_date = ?, title = ?, start_time = ?, duration_minutes = ?, classroom_id = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Homework assignments
    for (const hw of homeworkRows) {
      homeworkMap.set(hw.id, hw);
      const taskDate = hw.due_at
        ? isoToLocalDateKey(hw.due_at, tzOffsetMinutes)
        : isoToLocalDateKey(hw.created_at, tzOffsetMinutes);

      const existing = findExistingStmt.get(userId, 'classroom_homework', hw.id) as
        | { id: string; task_date: string; title: string; start_time: string | null; is_completed: number }
        | undefined;

      if (!existing) {
        insertSyncStmt.run(
          crypto.randomUUID(),
          userId,
          taskDate,
          hw.title.slice(0, 120),
          null,
          'homework',
          null,
          45,
          'classroom_homework',
          hw.id,
          hw.classroom_id,
          nowIso,
          nowIso,
        );
        touchedDates.add(taskDate);
        syncedCount += 1;
      } else if (existing.task_date !== taskDate || existing.title !== hw.title.slice(0, 120)) {
        touchedDates.add(existing.task_date);
        updateHomeworkStmt.run(
          taskDate,
          hw.title.slice(0, 120),
          hw.classroom_id,
          nowIso,
          existing.id,
          userId,
        );
        touchedDates.add(taskDate);
        syncedCount += 1;
      }

      // If student already submitted/marked in classroom, mark completion in sync if not completed yet
      if (
        existing &&
        existing.is_completed === 0 &&
        (hw.submission_status === 'submitted' ||
          hw.submission_status === 'under_review' ||
          hw.submission_status === 'marked')
      ) {
        db.prepare(
          `UPDATE planner_tasks SET is_completed = 1, completed_at = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        ).run(hw.submitted_at ?? nowIso, nowIso, existing.id, userId);
        touchedDates.add(taskDate);
      }
    }

    // 2. Upcoming examinations & scheduled tests
    for (const exam of examRows) {
      examMap.set(exam.id, exam);
      const taskDate = exam.starts_at
        ? isoToLocalDateKey(exam.starts_at, tzOffsetMinutes)
        : isoToLocalDateKey(exam.created_at, tzOffsetMinutes);
      const startTime = exam.starts_at
        ? isoToLocalTimeKey(exam.starts_at, tzOffsetMinutes)
        : null;
      const duration = exam.time_limit_minutes
        ? Math.max(5, Math.min(720, exam.time_limit_minutes))
        : null;

      const existing = findExistingStmt.get(userId, 'classroom_exam', exam.id) as
        | { id: string; task_date: string; title: string; start_time: string | null; is_completed: number }
        | undefined;

      if (!existing) {
        insertSyncStmt.run(
          crypto.randomUUID(),
          userId,
          taskDate,
          exam.title.slice(0, 120),
          null,
          'exam',
          startTime,
          duration,
          'classroom_exam',
          exam.id,
          exam.classroom_id,
          nowIso,
          nowIso,
        );
        touchedDates.add(taskDate);
        syncedCount += 1;
      } else if (
        existing.task_date !== taskDate ||
        existing.title !== exam.title.slice(0, 120) ||
        existing.start_time !== startTime
      ) {
        touchedDates.add(existing.task_date);
        updateExamStmt.run(
          taskDate,
          exam.title.slice(0, 120),
          startTime,
          duration,
          exam.classroom_id,
          nowIso,
          existing.id,
          userId,
        );
        touchedDates.add(taskDate);
        syncedCount += 1;
      }

      if (
        existing &&
        existing.is_completed === 0 &&
        (exam.submission_status === 'submitted' || exam.submission_status === 'graded')
      ) {
        db.prepare(
          `UPDATE planner_tasks SET is_completed = 1, completed_at = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        ).run(nowIso, nowIso, existing.id, userId);
        touchedDates.add(taskDate);
      }
    }

    // 3. Important teacher announcements containing deadlines or scheduled academic events
    for (const ann of announcementRows) {
      const eventDate = extractAnnouncementDateKey(ann.body, ann.created_at, tzOffsetMinutes);
      if (!eventDate) continue;
      announcementMap.set(ann.id, ann);

      const snippet = ann.body.trim().replace(/\s+/g, ' ').slice(0, 96);
      const existing = findExistingStmt.get(userId, 'classroom_announcement', ann.id) as
        | { id: string; task_date: string; title: string }
        | undefined;

      if (!existing) {
        insertSyncStmt.run(
          crypto.randomUUID(),
          userId,
          eventDate,
          snippet.length < ann.body.trim().length ? `${snippet}…` : snippet,
          null,
          'study',
          null,
          null,
          'classroom_announcement',
          ann.id,
          ann.classroom_id,
          nowIso,
          nowIso,
        );
        touchedDates.add(eventDate);
        syncedCount += 1;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  for (const d of touchedDates) {
    persistDailyHistory(userId, d);
  }

  return { syncedCount, classrooms, homeworkMap, examMap, announcementMap };
}

function isClassroomLockedSource(sourceType: PlannerSourceType): boolean {
  return (
    sourceType === 'classroom_homework' ||
    sourceType === 'classroom_exam' ||
    sourceType === 'classroom_announcement'
  );
}

function formatTaskForResponse(
  row: PlannerTaskRow,
  homeworkMap: Map<string, HomeworkSyncRow>,
  examMap: Map<string, ExamSyncRow>,
  announcementMap: Map<string, AnnouncementSyncRow>,
) {
  let classroomMeta: Record<string, unknown> | null = null;

  if (row.source_type === 'classroom_homework' && row.source_id) {
    const hw = homeworkMap.get(row.source_id);
    if (hw) {
      classroomMeta = {
        kind: 'homework',
        classroomId: hw.classroom_id,
        classroomName: hw.classroom_name,
        classroomSubject: hw.classroom_subject,
        officialTitle: hw.title,
        officialInstructions: hw.instructions,
        officialDueAt: hw.due_at,
        maxMarks: hw.max_marks,
        submissionStatus: hw.submission_status ?? 'not_started',
        marksAwarded: hw.submission_status === 'marked' ? hw.marks_awarded : null,
        feedback: hw.submission_status === 'marked' ? hw.feedback : null,
      };
    }
  } else if (row.source_type === 'classroom_exam' && row.source_id) {
    const exam = examMap.get(row.source_id);
    if (exam) {
      classroomMeta = {
        kind: 'exam',
        classroomId: exam.classroom_id,
        classroomName: exam.classroom_name,
        classroomSubject: exam.subject ?? exam.classroom_subject,
        officialTitle: exam.title,
        officialInstructions: exam.instructions,
        examStartsAt: exam.starts_at,
        examEndsAt: exam.ends_at,
        timeLimitMinutes: exam.time_limit_minutes,
        maxMarks: exam.total_marks,
        submissionStatus: exam.submission_status ?? 'not_started',
        marksAwarded: exam.results_released === 1 ? exam.total_marks_awarded : null,
      };
    }
  } else if (row.source_type === 'classroom_announcement' && row.source_id) {
    const ann = announcementMap.get(row.source_id);
    if (ann) {
      classroomMeta = {
        kind: 'announcement',
        classroomId: ann.classroom_id,
        classroomName: ann.classroom_name,
        classroomSubject: ann.classroom_subject,
        officialTitle: ann.body.slice(0, 120),
        officialInstructions: ann.body,
        announcedAt: ann.created_at,
      };
    }
  }

  return {
    id: row.id,
    taskDate: row.task_date,
    title: row.title,
    notes: row.notes ?? '',
    category: row.category,
    startTime: row.start_time,
    durationMinutes: row.duration_minutes,
    isRequired: row.is_required === 1,
    isCompleted: row.is_completed === 1,
    completedAt: row.completed_at,
    sourceType: row.source_type,
    sourceId: row.source_id,
    classroomId: row.classroom_id,
    goalId: row.goal_id,
    isClassroomLocked: isClassroomLockedSource(row.source_type),
    classroomMeta,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function findNextFreeSlot(
  dayDate: string,
  existingTasks: PlannerTaskRow[],
  durationMinutes: number,
  preferredStartMin?: number,
): string | null {
  const dow = getDayOfWeek(dayDate);
  const isWeekend = dow === 0 || dow === 6;
  const windowStart = preferredStartMin ?? (isWeekend ? 10 * 60 : 16 * 60);
  const windowEnd = isWeekend ? 18 * 60 : 21 * 60;
  const buffer = 15;

  const busy: Array<[number, number]> = existingTasks
    .filter((t) => Boolean(t.start_time))
    .map((t) => {
      const start = timeToMinutes(t.start_time!);
      const dur = t.duration_minutes ?? 45;
      return [start - buffer, start + dur + buffer];
    });

  for (let candidate = windowStart; candidate + durationMinutes <= windowEnd; candidate += 30) {
    const candidateEnd = candidate + durationMinutes;
    const overlaps = busy.some(([bStart, bEnd]) => candidate < bEnd && candidateEnd > bStart);
    if (!overlaps) {
      return minutesToTime(candidate);
    }
  }
  return null;
}

function generateSmartSuggestions(
  user: UserRecord,
  dateKey: string,
  todayKey: string,
  existingDayTasks: PlannerTaskRow[],
  homeworkMap: Map<string, HomeworkSyncRow>,
  examMap: Map<string, ExamSyncRow>,
  tzOffsetMinutes: number,
): SmartSuggestion[] {
  // Never suggest retroactively on past days
  if (diffDays(todayKey, dateKey) < 0) return [];

  const dismissedRows = db
    .prepare('SELECT suggestion_key FROM planner_dismissed_suggestions WHERE user_id = ?')
    .all(user.id) as Array<{ suggestion_key: string }>;
  const dismissedSet = new Set(dismissedRows.map((r) => r.suggestion_key));

  const acceptedRows = db
    .prepare(
      `SELECT source_id FROM planner_tasks
       WHERE user_id = ? AND source_type = 'smart_suggestion' AND source_id IS NOT NULL`,
    )
    .all(user.id) as Array<{ source_id: string }>;
  const acceptedSet = new Set(acceptedRows.map((r) => r.source_id));

  const existingScheduledMinutes = existingDayTasks.reduce(
    (sum, t) => sum + (t.is_completed === 1 ? 0 : (t.duration_minutes ?? 30)),
    0,
  );

  // Respect overload protection: if the student already has >= 5 hours planned, only suggest a short break
  if (existingScheduledMinutes >= 300) {
    const breakKey = `break:${dateKey}`;
    if (!dismissedSet.has(breakKey) && !acceptedSet.has(breakKey)) {
      const slot = findNextFreeSlot(dateKey, existingDayTasks, 20, 17 * 60) ?? '17:30';
      return [
        {
          suggestionKey: breakKey,
          title: 'Take a restorative break',
          notes: 'You already have a full schedule today. A short screen-free reset helps retention.',
          category: 'break',
          taskDate: dateKey,
          suggestedStartTime: slot,
          suggestedDurationMinutes: 20,
          reason: 'Your schedule already has 5+ hours planned today.',
          sourceType: 'break',
          sourceTitle: null,
          classroomId: null,
          classroomName: null,
          goalId: null,
          isRequired: false,
        },
      ];
    }
    return [];
  }

  const MAX_SUGGESTIONS = 3;
  const suggestions: SmartSuggestion[] = [];
  const tempSchedule: PlannerTaskRow[] = [...existingDayTasks];

  const tryPush = (item: Omit<SmartSuggestion, 'suggestedStartTime'> & { preferredStartMin?: number }) => {
    if (suggestions.length >= MAX_SUGGESTIONS) return;
    if (dismissedSet.has(item.suggestionKey) || acceptedSet.has(item.suggestionKey)) return;
    const slot = findNextFreeSlot(
      dateKey,
      tempSchedule,
      item.suggestedDurationMinutes,
      item.preferredStartMin,
    );
    if (!slot) return;

    suggestions.push({
      suggestionKey: item.suggestionKey,
      title: item.title,
      notes: item.notes,
      category: item.category,
      taskDate: item.taskDate,
      suggestedStartTime: slot,
      suggestedDurationMinutes: item.suggestedDurationMinutes,
      reason: item.reason,
      sourceType: item.sourceType,
      sourceTitle: item.sourceTitle,
      classroomId: item.classroomId,
      classroomName: item.classroomName,
      goalId: item.goalId,
      isRequired: item.isRequired,
    });

    // Reserve this slot locally so consecutive suggestions never overlap each other
    tempSchedule.push({
      id: item.suggestionKey,
      user_id: user.id,
      task_date: dateKey,
      title: item.title,
      notes: null,
      category: item.category,
      start_time: slot,
      duration_minutes: item.suggestedDurationMinutes,
      is_required: 0,
      is_completed: 0,
      completed_at: null,
      source_type: 'smart_suggestion',
      source_id: item.suggestionKey,
      classroom_id: null,
      goal_id: null,
      sort_order: 0,
      created_at: '',
      updated_at: '',
    });
  };

  // 1. Prioritize upcoming unsubmitted homework due in 0–7 days
  for (const hw of homeworkMap.values()) {
    if (
      hw.submission_status === 'submitted' ||
      hw.submission_status === 'under_review' ||
      hw.submission_status === 'marked'
    ) {
      continue;
    }
    if (!hw.due_at) continue;
    const dueDateKey = isoToLocalDateKey(hw.due_at, tzOffsetMinutes);
    const daysUntilDue = diffDays(dateKey, dueDateKey);
    if (daysUntilDue < 1 || daysUntilDue > 6) continue;

    // Avoid duplicating a session if the student already scheduled a task mentioning this homework
    const alreadyOnDay = existingDayTasks.some(
      (t) => t.source_id === hw.id || t.title.toLowerCase().includes(hw.title.toLowerCase()),
    );
    if (alreadyOnDay) continue;

    const whenLabel = daysUntilDue === 1 ? 'due tomorrow' : `due in ${daysUntilDue} days`;
    tryPush({
      suggestionKey: `hw:${hw.id}:prep:${dateKey}`,
      title: `Work on ${hw.title}`.slice(0, 120),
      notes: `Preparation block for ${hw.classroom_name} homework (${whenLabel}).`,
      category: 'homework',
      taskDate: dateKey,
      suggestedDurationMinutes: 45,
      reason: `Homework in ${hw.classroom_name} is ${whenLabel}.`,
      sourceType: 'homework',
      sourceTitle: hw.title,
      classroomId: hw.classroom_id,
      classroomName: hw.classroom_name,
      goalId: null,
      isRequired: true,
    });
  }

  // 2. Spaced revision for upcoming exams in 1–14 days
  for (const exam of examMap.values()) {
    if (exam.submission_status === 'submitted' || exam.submission_status === 'graded') continue;
    if (!exam.starts_at) continue;
    const examDateKey = isoToLocalDateKey(exam.starts_at, tzOffsetMinutes);
    const daysUntilExam = diffDays(dateKey, examDateKey);
    if (daysUntilExam < 1 || daysUntilExam > 14) continue;

    const whenLabel = daysUntilExam === 1 ? 'tomorrow' : `in ${daysUntilExam} days`;
    const duration = daysUntilExam <= 3 ? 60 : 45;
    tryPush({
      suggestionKey: `exam:${exam.id}:rev:${dateKey}`,
      title: `Revise for ${exam.title}`.slice(0, 120),
      notes: `Focused revision session for your ${exam.classroom_name} exam (${whenLabel}).`,
      category: 'exam',
      taskDate: dateKey,
      suggestedDurationMinutes: duration,
      reason: `${exam.classroom_name} exam is ${whenLabel}.`,
      sourceType: 'exam',
      sourceTitle: exam.title,
      classroomId: exam.classroom_id,
      classroomName: exam.classroom_name,
      goalId: null,
      isRequired: true,
    });
  }

  // 3. Personal goals saved on the student's account
  const storedGoals = parseStoredGoals(user.personal_goals_json).filter(
    (g): g is Exclude<PersonalGoalId, 'all'> => g !== 'all',
  );
  if (storedGoals.length > 0 && suggestions.length < MAX_SUGGESTIONS) {
    // Rotate deterministically by date so each day feels tailored without repeating the same block
    const dayIndex = Math.abs(diffDays('2026-01-01', dateKey)) % storedGoals.length;
    const chosenGoal = storedGoals[dayIndex];
    const meta = GOAL_SUGGESTION_META[chosenGoal];
    if (meta) {
      tryPush({
        suggestionKey: `goal:${chosenGoal}:${dateKey}`,
        title: meta.title,
        notes: meta.notes,
        category: 'goal',
        taskDate: dateKey,
        suggestedDurationMinutes: meta.duration,
        reason: meta.reason,
        sourceType: 'goal',
        sourceTitle: meta.title,
        classroomId: null,
        classroomName: null,
        goalId: chosenGoal,
        isRequired: false,
      });
    }
  }

  return suggestions;
}

function sortTasks(rows: PlannerTaskRow[]): PlannerTaskRow[] {
  return [...rows].sort((a, b) => {
    if (a.start_time && b.start_time) {
      const cmp = a.start_time.localeCompare(b.start_time);
      if (cmp !== 0) return cmp;
    } else if (a.start_time && !b.start_time) {
      return -1;
    } else if (!a.start_time && b.start_time) {
      return 1;
    }
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.created_at.localeCompare(b.created_at);
  });
}

function validateTaskPayload(body: Record<string, unknown> | undefined) {
  const title = sanitizeText(body?.title, 120);
  if (!title) {
    return { ok: false as const, error: 'Please enter a task title.' };
  }

  const notes = sanitizeText(body?.notes, 2000);
  const rawCategory = body?.category;
  const category: PlannerCategory =
    typeof rawCategory === 'string' && VALID_CATEGORIES.has(rawCategory as PlannerCategory)
      ? (rawCategory as PlannerCategory)
      : 'personal';

  const rawStartTime = body?.startTime;
  let startTime: string | null = null;
  if (rawStartTime !== undefined && rawStartTime !== null && rawStartTime !== '') {
    if (!isValidTimeKey(rawStartTime)) {
      return { ok: false as const, error: 'Time must be in HH:MM format.' };
    }
    startTime = rawStartTime;
  }

  const rawDuration = body?.durationMinutes;
  let durationMinutes: number | null = null;
  if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
    const parsed = Number(rawDuration);
    if (!Number.isFinite(parsed) || parsed < 5 || parsed > 720) {
      return { ok: false as const, error: 'Duration must be between 5 and 720 minutes.' };
    }
    durationMinutes = Math.round(parsed);
  }

  const isRequired = typeof body?.isRequired === 'boolean' ? body.isRequired : true;

  return {
    ok: true as const,
    value: { title, notes, category, startTime, durationMinutes, isRequired },
  };
}

export function registerPlannerRoutes(app: Express, deps: PlannerRouteDeps): void {
  const { getAuthenticatedUser } = deps;

  // Weekly overview (Monday through Sunday) with live classroom sync and history
  app.get('/api/planner/week', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your planner.' });
      return;
    }

    const tzOffsetMinutes = parseTzOffsetMinutes(req.query.tzOffset);
    const todayKey = isoToLocalDateKey(new Date().toISOString(), tzOffsetMinutes);
    const rawAnchor = req.query.anchor;
    const anchor = isValidDateKey(rawAnchor) ? rawAnchor : todayKey;
    const prefRow = db
      .prepare('SELECT planner_week_start FROM user_settings WHERE user_id = ?')
      .get(user.id) as { planner_week_start: string } | undefined;
    const weekStartPref = prefRow?.planner_week_start === 'sunday' ? 'sunday' : 'monday';

    const weekStart =
      weekStartPref === 'sunday'
        ? addDaysToDateKey(anchor, -getDayOfWeek(anchor))
        : getMondayOfWeek(anchor);
    const weekEnd = addDaysToDateKey(weekStart, 6);

    syncClassroomItemsForUser(user.id, tzOffsetMinutes);

    const rows = db
      .prepare(
        `SELECT task_date, is_required, is_completed, category, source_type
         FROM planner_tasks
         WHERE user_id = ? AND task_date >= ? AND task_date <= ?`,
      )
      .all(user.id, weekStart, weekEnd) as Array<{
      task_date: string;
      is_required: number;
      is_completed: number;
      category: PlannerCategory;
      source_type: PlannerSourceType;
    }>;

    const byDate = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byDate.get(row.task_date) ?? [];
      list.push(row);
      byDate.set(row.task_date, list);
    }

    const days = Array.from({ length: 7 }, (_, i) => {
      const date = addDaysToDateKey(weekStart, i);
      const dayRows = byDate.get(date) ?? [];
      const charge = computeCharge(dayRows);
      return {
        date,
        isToday: date === todayKey,
        taskCount: dayRows.length,
        hasExam: dayRows.some((r) => r.source_type === 'classroom_exam' || r.category === 'exam'),
        hasHomework: dayRows.some(
          (r) => r.source_type === 'classroom_homework' || r.category === 'homework',
        ),
        charge,
      };
    });

    res.status(200).json({
      weekStart,
      weekEnd,
      weekStartPreference: weekStartPref,
      todayKey,
      days,
    });
  });

  // Detailed single-day planner view with synced classroom records, charge, suggestions & history
  app.get('/api/planner/day', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your planner.' });
      return;
    }

    const tzOffsetMinutes = parseTzOffsetMinutes(req.query.tzOffset);
    const todayKey = isoToLocalDateKey(new Date().toISOString(), tzOffsetMinutes);
    const rawDate = req.query.date;
    const dateKey = isValidDateKey(rawDate) ? rawDate : todayKey;

    const sync = syncClassroomItemsForUser(user.id, tzOffsetMinutes);

    const taskRows = db
      .prepare(
        `SELECT * FROM planner_tasks
         WHERE user_id = ? AND task_date = ?`,
      )
      .all(user.id, dateKey) as unknown as PlannerTaskRow[];

    const sorted = sortTasks(taskRows);
    const charge = persistDailyHistory(user.id, dateKey);

    const suggestions = generateSmartSuggestions(
      user,
      dateKey,
      todayKey,
      sorted,
      sync.homeworkMap,
      sync.examMap,
      tzOffsetMinutes,
    );

    const historyRows = db
      .prepare(
        `SELECT task_date, required_total, required_completed, optional_total,
                optional_completed, charge_percent, updated_at
         FROM planner_daily_history
         WHERE user_id = ? AND required_total > 0 AND task_date < ?
         ORDER BY task_date DESC
         LIMIT 14`,
      )
      .all(user.id, todayKey) as Array<{
      task_date: string;
      required_total: number;
      required_completed: number;
      optional_total: number;
      optional_completed: number;
      charge_percent: number;
      updated_at: string;
    }>;

    // Exclude stale classroom rows if the student is no longer in that classroom
    const activeClassroomIds = new Set(sync.classrooms.map((c) => c.id));
    const visibleTasks = sorted.filter((row) => {
      if (row.source_type === 'classroom_homework' && row.source_id) {
        return sync.homeworkMap.has(row.source_id);
      }
      if (row.source_type === 'classroom_exam' && row.source_id) {
        return sync.examMap.has(row.source_id);
      }
      if (row.source_type === 'classroom_announcement' && row.source_id) {
        return sync.announcementMap.has(row.source_id);
      }
      if (row.classroom_id && !activeClassroomIds.has(row.classroom_id)) {
        return true; // keep accepted personal/suggestion study tasks
      }
      return true;
    });

    const visibleCharge = computeCharge(visibleTasks);
    const freedomMode = getActiveFreedomMode(user.id, todayKey, tzOffsetMinutes);

    res.status(200).json({
      date: dateKey,
      todayKey,
      tasks: visibleTasks.map((t) =>
        formatTaskForResponse(t, sync.homeworkMap, sync.examMap, sync.announcementMap),
      ),
      charge: visibleCharge.requiredTotal !== charge.requiredTotal ? visibleCharge : charge,
      freedomMode,
      suggestions,
      classrooms: sync.classrooms,
      history: historyRows.map((h) => ({
        date: h.task_date,
        requiredTotal: h.required_total,
        requiredCompleted: h.required_completed,
        optionalTotal: h.optional_total,
        optionalCompleted: h.optional_completed,
        percent: h.charge_percent,
        updatedAt: h.updated_at,
      })),
      lastSyncedAt: new Date().toISOString(),
    });
  });

  // Lightweight persisted Freedom Mode reward status endpoint (also used by PATH LOCK)
  app.get('/api/planner/freedom-status', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to check Freedom Mode status.' });
      return;
    }

    const tzOffsetMinutes = parseTzOffsetMinutes(req.query.tzOffset);
    const todayKey = isoToLocalDateKey(new Date().toISOString(), tzOffsetMinutes);
    const freedomMode = getActiveFreedomMode(user.id, todayKey, tzOffsetMinutes);

    res.status(200).json({
      todayKey,
      freedomMode,
    });
  });

  // Explicit classroom re-synchronization
  app.post('/api/planner/sync', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to sync your classrooms.' });
      return;
    }
    const body = req.body as Record<string, unknown> | undefined;
    const tzOffsetMinutes = parseTzOffsetMinutes(body?.tzOffset);
    const sync = syncClassroomItemsForUser(user.id, tzOffsetMinutes);

    res.status(200).json({
      ok: true,
      syncedCount: sync.syncedCount,
      classroomCount: sync.classrooms.length,
      syncedAt: new Date().toISOString(),
    });
  });

  // Create personal task
  app.post('/api/planner/tasks', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to create a task.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const taskDate = body?.taskDate;
    if (!isValidDateKey(taskDate)) {
      res.status(400).json({ error: 'Please provide a valid date.' });
      return;
    }

    const check = validateTaskPayload(body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO planner_tasks (
         id, user_id, task_date, title, notes, category, start_time, duration_minutes,
         is_required, is_completed, completed_at, source_type, source_id, classroom_id,
         goal_id, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'personal', NULL, NULL, NULL, 0, ?, ?)`,
    ).run(
      id,
      user.id,
      taskDate,
      check.value.title,
      check.value.notes || null,
      check.value.category,
      check.value.startTime,
      check.value.durationMinutes,
      check.value.isRequired ? 1 : 0,
      nowIso,
      nowIso,
    );

    const created = db
      .prepare('SELECT * FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(id, user.id) as unknown as PlannerTaskRow;

    const charge = persistDailyHistory(user.id, taskDate);

    res.status(201).json({
      task: formatTaskForResponse(created, new Map(), new Map(), new Map()),
      charge,
    });
  });

  // Update task (personal fields, completion toggle, or allowed fields on classroom-linked items)
  app.patch('/api/planner/tasks/:id', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to update this task.' });
      return;
    }

    const taskId = req.params.id;
    const existing = db
      .prepare('SELECT * FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(taskId, user.id) as unknown as PlannerTaskRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const locked = isClassroomLockedSource(existing.source_type);

    const nextIsCompleted =
      typeof body?.isCompleted === 'boolean'
        ? body.isCompleted
          ? 1
          : 0
        : existing.is_completed;
    const nextCompletedAt =
      nextIsCompleted === 1
        ? existing.is_completed === 1
          ? existing.completed_at
          : new Date().toISOString()
        : null;

    let nextTitle = existing.title;
    let nextDate = existing.task_date;
    let nextCategory = existing.category;
    let nextStartTime = existing.start_time;
    let nextDuration = existing.duration_minutes;
    let nextIsRequired = existing.is_required;
    let nextNotes = existing.notes;

    if (body?.notes !== undefined) {
      nextNotes = sanitizeText(body.notes, 2000) || null;
    }

    if (body?.durationMinutes !== undefined) {
      if (body.durationMinutes === null || body.durationMinutes === '') {
        nextDuration = null;
      } else {
        const parsed = Number(body.durationMinutes);
        if (!Number.isFinite(parsed) || parsed < 5 || parsed > 720) {
          res.status(400).json({ error: 'Duration must be between 5 and 720 minutes.' });
          return;
        }
        nextDuration = Math.round(parsed);
      }
    }

    // For classroom exams, official start time stays locked; homework/announcements allow personal planned time
    if (body?.startTime !== undefined && existing.source_type !== 'classroom_exam') {
      if (body.startTime === null || body.startTime === '') {
        nextStartTime = null;
      } else if (isValidTimeKey(body.startTime)) {
        nextStartTime = body.startTime;
      } else {
        res.status(400).json({ error: 'Time must be in HH:MM format.' });
        return;
      }
    }

    if (!locked) {
      if (body?.title !== undefined) {
        const cleaned = sanitizeText(body.title, 120);
        if (!cleaned) {
          res.status(400).json({ error: 'Please enter a task title.' });
          return;
        }
        nextTitle = cleaned;
      }

      if (body?.taskDate !== undefined) {
        if (!isValidDateKey(body.taskDate)) {
          res.status(400).json({ error: 'Please provide a valid date.' });
          return;
        }
        nextDate = body.taskDate;
      }

      if (body?.category !== undefined) {
        if (typeof body.category === 'string' && VALID_CATEGORIES.has(body.category as PlannerCategory)) {
          nextCategory = body.category as PlannerCategory;
        }
      }

      if (typeof body?.isRequired === 'boolean') {
        nextIsRequired = body.isRequired ? 1 : 0;
      }
    }

    const nowIso = new Date().toISOString();
    const oldDate = existing.task_date;

    db.prepare(
      `UPDATE planner_tasks
       SET task_date = ?, title = ?, notes = ?, category = ?, start_time = ?,
           duration_minutes = ?, is_required = ?, is_completed = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      nextDate,
      nextTitle,
      nextNotes,
      nextCategory,
      nextStartTime,
      nextDuration,
      nextIsRequired,
      nextIsCompleted,
      nextCompletedAt,
      nowIso,
      taskId,
      user.id,
    );

    if (oldDate !== nextDate) {
      persistDailyHistory(user.id, oldDate);
    }
    const charge = persistDailyHistory(user.id, nextDate);

    // Server-verified Freedom Mode activation when genuine 100% of today's required tasks are completed
    const tzOffsetMinutes = parseTzOffsetMinutes(body?.tzOffset);
    const todayKey = isoToLocalDateKey(new Date().toISOString(), tzOffsetMinutes);
    const completingRequiredTask =
      nextIsCompleted === 1 &&
      existing.is_completed === 0 &&
      nextIsRequired === 1;

    const rewardResult = completingRequiredTask
      ? tryActivateFreedomMode(user.id, nextDate, todayKey, tzOffsetMinutes, charge)
      : {
          newlyActivated: false,
          freedomMode: getActiveFreedomMode(user.id, todayKey, tzOffsetMinutes),
        };

    const updated = db
      .prepare('SELECT * FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(taskId, user.id) as unknown as PlannerTaskRow;

    const hwMap = getClassroomHomeworkForUser(user.id).reduce((acc, r) => acc.set(r.id, r), new Map<string, HomeworkSyncRow>());
    const examMap = getClassroomExamsForUser(user.id).reduce((acc, r) => acc.set(r.id, r), new Map<string, ExamSyncRow>());
    const annMap = getClassroomAnnouncementsForUser(user.id).reduce((acc, r) => acc.set(r.id, r), new Map<string, AnnouncementSyncRow>());

    res.status(200).json({
      task: formatTaskForResponse(updated, hwMap, examMap, annMap),
      charge,
      freedomMode: rewardResult.freedomMode,
      freedomNewlyActivated: rewardResult.newlyActivated,
    });
  });

  // Delete personal task or accepted suggestion (blocks deleting official classroom items)
  app.delete('/api/planner/tasks/:id', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to delete this task.' });
      return;
    }

    const taskId = req.params.id;
    const existing = db
      .prepare('SELECT id, task_date, source_type FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(taskId, user.id) as { id: string; task_date: string; source_type: PlannerSourceType } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    if (isClassroomLockedSource(existing.source_type)) {
      res.status(400).json({
        error: 'Official classroom assignments and exams are managed by your teacher and cannot be deleted from your planner.',
      });
      return;
    }

    db.prepare('DELETE FROM planner_tasks WHERE id = ? AND user_id = ?').run(taskId, user.id);
    const charge = persistDailyHistory(user.id, existing.task_date);

    res.status(200).json({ ok: true, charge });
  });

  // Accept (or modify and accept) a Smart Suggestion
  app.post('/api/planner/suggestions/accept', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to accept suggestions.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const suggestionKey = sanitizeText(body?.suggestionKey, 160);
    if (!suggestionKey) {
      res.status(400).json({ error: 'Missing suggestion identifier.' });
      return;
    }

    const taskDate = body?.taskDate;
    if (!isValidDateKey(taskDate)) {
      res.status(400).json({ error: 'Please provide a valid date.' });
      return;
    }

    const check = validateTaskPayload(body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    const classroomId =
      typeof body?.classroomId === 'string' && body.classroomId.trim()
        ? body.classroomId.trim()
        : null;
    const goalId =
      typeof body?.goalId === 'string' && body.goalId.trim()
        ? body.goalId.trim().slice(0, 64)
        : null;

    // Verify classroom ownership if supplied
    let verifiedClassroomId: string | null = null;
    if (classroomId) {
      const mem = db
        .prepare('SELECT 1 FROM classroom_members WHERE classroom_id = ? AND user_id = ?')
        .get(classroomId, user.id);
      if (mem) verifiedClassroomId = classroomId;
    }

    const existing = db
      .prepare(
        `SELECT * FROM planner_tasks
         WHERE user_id = ? AND source_type = 'smart_suggestion' AND source_id = ?`,
      )
      .get(user.id, suggestionKey) as unknown as PlannerTaskRow | undefined;

    if (existing) {
      const charge = persistDailyHistory(user.id, existing.task_date);
      res.status(200).json({
        task: formatTaskForResponse(existing, new Map(), new Map(), new Map()),
        charge,
      });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO planner_tasks (
         id, user_id, task_date, title, notes, category, start_time, duration_minutes,
         is_required, is_completed, completed_at, source_type, source_id, classroom_id,
         goal_id, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'smart_suggestion', ?, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      user.id,
      taskDate,
      check.value.title,
      check.value.notes || null,
      check.value.category,
      check.value.startTime,
      check.value.durationMinutes,
      check.value.isRequired ? 1 : 0,
      suggestionKey,
      verifiedClassroomId,
      goalId,
      nowIso,
      nowIso,
    );

    const created = db
      .prepare('SELECT * FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(id, user.id) as unknown as PlannerTaskRow;

    const charge = persistDailyHistory(user.id, taskDate);

    res.status(201).json({
      task: formatTaskForResponse(created, new Map(), new Map(), new Map()),
      charge,
    });
  });

  // Ignore / dismiss a Smart Suggestion
  app.post('/api/planner/suggestions/dismiss', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to update suggestions.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const suggestionKey = sanitizeText(body?.suggestionKey, 160);
    if (!suggestionKey) {
      res.status(400).json({ error: 'Missing suggestion identifier.' });
      return;
    }

    db.prepare(
      `INSERT OR IGNORE INTO planner_dismissed_suggestions (user_id, suggestion_key, dismissed_at)
       VALUES (?, ?, ?)`,
    ).run(user.id, suggestionKey, new Date().toISOString());

    res.status(200).json({ ok: true });
  });
}
