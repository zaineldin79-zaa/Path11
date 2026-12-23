import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';

interface StudyPlanRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_STUDY_SUBJECTS = [
  'Mathematics',
  'Physics',
  'Chemistry',
  'Biology',
  'English Language',
  'English Literature',
  'History',
  'Geography',
  'Computer Science',
  'Economics',
  'Business Studies',
  'Arabic',
  'French',
  'Spanish',
  'Psychology',
  'Art & Design',
];

export function isValidDateKey(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !DATE_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTimeHHMM(raw: unknown): raw is string {
  return typeof raw === 'string' && TIME_RE.test(raw);
}

export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function diffDays(startKey: string, endKey: string): number {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const start = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  return Math.round((end - start) / 86_400_000);
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 50, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getTodayKey(tzOffsetMinutes = 0): string {
  const localMs = Date.now() - tzOffsetMinutes * 60_000;
  const d = new Date(localMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function isoToLocalDateKey(iso: string, tzOffsetMinutes = 0): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return getTodayKey(tzOffsetMinutes);
  const d = new Date(ms - tzOffsetMinutes * 60_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function requireStudent(
  deps: StudyPlanRouteDeps,
  req: Request,
  res: Response,
): UserRecord | null {
  const user = deps.getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return null;
  }
  if (user.user_type !== 'student') {
    res.status(403).json({ error: 'Smart Study Planning and Focus Timer are available for Student accounts only.' });
    return null;
  }
  return user;
}

function recalcDailyHistory(userId: string, taskDate: string): {
  requiredTotal: number;
  requiredCompleted: number;
  optionalTotal: number;
  optionalCompleted: number;
  percent: number;
} {
  const rows = db
    .prepare('SELECT is_required, is_completed FROM planner_tasks WHERE user_id = ? AND task_date = ?')
    .all(userId, taskDate) as unknown as Array<{ is_required: number; is_completed: number }>;

  let requiredTotal = 0;
  let requiredCompleted = 0;
  let optionalTotal = 0;
  let optionalCompleted = 0;

  for (const r of rows) {
    if (r.is_required) {
      requiredTotal += 1;
      if (r.is_completed) requiredCompleted += 1;
    } else {
      optionalTotal += 1;
      if (r.is_completed) optionalCompleted += 1;
    }
  }

  let percent = 0;
  if (requiredTotal > 0) {
    percent = requiredCompleted === requiredTotal
      ? 100
      : Math.min(99, Math.round((requiredCompleted / requiredTotal) * 100));
  }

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
  ).run(userId, taskDate, requiredTotal, requiredCompleted, optionalTotal, optionalCompleted, percent, nowIso);

  return { requiredTotal, requiredCompleted, optionalTotal, optionalCompleted, percent };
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

export function getStudentClassroomDeadlines(userId: string, tzOffsetMinutes = 0): ClassroomDeadlineDTO[] {
  const results: ClassroomDeadlineDTO[] = [];

  const homeworks = db
    .prepare(
      `SELECT h.id, h.classroom_id, c.name AS classroom_name, c.subject, h.title, h.due_at,
              s.status AS submission_status
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN homework_assignments h ON h.classroom_id = c.id
       LEFT JOIN homework_submissions s ON s.assignment_id = h.id AND s.student_id = ?
       WHERE m.user_id = ? AND m.role = 'student'
         AND (s.status IS NULL OR s.status NOT IN ('submitted', 'marked'))
       ORDER BY COALESCE(h.due_at, h.created_at) ASC
       LIMIT 40`,
    )
    .all(userId, userId) as unknown as Array<{
    id: string;
    classroom_id: string;
    classroom_name: string;
    subject: string | null;
    title: string;
    due_at: string | null;
    submission_status: string | null;
  }>;

  for (const h of homeworks) {
    results.push({
      refId: h.id,
      sourceKind: 'classroom_homework',
      classroomId: h.classroom_id,
      classroomName: h.classroom_name,
      subject: h.subject,
      title: h.title,
      dueDate: h.due_at ? isoToLocalDateKey(h.due_at, tzOffsetMinutes) : null,
      dueAt: h.due_at,
      status: h.submission_status,
    });
  }

  const exams = db
    .prepare(
      `SELECT e.id, e.classroom_id, c.name AS classroom_name, COALESCE(e.subject, c.subject) AS subject,
              e.title, COALESCE(e.starts_at, e.ends_at) AS due_at, s.status AS submission_status
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN exams e ON e.classroom_id = c.id
       LEFT JOIN exam_submissions s ON s.exam_id = e.id AND s.student_id = ?
       WHERE m.user_id = ? AND m.role = 'student'
         AND s.status IS NULL
       ORDER BY COALESCE(e.starts_at, e.created_at) ASC
       LIMIT 40`,
    )
    .all(userId, userId) as unknown as Array<{
    id: string;
    classroom_id: string;
    classroom_name: string;
    subject: string | null;
    title: string;
    due_at: string | null;
    submission_status: string | null;
  }>;

  for (const e of exams) {
    results.push({
      refId: e.id,
      sourceKind: 'classroom_exam',
      classroomId: e.classroom_id,
      classroomName: e.classroom_name,
      subject: e.subject,
      title: e.title,
      dueDate: e.due_at ? isoToLocalDateKey(e.due_at, tzOffsetMinutes) : null,
      dueAt: e.due_at,
      status: e.submission_status,
    });
  }

  const smartmark = db
    .prepare(
      `SELECT a.id, a.classroom_id, c.name AS classroom_name, c.subject, a.title,
              COALESCE(a.due_at, a.starts_at) AS due_at, a.assignment_type,
              s.status AS submission_status
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       INNER JOIN smartmark_assignments a ON a.classroom_id = c.id
       LEFT JOIN smartmark_submissions s ON s.assignment_id = a.id AND s.student_id = ?
       WHERE m.user_id = ? AND m.role = 'student'
         AND s.id IS NULL
       ORDER BY COALESCE(a.due_at, a.created_at) ASC
       LIMIT 40`,
    )
    .all(userId, userId) as unknown as Array<{
    id: string;
    classroom_id: string;
    classroom_name: string;
    subject: string | null;
    title: string;
    due_at: string | null;
    assignment_type: string;
    submission_status: string | null;
  }>;

  for (const a of smartmark) {
    results.push({
      refId: a.id,
      sourceKind: 'classroom_smartmark',
      classroomId: a.classroom_id,
      classroomName: a.classroom_name,
      subject: a.subject,
      title: a.title,
      dueDate: a.due_at ? isoToLocalDateKey(a.due_at, tzOffsetMinutes) : null,
      dueAt: a.due_at,
      status: a.submission_status,
    });
  }

  results.sort((a, b) => {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    if (a.dueDate) return -1;
    if (b.dueDate) return 1;
    return a.title.localeCompare(b.title);
  });

  return results;
}

interface StudyPlanRow {
  id: string;
  user_id: string;
  title: string;
  include_personal_tasks: number;
  include_classroom_tasks: number;
  daily_study_minutes: number;
  preferred_start_time: string;
  commitments_text: string | null;
  start_date: string;
  end_date: string;
  personal_tasks_json: string;
  status: 'draft' | 'approved' | 'archived';
  timetable_source: 'ai' | 'rule_based' | null;
  timetable_notice: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

interface StudyPlanSubjectRow {
  id: string;
  plan_id: string;
  user_id: string;
  subject_name: string;
  is_custom: number;
  sort_order: number;
}

interface StudyPlanTopicRow {
  id: string;
  plan_id: string;
  subject_id: string;
  user_id: string;
  topic_name: string;
  is_completed: number;
  completed_at: string | null;
  sort_order: number;
}

interface StudyPlanItemRow {
  id: string;
  plan_id: string;
  user_id: string;
  subject_id: string | null;
  topic_id: string | null;
  subject_name: string | null;
  topic_name: string | null;
  title: string;
  notes: string | null;
  task_date: string;
  start_time: string;
  duration_minutes: number;
  break_minutes: number;
  source_kind: 'topic' | 'personal' | 'classroom_homework' | 'classroom_exam' | 'classroom_smartmark';
  classroom_ref_id: string | null;
  classroom_id: string | null;
  is_required: number;
  status: 'suggested' | 'approved' | 'rejected';
  planner_task_id: string | null;
  sort_order: number;
}

interface FocusSessionRow {
  id: string;
  user_id: string;
  plan_id: string | null;
  plan_item_id: string | null;
  planner_task_id: string | null;
  subject_name: string;
  topic_name: string | null;
  session_date: string;
  phase: 'focus' | 'break';
  break_kind?: 'standard' | 'extended' | null;
  target_focus_minutes: number;
  target_break_minutes: number;
  planned_goal_minutes?: number | null;
  phase_elapsed_seconds?: number | null;
  extended_breaks_completed?: number | null;
  extended_break_ready?: number | null;
  cycle_number: number;
  actual_focus_seconds: number;
  actual_break_seconds: number;
  status: 'in_progress' | 'paused' | 'completed' | 'interrupted';
  activity_confirmed: number;
  activity_confirmed_at: string | null;
  started_at: string;
  ended_at: string | null;
  interrupted_reason: string | null;
  updated_at: string;
}

function parsePersonalTasksList(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0 && item.length <= 140)
      .slice(0, 30);
  } catch {
    return [];
  }
}

function serializePlan(plan: StudyPlanRow) {
  const subjects = db
    .prepare(
      'SELECT * FROM study_plan_subjects WHERE plan_id = ? AND user_id = ? ORDER BY sort_order ASC, created_at ASC',
    )
    .all(plan.id, plan.user_id) as unknown as StudyPlanSubjectRow[];

  const topics = db
    .prepare(
      'SELECT * FROM study_plan_topics WHERE plan_id = ? AND user_id = ? ORDER BY sort_order ASC, created_at ASC',
    )
    .all(plan.id, plan.user_id) as unknown as StudyPlanTopicRow[];

  const items = db
    .prepare(
      'SELECT * FROM study_plan_items WHERE plan_id = ? AND user_id = ? ORDER BY task_date ASC, start_time ASC, sort_order ASC',
    )
    .all(plan.id, plan.user_id) as unknown as StudyPlanItemRow[];

  const topicsBySubject = new Map<string, typeof topics>();
  for (const t of topics) {
    const list = topicsBySubject.get(t.subject_id) ?? [];
    list.push(t);
    topicsBySubject.set(t.subject_id, list);
  }

  return {
    id: plan.id,
    title: plan.title,
    includePersonalTasks: Boolean(plan.include_personal_tasks),
    includeClassroomTasks: Boolean(plan.include_classroom_tasks),
    dailyStudyMinutes: plan.daily_study_minutes,
    preferredStartTime: plan.preferred_start_time,
    commitmentsText: plan.commitments_text ?? '',
    startDate: plan.start_date,
    endDate: plan.end_date,
    personalTasks: parsePersonalTasksList(plan.personal_tasks_json),
    status: plan.status,
    timetableSource: plan.timetable_source,
    timetableNotice: plan.timetable_notice,
    approvedAt: plan.approved_at,
    createdAt: plan.created_at,
    updatedAt: plan.updated_at,
    subjects: subjects.map((s) => ({
      id: s.id,
      subjectName: s.subject_name,
      isCustom: Boolean(s.is_custom),
      sortOrder: s.sort_order,
      topics: (topicsBySubject.get(s.id) ?? []).map((t) => ({
        id: t.id,
        subjectId: t.subject_id,
        topicName: t.topic_name,
        isCompleted: Boolean(t.is_completed),
        completedAt: t.completed_at,
        sortOrder: t.sort_order,
      })),
    })),
    items: items.map((item) => ({
      id: item.id,
      subjectId: item.subject_id,
      topicId: item.topic_id,
      subjectName: item.subject_name,
      topicName: item.topic_name,
      title: item.title,
      notes: item.notes ?? '',
      taskDate: item.task_date,
      startTime: item.start_time,
      durationMinutes: item.duration_minutes,
      breakMinutes: item.break_minutes,
      sourceKind: item.source_kind,
      classroomRefId: item.classroom_ref_id,
      classroomId: item.classroom_id,
      isRequired: Boolean(item.is_required),
      status: item.status,
      plannerTaskId: item.planner_task_id,
      sortOrder: item.sort_order,
    })),
  };
}

function serializeFocusSession(row: FocusSessionRow) {
  return {
    id: row.id,
    planId: row.plan_id,
    planItemId: row.plan_item_id,
    plannerTaskId: row.planner_task_id,
    subjectName: row.subject_name,
    topicName: row.topic_name,
    sessionDate: row.session_date,
    phase: row.phase,
    breakKind: row.break_kind === 'extended' ? ('extended' as const) : ('standard' as const),
    targetFocusMinutes: row.target_focus_minutes,
    targetBreakMinutes: row.target_break_minutes,
    plannedGoalMinutes:
      typeof row.planned_goal_minutes === 'number' && row.planned_goal_minutes > 0
        ? row.planned_goal_minutes
        : row.target_focus_minutes,
    phaseElapsedSeconds:
      typeof row.phase_elapsed_seconds === 'number' && row.phase_elapsed_seconds >= 0
        ? row.phase_elapsed_seconds
        : 0,
    extendedBreaksCompleted:
      typeof row.extended_breaks_completed === 'number' && row.extended_breaks_completed >= 0
        ? row.extended_breaks_completed
        : 0,
    extendedBreakReady: Boolean(row.extended_break_ready),
    cycleNumber: row.cycle_number,
    actualFocusSeconds: row.actual_focus_seconds,
    actualBreakSeconds: row.actual_break_seconds,
    status: row.status,
    activityConfirmed: Boolean(row.activity_confirmed),
    activityConfirmedAt: row.activity_confirmed_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    interruptedReason: row.interrupted_reason,
    updatedAt: row.updated_at,
  };
}

export type WeekdayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

const WEEKDAY_KEYS: WeekdayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const WEEKDAY_ALIASES = new Map<string, WeekdayKey>([
  ['0', 'sun'], ['sun', 'sun'], ['sunday', 'sun'], ['dim', 'sun'], ['dimanche', 'sun'], ['الأحد', 'sun'], ['الاحد', 'sun'],
  ['1', 'mon'], ['mon', 'mon'], ['monday', 'mon'], ['lun', 'mon'], ['lundi', 'mon'], ['الإثنين', 'mon'], ['الاثنين', 'mon'],
  ['2', 'tue'], ['tue', 'tue'], ['tues', 'tue'], ['tuesday', 'tue'], ['mar', 'tue'], ['mardi', 'tue'], ['الثلاثاء', 'tue'],
  ['3', 'wed'], ['wed', 'wed'], ['wednesday', 'wed'], ['mer', 'wed'], ['mercredi', 'wed'], ['الأربعاء', 'wed'], ['الاربعاء', 'wed'],
  ['4', 'thu'], ['thu', 'thu'], ['thur', 'thu'], ['thurs', 'thu'], ['thursday', 'thu'], ['jeu', 'thu'], ['jeudi', 'thu'], ['الخميس', 'thu'],
  ['5', 'fri'], ['fri', 'fri'], ['friday', 'fri'], ['ven', 'fri'], ['vendredi', 'fri'], ['الجمعة', 'fri'],
  ['6', 'sat'], ['sat', 'sat'], ['saturday', 'sat'], ['sam', 'sat'], ['samedi', 'sat'], ['السبت', 'sat'],
]);

export function normalizeWeekdayKey(raw: unknown): WeekdayKey | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 6) {
    return WEEKDAY_KEYS[raw];
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  return WEEKDAY_ALIASES.get(cleaned) ?? null;
}

export function getWeekdayKey(dateKey: string): WeekdayKey {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAY_KEYS[dow] ?? 'mon';
}

export function getAvailableDatesInRange(
  startDate: string,
  endDate: string,
  allowedDays?: readonly WeekdayKey[] | null,
): string[] {
  const span = Math.max(1, Math.min(14, diffDays(startDate, endDate) + 1));
  const filter = allowedDays && allowedDays.length > 0 ? new Set<WeekdayKey>(allowedDays) : null;
  const dates: string[] = [];
  for (let i = 0; i < span; i++) {
    const dk = addDays(startDate, i);
    if (!filter || filter.has(getWeekdayKey(dk))) {
      dates.push(dk);
    }
  }
  return dates;
}

export interface TimeRange {
  start: number;
  end: number;
}

export interface BlockedTimeSpec {
  date?: string;
  dayOfWeek?: WeekdayKey;
  startTime: string;
  endTime: string;
}

function parseClockToken(rawHours: string, rawMinutes: string | undefined, meridiem?: string): number | null {
  let h = Number(rawHours);
  const m = rawMinutes ? Number(rawMinutes) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m > 59) return null;
  if (meridiem) {
    const mer = meridiem.toLowerCase();
    if (h < 1 || h > 12) return null;
    if (mer === 'pm' && h !== 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return null;
  }
  return h * 60 + m;
}

export function parseBlockedTimesFromCommitments(text: string): BlockedTimeSpec[] {
  if (!text || !text.trim()) return [];
  const results: BlockedTimeSpec[] = [];
  const clauses = text.split(/[;,.\n]+/);
  const dayRe = /\b(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)\b/gi;
  const rangeRe = /(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\s*(?:-|–|—|to)\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?/gi;

  for (const clause of clauses) {
    const matchedDays: WeekdayKey[] = [];
    for (const dm of clause.matchAll(dayRe)) {
      const key = normalizeWeekdayKey(dm[1]);
      if (key && !matchedDays.includes(key)) matchedDays.push(key);
    }

    for (const rm of clause.matchAll(rangeRe)) {
      const startMer = rm[3] || rm[6];
      const endMer = rm[6] || rm[3];
      const startMin = parseClockToken(rm[1], rm[2], startMer);
      const endMin = parseClockToken(rm[4], rm[5], endMer);
      if (startMin === null || endMin === null || endMin <= startMin) continue;
      if (matchedDays.length > 0) {
        for (const dayOfWeek of matchedDays) {
          results.push({
            dayOfWeek,
            startTime: minutesToTime(startMin),
            endTime: minutesToTime(endMin),
          });
        }
      } else {
        results.push({
          startTime: minutesToTime(startMin),
          endTime: minutesToTime(endMin),
        });
      }
    }
  }
  return results.slice(0, 24);
}

export function loadExistingBusyByDate(
  userId: string,
  startDate: string,
  endDate: string,
  options?: {
    blockedTimes?: readonly BlockedTimeSpec[];
    includeUnlinkedApprovedPlanItems?: boolean;
  },
): {
  busyByDate: Map<string, TimeRange[]>;
  busyList: Array<{ date: string; startTime: string; durationMinutes: number; title: string }>;
} {
  const existingTasks = db
    .prepare(
      `SELECT task_date, start_time, duration_minutes, title
       FROM planner_tasks
       WHERE user_id = ? AND task_date >= ? AND task_date <= ? AND start_time IS NOT NULL`,
    )
    .all(userId, startDate, endDate) as unknown as Array<{
    task_date: string;
    start_time: string;
    duration_minutes: number | null;
    title: string;
  }>;

  const busyByDate = new Map<string, TimeRange[]>();
  const busyList: Array<{ date: string; startTime: string; durationMinutes: number; title: string }> = [];

  const pushBusy = (dateKey: string, startMin: number, endMin: number, title: string, recordInList: boolean) => {
    if (endMin <= startMin) return;
    const list = busyByDate.get(dateKey) ?? [];
    list.push({ start: startMin, end: endMin });
    busyByDate.set(dateKey, list);
    if (recordInList) {
      busyList.push({
        date: dateKey,
        startTime: minutesToTime(startMin),
        durationMinutes: Math.max(1, endMin - startMin),
        title,
      });
    }
  };

  for (const row of existingTasks) {
    if (!isValidTimeHHMM(row.start_time)) continue;
    const dur = Math.max(1, Number(row.duration_minutes) || 50);
    const start = timeToMinutes(row.start_time);
    pushBusy(row.task_date, start, start + dur, row.title, true);
  }

  if (options?.includeUnlinkedApprovedPlanItems) {
    const planItems = db
      .prepare(
        `SELECT i.task_date, i.start_time, i.duration_minutes, i.title
         FROM study_plan_items i
         INNER JOIN study_plans p ON p.id = i.plan_id
         WHERE i.user_id = ?
           AND p.status = 'approved'
           AND i.status = 'approved'
           AND i.planner_task_id IS NULL
           AND i.task_date >= ? AND i.task_date <= ?`,
      )
      .all(userId, startDate, endDate) as unknown as Array<{
      task_date: string;
      start_time: string;
      duration_minutes: number;
      title: string;
    }>;
    for (const row of planItems) {
      if (!isValidTimeHHMM(row.start_time)) continue;
      const dur = Math.max(1, Number(row.duration_minutes) || 50);
      const start = timeToMinutes(row.start_time);
      pushBusy(row.task_date, start, start + dur, row.title, true);
    }
  }

  if (options?.blockedTimes && options.blockedTimes.length > 0) {
    const dates = getAvailableDatesInRange(startDate, endDate);
    for (const block of options.blockedTimes) {
      if (!isValidTimeHHMM(block.startTime) || !isValidTimeHHMM(block.endTime)) continue;
      const start = timeToMinutes(block.startTime);
      const end = timeToMinutes(block.endTime);
      if (end <= start) continue;
      for (const dk of dates) {
        if (block.date && block.date !== dk) continue;
        if (block.dayOfWeek && getWeekdayKey(dk) !== block.dayOfWeek) continue;
        pushBusy(dk, start, end, 'Commitment', false);
      }
    }
  }

  return { busyByDate, busyList };
}

export interface DraftScheduleItem {
  subjectId: string | null;
  topicId: string | null;
  subjectName: string;
  topicName: string | null;
  title: string;
  notes: string;
  taskDate: string;
  startTime: string;
  durationMinutes: number;
  breakMinutes: number;
  sourceKind: 'topic' | 'personal' | 'classroom_homework' | 'classroom_exam' | 'classroom_smartmark';
  classroomRefId: string | null;
  classroomId: string | null;
  isRequired: boolean;
}

export interface ScheduleQueueItem {
  key: string;
  subjectId: string | null;
  topicId: string | null;
  subjectName: string;
  topicName: string | null;
  title: string;
  notes: string;
  sourceKind: DraftScheduleItem['sourceKind'];
  classroomRefId: string | null;
  classroomId: string | null;
  dueDate: string | null;
  isRequired: boolean;
}

export function buildStudyPlanQueue(params: {
  userId: string;
  tzOffset: number;
  subjects: Array<{ id: string; subjectName: string; topics: Array<{ id: string; topicName: string }> }>;
  includePersonal: boolean;
  personalTasks: string[];
  includeClassroom: boolean;
  selectedClassroomRefs?: readonly string[] | null;
  maxItems?: number;
}): ScheduleQueueItem[] {
  const maxItems = Math.max(1, Math.min(36, params.maxItems ?? 36));
  const queue: ScheduleQueueItem[] = [];
  const seenTitles = new Set<string>();
  const seenClassroomKeys = new Set<string>();

  const pushUnique = (item: ScheduleQueueItem) => {
    if (queue.length >= maxItems) return;
    if (item.sourceKind.startsWith('classroom_') && item.classroomRefId) {
      const ck = `${item.sourceKind}:${item.classroomRefId}`;
      if (seenClassroomKeys.has(ck)) return;
      seenClassroomKeys.add(ck);
    } else {
      const normKey = `${item.sourceKind}:${item.subjectName.toLowerCase()}:${item.title.toLowerCase()}`;
      if (seenTitles.has(normKey)) return;
      seenTitles.add(normKey);
    }
    queue.push(item);
  };

  let round = 0;
  let addedInRound = true;
  while (addedInRound && queue.length < maxItems) {
    addedInRound = false;
    for (const s of params.subjects) {
      const topic = s.topics[round];
      if (topic) {
        pushUnique({
          key: `topic:${topic.id}`,
          subjectId: s.id,
          topicId: topic.id,
          subjectName: s.subjectName,
          topicName: topic.topicName,
          title: `${s.subjectName}: ${topic.topicName}`.slice(0, 140),
          notes: `50 min focused study on ${topic.topicName}, followed by a 10 min break.`,
          sourceKind: 'topic',
          classroomRefId: null,
          classroomId: null,
          dueDate: null,
          isRequired: true,
        });
        addedInRound = true;
      }
    }
    round += 1;
  }

  if (params.includePersonal) {
    const seenPersonal = new Set<string>();
    params.personalTasks.forEach((rawTask, idx) => {
      const taskTitle = rawTask.trim().slice(0, 140);
      if (!taskTitle) return;
      const lower = taskTitle.toLowerCase();
      if (seenPersonal.has(lower)) return;
      seenPersonal.add(lower);
      pushUnique({
        key: `personal:${idx}`,
        subjectId: null,
        topicId: null,
        subjectName: 'Personal Study',
        topicName: taskTitle.slice(0, 100),
        title: taskTitle,
        notes: 'Personal study task scheduled with a 50/10 focus session.',
        sourceKind: 'personal',
        classroomRefId: null,
        classroomId: null,
        dueDate: null,
        isRequired: true,
      });
    });
  }

  if (params.includeClassroom) {
    const selectedRefs =
      params.selectedClassroomRefs && params.selectedClassroomRefs.length > 0
        ? new Set(params.selectedClassroomRefs.map((x) => String(x)))
        : null;
    const deadlines = getStudentClassroomDeadlines(params.userId, params.tzOffset).filter((d) =>
      selectedRefs ? selectedRefs.has(`${d.sourceKind}:${d.refId}`) : true,
    );
    for (const d of deadlines.slice(0, 10)) {
      pushUnique({
        key: `${d.sourceKind}:${d.refId}`,
        subjectId: null,
        topicId: null,
        subjectName: d.subject || d.classroomName,
        topicName: d.title.slice(0, 100),
        title: `${d.sourceKind === 'classroom_exam' ? 'Prep for Exam' : 'Complete'}: ${d.title}`.slice(0, 140),
        notes: d.dueDate
          ? `From ${d.classroomName} · Due ${d.dueDate}.`
          : `From ${d.classroomName}.`,
        sourceKind: d.sourceKind,
        classroomRefId: d.refId,
        classroomId: d.classroomId,
        dueDate: d.dueDate,
        isRequired: true,
      });
    }
  }

  return queue;
}

export function findScheduleConflicts(
  items: readonly DraftScheduleItem[],
  existingBusyByDate: Map<string, TimeRange[]>,
): string[] {
  const conflicts: string[] = [];
  const placedByDate = new Map<string, Array<{ start: number; end: number; title: string }>>();
  const seenExact = new Set<string>();

  for (const item of items) {
    if (!isValidDateKey(item.taskDate)) {
      conflicts.push(`Invalid date for "${item.title}"`);
      continue;
    }
    if (!isValidTimeHHMM(item.startTime)) {
      conflicts.push(`Invalid start time for "${item.title}"`);
      continue;
    }
    const dur = Math.round(item.durationMinutes);
    if (!Number.isFinite(dur) || dur < 10 || dur > 240) {
      conflicts.push(`Invalid duration for "${item.title}"`);
      continue;
    }
    const start = timeToMinutes(item.startTime);
    const end = start + dur;
    if (end > 24 * 60) {
      conflicts.push(`"${item.title}" ends past midnight`);
      continue;
    }

    const exactKey = `${item.taskDate}|${item.startTime}|${item.title.toLowerCase()}`;
    if (seenExact.has(exactKey)) {
      conflicts.push(`Duplicate session "${item.title}" on ${item.taskDate} at ${item.startTime}`);
      continue;
    }
    seenExact.add(exactKey);

    const existing = existingBusyByDate.get(item.taskDate) ?? [];
    if (existing.some((b) => start < b.end && end > b.start)) {
      conflicts.push(`"${item.title}" conflicts with an existing task or commitment on ${item.taskDate} at ${item.startTime}`);
      continue;
    }

    const dayPlaced = placedByDate.get(item.taskDate) ?? [];
    const overlap = dayPlaced.find((p) => start < p.end && end > p.start);
    if (overlap) {
      conflicts.push(`"${item.title}" overlaps "${overlap.title}" on ${item.taskDate} at ${item.startTime}`);
      continue;
    }
    dayPlaced.push({ start, end, title: item.title });
    placedByDate.set(item.taskDate, dayPlaced);
  }

  return conflicts;
}

export function buildRuleBasedSchedule(params: {
  startDate: string;
  endDate: string;
  preferredStartTime: string;
  dailyStudyMinutes: number;
  existingBusyByDate: Map<string, TimeRange[]>;
  availableDays?: readonly WeekdayKey[] | null;
  queue: Array<{
    subjectId: string | null;
    topicId: string | null;
    subjectName: string;
    topicName: string | null;
    title: string;
    notes: string;
    sourceKind: DraftScheduleItem['sourceKind'];
    classroomRefId: string | null;
    classroomId: string | null;
    dueDate: string | null;
    isRequired: boolean;
  }>;
}): DraftScheduleItem[] {
  const availableDates = getAvailableDatesInRange(
    params.startDate,
    params.endDate,
    params.availableDays,
  );
  if (availableDates.length === 0 || params.queue.length === 0) return [];

  const blockDuration = Math.max(25, Math.min(50, Math.round(params.dailyStudyMinutes) || 50));
  // Up to 12 hours (720 min) of daily study time = up to 14 x 50-min focus blocks
  const sessionsPerDay = Math.max(1, Math.min(14, Math.floor(params.dailyStudyMinutes / blockDuration) || 1));
  const baseStartMin = timeToMinutes(params.preferredStartTime);
  const scheduled: DraftScheduleItem[] = [];

  // Working copy of busy intervals so newly placed sessions never overlap each other or existing tasks
  const workingBusyByDate = new Map<string, TimeRange[]>();
  for (const [dk, ranges] of params.existingBusyByDate.entries()) {
    workingBusyByDate.set(dk, ranges.map((r) => ({ start: r.start, end: r.end })));
  }

  // Prioritize items with upcoming due dates first, keeping round-robin balance for topics
  const urgent = params.queue
    .filter((q) => q.dueDate)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const regular = params.queue.filter((q) => !q.dueDate);
  const ordered = [...urgent, ...regular];

  const dayLoad = new Map<string, number>();
  const dayStudyMinutes = new Map<string, number>();
  const daySubjectCount = new Map<string, Map<string, number>>();
  const dayNextStart = new Map<string, number>();

  const findSlotOnDay = (dateKey: string, allowEarlierFallback: boolean): number | null => {
    const busy = workingBusyByDate.get(dateKey) ?? [];
    const maxEnd = 23 * 60 + 50;
    const prevStudy = dayStudyMinutes.get(dateKey) ?? 0;

    const searchRange = (fromMin: number, toMin: number): number | null => {
      let cursor = Math.max(0, fromMin);
      for (let attempt = 0; attempt < 96; attempt++) {
        const end = cursor + blockDuration;
        if (end > toMin) return null;
        const blocking = busy.find((b) => cursor < b.end && end > b.start);
        if (!blocking) return cursor;
        // Jump cleanly past the blocking interval (keep a small 5-minute buffer only if aligned nicely)
        const nextCursor = Math.ceil(blocking.end / 5) * 5;
        cursor = nextCursor > cursor ? nextCursor : cursor + 10;
      }
      return null;
    };

    const preferredCursor = dayNextStart.get(dateKey) ?? baseStartMin;
    let found = searchRange(preferredCursor, maxEnd);
    if (found === null && preferredCursor > baseStartMin) {
      found = searchRange(baseStartMin, maxEnd);
    }
    if (found === null && allowEarlierFallback && baseStartMin > 7 * 60) {
      found = searchRange(7 * 60, maxEnd);
    }

    if (found !== null) {
      const nextStudyMin = prevStudy + blockDuration;
      const prevExtended = Math.floor(prevStudy / 240);
      const nextExtended = Math.floor(nextStudyMin / 240);
      const breakGap = nextExtended > prevExtended ? 60 : 10; // 1-hour extended break every 4 hours
      dayNextStart.set(dateKey, Math.max(dayNextStart.get(dateKey) ?? 0, found + blockDuration + breakGap));
    }
    return found;
  };

  for (const item of ordered) {
    let placedDate: string | null = null;
    let placedStartMin: number | null = null;

    // Prefer days up to dueDate (if any), otherwise all allowed study days in window
    let candidateDates = item.dueDate
      ? availableDates.filter((dk) => dk <= item.dueDate!)
      : [...availableDates];
    if (candidateDates.length === 0) {
      candidateDates = [...availableDates];
    }

    const subKey = item.subjectName.toLowerCase();
    // Sort by: fewest blocks today -> fewest blocks of THIS subject today -> earliest date
    candidateDates.sort((a, b) => {
      const loadDiff = (dayLoad.get(a) ?? 0) - (dayLoad.get(b) ?? 0);
      if (loadDiff !== 0) return loadDiff;
      const subDiff =
        (daySubjectCount.get(a)?.get(subKey) ?? 0) - (daySubjectCount.get(b)?.get(subKey) ?? 0);
      if (subDiff !== 0) return subDiff;
      return a.localeCompare(b);
    });

    // Pass 1: Respect sessionsPerDay & preferred start time
    for (const dk of candidateDates) {
      if ((dayLoad.get(dk) ?? 0) >= sessionsPerDay) continue;
      const slot = findSlotOnDay(dk, false);
      if (slot !== null) {
        placedDate = dk;
        placedStartMin = slot;
        break;
      }
    }

    // Pass 2: Allow exceeding ideal daily target on least-loaded day, strictly after preferredStartTime
    if (placedStartMin === null) {
      for (const dk of candidateDates) {
        const slot = findSlotOnDay(dk, false);
        if (slot !== null) {
          placedDate = dk;
          placedStartMin = slot;
          break;
        }
      }
    }

    // Pass 3: Search earlier non-overlapping slots (07:00+) if evening is completely booked
    if (placedStartMin === null) {
      for (const dk of candidateDates) {
        const slot = findSlotOnDay(dk, true);
        if (slot !== null) {
          placedDate = dk;
          placedStartMin = slot;
          break;
        }
      }
    }

    // Never emit an overlapping or duplicate slot if no conflict-free time exists
    if (placedDate === null || placedStartMin === null) {
      continue;
    }

    const prevStudy = dayStudyMinutes.get(placedDate) ?? 0;
    const nextStudy = prevStudy + blockDuration;
    const crossesExtendedBreak = Math.floor(nextStudy / 240) > Math.floor(prevStudy / 240);

    dayLoad.set(placedDate, (dayLoad.get(placedDate) ?? 0) + 1);
    dayStudyMinutes.set(placedDate, nextStudy);
    const subMap = daySubjectCount.get(placedDate) ?? new Map<string, number>();
    subMap.set(subKey, (subMap.get(subKey) ?? 0) + 1);
    daySubjectCount.set(placedDate, subMap);

    const busy = workingBusyByDate.get(placedDate) ?? [];
    busy.push({ start: placedStartMin, end: placedStartMin + blockDuration });
    workingBusyByDate.set(placedDate, busy);

    scheduled.push({
      subjectId: item.subjectId,
      topicId: item.topicId,
      subjectName: item.subjectName,
      topicName: item.topicName,
      title: item.title,
      notes: item.notes,
      taskDate: placedDate,
      startTime: minutesToTime(placedStartMin),
      durationMinutes: blockDuration,
      breakMinutes: crossesExtendedBreak ? 60 : 10,
      sourceKind: item.sourceKind,
      classroomRefId: item.classroomRefId,
      classroomId: item.classroomId,
      isRequired: item.isRequired,
    });
  }

  scheduled.sort((a, b) => a.taskDate.localeCompare(b.taskDate) || a.startTime.localeCompare(b.startTime));
  return scheduled;
}

async function tryGenerateWithGemini(params: {
  startDate: string;
  endDate: string;
  preferredStartTime: string;
  dailyStudyMinutes: number;
  commitmentsText: string;
  subjectsWithTopics: Array<{ subjectName: string; topics: string[] }>;
  queue: Array<{
    key: string;
    subjectName: string;
    topicName: string | null;
    title: string;
    dueDate: string | null;
    sourceKind: string;
  }>;
  existingBusyList: Array<{ date: string; startTime: string; durationMinutes: number; title: string }>;
}): Promise<Array<{ key: string; taskDate: string; startTime: string; durationMinutes: number; notes: string }> | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const prompt = [
    'You are building a realistic student study timetable using the 50/10 focus technique (50-minute focused study blocks with 10-minute breaks between blocks).',
    `Date range: ${params.startDate} to ${params.endDate}.`,
    `Preferred start time: ${params.preferredStartTime}.`,
    `Daily study budget: ${params.dailyStudyMinutes} minutes.`,
    params.commitmentsText ? `Student commitments to avoid: ${params.commitmentsText}` : 'No extra commitments listed.',
    `Existing scheduled tasks to avoid overlapping: ${JSON.stringify(params.existingBusyList.slice(0, 40))}`,
    `Subjects & topics: ${JSON.stringify(params.subjectsWithTopics)}`,
    `Items to schedule (schedule EVERY key once): ${JSON.stringify(params.queue)}`,
    'Rules:',
    '- Return a JSON object with an "items" array.',
    '- Each item must include: key, taskDate (YYYY-MM-DD within the date range), startTime (HH:MM 24h), durationMinutes (prefer 50), notes (brief practical study focus tip).',
    '- Leave at least 10 minutes break between consecutive blocks on the same day.',
    '- After every 4 hours (240 minutes) of accumulated study time on the same day, leave a 60-minute extended break before continuing.',
    '- Prioritize items with earlier dueDate.',
  ].join('\n');

  const response = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string' },
                taskDate: { type: 'string' },
                startTime: { type: 'string' },
                durationMinutes: { type: 'number' },
                notes: { type: 'string' },
              },
              required: ['key', 'taskDate', 'startTime', 'durationMinutes', 'notes'],
            },
          },
        },
        required: ['items'],
      },
    },
  });

  const textOutput = response.output_text?.trim();
  if (!textOutput) return null;
  const parsed = JSON.parse(textOutput) as { items?: unknown };
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) return null;

  return parsed.items
    .map((entry) => {
      const rec = entry as Record<string, unknown>;
      return {
        key: String(rec.key ?? ''),
        taskDate: isValidDateKey(rec.taskDate) ? rec.taskDate : params.startDate,
        startTime: isValidTimeHHMM(rec.startTime) ? rec.startTime : params.preferredStartTime,
        durationMinutes: clampInt(rec.durationMinutes, 20, 120, 50),
        notes: typeof rec.notes === 'string' ? rec.notes.slice(0, 220) : '',
      };
    })
    .filter((x) => x.key.length > 0);
}

