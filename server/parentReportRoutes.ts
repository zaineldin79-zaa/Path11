import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import { LOW_MARK_THRESHOLD_PERCENT, isParentApprovedForStudent } from './parentHelpers.ts';
import { createNotification } from './notifications.ts';

interface Deps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function getMondayOfWeek(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function addDays(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function requireParent(deps: Deps, req: Request, res: Response): UserRecord | null {
  const user = deps.getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return null;
  }
  if (user.user_type !== 'parent') {
    res.status(403).json({ error: 'Weekly reports are available for Parent accounts only.' });
    return null;
  }
  return user;
}

function buildWeeklyReportSnapshot(parentId: string, studentId: string, weekStart: string) {
  const weekEnd = addDays(weekStart, 6);
  const startIso = `${weekStart}T00:00:00.000Z`;
  const endIso = `${weekEnd}T23:59:59.999Z`;

  const child = db
    .prepare('SELECT id, display_name, username, created_at FROM users WHERE id = ?')
    .get(studentId) as { id: string; display_name: string | null; username: string; created_at: string } | undefined;

  const accountCreatedDate = child?.created_at?.slice(0, 10) ?? weekStart;
  const isBeforeTracking = weekEnd < accountCreatedDate;

  // Released official results in this week (NEVER includes provisional or private items)
  const smResults = db
    .prepare(
      `SELECT a.id, a.title, s.official_total_marks, s.max_marks, s.percentage, s.submitted_at,
              c.name AS classroom_name, c.subject
       FROM smartmark_submissions s
       INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
       INNER JOIN classrooms c ON c.id = a.classroom_id
       WHERE s.student_id = ?
         AND s.status IN ('auto_marked', 'teacher_reviewed')
         AND s.is_provisional = 0
         AND s.submitted_at >= ? AND s.submitted_at <= ?
       ORDER BY s.submitted_at DESC`,
    )
    .all(studentId, startIso, endIso) as Array<{
    id: string;
    title: string;
    official_total_marks: number | null;
    max_marks: number;
    percentage: number | null;
    submitted_at: string;
    classroom_name: string;
    subject: string | null;
  }>;

  const hwResults = db
    .prepare(
      `SELECT h.id, h.title, s.marks_awarded, h.max_marks, s.graded_at, c.name AS classroom_name, c.subject
       FROM homework_submissions s
       INNER JOIN homework_assignments h ON h.id = s.assignment_id
       INNER JOIN classrooms c ON c.id = h.classroom_id
       WHERE s.student_id = ?
         AND s.status = 'marked'
         AND s.graded_at >= ? AND s.graded_at <= ?
         AND h.max_marks > 0
       ORDER BY s.graded_at DESC`,
    )
    .all(studentId, startIso, endIso) as Array<{
    id: string;
    title: string;
    marks_awarded: number | null;
    max_marks: number;
    graded_at: string;
    classroom_name: string;
    subject: string | null;
  }>;

  const examResults = db
    .prepare(
      `SELECT e.id, e.title, s.total_marks_awarded, e.total_marks, s.graded_at, c.name AS classroom_name, COALESCE(e.subject, c.subject) AS subject
       FROM exam_submissions s
       INNER JOIN exams e ON e.id = s.exam_id
       INNER JOIN classrooms c ON c.id = e.classroom_id
       WHERE s.student_id = ?
         AND e.results_released = 1
         AND s.status = 'graded'
         AND s.graded_at >= ? AND s.graded_at <= ?
         AND e.total_marks > 0
       ORDER BY s.graded_at DESC`,
    )
    .all(studentId, startIso, endIso) as Array<{
    id: string;
    title: string;
    total_marks_awarded: number | null;
    total_marks: number;
    graded_at: string;
    classroom_name: string;
    subject: string | null;
  }>;

  const officialResults: Array<{
    kind: 'smartmark' | 'homework' | 'exam';
    title: string;
    subject: string;
    marksEarned: number;
    maxMarks: number;
    percentage: number;
    date: string;
  }> = [];

  for (const r of smResults) {
    if (r.official_total_marks === null || r.max_marks <= 0) continue;
    const pct = Math.round(typeof r.percentage === 'number' ? r.percentage : (r.official_total_marks / r.max_marks) * 100);
    officialResults.push({
      kind: 'smartmark',
      title: r.title,
      subject: r.subject?.trim() || r.classroom_name,
      marksEarned: r.official_total_marks,
      maxMarks: r.max_marks,
      percentage: pct,
      date: r.submitted_at,
    });
  }
  for (const r of hwResults) {
    if (r.marks_awarded === null || r.max_marks <= 0) continue;
    officialResults.push({
      kind: 'homework',
      title: r.title,
      subject: r.subject?.trim() || r.classroom_name,
      marksEarned: r.marks_awarded,
      maxMarks: r.max_marks,
      percentage: Math.round((r.marks_awarded / r.max_marks) * 100),
      date: r.graded_at,
    });
  }
  for (const r of examResults) {
    if (r.total_marks_awarded === null || r.total_marks <= 0) continue;
    officialResults.push({
      kind: 'exam',
      title: r.title,
      subject: r.subject?.trim() || r.classroom_name,
      marksEarned: r.total_marks_awarded,
      maxMarks: r.total_marks,
      percentage: Math.round((r.total_marks_awarded / r.total_marks) * 100),
      date: r.graded_at,
    });
  }

  const averagePercentage =
    officialResults.length > 0
      ? Math.round(officialResults.reduce((s, r) => s + r.percentage, 0) / officialResults.length)
      : null;

  // Genuine study activity totals (no private planner task titles or notes exposed)
  const focusAgg = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(actual_focus_seconds), 0) AS seconds,
              COUNT(DISTINCT session_date) AS active_days
       FROM study_focus_sessions
       WHERE user_id = ? AND status = 'completed'
         AND session_date >= ? AND session_date <= ?`,
    )
    .get(studentId, weekStart, weekEnd) as { sessions: number; seconds: number; active_days: number };

  const taskAgg = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END), 0) AS completed
       FROM planner_tasks
       WHERE user_id = ? AND task_date >= ? AND task_date <= ?`,
    )
    .get(studentId, weekStart, weekEnd) as { total: number; completed: number };

  // Top-3 / Earned achievements during the week
  const topThreeRows = db
    .prepare(
      `SELECT leaderboard_name, rank_position, points, achieved_at
       FROM parent_top_three_achievements
       WHERE parent_id = ? AND student_id = ?
         AND achieved_at >= ? AND achieved_at <= ?
       ORDER BY achieved_at DESC`,
    )
    .all(parentId, studentId, startIso, endIso) as Array<{
    leaderboard_name: string;
    rank_position: number;
    points: number;
    achieved_at: string;
  }>;

  const badgeRows = db
    .prepare(
      `SELECT title_en, title_ar, category, unlocked_at
       FROM user_achievements
       WHERE user_id = ? AND unlocked_at >= ? AND unlocked_at <= ?
       ORDER BY unlocked_at DESC`,
    )
    .all(studentId, startIso, endIso) as Array<{
    title_en: string;
    title_ar: string;
    category: string;
    unlocked_at: string;
  }>;

  // Calm, factual alerts (official <50% + upcoming deadlines in next 7 days)
  const below50Results = officialResults.filter((r) => r.percentage < LOW_MARK_THRESHOLD_PERCENT);
  const nowIso = new Date().toISOString();
  const plus7Iso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const upcomingHw = db
    .prepare(
      `SELECT h.title, h.due_at, c.name AS classroom_name
       FROM homework_assignments h
       INNER JOIN classroom_members m ON m.classroom_id = h.classroom_id AND m.user_id = ? AND m.role = 'student'
       INNER JOIN classrooms c ON c.id = h.classroom_id
       LEFT JOIN homework_submissions s ON s.assignment_id = h.id AND s.student_id = ?
       WHERE h.due_at IS NOT NULL AND h.due_at >= ? AND h.due_at <= ?
         AND (s.status IS NULL OR s.status = 'in_progress')
       ORDER BY h.due_at ASC LIMIT 5`,
    )
    .all(studentId, studentId, nowIso, plus7Iso) as Array<{ title: string; due_at: string; classroom_name: string }>;

  const upcomingExams = db
    .prepare(
      `SELECT e.title, e.starts_at, c.name AS classroom_name
       FROM exams e
       INNER JOIN classroom_members m ON m.classroom_id = e.classroom_id AND m.user_id = ? AND m.role = 'student'
       INNER JOIN classrooms c ON c.id = e.classroom_id
       LEFT JOIN exam_submissions s ON s.exam_id = e.id AND s.student_id = ?
       WHERE e.starts_at IS NOT NULL AND e.starts_at >= ? AND e.starts_at <= ?
         AND s.id IS NULL
       ORDER BY e.starts_at ASC LIMIT 5`,
    )
    .all(studentId, studentId, nowIso, plus7Iso) as Array<{ title: string; starts_at: string; classroom_name: string }>;

  const studyMinutes = Math.round(Number(focusAgg.seconds ?? 0) / 60);
  const dataStatus: 'no_data' | 'zero_activity' | 'active' = isBeforeTracking
    ? 'no_data'
    : officialResults.length === 0 && studyMinutes === 0 && Number(taskAgg.completed ?? 0) === 0
      ? 'zero_activity'
      : 'active';

  return {
    studentId,
    studentName: child?.display_name?.trim() || child?.username || 'Student',
    weekStart,
    weekEnd,
    generatedAt: new Date().toISOString(),
    dataStatus,
    academicProgress: {
      releasedResultsCount: officialResults.length,
      averagePercentage,
      results: officialResults,
    },
    studyActivity: {
      completedFocusSessions: Number(focusAgg.sessions ?? 0),
      totalFocusMinutes: studyMinutes,
      activeStudyDays: Number(focusAgg.active_days ?? 0),
      completedTasks: Number(taskAgg.completed ?? 0),
      plannedTasks: Number(taskAgg.total ?? 0),
    },
    achievements: {
      topThree: topThreeRows.map((t) => ({
        leaderboardName: t.leaderboard_name,
        rankPosition: t.rank_position,
        points: t.points,
        achievedAt: t.achieved_at,
      })),
      badges: badgeRows.map((b) => ({
        titleEn: b.title_en,
        titleAr: b.title_ar,
        category: b.category,
        unlockedAt: b.unlocked_at,
      })),
    },
    alerts: {
      belowThresholdCount: below50Results.length,
      belowThresholdItems: below50Results.map((r) => ({
        title: r.title,
        subject: r.subject,
        percentage: r.percentage,
        note: 'Official result below 50% — calm follow-up and revision recommended.',
      })),
      upcomingDeadlines: [
        ...upcomingHw.map((h) => ({
          kind: 'homework' as const,
          title: h.title,
          classroomName: h.classroom_name,
          dueAt: h.due_at,
        })),
        ...upcomingExams.map((e) => ({
          kind: 'exam' as const,
          title: e.title,
          classroomName: e.classroom_name,
          dueAt: e.starts_at,
        })),
      ],
    },
  };
}

