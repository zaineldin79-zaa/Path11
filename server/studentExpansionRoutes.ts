import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';

interface Deps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidMonthKey(value: unknown): value is string {
  if (typeof value !== 'string' || !MONTH_RE.test(value)) return false;
  const [, m] = value.split('-').map(Number);
  return m >= 1 && m <= 12;
}

function toDateKeyUtc(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function requireStudent(deps: Deps, req: Request, res: Response): UserRecord | null {
  const user = deps.getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return null;
  }
  if (user.user_type !== 'student') {
    res.status(403).json({ error: 'This feature is available for Student accounts only.' });
    return null;
  }
  return user;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function getStudentTrackingStartDate(user: UserRecord): string {
  const accountDate =
    typeof user.created_at === 'string' && DATE_RE.test(user.created_at.slice(0, 10))
      ? user.created_at.slice(0, 10)
      : toDateKeyUtc(new Date());

  const earliestFocus = db
    .prepare('SELECT MIN(session_date) AS d FROM study_focus_sessions WHERE user_id = ?')
    .get(user.id) as { d: string | null } | undefined;
  const earliestTask = db
    .prepare('SELECT MIN(task_date) AS d FROM planner_tasks WHERE user_id = ?')
    .get(user.id) as { d: string | null } | undefined;

  const candidates = [accountDate, earliestFocus?.d, earliestTask?.d].filter(
    (v): v is string => typeof v === 'string' && isValidDateKey(v),
  );
  candidates.sort();
  return candidates[0] ?? accountDate;
}

function computeActivityLevel(focusMinutes: number, completedSessions: number, completedTasks: number): 0 | 1 | 2 | 3 | 4 {
  if (focusMinutes <= 0 && completedSessions <= 0 && completedTasks <= 0) return 0;
  // Balanced intensity bands that do NOT incentivize excessive/unhealthy study hours.
  const score = Math.min(focusMinutes, 180) / 35 + completedSessions * 0.6 + completedTasks * 0.5;
  if (score >= 4.2) return 4;
  if (score >= 2.7) return 3;
  if (score >= 1.4) return 2;
  return 1;
}

function mapRevisionRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    sourceKind: String(row.source_kind),
    sourceId: row.source_id ? String(row.source_id) : null,
    subjectName: String(row.subject_name),
    topicName: String(row.topic_name),
    reason: String(row.reason),
    suggestedMinutes: Number(row.suggested_minutes ?? 40),
    priority: String(row.priority) as 'high' | 'normal' | 'low',
    status: String(row.status) as 'recommended' | 'accepted' | 'rejected' | 'completed',
    plannerTaskId: row.planner_task_id ? String(row.planner_task_id) : null,
    dueDate: row.due_date ? String(row.due_date) : null,
    studentNotes: row.student_notes ? String(row.student_notes) : '',
    isGoal: Number(row.is_goal) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function registerStudentExpansionRoutes(app: Express, deps: Deps): void {
  // ─── 1. STUDY ACTIVITY HEATMAP ─────────────────────────────────────────────
  app.get('/api/insights/heatmap', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const todayKey = toDateKeyUtc(new Date());
    const rawMonth = typeof req.query.month === 'string' ? req.query.month : todayKey.slice(0, 7);
    if (!isValidMonthKey(rawMonth)) {
      res.status(400).json({ error: 'Invalid month format. Use YYYY-MM.' });
      return;
    }

    const [year, month] = rawMonth.split('-').map(Number);
    const totalDays = daysInMonth(year, month);
    const monthStart = `${year}-${pad2(month)}-01`;
    const monthEnd = `${year}-${pad2(month)}-${pad2(totalDays)}`;
    const trackingStartDate = getStudentTrackingStartDate(user);

    const focusRows = db
      .prepare(
        `SELECT session_date,
                COUNT(*) AS completed_sessions,
                SUM(actual_focus_seconds) AS focus_seconds
         FROM study_focus_sessions
         WHERE user_id = ?
           AND status = 'completed'
           AND session_date >= ? AND session_date <= ?
         GROUP BY session_date`,
      )
      .all(user.id, monthStart, monthEnd) as Array<{
      session_date: string;
      completed_sessions: number;
      focus_seconds: number;
    }>;

    const taskRows = db
      .prepare(
        `SELECT task_date,
                COUNT(*) AS total_tasks,
                SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed_tasks
         FROM planner_tasks
         WHERE user_id = ?
           AND task_date >= ? AND task_date <= ?
         GROUP BY task_date`,
      )
      .all(user.id, monthStart, monthEnd) as Array<{
      task_date: string;
      total_tasks: number;
      completed_tasks: number;
    }>;

    const focusMap = new Map(focusRows.map((r) => [r.session_date, r]));
    const taskMap = new Map(taskRows.map((r) => [r.task_date, r]));

    let activeDays = 0;
    let totalFocusMinutes = 0;
    let totalCompletedSessions = 0;
    let totalCompletedTasks = 0;
    let currentStreak = 0;
    let runningStreak = 0;
    let trackedDaysElapsed = 0;

    const days = [];
    for (let d = 1; d <= totalDays; d += 1) {
      const dateKey = `${year}-${pad2(month)}-${pad2(d)}`;
      const focus = focusMap.get(dateKey);
      const task = taskMap.get(dateKey);

      const focusSeconds = Number(focus?.focus_seconds ?? 0);
      const focusMinutes = Math.round(focusSeconds / 60);
      const completedSessions = Number(focus?.completed_sessions ?? 0);
      const completedTasks = Number(task?.completed_tasks ?? 0);
      const plannedTasks = Number(task?.total_tasks ?? 0);

      const hasAnyActivity = focusMinutes > 0 || completedSessions > 0 || completedTasks > 0;
      let status: 'future' | 'no_data' | 'zero_activity' | 'active';
      if (dateKey > todayKey) {
        status = 'future';
      } else if (dateKey < trackingStartDate && !hasAnyActivity) {
        status = 'no_data';
      } else if (!hasAnyActivity) {
        status = 'zero_activity';
        trackedDaysElapsed += 1;
        runningStreak = 0;
      } else {
        status = 'active';
        trackedDaysElapsed += 1;
        activeDays += 1;
        runningStreak += 1;
        currentStreak = runningStreak;
      }

      if (hasAnyActivity) {
        totalFocusMinutes += focusMinutes;
        totalCompletedSessions += completedSessions;
        totalCompletedTasks += completedTasks;
      }

      days.push({
        date: dateKey,
        status,
        level: status === 'active' ? computeActivityLevel(focusMinutes, completedSessions, completedTasks) : 0,
        focusMinutes,
        completedSessions,
        completedTasks,
        plannedTasks,
      });
    }

    // Compute accurate current consecutive consistency streak up to today across recent 90 days
    const recentStart = new Date();
    recentStart.setUTCDate(recentStart.getUTCDate() - 90);
    const recentStartKey = toDateKeyUtc(recentStart);
    const recentFocus = db
      .prepare(
        `SELECT DISTINCT session_date AS d FROM study_focus_sessions
         WHERE user_id = ? AND status = 'completed' AND session_date >= ? AND session_date <= ?`,
      )
      .all(user.id, recentStartKey, todayKey) as Array<{ d: string }>;
    const recentTasks = db
      .prepare(
        `SELECT DISTINCT task_date AS d FROM planner_tasks
         WHERE user_id = ? AND is_completed = 1 AND task_date >= ? AND task_date <= ?`,
      )
      .all(user.id, recentStartKey, todayKey) as Array<{ d: string }>;
    const activeSet = new Set([...recentFocus.map((r) => r.d), ...recentTasks.map((r) => r.d)]);

    let overallStreak = 0;
    const cursor = new Date(`${todayKey}T00:00:00Z`);
    if (!activeSet.has(todayKey)) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    for (let i = 0; i < 90; i += 1) {
      const k = toDateKeyUtc(cursor);
      if (activeSet.has(k)) {
        overallStreak += 1;
        cursor.setUTCDate(cursor.getUTCDate() - 1);
      } else {
        break;
      }
    }

    res.json({
      month: rawMonth,
      todayKey,
      trackingStartDate,
      summary: {
        activeDays,
        trackedDaysElapsed,
        consistencyPercent: trackedDaysElapsed > 0 ? Math.round((activeDays / trackedDaysElapsed) * 100) : null,
        totalFocusMinutes,
        totalCompletedSessions,
        totalCompletedTasks,
        longestMonthStreak: currentStreak,
        currentConsistencyStreak: overallStreak,
      },
      days,
    });
  });

  app.get('/api/insights/heatmap/day', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const dateKey = typeof req.query.date === 'string' ? req.query.date : '';
    if (!isValidDateKey(dateKey)) {
      res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
      return;
    }

    const trackingStartDate = getStudentTrackingStartDate(user);
    const todayKey = toDateKeyUtc(new Date());

    const focusSessions = db
      .prepare(
        `SELECT id, subject_name, topic_name, actual_focus_seconds, actual_break_seconds,
                status, activity_confirmed, started_at, ended_at
         FROM study_focus_sessions
         WHERE user_id = ? AND session_date = ?
         ORDER BY started_at DESC`,
      )
      .all(user.id, dateKey) as Array<{
      id: string;
      subject_name: string;
      topic_name: string | null;
      actual_focus_seconds: number;
      actual_break_seconds: number;
      status: string;
      activity_confirmed: number;
      started_at: string;
      ended_at: string | null;
    }>;

    const plannerTasks = db
      .prepare(
        `SELECT id, title, category, start_time, duration_minutes, is_required,
                is_completed, completed_at, source_type
         FROM planner_tasks
         WHERE user_id = ? AND task_date = ?
         ORDER BY is_completed DESC, start_time ASC, sort_order ASC`,
      )
      .all(user.id, dateKey) as Array<{
      id: string;
      title: string;
      category: string;
      start_time: string | null;
      duration_minutes: number | null;
      is_required: number;
      is_completed: number;
      completed_at: string | null;
      source_type: string;
    }>;

    const hasAnyRecords = focusSessions.length > 0 || plannerTasks.length > 0;
    const dayStatus =
      dateKey > todayKey
        ? 'future'
        : dateKey < trackingStartDate && !hasAnyRecords
          ? 'no_data'
          : hasAnyRecords
            ? 'active'
            : 'zero_activity';

    res.json({
      date: dateKey,
      dayStatus,
      trackingStartDate,
      focusSessions: focusSessions.map((s) => ({
        id: s.id,
        subjectName: s.subject_name,
        topicName: s.topic_name,
        focusMinutes: Math.round(Number(s.actual_focus_seconds ?? 0) / 60),
        breakMinutes: Math.round(Number(s.actual_break_seconds ?? 0) / 60),
        status: s.status,
        confirmed: Number(s.activity_confirmed) === 1,
        startedAt: s.started_at,
        endedAt: s.ended_at,
      })),
      plannerTasks: plannerTasks.map((t) => ({
        id: t.id,
        title: t.title,
        category: t.category,
        startTime: t.start_time,
        durationMinutes: t.duration_minutes,
        isRequired: Number(t.is_required) === 1,
        isCompleted: Number(t.is_completed) === 1,
        completedAt: t.completed_at,
        sourceType: t.source_type,
      })),
    });
  });

  // ─── 2. PATH SMART REVISION ────────────────────────────────────────────────
  app.get('/api/revision/recommendations', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const rows = db
      .prepare(
        `SELECT * FROM revision_recommendations
         WHERE student_id = ?
         ORDER BY
           CASE status WHEN 'accepted' THEN 0 WHEN 'recommended' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
           CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
           updated_at DESC`,
      )
      .all(user.id) as Array<Record<string, unknown>>;

    const bySubjectMap = new Map<
      string,
      { subjectName: string; totalTopics: number; completedTopics: number; acceptedCount: number; recommendedCount: number }
    >();

    for (const row of rows) {
      const status = String(row.status);
      if (status === 'rejected') continue;
      const subjectName = String(row.subject_name);
      const existing = bySubjectMap.get(subjectName) ?? {
        subjectName,
        totalTopics: 0,
        completedTopics: 0,
        acceptedCount: 0,
        recommendedCount: 0,
      };
      existing.totalTopics += 1;
      if (status === 'completed') existing.completedTopics += 1;
      if (status === 'accepted') existing.acceptedCount += 1;
      if (status === 'recommended') existing.recommendedCount += 1;
      bySubjectMap.set(subjectName, existing);
    }

    res.json({
      recommendations: rows.map(mapRevisionRow),
      subjectProgress: Array.from(bySubjectMap.values()).sort((a, b) => a.subjectName.localeCompare(b.subjectName)),
      disclaimer:
        'Revision suggestions are derived solely from your recorded grades, SmartMark feedback, study topics, and personal goals. They remain separate from official marks.',
    });
  });

  app.post('/api/revision/generate', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const nowIso = new Date().toISOString();
    const existingKeys = new Set(
      (
        db
          .prepare(
            `SELECT source_kind, source_id, LOWER(subject_name) AS s, LOWER(topic_name) AS t
             FROM revision_recommendations
             WHERE student_id = ?`,
          )
          .all(user.id) as Array<{ source_kind: string; source_id: string | null; s: string; t: string }>
      ).map((r) => `${r.source_kind}|${r.source_id ?? ''}|${r.s}|${r.t}`),
    );

    const insertStmt = db.prepare(
      `INSERT INTO revision_recommendations (
         id, student_id, source_kind, source_id, subject_name, topic_name,
         reason, suggested_minutes, priority, status, due_date, is_goal, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'recommended', ?, 0, ?, ?)`,
    );

    let createdCount = 0;

    // A. Released SmartMark submissions with < 75% marks or missed questions (never provisional leaks of teacher notes)
    const smResults = db
      .prepare(
        `SELECT s.id AS sub_id, s.assignment_id, s.official_total_marks, s.max_marks, s.percentage,
                a.title, c.name AS classroom_name, c.subject
         FROM smartmark_submissions s
         INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
         INNER JOIN classrooms c ON c.id = a.classroom_id
         WHERE s.student_id = ?
           AND s.status IN ('auto_marked', 'teacher_reviewed')
           AND s.is_provisional = 0
           AND s.max_marks > 0
         ORDER BY s.submitted_at DESC
         LIMIT 20`,
      )
      .all(user.id) as Array<{
      sub_id: string;
      assignment_id: string;
      official_total_marks: number | null;
      max_marks: number;
      percentage: number | null;
      title: string;
      classroom_name: string;
      subject: string | null;
    }>;

    for (const sm of smResults) {
      const pct =
        typeof sm.percentage === 'number'
          ? sm.percentage
          : sm.official_total_marks !== null
            ? (sm.official_total_marks / sm.max_marks) * 100
            : null;
      if (pct === null || pct >= 80) continue;

      const missedQuestions = db
        .prepare(
          `SELECT question_label, official_feedback, auto_feedback
           FROM smartmark_question_results
           WHERE submission_id = ? AND is_correct = 0
           ORDER BY order_index ASC
           LIMIT 2`,
        )
        .all(sm.sub_id) as Array<{ question_label: string; official_feedback: string; auto_feedback: string | null }>;

      const subjectName = (sm.subject?.trim() || sm.classroom_name).slice(0, 80);
      const topicSuffix =
        missedQuestions.length > 0 ? ` (${missedQuestions.map((q) => q.question_label).join(', ')})` : '';
      const topicName = `${sm.title}${topicSuffix}`.slice(0, 120);
      const key = `smartmark|${sm.assignment_id}|${subjectName.toLowerCase()}|${topicName.toLowerCase()}`;
      if (existingKeys.has(key)) continue;

      const roundedPct = Math.round(pct);
      const priority = roundedPct < 50 ? 'high' : 'normal';
      const suggestedMinutes = roundedPct < 50 ? 50 : 35;
      const reason = `Recorded SmartMark result: ${roundedPct}% on "${sm.title}". Review missed items and feedback.`;

      insertStmt.run(
        crypto.randomUUID(),
        user.id,
        'smartmark',
        sm.assignment_id,
        subjectName,
        topicName,
        reason,
        suggestedMinutes,
        priority,
        null,
        nowIso,
        nowIso,
      );
      existingKeys.add(key);
      createdCount += 1;
    }

    // B. Released Classroom Exams below 80%
    const examRows = db
      .prepare(
        `SELECT e.id, e.title, e.subject, e.total_marks, s.total_marks_awarded, c.name AS classroom_name, c.subject AS cls_subject
         FROM exam_submissions s
         INNER JOIN exams e ON e.id = s.exam_id
         INNER JOIN classrooms c ON c.id = e.classroom_id
         WHERE s.student_id = ?
           AND e.results_released = 1
           AND s.status = 'graded'
           AND e.total_marks > 0
           AND s.total_marks_awarded IS NOT NULL
         ORDER BY s.graded_at DESC
         LIMIT 15`,
      )
      .all(user.id) as Array<{
      id: string;
      title: string;
      subject: string | null;
      total_marks: number;
      total_marks_awarded: number;
      classroom_name: string;
      cls_subject: string | null;
    }>;

    for (const ex of examRows) {
      const pct = (ex.total_marks_awarded / ex.total_marks) * 100;
      if (pct >= 80) continue;
      const subjectName = (ex.subject?.trim() || ex.cls_subject?.trim() || ex.classroom_name).slice(0, 80);
      const topicName = `Review: ${ex.title}`.slice(0, 120);
      const key = `exam|${ex.id}|${subjectName.toLowerCase()}|${topicName.toLowerCase()}`;
      if (existingKeys.has(key)) continue;

      const roundedPct = Math.round(pct);
      insertStmt.run(
        crypto.randomUUID(),
        user.id,
        'exam',
        ex.id,
        subjectName,
        topicName,
        `Released exam score: ${ex.total_marks_awarded}/${ex.total_marks} (${roundedPct}%). Suggested targeted revision session.`,
        roundedPct < 50 ? 50 : 35,
        roundedPct < 50 ? 'high' : 'normal',
        null,
        nowIso,
        nowIso,
      );
      existingKeys.add(key);
      createdCount += 1;
    }

    // C. Marked Classroom Homework below 80%
    const hwRows = db
      .prepare(
        `SELECT a.id, a.title, a.max_marks, s.marks_awarded, c.name AS classroom_name, c.subject
         FROM homework_submissions s
         INNER JOIN homework_assignments a ON a.id = s.assignment_id
         INNER JOIN classrooms c ON c.id = a.classroom_id
         WHERE s.student_id = ?
           AND s.status = 'marked'
           AND a.max_marks > 0
           AND s.marks_awarded IS NOT NULL
         ORDER BY s.graded_at DESC
         LIMIT 15`,
      )
      .all(user.id) as Array<{
      id: string;
      title: string;
      max_marks: number;
      marks_awarded: number;
      classroom_name: string;
      subject: string | null;
    }>;

    for (const hw of hwRows) {
      const pct = (hw.marks_awarded / hw.max_marks) * 100;
      if (pct >= 80) continue;
      const subjectName = (hw.subject?.trim() || hw.classroom_name).slice(0, 80);
      const topicName = `Practice: ${hw.title}`.slice(0, 120);
      const key = `homework|${hw.id}|${subjectName.toLowerCase()}|${topicName.toLowerCase()}`;
      if (existingKeys.has(key)) continue;

      const roundedPct = Math.round(pct);
      insertStmt.run(
        crypto.randomUUID(),
        user.id,
        'homework',
        hw.id,
        subjectName,
        topicName,
        `Marked homework result: ${hw.marks_awarded}/${hw.max_marks} (${roundedPct}%). Review teacher feedback.`,
        30,
        roundedPct < 50 ? 'high' : 'normal',
        null,
        nowIso,
        nowIso,
      );
      existingKeys.add(key);
      createdCount += 1;
    }

    // D. Uncompleted study plan topics
    const planTopics = db
      .prepare(
        `SELECT t.id, t.topic_name, s.subject_name
         FROM study_plan_topics t
         INNER JOIN study_plan_subjects s ON s.id = t.subject_id
         INNER JOIN study_plans p ON p.id = t.plan_id
         WHERE t.user_id = ?
           AND t.is_completed = 0
           AND p.status IN ('draft', 'approved')
         ORDER BY t.sort_order ASC
         LIMIT 6`,
      )
      .all(user.id) as Array<{ id: string; topic_name: string; subject_name: string }>;

    for (const pt of planTopics) {
      const subjectName = pt.subject_name.slice(0, 80);
      const topicName = pt.topic_name.slice(0, 120);
      const key = `study_plan|${pt.id}|${subjectName.toLowerCase()}|${topicName.toLowerCase()}`;
      if (existingKeys.has(key)) continue;
      insertStmt.run(
        crypto.randomUUID(),
        user.id,
        'study_plan',
        pt.id,
        subjectName,
        topicName,
        `Upcoming topic from your saved study plan (${subjectName}).`,
        40,
        'normal',
        null,
        nowIso,
        nowIso,
      );
      existingKeys.add(key);
      createdCount += 1;
    }

    const updatedRows = db
      .prepare(
        `SELECT * FROM revision_recommendations
         WHERE student_id = ?
         ORDER BY
           CASE status WHEN 'accepted' THEN 0 WHEN 'recommended' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
           CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
           updated_at DESC`,
      )
      .all(user.id) as Array<Record<string, unknown>>;

    res.json({
      createdCount,
      recommendations: updatedRows.map(mapRevisionRow),
    });
  });

  app.post('/api/revision/goals', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const subjectName = sanitizeText(req.body?.subjectName, 80);
    const topicName = sanitizeText(req.body?.topicName, 120);
    const studentNotes = sanitizeText(req.body?.studentNotes, 500);
    const dueDate = req.body?.dueDate && isValidDateKey(req.body.dueDate) ? String(req.body.dueDate) : null;
    const rawMinutes = Number(req.body?.suggestedMinutes ?? 40);
    const suggestedMinutes = Number.isFinite(rawMinutes)
      ? Math.max(10, Math.min(240, Math.round(rawMinutes)))
      : 40;
    const rawPriority = req.body?.priority;
    const priority = rawPriority === 'high' || rawPriority === 'low' ? rawPriority : 'normal';

    if (!subjectName || !topicName) {
      res.status(400).json({ error: 'Please enter both a subject and a topic.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO revision_recommendations (
         id, student_id, source_kind, source_id, subject_name, topic_name,
         reason, suggested_minutes, priority, status, due_date, student_notes, is_goal, created_at, updated_at
       ) VALUES (?, ?, 'student_goal', NULL, ?, ?, ?, ?, ?, 'accepted', ?, ?, 1, ?, ?)`,
    ).run(
      id,
      user.id,
      subjectName,
      topicName,
      'Student-entered revision goal.',
      suggestedMinutes,
      priority,
      dueDate,
      studentNotes || null,
      nowIso,
      nowIso,
    );

    const row = db.prepare('SELECT * FROM revision_recommendations WHERE id = ?').get(id) as Record<string, unknown>;
    res.status(201).json({ recommendation: mapRevisionRow(row) });
  });

  app.patch('/api/revision/recommendations/:id', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const id = req.params.id;
    const existing = db
      .prepare('SELECT * FROM revision_recommendations WHERE id = ? AND student_id = ?')
      .get(id, user.id) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Revision item not found.' });
      return;
    }

    const status =
      req.body?.status === 'recommended' ||
      req.body?.status === 'accepted' ||
      req.body?.status === 'rejected' ||
      req.body?.status === 'completed'
        ? String(req.body.status)
        : String(existing.status);
    const subjectName = req.body?.subjectName !== undefined
      ? sanitizeText(req.body.subjectName, 80) || String(existing.subject_name)
      : String(existing.subject_name);
    const topicName = req.body?.topicName !== undefined
      ? sanitizeText(req.body.topicName, 120) || String(existing.topic_name)
      : String(existing.topic_name);
    const studentNotes = req.body?.studentNotes !== undefined
      ? sanitizeText(req.body.studentNotes, 500) || null
      : (existing.student_notes ? String(existing.student_notes) : null);
    const dueDate =
      req.body?.dueDate === null
        ? null
        : isValidDateKey(req.body?.dueDate)
          ? String(req.body.dueDate)
          : (existing.due_date ? String(existing.due_date) : null);
    const suggestedMinutes =
      req.body?.suggestedMinutes !== undefined && Number.isFinite(Number(req.body.suggestedMinutes))
        ? Math.max(10, Math.min(240, Math.round(Number(req.body.suggestedMinutes))))
        : Number(existing.suggested_minutes ?? 40);

    let plannerTaskId = existing.planner_task_id ? String(existing.planner_task_id) : null;
    const scheduleDate = isValidDateKey(req.body?.addToPlannerDate) ? String(req.body.addToPlannerDate) : null;

    if (scheduleDate && !plannerTaskId) {
      const taskId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO planner_tasks (
           id, user_id, task_date, title, notes, category, start_time,
           duration_minutes, is_required, is_completed, source_type, source_id,
           classroom_id, sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'study', NULL, ?, 0, 0, 'personal', NULL, NULL, 99, ?, ?)`,
      ).run(
        taskId,
        user.id,
        scheduleDate,
        `Revise: ${subjectName} — ${topicName}`.slice(0, 140),
        studentNotes || String(existing.reason),
        suggestedMinutes,
        nowIso,
        nowIso,
      );
      plannerTaskId = taskId;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE revision_recommendations
       SET status = ?, subject_name = ?, topic_name = ?, student_notes = ?,
           due_date = ?, suggested_minutes = ?, planner_task_id = ?, updated_at = ?
       WHERE id = ? AND student_id = ?`,
    ).run(status, subjectName, topicName, studentNotes, dueDate, suggestedMinutes, plannerTaskId, nowIso, id, user.id);

    const updated = db.prepare('SELECT * FROM revision_recommendations WHERE id = ?').get(id) as Record<string, unknown>;
    res.json({ recommendation: mapRevisionRow(updated) });
  });

  app.delete('/api/revision/recommendations/:id', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;
    const result = db
      .prepare('DELETE FROM revision_recommendations WHERE id = ? AND student_id = ?')
      .run(req.params.id, user.id);
    if (Number(result.changes ?? 0) === 0) {
      res.status(404).json({ error: 'Revision item not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  // ─── 3. SMART DEADLINE CALENDAR (unified & deduplicated in existing Planner) ─
  app.get('/api/planner/deadline-calendar', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const start = typeof req.query.start === 'string' ? req.query.start : '';
    const end = typeof req.query.end === 'string' ? req.query.end : '';
    if (!isValidDateKey(start) || !isValidDateKey(end) || end < start) {
      res.status(400).json({ error: 'Provide valid start and end YYYY-MM-DD dates.' });
      return;
    }

    const filterClassroomId = typeof req.query.classroomId === 'string' ? req.query.classroomId.trim() : '';
    const filterSubject = typeof req.query.subject === 'string' ? req.query.subject.trim().toLowerCase() : '';

    const classrooms = db
      .prepare(
        `SELECT c.id, c.name, c.subject
         FROM classrooms c
         INNER JOIN classroom_members m ON m.classroom_id = c.id
         WHERE m.user_id = ? AND m.role = 'student'
         ORDER BY c.name ASC`,
      )
      .all(user.id) as Array<{ id: string; name: string; subject: string | null }>;

    const items: Array<{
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
    }> = [];

    const dedupeKeys = new Set<string>();

    // First collect planner tasks (preserving link dedupe keys for classroom items)
    const plannerRows = db
      .prepare(
        `SELECT t.*, c.name AS classroom_name, c.subject AS classroom_subject
         FROM planner_tasks t
         LEFT JOIN classrooms c ON c.id = t.classroom_id
         WHERE t.user_id = ? AND t.task_date >= ? AND t.task_date <= ?
         ORDER BY t.task_date ASC, t.start_time ASC, t.sort_order ASC`,
      )
      .all(user.id, start, end) as Array<Record<string, unknown>>;

    for (const row of plannerRows) {
      const sourceType = String(row.source_type);
      const sourceId = row.source_id ? String(row.source_id) : String(row.id);
      const clsId = row.classroom_id ? String(row.classroom_id) : null;
      const subj = row.classroom_subject ? String(row.classroom_subject) : null;

      if (sourceType === 'classroom_homework' && row.source_id) {
        dedupeKeys.add(`homework:${sourceId}`);
      } else if (sourceType === 'classroom_exam' && row.source_id) {
        dedupeKeys.add(`exam:${sourceId}`);
      }

      if (filterClassroomId && clsId !== filterClassroomId) continue;
      if (filterSubject && !(subj ?? '').toLowerCase().includes(filterSubject)) continue;

      items.push({
        id: `pt:${String(row.id)}`,
        sourceType: 'planner_task',
        sourceId: String(row.id),
        date: String(row.task_date),
        time: row.start_time ? String(row.start_time) : null,
        title: String(row.title),
        subject: subj,
        classroomId: clsId,
        classroomName: row.classroom_name ? String(row.classroom_name) : null,
        category: String(row.category),
        status: Number(row.is_completed) === 1 ? 'completed' : 'scheduled',
        isCompleted: Number(row.is_completed) === 1,
        isRequired: Number(row.is_required) === 1,
        durationMinutes: row.duration_minutes ? Number(row.duration_minutes) : null,
        navTarget: { screen: 'planner', itemId: String(row.id) },
      });
    }

    // Classroom Homework deadlines
    const hwRows = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.title, a.due_at, c.name AS classroom_name, c.subject,
                s.status AS sub_status
         FROM homework_assignments a
         INNER JOIN classroom_members m ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = a.classroom_id
         LEFT JOIN homework_submissions s ON s.assignment_id = a.id AND s.student_id = ?
         WHERE a.due_at IS NOT NULL
           AND substr(a.due_at, 1, 10) >= ? AND substr(a.due_at, 1, 10) <= ?`,
      )
      .all(user.id, user.id, start, end) as Array<Record<string, unknown>>;

    for (const hw of hwRows) {
      const key = `homework:${String(hw.id)}`;
      if (dedupeKeys.has(key)) continue;
      dedupeKeys.add(key);

      const clsId = String(hw.classroom_id);
      const subj = hw.subject ? String(hw.subject) : null;
      if (filterClassroomId && clsId !== filterClassroomId) continue;
      if (filterSubject && !(subj ?? '').toLowerCase().includes(filterSubject)) continue;

      const subStatus = hw.sub_status ? String(hw.sub_status) : 'pending';
      items.push({
        id: `hw:${String(hw.id)}`,
        sourceType: 'homework',
        sourceId: String(hw.id),
        date: String(hw.due_at).slice(0, 10),
        time: String(hw.due_at).length >= 16 ? String(hw.due_at).slice(11, 16) : null,
        title: String(hw.title),
        subject: subj,
        classroomId: clsId,
        classroomName: String(hw.classroom_name),
        category: 'homework',
        status: subStatus,
        isCompleted: subStatus === 'submitted' || subStatus === 'marked' || subStatus === 'under_review',
        isRequired: true,
        durationMinutes: null,
        navTarget: { screen: 'community', section: 'classrooms', classroomId: clsId, subtab: 'homework', itemId: String(hw.id) },
      });
    }

    // Classroom Exams
    const examRows = db
      .prepare(
        `SELECT e.id, e.classroom_id, e.title, e.subject, e.starts_at, e.ends_at, c.name AS classroom_name, c.subject AS cls_subject,
                s.status AS sub_status
         FROM exams e
         INNER JOIN classroom_members m ON m.classroom_id = e.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = e.classroom_id
         LEFT JOIN exam_submissions s ON s.exam_id = e.id AND s.student_id = ?
         WHERE COALESCE(e.starts_at, e.ends_at) IS NOT NULL
           AND substr(COALESCE(e.starts_at, e.ends_at), 1, 10) >= ?
           AND substr(COALESCE(e.starts_at, e.ends_at), 1, 10) <= ?`,
      )
      .all(user.id, user.id, start, end) as Array<Record<string, unknown>>;

    for (const ex of examRows) {
      const key = `exam:${String(ex.id)}`;
      if (dedupeKeys.has(key)) continue;
      dedupeKeys.add(key);

      const dateRaw = String(ex.starts_at ?? ex.ends_at);
      const clsId = String(ex.classroom_id);
      const subj = ex.subject ? String(ex.subject) : ex.cls_subject ? String(ex.cls_subject) : null;
      if (filterClassroomId && clsId !== filterClassroomId) continue;
      if (filterSubject && !(subj ?? '').toLowerCase().includes(filterSubject)) continue;

      const subStatus = ex.sub_status ? String(ex.sub_status) : 'upcoming';
      items.push({
        id: `ex:${String(ex.id)}`,
        sourceType: 'exam',
        sourceId: String(ex.id),
        date: dateRaw.slice(0, 10),
        time: dateRaw.length >= 16 ? dateRaw.slice(11, 16) : null,
        title: String(ex.title),
        subject: subj,
        classroomId: clsId,
        classroomName: String(ex.classroom_name),
        category: 'exam',
        status: subStatus,
        isCompleted: subStatus === 'submitted' || subStatus === 'graded',
        isRequired: true,
        durationMinutes: null,
        navTarget: { screen: 'community', section: 'classrooms', classroomId: clsId, subtab: 'exams', itemId: String(ex.id) },
      });
    }

    // SmartMark Assignments (MCQ, Theoretical, File)
    const smRows = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.assignment_type, a.title, a.due_at, a.starts_at,
                c.name AS classroom_name, c.subject, s.status AS sub_status
         FROM smartmark_assignments a
         INNER JOIN classroom_members m ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = a.classroom_id
         LEFT JOIN smartmark_submissions s ON s.assignment_id = a.id AND s.student_id = ?
         WHERE COALESCE(a.due_at, a.starts_at) IS NOT NULL
           AND substr(COALESCE(a.due_at, a.starts_at), 1, 10) >= ?
           AND substr(COALESCE(a.due_at, a.starts_at), 1, 10) <= ?`,
      )
      .all(user.id, user.id, start, end) as Array<Record<string, unknown>>;

    for (const sm of smRows) {
      const dateRaw = String(sm.due_at ?? sm.starts_at);
      const clsId = String(sm.classroom_id);
      const subj = sm.subject ? String(sm.subject) : null;
      if (filterClassroomId && clsId !== filterClassroomId) continue;
      if (filterSubject && !(subj ?? '').toLowerCase().includes(filterSubject)) continue;

      const subStatus = sm.sub_status ? String(sm.sub_status) : 'pending';
      const isExam = sm.assignment_type === 'mcq' || sm.assignment_type === 'theoretical';
      items.push({
        id: `sm:${String(sm.id)}`,
        sourceType: 'smartmark',
        sourceId: String(sm.id),
        date: dateRaw.slice(0, 10),
        time: dateRaw.length >= 16 ? dateRaw.slice(11, 16) : null,
        title: String(sm.title),
        subject: subj,
        classroomId: clsId,
        classroomName: String(sm.classroom_name),
        category: isExam ? 'exam' : 'homework',
        status: subStatus,
        isCompleted: Boolean(sm.sub_status),
        isRequired: true,
        durationMinutes: null,
        navTarget: {
          screen: 'community',
          section: 'classrooms',
          classroomId: clsId,
          subtab: isExam ? 'exams' : 'homework',
          itemId: String(sm.id),
        },
      });
    }

    items.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99'));

    const subjectSet = new Set<string>();
    for (const c of classrooms) {
      if (c.subject?.trim()) subjectSet.add(c.subject.trim());
    }

    res.json({
      start,
      end,
      items,
      classrooms,
      subjects: Array.from(subjectSet).sort((a, b) => a.localeCompare(b)),
    });
  });

  // ─── 4. OFFLINE SYNC QUEUE (idempotent batch sync, never fakes submission) ─
  app.post('/api/offline/sync', (req, res) => {
    const user = requireStudent(deps, req, res);
    if (!user) return;

    const ops = Array.isArray(req.body?.operations) ? req.body.operations.slice(0, 50) : [];
    const results: Array<{
      clientOpId: string;
      status: 'synced' | 'duplicate' | 'conflict' | 'error';
      message?: string;
      serverId?: string;
    }> = [];

    const checkReceiptStmt = db.prepare(
      'SELECT result_json FROM offline_sync_receipts WHERE user_id = ? AND client_op_id = ?',
    );
    const insertReceiptStmt = db.prepare(
      `INSERT INTO offline_sync_receipts (user_id, client_op_id, op_type, result_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );

    for (const rawOp of ops) {
      const clientOpId = typeof rawOp?.clientOpId === 'string' ? rawOp.clientOpId.trim().slice(0, 120) : '';
      const opType = typeof rawOp?.type === 'string' ? rawOp.type : '';
      const payload = rawOp?.payload && typeof rawOp.payload === 'object' ? rawOp.payload : {};

      if (!clientOpId || !opType) {
        results.push({ clientOpId: clientOpId || 'unknown', status: 'error', message: 'Invalid operation payload.' });
        continue;
      }

      const prevReceipt = checkReceiptStmt.get(user.id, clientOpId) as { result_json: string } | undefined;
      if (prevReceipt) {
        let serverId: string | undefined;
        try {
          serverId = (JSON.parse(prevReceipt.result_json) as { serverId?: string }).serverId;
        } catch {
          serverId = undefined;
        }
        results.push({ clientOpId, status: 'duplicate', serverId, message: 'Already synced.' });
        continue;
      }

      try {
        const nowIso = new Date().toISOString();
        if (opType === 'planner_create_task') {
          const taskDate = isValidDateKey(payload.taskDate) ? String(payload.taskDate) : toDateKeyUtc(new Date());
          const title = sanitizeText(payload.title, 140);
          if (!title) {
            results.push({ clientOpId, status: 'error', message: 'Task title is required.' });
            continue;
          }
          const notes = sanitizeText(payload.notes, 800) || null;
          const validCat = ['study', 'homework', 'exam', 'goal', 'break', 'personal'].includes(String(payload.category))
            ? String(payload.category)
            : 'study';
          const taskId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO planner_tasks (
               id, user_id, task_date, title, notes, category, start_time,
               duration_minutes, is_required, is_completed, source_type, sort_order, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'personal', 50, ?, ?)`,
          ).run(
            taskId,
            user.id,
            taskDate,
            title,
            notes,
            validCat,
            typeof payload.startTime === 'string' && /^\d{2}:\d{2}$/.test(payload.startTime) ? payload.startTime : null,
            Number.isFinite(Number(payload.durationMinutes))
              ? Math.max(1, Math.min(720, Math.round(Number(payload.durationMinutes))))
              : null,
            payload.isRequired === false ? 0 : 1,
            nowIso,
            nowIso,
          );
          const resultObj = { serverId: taskId };
          insertReceiptStmt.run(user.id, clientOpId, opType, JSON.stringify(resultObj), nowIso);
          results.push({ clientOpId, status: 'synced', serverId: taskId });
        } else if (opType === 'planner_toggle_task') {
          const taskId = typeof payload.taskId === 'string' ? payload.taskId : '';
          const existing = db
            .prepare('SELECT id, updated_at, is_completed FROM planner_tasks WHERE id = ? AND user_id = ?')
            .get(taskId, user.id) as { id: string; updated_at: string; is_completed: number } | undefined;
          if (!existing) {
            results.push({ clientOpId, status: 'conflict', message: 'Task no longer exists on server.' });
            continue;
          }
          if (typeof payload.baseUpdatedAt === 'string' && payload.baseUpdatedAt < existing.updated_at) {
            results.push({
              clientOpId,
              status: 'conflict',
              serverId: taskId,
              message: 'Task was updated elsewhere while you were offline.',
            });
            continue;
          }
          const completed = payload.isCompleted ? 1 : 0;
          db.prepare(
            'UPDATE planner_tasks SET is_completed = ?, completed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          ).run(completed, completed ? nowIso : null, nowIso, taskId, user.id);
          insertReceiptStmt.run(user.id, clientOpId, opType, JSON.stringify({ serverId: taskId }), nowIso);
          results.push({ clientOpId, status: 'synced', serverId: taskId });
        } else if (opType === 'revision_update_status') {
          const recId = typeof payload.recommendationId === 'string' ? payload.recommendationId : '';
          const nextStatus = String(payload.status ?? '');
          if (!['recommended', 'accepted', 'rejected', 'completed'].includes(nextStatus)) {
            results.push({ clientOpId, status: 'error', message: 'Invalid revision status.' });
            continue;
          }
          const updated = db
            .prepare(
              'UPDATE revision_recommendations SET status = ?, updated_at = ? WHERE id = ? AND student_id = ?',
            )
            .run(nextStatus, nowIso, recId, user.id);
          if (Number(updated.changes ?? 0) === 0) {
            results.push({ clientOpId, status: 'conflict', message: 'Revision item not found.' });
            continue;
          }
          insertReceiptStmt.run(user.id, clientOpId, opType, JSON.stringify({ serverId: recId }), nowIso);
          results.push({ clientOpId, status: 'synced', serverId: recId });
        } else {
          results.push({
            clientOpId,
            status: 'error',
            message: 'Unsupported offline operation. Assignment submissions require an active internet connection.',
          });
        }
      } catch (err) {
        results.push({
          clientOpId,
          status: 'error',
          message: err instanceof Error ? err.message : 'Sync failed.',
        });
      }
    }

    res.json({ results });
  });
}