export function registerStudyPlanRoutes(app: Express, deps: StudyPlanRouteDeps): void {
  // Get student's current study plan, classroom deadlines, suggested subjects, and active focus session
  app.get('/api/study-plan/current', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;
    const tzOffset = clampInt(req.query.tzOffset, -840, 840, 0);

    const plan = db
      .prepare(
        `SELECT * FROM study_plans
         WHERE user_id = ? AND status != 'archived'
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(user.id) as unknown as StudyPlanRow | undefined;

    const classroomDeadlines = getStudentClassroomDeadlines(user.id, tzOffset);
    const activeSession = db
      .prepare(
        `SELECT * FROM study_focus_sessions
         WHERE user_id = ? AND status IN ('in_progress', 'paused')
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(user.id) as unknown as FocusSessionRow | undefined;

    res.json({
      plan: plan ? serializePlan(plan) : null,
      classroomDeadlines,
      defaultSubjects: DEFAULT_STUDY_SUBJECTS,
      activeFocusSession: activeSession ? serializeFocusSession(activeSession) : null,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // Create or update a draft study plan container
  app.post('/api/study-plan', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const tzOffset = clampInt(body.tzOffset, -840, 840, 0);
    const today = getTodayKey(tzOffset);
    const startDate = isValidDateKey(body.startDate) ? body.startDate : today;
    const endDateRaw = isValidDateKey(body.endDate) ? body.endDate : addDays(startDate, 6);
    const endDate = endDateRaw < startDate ? addDays(startDate, 6) : endDateRaw;
    const title =
      typeof body.title === 'string' && body.title.trim().length > 0
        ? body.title.trim().slice(0, 80)
        : 'My Study Plan';
    const includePersonal = body.includePersonalTasks !== false ? 1 : 0;
    const includeClassroom = body.includeClassroomTasks !== false ? 1 : 0;
    const dailyStudyMinutes = clampInt(body.dailyStudyMinutes, 30, 720, 180);
    const preferredStartTime = isValidTimeHHMM(body.preferredStartTime)
      ? body.preferredStartTime
      : '16:00';
    const commitmentsText =
      typeof body.commitmentsText === 'string' ? body.commitmentsText.trim().slice(0, 500) : '';
    const personalTasks = Array.isArray(body.personalTasks)
      ? body.personalTasks
          .map((t) => (typeof t === 'string' ? t.trim().slice(0, 140) : ''))
          .filter(Boolean)
          .slice(0, 30)
      : [];

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    db.prepare(
      `INSERT INTO study_plans (
         id, user_id, title, include_personal_tasks, include_classroom_tasks,
         daily_study_minutes, preferred_start_time, commitments_text,
         start_date, end_date, personal_tasks_json, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    ).run(
      id,
      user.id,
      title,
      includePersonal,
      includeClassroom,
      dailyStudyMinutes,
      preferredStartTime,
      commitmentsText,
      startDate,
      endDate,
      JSON.stringify(personalTasks),
      now,
      now,
    );

    const created = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(id, user.id) as unknown as StudyPlanRow;
    res.status(201).json({ plan: serializePlan(created) });
  });

  // Save subjects and topics per subject (Step 1 -> Step 2 relationship persisted)
  app.put('/api/study-plan/:planId/subjects-topics', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { planId } = req.params;
    const plan = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow | undefined;
    if (!plan) {
      res.status(404).json({ error: 'Study plan not found.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawSubjects = Array.isArray(body.subjects) ? body.subjects : [];
    if (rawSubjects.length === 0) {
      res.status(400).json({ error: 'Please select at least one subject.' });
      return;
    }

    const cleanedSubjects: Array<{ subjectName: string; isCustom: boolean; topics: string[] }> = [];
    const seenNames = new Set<string>();
    for (const raw of rawSubjects) {
      const rec = (raw ?? {}) as Record<string, unknown>;
      const name = typeof rec.subjectName === 'string' ? rec.subjectName.trim().slice(0, 60) : '';
      if (!name) continue;
      const lower = name.toLowerCase();
      if (seenNames.has(lower)) continue;
      seenNames.add(lower);

      const topics = Array.isArray(rec.topics)
        ? Array.from(
            new Set(
              rec.topics
                .map((t) => (typeof t === 'string' ? t.trim().slice(0, 100) : ''))
                .filter(Boolean),
            ),
          ).slice(0, 25)
        : [];

      cleanedSubjects.push({
        subjectName: name,
        isCustom: Boolean(rec.isCustom),
        topics,
      });
    }

    if (cleanedSubjects.length === 0) {
      res.status(400).json({ error: 'Please select at least one valid subject.' });
      return;
    }

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM study_plan_topics WHERE plan_id = ? AND user_id = ?').run(planId, user.id);
      db.prepare('DELETE FROM study_plan_subjects WHERE plan_id = ? AND user_id = ?').run(planId, user.id);

      const insertSub = db.prepare(
        `INSERT INTO study_plan_subjects (id, plan_id, user_id, subject_name, is_custom, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertTopic = db.prepare(
        `INSERT INTO study_plan_topics (id, plan_id, subject_id, user_id, topic_name, is_completed, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      );

      cleanedSubjects.forEach((sub, sIdx) => {
        const subId = crypto.randomUUID();
        insertSub.run(subId, planId, user.id, sub.subjectName, sub.isCustom ? 1 : 0, sIdx, now);
        sub.topics.forEach((topicName, tIdx) => {
          insertTopic.run(crypto.randomUUID(), planId, subId, user.id, topicName, tIdx, now);
        });
      });

      db.prepare('UPDATE study_plans SET updated_at = ? WHERE id = ? AND user_id = ?').run(now, planId, user.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updated = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow;
    res.json({ plan: serializePlan(updated) });
  });

  // Generate suggested 50/10 timetable (strictly requires topics first; never mutates planner_tasks)
  app.post('/api/study-plan/:planId/generate-timetable', async (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { planId } = req.params;
    const plan = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow | undefined;
    if (!plan) {
      res.status(404).json({ error: 'Study plan not found.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const tzOffset = clampInt(body.tzOffset, -840, 840, 0);
    const today = getTodayKey(tzOffset);

    // Optional inline update of availability & task sources right before generation
    const includePersonal =
      typeof body.includePersonalTasks === 'boolean'
        ? body.includePersonalTasks ? 1 : 0
        : plan.include_personal_tasks;
    const includeClassroom =
      typeof body.includeClassroomTasks === 'boolean'
        ? body.includeClassroomTasks ? 1 : 0
        : plan.include_classroom_tasks;
    const dailyStudyMinutes =
      body.dailyStudyMinutes !== undefined
        ? clampInt(body.dailyStudyMinutes, 30, 720, plan.daily_study_minutes)
        : plan.daily_study_minutes;
    const preferredStartTime = isValidTimeHHMM(body.preferredStartTime)
      ? body.preferredStartTime
      : plan.preferred_start_time;
    const commitmentsText =
      typeof body.commitmentsText === 'string'
        ? body.commitmentsText.trim().slice(0, 500)
        : plan.commitments_text ?? '';
    const startDate = isValidDateKey(body.startDate) ? body.startDate : plan.start_date || today;
    const endDateRaw = isValidDateKey(body.endDate) ? body.endDate : plan.end_date || addDays(startDate, 6);
    const endDate = endDateRaw < startDate ? addDays(startDate, 6) : endDateRaw;
    const personalTasks = Array.isArray(body.personalTasks)
      ? body.personalTasks
          .map((t) => (typeof t === 'string' ? t.trim().slice(0, 140) : ''))
          .filter(Boolean)
          .slice(0, 30)
      : parsePersonalTasksList(plan.personal_tasks_json);

    // Enforce Step 2 completion before generating timetable
    const subjects = db
      .prepare('SELECT * FROM study_plan_subjects WHERE plan_id = ? AND user_id = ? ORDER BY sort_order ASC')
      .all(planId, user.id) as unknown as StudyPlanSubjectRow[];
    const topics = db
      .prepare('SELECT * FROM study_plan_topics WHERE plan_id = ? AND user_id = ? ORDER BY sort_order ASC')
      .all(planId, user.id) as unknown as StudyPlanTopicRow[];

    if (subjects.length === 0) {
      res.status(400).json({ error: 'Please select at least one subject before generating your timetable.' });
      return;
    }
    if (topics.length === 0) {
      res.status(400).json({ error: 'Please add topics for your subjects before generating your timetable.' });
      return;
    }

    const subjectsMissingTopics = subjects.filter((s) => !topics.some((t) => t.subject_id === s.id));
    if (subjectsMissingTopics.length > 0) {
      res.status(400).json({
        error: `Please add at least one topic for ${subjectsMissingTopics[0].subject_name} before generating your timetable.`,
      });
      return;
    }

    // Build queue of study items (round-robin across subjects so variety is maintained)
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));
    const topicsBySub = new Map<string, StudyPlanTopicRow[]>();
    for (const t of topics) {
      const list = topicsBySub.get(t.subject_id) ?? [];
      list.push(t);
      topicsBySub.set(t.subject_id, list);
    }

    const selectedClassroomRefs = Array.isArray(body.selectedClassroomRefs)
      ? body.selectedClassroomRefs.map((x) => String(x))
      : null;

    const queue = buildStudyPlanQueue({
      userId: user.id,
      tzOffset,
      subjects: subjects.map((s) => ({
        id: s.id,
        subjectName: s.subject_name,
        topics: (topicsBySub.get(s.id) ?? []).map((t) => ({
          id: t.id,
          topicName: t.topic_name,
        })),
      })),
      includePersonal: Boolean(includePersonal),
      personalTasks,
      includeClassroom: Boolean(includeClassroom),
      selectedClassroomRefs,
    });

    // Gather existing scheduled planner tasks so we don't overlap them (read-only!)
    const { busyByDate: existingBusyByDate, busyList: existingBusyList } = loadExistingBusyByDate(
      user.id,
      startDate,
      endDate,
      {
        blockedTimes: parseBlockedTimesFromCommitments(commitmentsText),
      },
    );

    let draftItems: DraftScheduleItem[] | null = null;
    let timetableSource: 'ai' | 'rule_based' = 'rule_based';
    let timetableNotice: string | null = null;

    const subjectsWithTopics = subjects.map((s) => ({
      subjectName: s.subject_name,
      topics: (topicsBySub.get(s.id) ?? []).map((t) => t.topic_name),
    }));

    try {
      const aiSuggestions = await tryGenerateWithGemini({
        startDate,
        endDate,
        preferredStartTime,
        dailyStudyMinutes,
        commitmentsText,
        subjectsWithTopics,
        queue: queue.map((q) => ({
          key: q.key,
          subjectName: q.subjectName,
          topicName: q.topicName,
          title: q.title,
          dueDate: q.dueDate,
          sourceKind: q.sourceKind,
        })),
        existingBusyList,
      });

      if (aiSuggestions && aiSuggestions.length > 0) {
        const byKey = new Map(queue.map((q) => [q.key, q]));
        const mapped: DraftScheduleItem[] = [];
        const usedKeys = new Set<string>();
        for (const s of aiSuggestions) {
          const orig = byKey.get(s.key);
          if (!orig || usedKeys.has(s.key)) continue;
          usedKeys.add(s.key);
          mapped.push({
            subjectId: orig.subjectId,
            topicId: orig.topicId,
            subjectName: orig.subjectName,
            topicName: orig.topicName,
            title: orig.title,
            notes: s.notes || orig.notes,
            taskDate: s.taskDate,
            startTime: s.startTime,
            durationMinutes: s.durationMinutes,
            breakMinutes: 10,
            sourceKind: orig.sourceKind,
            classroomRefId: orig.classroomRefId,
            classroomId: orig.classroomId,
            isRequired: orig.isRequired,
          });
        }
        if (mapped.length > 0) {
          draftItems = mapped;
          timetableSource = 'ai';
          timetableNotice = 'AI-suggested 50/10 timetable ready for review. Nothing is added to your Daily Planner until you confirm.';
        }
      } else {
        timetableNotice = 'AI timetable service is not configured on this server. Created a balanced 50/10 draft schedule from your inputs that you can edit before saving.';
      }
    } catch {
      timetableNotice = 'AI timetable service was temporarily unavailable. Created a balanced 50/10 draft schedule from your inputs that you can edit before saving.';
    }

    if (!draftItems) {
      timetableSource = 'rule_based';
      draftItems = buildRuleBasedSchedule({
        startDate,
        endDate,
        preferredStartTime,
        dailyStudyMinutes,
        existingBusyByDate,
        queue,
      });
    }

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE study_plans
         SET include_personal_tasks = ?,
             include_classroom_tasks = ?,
             daily_study_minutes = ?,
             preferred_start_time = ?,
             commitments_text = ?,
             start_date = ?,
             end_date = ?,
             personal_tasks_json = ?,
             timetable_source = ?,
             timetable_notice = ?,
             status = 'draft',
             updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(
        includePersonal,
        includeClassroom,
        dailyStudyMinutes,
        preferredStartTime,
        commitmentsText,
        startDate,
        endDate,
        JSON.stringify(personalTasks),
        timetableSource,
        timetableNotice,
        now,
        planId,
        user.id,
      );

      // Replace only unapproved suggested items so previously approved/completed planner links stay intact
      db.prepare(
        "DELETE FROM study_plan_items WHERE plan_id = ? AND user_id = ? AND status = 'suggested'",
      ).run(planId, user.id);

      const insertItem = db.prepare(
        `INSERT INTO study_plan_items (
           id, plan_id, user_id, subject_id, topic_id, subject_name, topic_name,
           title, notes, task_date, start_time, duration_minutes, break_minutes,
           source_kind, classroom_ref_id, classroom_id, is_required, status,
           planner_task_id, sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?, ?, ?)`,
      );

      draftItems.forEach((item, idx) => {
        const subName = item.subjectId ? (subjectMap.get(item.subjectId)?.subject_name ?? item.subjectName) : item.subjectName;
        insertItem.run(
          crypto.randomUUID(),
          planId,
          user.id,
          item.subjectId,
          item.topicId,
          subName,
          item.topicName,
          item.title,
          item.notes,
          item.taskDate,
          item.startTime,
          item.durationMinutes,
          item.breakMinutes,
          item.sourceKind,
          item.classroomRefId,
          item.classroomId,
          item.isRequired ? 1 : 0,
          idx,
          now,
          now,
        );
      });

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updated = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow;
    res.json({ plan: serializePlan(updated) });
  });

  // Update draft timetable items (edit dates/times/durations, add custom task, remove/reject)
  app.put('/api/study-plan/:planId/items', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { planId } = req.params;
    const plan = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow | undefined;
    if (!plan) {
      res.status(404).json({ error: 'Study plan not found.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      const existingRows = db
        .prepare('SELECT id, planner_task_id FROM study_plan_items WHERE plan_id = ? AND user_id = ?')
        .all(planId, user.id) as unknown as Array<{ id: string; planner_task_id: string | null }>;
      const existingIds = new Set(existingRows.map((r) => r.id));
      const keptIds = new Set<string>();

      const updateStmt = db.prepare(
        `UPDATE study_plan_items
         SET title = ?, notes = ?, subject_name = ?, topic_name = ?,
             task_date = ?, start_time = ?, duration_minutes = ?, break_minutes = ?,
             is_required = ?, status = ?, sort_order = ?, updated_at = ?
         WHERE id = ? AND plan_id = ? AND user_id = ?`,
      );

      const insertStmt = db.prepare(
        `INSERT INTO study_plan_items (
           id, plan_id, user_id, subject_id, topic_id, subject_name, topic_name,
           title, notes, task_date, start_time, duration_minutes, break_minutes,
           source_kind, classroom_ref_id, classroom_id, is_required, status,
           planner_task_id, sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?, ?)`,
      );

      rawItems.forEach((raw, idx) => {
        const rec = (raw ?? {}) as Record<string, unknown>;
        const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 140) : '';
        if (!title) return;
        const notes = typeof rec.notes === 'string' ? rec.notes.trim().slice(0, 400) : '';
        const subjectName = typeof rec.subjectName === 'string' ? rec.subjectName.trim().slice(0, 60) : 'Personal Study';
        const topicName = typeof rec.topicName === 'string' ? rec.topicName.trim().slice(0, 100) : null;
        const taskDate = isValidDateKey(rec.taskDate) ? rec.taskDate : plan.start_date;
        const startTime = isValidTimeHHMM(rec.startTime) ? rec.startTime : plan.preferred_start_time;
        const durationMinutes = clampInt(rec.durationMinutes, 10, 240, 50);
        const breakMinutes = clampInt(rec.breakMinutes, 0, 60, 10);
        const isRequired = rec.isRequired === false ? 0 : 1;
        const status =
          rec.status === 'rejected'
            ? 'rejected'
            : rec.status === 'approved'
              ? 'approved'
              : 'suggested';

        const idCandidate = typeof rec.id === 'string' ? rec.id : '';
        if (idCandidate && existingIds.has(idCandidate)) {
          keptIds.add(idCandidate);
          updateStmt.run(
            title,
            notes,
            subjectName,
            topicName,
            taskDate,
            startTime,
            durationMinutes,
            breakMinutes,
            isRequired,
            status,
            idx,
            now,
            idCandidate,
            planId,
            user.id,
          );
        } else {
          const newId = crypto.randomUUID();
          keptIds.add(newId);
          insertStmt.run(
            newId,
            planId,
            user.id,
            null,
            null,
            subjectName,
            topicName,
            title,
            notes,
            taskDate,
            startTime,
            durationMinutes,
            breakMinutes,
            'personal',
            isRequired,
            status,
            idx,
            now,
            now,
          );
        }
      });

      // Remove deleted suggested items (never delete items already linked to planner_tasks history)
      for (const row of existingRows) {
        if (!keptIds.has(row.id) && !row.planner_task_id) {
          db.prepare('DELETE FROM study_plan_items WHERE id = ? AND plan_id = ? AND user_id = ?').run(
            row.id,
            planId,
            user.id,
          );
        }
      }

      db.prepare('UPDATE study_plans SET updated_at = ? WHERE id = ? AND user_id = ?').run(now, planId, user.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updated = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow;
    res.json({ plan: serializePlan(updated) });
  });

  // Approve timetable items and push idempotently into existing planner_tasks (never duplicates!)
  app.post('/api/study-plan/:planId/approve', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { planId } = req.params;
    const plan = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow | undefined;
    if (!plan) {
      res.status(404).json({ error: 'Study plan not found.' });
      return;
    }

    const items = db
      .prepare(
        "SELECT * FROM study_plan_items WHERE plan_id = ? AND user_id = ? AND status != 'rejected' ORDER BY task_date ASC, start_time ASC",
      )
      .all(planId, user.id) as unknown as StudyPlanItemRow[];

    if (items.length === 0) {
      res.status(400).json({ error: 'Add at least one study activity before saving to your Daily Planner.' });
      return;
    }

    const now = new Date().toISOString();
    const touchedDates = new Set<string>();
    let addedCount = 0;
    let updatedCount = 0;

    db.exec('BEGIN');
    try {
      for (const item of items) {
        const sourceId = `studyplan:${item.id}`;
        const existingPlanner = db
          .prepare(
            "SELECT id, is_completed FROM planner_tasks WHERE user_id = ? AND source_type = 'smart_suggestion' AND source_id = ?",
          )
          .get(user.id, sourceId) as { id: string; is_completed: number } | undefined;

        const category =
          item.source_kind === 'classroom_exam'
            ? 'exam'
            : item.source_kind === 'classroom_homework' || item.source_kind === 'classroom_smartmark'
              ? 'homework'
              : 'study';

        const enrichedNotes = [
          item.subject_name ? `Subject: ${item.subject_name}` : '',
          item.topic_name ? `Topic: ${item.topic_name}` : '',
          item.notes ?? '',
        ]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 600);

        let plannerTaskId: string;
        if (existingPlanner) {
          plannerTaskId = existingPlanner.id;
          // Preserve completion state on already-completed tasks
          db.prepare(
            `UPDATE planner_tasks
             SET task_date = ?, title = ?, notes = ?, category = ?,
                 start_time = ?, duration_minutes = ?, is_required = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          ).run(
            item.task_date,
            item.title,
            enrichedNotes,
            category,
            item.start_time,
            item.duration_minutes,
            item.is_required,
            now,
            plannerTaskId,
            user.id,
          );
          updatedCount += 1;
        } else {
          plannerTaskId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO planner_tasks (
               id, user_id, task_date, title, notes, category, start_time,
               duration_minutes, is_required, is_completed, completed_at,
               source_type, source_id, classroom_id, goal_id, sort_order,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'smart_suggestion', ?, ?, NULL, ?, ?, ?)`,
          ).run(
            plannerTaskId,
            user.id,
            item.task_date,
            item.title,
            enrichedNotes,
            category,
            item.start_time,
            item.duration_minutes,
            item.is_required,
            sourceId,
            item.classroom_id,
            item.sort_order,
            now,
            now,
          );
          addedCount += 1;
        }

        db.prepare(
          "UPDATE study_plan_items SET status = 'approved', planner_task_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        ).run(plannerTaskId, now, item.id, user.id);
        touchedDates.add(item.task_date);
      }

      db.prepare(
        "UPDATE study_plans SET status = 'approved', approved_at = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      ).run(now, now, planId, user.id);

      for (const dk of touchedDates) {
        recalcDailyHistory(user.id, dk);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updated = db
      .prepare('SELECT * FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as unknown as StudyPlanRow;

    res.json({
      plan: serializePlan(updated),
      addedCount,
      updatedCount,
      affectedDates: Array.from(touchedDates).sort(),
    });
  });

  // Start a new 50/10 focus session
  app.post('/api/focus-sessions', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const tzOffset = clampInt(body.tzOffset, -840, 840, 0);
    const subjectName =
      typeof body.subjectName === 'string' && body.subjectName.trim().length > 0
        ? body.subjectName.trim().slice(0, 80)
        : 'General Study';
    const topicName =
      typeof body.topicName === 'string' && body.topicName.trim().length > 0
        ? body.topicName.trim().slice(0, 140)
        : null;
    const sessionDate = isValidDateKey(body.sessionDate) ? body.sessionDate : getTodayKey(tzOffset);
    const targetFocusMinutes = clampInt(body.targetFocusMinutes, 1, 180, 50);
    const targetBreakMinutes = clampInt(body.targetBreakMinutes, 1, 60, 10);
    const plannedGoalMinutes = clampInt(body.plannedGoalMinutes, 50, 720, 240);
    const cycleNumber = clampInt(body.cycleNumber, 1, 24, 1);

    // Verify optional links belong to the student
    let plannerTaskId: string | null = null;
    if (typeof body.plannerTaskId === 'string' && body.plannerTaskId) {
      const taskRow = db
        .prepare('SELECT id FROM planner_tasks WHERE id = ? AND user_id = ?')
        .get(body.plannerTaskId, user.id) as { id: string } | undefined;
      if (taskRow) plannerTaskId = taskRow.id;
    }

    let planId: string | null = null;
    if (typeof body.planId === 'string' && body.planId) {
      const planRow = db
        .prepare('SELECT id FROM study_plans WHERE id = ? AND user_id = ?')
        .get(body.planId, user.id) as { id: string } | undefined;
      if (planRow) planId = planRow.id;
    }

    let planItemId: string | null = null;
    if (typeof body.planItemId === 'string' && body.planItemId) {
      const itemRow = db
        .prepare('SELECT id FROM study_plan_items WHERE id = ? AND user_id = ?')
        .get(body.planItemId, user.id) as { id: string } | undefined;
      if (itemRow) planItemId = itemRow.id;
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    db.prepare(
      `INSERT INTO study_focus_sessions (
         id, user_id, plan_id, plan_item_id, planner_task_id,
         subject_name, topic_name, session_date, phase, break_kind,
         target_focus_minutes, target_break_minutes, planned_goal_minutes,
         phase_elapsed_seconds, extended_breaks_completed, extended_break_ready,
         cycle_number, actual_focus_seconds, actual_break_seconds, status,
         activity_confirmed, started_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'focus', 'standard', ?, ?, ?, 0, 0, 0, ?, 0, 0, 'in_progress', 0, ?, ?)`,
    ).run(
      id,
      user.id,
      planId,
      planItemId,
      plannerTaskId,
      subjectName,
      topicName,
      sessionDate,
      targetFocusMinutes,
      targetBreakMinutes,
      plannedGoalMinutes,
      cycleNumber,
      now,
      now,
    );

    const created = db
      .prepare('SELECT * FROM study_focus_sessions WHERE id = ? AND user_id = ?')
      .get(id, user.id) as unknown as FocusSessionRow;
    res.status(201).json({ session: serializeFocusSession(created) });
  });

  // Heartbeat / pause / resume / complete / interrupt a focus session
  // Enforces genuine monotonic focus time (never includes paused time, never exceeds real wall elapsed time)
  app.patch('/api/focus-sessions/:sessionId', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { sessionId } = req.params;
    const session = db
      .prepare('SELECT * FROM study_focus_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, user.id) as unknown as FocusSessionRow | undefined;
    if (!session) {
      res.status(404).json({ error: 'Focus session not found.' });
      return;
    }

    if (session.status === 'completed' || session.status === 'interrupted') {
      res.json({ session: serializeFocusSession(session) });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const startedMs = Date.parse(session.started_at);
    const maxWallSeconds = Number.isNaN(startedMs)
      ? session.target_focus_minutes * 60 + 300
      : Math.max(0, Math.floor((nowMs - startedMs) / 1000) + 5);

    const requestedFocusSec =
      body.actualFocusSeconds !== undefined
        ? clampInt(body.actualFocusSeconds, 0, maxWallSeconds, session.actual_focus_seconds)
        : session.actual_focus_seconds;
    // Monotonic non-decreasing focus seconds
    const nextFocusSeconds = Math.max(session.actual_focus_seconds, requestedFocusSec);

    const requestedBreakSec =
      body.actualBreakSeconds !== undefined
        ? clampInt(body.actualBreakSeconds, 0, maxWallSeconds, session.actual_break_seconds)
        : session.actual_break_seconds;
    const nextBreakSeconds = Math.max(session.actual_break_seconds, requestedBreakSec);

    const nextPhase: 'focus' | 'break' =
      body.phase === 'break' || body.phase === 'focus' ? body.phase : session.phase;
    const prevBreakKind: 'standard' | 'extended' =
      session.break_kind === 'extended' ? 'extended' : 'standard';
    const nextBreakKind: 'standard' | 'extended' =
      nextPhase === 'break'
        ? body.breakKind === 'extended' || body.breakKind === 'standard'
          ? body.breakKind
          : prevBreakKind
        : 'standard';
    const nextCycle =
      body.cycleNumber !== undefined
        ? clampInt(body.cycleNumber, session.cycle_number, 24, session.cycle_number)
        : session.cycle_number;

    const prevExtendedCompleted = Number(session.extended_breaks_completed ?? 0);
    const maxAllowedExtendedCompleted = Math.max(
      prevExtendedCompleted,
      Math.floor(nextFocusSeconds / (4 * 3600)),
    );
    const nextExtendedCompleted =
      body.extendedBreaksCompleted !== undefined
        ? clampInt(
            body.extendedBreaksCompleted,
            prevExtendedCompleted,
            Math.max(maxAllowedExtendedCompleted, 10),
            prevExtendedCompleted,
          )
        : prevExtendedCompleted;

    const earnedExtended = Math.floor(nextFocusSeconds / (4 * 3600));
    const nextExtendedBreakReady =
      typeof body.extendedBreakReady === 'boolean'
        ? body.extendedBreakReady && earnedExtended > nextExtendedCompleted
          ? 1
          : 0
        : earnedExtended > nextExtendedCompleted
          ? 1
          : 0;

    const maxPhaseSeconds = nextPhase === 'focus' ? session.target_focus_minutes * 60 : nextBreakKind === 'extended' ? 3600 : session.target_break_minutes * 60;
    const nextPhaseElapsed =
      body.phaseElapsedSeconds !== undefined
        ? clampInt(body.phaseElapsedSeconds, 0, maxPhaseSeconds, Number(session.phase_elapsed_seconds ?? 0))
        : Number(session.phase_elapsed_seconds ?? 0);

    const allowedStatuses = new Set(['in_progress', 'paused', 'completed', 'interrupted']);
    let nextStatus: FocusSessionRow['status'] =
      typeof body.status === 'string' && allowedStatuses.has(body.status)
        ? (body.status as FocusSessionRow['status'])
        : session.status;

    // Never allow marking a session "completed" unless genuine focus seconds reached at least 95% of target
    const requiredFocusSeconds = Math.max(30, Math.floor(session.target_focus_minutes * 60 * 0.95));
    if (nextStatus === 'completed' && nextFocusSeconds < requiredFocusSeconds) {
      nextStatus = 'interrupted';
    }

    const endedAt =
      nextStatus === 'completed' || nextStatus === 'interrupted' ? nowIso : null;
    const interruptedReason =
      nextStatus === 'interrupted' && typeof body.interruptedReason === 'string'
        ? body.interruptedReason.trim().slice(0, 160)
        : nextStatus === 'interrupted'
          ? 'Ended before session target'
          : session.interrupted_reason;

    db.prepare(
      `UPDATE study_focus_sessions
       SET phase = ?,
           break_kind = ?,
           phase_elapsed_seconds = ?,
           extended_breaks_completed = ?,
           extended_break_ready = ?,
           cycle_number = ?,
           actual_focus_seconds = ?,
           actual_break_seconds = ?,
           status = ?,
           ended_at = ?,
           interrupted_reason = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      nextPhase,
      nextBreakKind,
      nextPhaseElapsed,
      nextExtendedCompleted,
      nextExtendedBreakReady,
      nextCycle,
      nextFocusSeconds,
      nextBreakSeconds,
      nextStatus,
      endedAt,
      interruptedReason,
      nowIso,
      sessionId,
      user.id,
    );

    const updated = db
      .prepare('SELECT * FROM study_focus_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, user.id) as unknown as FocusSessionRow;
    res.json({ session: serializeFocusSession(updated) });
  });

  // Explicit student confirmation after completing a session (never auto-marks topic mastered!)
  app.post('/api/focus-sessions/:sessionId/confirm-activity', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const { sessionId } = req.params;
    const session = db
      .prepare('SELECT * FROM study_focus_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, user.id) as unknown as FocusSessionRow | undefined;
    if (!session) {
      res.status(404).json({ error: 'Focus session not found.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const confirmed = body.confirmed !== false;
    const nowIso = new Date().toISOString();

    let updatedCharge: ReturnType<typeof recalcDailyHistory> | null = null;
    if (confirmed) {
      db.prepare(
        'UPDATE study_focus_sessions SET activity_confirmed = 1, activity_confirmed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
      ).run(nowIso, nowIso, sessionId, user.id);

      if (session.planner_task_id) {
        const taskRow = db
          .prepare('SELECT id, task_date FROM planner_tasks WHERE id = ? AND user_id = ?')
          .get(session.planner_task_id, user.id) as { id: string; task_date: string } | undefined;
        if (taskRow) {
          db.prepare(
            'UPDATE planner_tasks SET is_completed = 1, completed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          ).run(nowIso, nowIso, taskRow.id, user.id);
          updatedCharge = recalcDailyHistory(user.id, taskRow.task_date);
        }
      }

      if (body.markTopicCovered === true && session.plan_item_id) {
        const item = db
          .prepare('SELECT topic_id FROM study_plan_items WHERE id = ? AND user_id = ?')
          .get(session.plan_item_id, user.id) as { topic_id: string | null } | undefined;
        if (item?.topic_id) {
          db.prepare(
            'UPDATE study_plan_topics SET is_completed = 1, completed_at = ? WHERE id = ? AND user_id = ?',
          ).run(nowIso, item.topic_id, user.id);
        }
      }
    }

    const updated = db
      .prepare('SELECT * FROM study_focus_sessions WHERE id = ? AND user_id = ?')
      .get(sessionId, user.id) as unknown as FocusSessionRow;
    res.json({ session: serializeFocusSession(updated), charge: updatedCharge });
  });

  // Genuine server-backed Focus Time & Study Insights
  app.get('/api/focus-sessions/insights', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const tzOffset = clampInt(req.query.tzOffset, -840, 840, 0);
    const todayKey = isValidDateKey(req.query.date) ? req.query.date : getTodayKey(tzOffset);
    const period =
      req.query.period === 'daily' || req.query.period === 'monthly'
        ? req.query.period
        : 'weekly';

    const weekStart = addDays(todayKey, -6);
    const monthStart = addDays(todayKey, -29);
    const periodStart = period === 'daily' ? todayKey : period === 'weekly' ? weekStart : monthStart;

    const allSessions = db
      .prepare(
        `SELECT * FROM study_focus_sessions
         WHERE user_id = ?
         ORDER BY started_at DESC
         LIMIT 500`,
      )
      .all(user.id) as unknown as FocusSessionRow[];

    let totalFocusSeconds = 0;
    let dailyFocusSeconds = 0;
    let weeklyFocusSeconds = 0;
    let monthlyFocusSeconds = 0;
    let periodFocusSeconds = 0;
    let periodCompleted = 0;
    let periodInterrupted = 0;
    let totalCompleted = 0;
    let totalInterrupted = 0;

    const bySubjectMap = new Map<
      string,
      { subjectName: string; focusSeconds: number; completedSessions: number; interruptedSessions: number; topics: Set<string> }
    >();
    const byDateSeconds = new Map<string, number>();

    for (const s of allSessions) {
      const sec = Math.max(0, s.actual_focus_seconds);
      totalFocusSeconds += sec;
      if (s.status === 'completed') totalCompleted += 1;
      if (s.status === 'interrupted') totalInterrupted += 1;

      if (s.session_date === todayKey) dailyFocusSeconds += sec;
      if (s.session_date >= weekStart && s.session_date <= todayKey) weeklyFocusSeconds += sec;
      if (s.session_date >= monthStart && s.session_date <= todayKey) monthlyFocusSeconds += sec;

      if (s.session_date >= periodStart && s.session_date <= todayKey) {
        periodFocusSeconds += sec;
        if (s.status === 'completed') periodCompleted += 1;
        if (s.status === 'interrupted') periodInterrupted += 1;
        byDateSeconds.set(s.session_date, (byDateSeconds.get(s.session_date) ?? 0) + sec);

        const key = s.subject_name.trim() || 'General Study';
        const existing = bySubjectMap.get(key) ?? {
          subjectName: key,
          focusSeconds: 0,
          completedSessions: 0,
          interruptedSessions: 0,
          topics: new Set<string>(),
        };
        existing.focusSeconds += sec;
        if (s.status === 'completed') existing.completedSessions += 1;
        if (s.status === 'interrupted') existing.interruptedSessions += 1;
        if (s.topic_name) existing.topics.add(s.topic_name);
        bySubjectMap.set(key, existing);
      }
    }

    const seriesPoints: Array<{ label: string; value: number; date: string }> = [];
    if (period === 'daily') {
      seriesPoints.push({
        label: 'Today',
        date: todayKey,
        value: Math.round((byDateSeconds.get(todayKey) ?? 0) / 60),
      });
    } else if (period === 'weekly') {
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      for (let i = 6; i >= 0; i--) {
        const dk = addDays(todayKey, -i);
        const [y, m, d] = dk.split('-').map(Number);
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        seriesPoints.push({
          label: dayNames[dow],
          date: dk,
          value: Math.round((byDateSeconds.get(dk) ?? 0) / 60),
        });
      }
    } else {
      for (let w = 4; w >= 0; w--) {
        const bucketEnd = addDays(todayKey, -w * 6);
        const bucketStart = addDays(bucketEnd, -5);
        let sumSec = 0;
        for (let k = 0; k < 6; k++) {
          const dk = addDays(bucketStart, k);
          if (dk <= todayKey && dk >= monthStart) {
            sumSec += byDateSeconds.get(dk) ?? 0;
          }
        }
        seriesPoints.push({
          label: `W${5 - w}`,
          date: bucketStart,
          value: Math.round(sumSec / 60),
        });
      }
    }

    const bySubject = Array.from(bySubjectMap.values())
      .map((entry) => ({
        subjectName: entry.subjectName,
        focusSeconds: entry.focusSeconds,
        focusMinutes: Math.round(entry.focusSeconds / 60),
        completedSessions: entry.completedSessions,
        interruptedSessions: entry.interruptedSessions,
        topicsStudied: Array.from(entry.topics).slice(0, 6),
      }))
      .sort((a, b) => b.focusSeconds - a.focusSeconds);

    res.json({
      period,
      todayKey,
      totalFocusSeconds,
      dailyFocusHours: Number((dailyFocusSeconds / 3600).toFixed(2)),
      weeklyFocusHours: Number((weeklyFocusSeconds / 3600).toFixed(2)),
      monthlyFocusHours: Number((monthlyFocusSeconds / 3600).toFixed(2)),
      periodFocusSeconds,
      periodFocusMinutes: Math.round(periodFocusSeconds / 60),
      completedSessions: periodCompleted,
      interruptedSessions: periodInterrupted,
      totalCompletedSessions: totalCompleted,
      totalInterruptedSessions: totalInterrupted,
      bySubject,
      seriesPoints,
      history: allSessions.slice(0, 25).map(serializeFocusSession),
    });
  });
}