export function registerParentReportRoutes(app: Express, deps: Deps): void {
  app.get('/api/parent/reports/weekly', (req, res) => {
    const parent = requireParent(deps, req, res);
    if (!parent) return;

    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : '';
    if (!studentId || !isParentApprovedForStudent(parent.id, studentId)) {
      res.status(403).json({ error: 'You are not authorized to view reports for this student.' });
      return;
    }

    const todayKey = new Date().toISOString().slice(0, 10);
    const rawWeekStart = typeof req.query.weekStart === 'string' ? req.query.weekStart.trim() : '';
    const weekStart = DATE_RE.test(rawWeekStart) ? getMondayOfWeek(rawWeekStart) : getMondayOfWeek(todayKey);
    const refresh = req.query.refresh === '1';

    const existing = db
      .prepare('SELECT id, snapshot_json, created_at FROM parent_weekly_reports WHERE parent_id = ? AND student_id = ? AND week_start = ?')
      .get(parent.id, studentId, weekStart) as { id: string; snapshot_json: string; created_at: string } | undefined;

    if (existing && !refresh) {
      res.json({
        reportId: existing.id,
        cached: true,
        report: JSON.parse(existing.snapshot_json),
      });
      return;
    }

    const snapshot = buildWeeklyReportSnapshot(parent.id, studentId, weekStart);
    const nowIso = new Date().toISOString();
    const reportId = existing?.id ?? crypto.randomUUID();

    db.prepare(
      `INSERT INTO parent_weekly_reports (id, parent_id, student_id, week_start, week_end, snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(parent_id, student_id, week_start) DO UPDATE SET
         snapshot_json = excluded.snapshot_json,
         created_at = excluded.created_at`,
    ).run(reportId, parent.id, studentId, weekStart, snapshot.weekEnd, JSON.stringify(snapshot), nowIso);

    // Connect cleanly to existing Parent Notification Centre (deduplicated per child + week)
    if (!existing) {
      createNotification({
        userId: parent.id,
        category: 'academic',
        preferenceKey: 'parentAcademicUpdates',
        title: `Weekly Report · ${snapshot.studentName}`,
        message:
          snapshot.dataStatus === 'no_data'
            ? `No tracked history yet for the week of ${weekStart}.`
            : snapshot.academicProgress.releasedResultsCount > 0
              ? `Weekly summary ready: ${snapshot.academicProgress.releasedResultsCount} official result(s), ${snapshot.studyActivity.totalFocusMinutes} min of completed focus.`
              : `Weekly summary ready: ${snapshot.studyActivity.totalFocusMinutes} min of completed focus and ${snapshot.studyActivity.completedTasks} completed tasks.`,
        dedupeKey: `p_weekly:${studentId}:${weekStart}`,
        refType: 'parent_weekly_report',
        refId: reportId,
        targetScreen: 'parent_dashboard',
        targetSection: `child:${studentId}`,
        targetSubtab: 'overview',
      });
    }

    res.json({ reportId, cached: false, report: snapshot });
  });

  app.get('/api/parent/reports/weekly/history', (req, res) => {
    const parent = requireParent(deps, req, res);
    if (!parent) return;

    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : '';
    if (!studentId || !isParentApprovedForStudent(parent.id, studentId)) {
      res.status(403).json({ error: 'You are not authorized to view reports for this student.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT id, week_start, week_end, snapshot_json, created_at
         FROM parent_weekly_reports
         WHERE parent_id = ? AND student_id = ?
         ORDER BY week_start DESC
         LIMIT 24`,
      )
      .all(parent.id, studentId) as Array<{
      id: string;
      week_start: string;
      week_end: string;
      snapshot_json: string;
      created_at: string;
    }>;

    res.json({
      history: rows.map((r) => {
        const parsed = JSON.parse(r.snapshot_json) as {
          dataStatus?: string;
          academicProgress?: { averagePercentage?: number | null; releasedResultsCount?: number };
          studyActivity?: { totalFocusMinutes?: number };
          alerts?: { belowThresholdCount?: number };
        };
        return {
          reportId: r.id,
          weekStart: r.week_start,
          weekEnd: r.week_end,
          createdAt: r.created_at,
          dataStatus: parsed.dataStatus ?? 'zero_activity',
          averagePercentage: parsed.academicProgress?.averagePercentage ?? null,
          releasedResultsCount: parsed.academicProgress?.releasedResultsCount ?? 0,
          totalFocusMinutes: parsed.studyActivity?.totalFocusMinutes ?? 0,
          belowThresholdCount: parsed.alerts?.belowThresholdCount ?? 0,
        };
      }),
    });
  });
}
