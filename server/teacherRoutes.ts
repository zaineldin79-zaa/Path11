import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';

interface TeacherRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const VALID_HOMEWORK_TYPES = new Set(['homework', 'written', 'practical']);
const VALID_EXAM_TYPES = new Set(['quiz', 'test', 'examination']);

function getTeacherClassrooms(userId: string) {
  return db
    .prepare(
      `SELECT
         c.id,
         c.name,
         c.subject,
         (SELECT COUNT(*) FROM classroom_members cm2 WHERE cm2.classroom_id = c.id) AS member_count,
         (SELECT COUNT(*) FROM classroom_members cm3 WHERE cm3.classroom_id = c.id AND cm3.role = 'student') AS student_count
       FROM classrooms c
       JOIN classroom_members cm ON cm.classroom_id = c.id
       WHERE cm.user_id = ? AND cm.role = 'teacher'
       ORDER BY c.updated_at DESC, c.created_at DESC`,
    )
    .all(userId) as Array<{
    id: string;
    name: string;
    subject: string | null;
    member_count: number;
    student_count: number;
  }>;
}

export function registerTeacherRoutes(app: Express, deps: TeacherRouteDeps): void {
  const { getAuthenticatedUser } = deps;

  app.get('/api/teacher/dashboard', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your teacher dashboard.' });
      return;
    }

    const classrooms = getTeacherClassrooms(user.id);
    const classroomIds = classrooms.map((c) => c.id);

    let totalStudents = 0;
    let pendingAssignments = 0;
    let upcomingExams = 0;
    const recentActivity: Array<{
      id: string;
      kind: 'student_joined' | 'submission_review' | 'exam_submission' | 'upcoming_exam' | 'announcement';
      title: string;
      subtitle: string;
      classroomId: string;
      classroomName: string;
      timestamp: string;
      targetTab: 'classes' | 'assignments';
      classroomTab: 'chat' | 'homework' | 'exams' | 'members';
      itemId: string | null;
    }> = [];

    if (classroomIds.length > 0) {
      const placeholders = classroomIds.map(() => '?').join(', ');
      const distinctStudents = db
        .prepare(
          `SELECT COUNT(DISTINCT user_id) AS c
           FROM classroom_members
           WHERE classroom_id IN (${placeholders}) AND role = 'student'`,
        )
        .get(...classroomIds) as { c: number } | undefined;
      totalStudents = Number(distinctStudents?.c ?? 0);

      const hwPending = db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM homework_submissions hs
           JOIN homework_assignments ha ON ha.id = hs.assignment_id
           WHERE ha.classroom_id IN (${placeholders}) AND hs.status IN ('submitted', 'under_review')`,
        )
        .get(...classroomIds) as { c: number } | undefined;

      const smPending = db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM smartmark_submissions ss
           JOIN smartmark_assignments sa ON sa.id = ss.assignment_id
           WHERE sa.classroom_id IN (${placeholders}) AND ss.is_provisional = 1`,
        )
        .get(...classroomIds) as { c: number } | undefined;

      pendingAssignments = Number(hwPending?.c ?? 0) + Number(smPending?.c ?? 0);

      const nowIso = new Date().toISOString();
      const legacyUpcoming = db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM exams
           WHERE classroom_id IN (${placeholders}) AND (starts_at IS NULL OR starts_at >= ?)`,
        )
        .get(...classroomIds, nowIso) as { c: number } | undefined;

      const smUpcoming = db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM smartmark_assignments
           WHERE classroom_id IN (${placeholders})
             AND assignment_type IN ('mcq', 'theoretical')
             AND (due_at IS NULL OR due_at >= ?)`,
        )
        .get(...classroomIds, nowIso) as { c: number } | undefined;

      upcomingExams = Number(legacyUpcoming?.c ?? 0) + Number(smUpcoming?.c ?? 0);

      const recentJoins = db
        .prepare(
          `SELECT cm.classroom_id, c.name AS classroom_name, cm.joined_at, u.username, u.display_name
           FROM classroom_members cm
           JOIN classrooms c ON c.id = cm.classroom_id
           JOIN users u ON u.id = cm.user_id
           WHERE cm.classroom_id IN (${placeholders}) AND cm.role = 'student'
           ORDER BY cm.joined_at DESC
           LIMIT 5`,
        )
        .all(...classroomIds) as Array<{
        classroom_id: string;
        classroom_name: string;
        joined_at: string;
        username: string;
        display_name: string | null;
      }>;

      for (const row of recentJoins) {
        recentActivity.push({
          id: `join:${row.classroom_id}:${row.username}:${row.joined_at}`,
          kind: 'student_joined',
          title: `${row.display_name || row.username} joined`,
          subtitle: row.classroom_name,
          classroomId: row.classroom_id,
          classroomName: row.classroom_name,
          timestamp: row.joined_at,
          targetTab: 'classes',
          classroomTab: 'members',
          itemId: null,
        });
      }

      const recentHwSubs = db
        .prepare(
          `SELECT hs.id, hs.assignment_id, hs.submitted_at, hs.updated_at, ha.title, ha.classroom_id,
                  c.name AS classroom_name, u.username, u.display_name
           FROM homework_submissions hs
           JOIN homework_assignments ha ON ha.id = hs.assignment_id
           JOIN classrooms c ON c.id = ha.classroom_id
           JOIN users u ON u.id = hs.student_id
           WHERE ha.classroom_id IN (${placeholders}) AND hs.status IN ('submitted', 'under_review')
           ORDER BY COALESCE(hs.submitted_at, hs.updated_at) DESC
           LIMIT 5`,
        )
        .all(...classroomIds) as Array<{
        id: string;
        assignment_id: string;
        submitted_at: string | null;
        updated_at: string;
        title: string;
        classroom_id: string;
        classroom_name: string;
        username: string;
        display_name: string | null;
      }>;

      for (const row of recentHwSubs) {
        recentActivity.push({
          id: `hwsub:${row.id}`,
          kind: 'submission_review',
          title: `${row.display_name || row.username} submitted ${row.title}`,
          subtitle: row.classroom_name,
          classroomId: row.classroom_id,
          classroomName: row.classroom_name,
          timestamp: row.submitted_at || row.updated_at,
          targetTab: 'classes',
          classroomTab: 'homework',
          itemId: row.assignment_id,
        });
      }

      const recentSmSubs = db
        .prepare(
          `SELECT ss.id, ss.assignment_id, ss.submitted_at, sa.title, sa.classroom_id,
                  c.name AS classroom_name, u.username, u.display_name
           FROM smartmark_submissions ss
           JOIN smartmark_assignments sa ON sa.id = ss.assignment_id
           JOIN classrooms c ON c.id = sa.classroom_id
           JOIN users u ON u.id = ss.student_id
           WHERE sa.classroom_id IN (${placeholders})
           ORDER BY ss.submitted_at DESC
           LIMIT 5`,
        )
        .all(...classroomIds) as Array<{
        id: string;
        assignment_id: string;
        submitted_at: string;
        title: string;
        classroom_id: string;
        classroom_name: string;
        username: string;
        display_name: string | null;
      }>;

      for (const row of recentSmSubs) {
        recentActivity.push({
          id: `smsub:${row.id}`,
          kind: 'exam_submission',
          title: `${row.display_name || row.username} submitted ${row.title}`,
          subtitle: row.classroom_name,
          classroomId: row.classroom_id,
          classroomName: row.classroom_name,
          timestamp: row.submitted_at,
          targetTab: 'assignments',
          classroomTab: 'exams',
          itemId: row.assignment_id,
        });
      }

      recentActivity.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    }

    res.json({
      stats: {
        activeClassrooms: classrooms.length,
        totalStudents,
        pendingAssignments,
        upcomingExams,
      },
      classrooms: classrooms.map((c) => ({
        id: c.id,
        name: c.name,
        subject: c.subject,
        memberCount: Number(c.member_count),
        studentCount: Number(c.student_count),
      })),
      recentActivity: recentActivity.slice(0, 10),
    });
  });

  app.get('/api/teacher/assignments', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view assignments.' });
      return;
    }

    const classrooms = getTeacherClassrooms(user.id);
    const classroomIds = classrooms.map((c) => c.id);
    const assignments: Array<{
      id: string;
      source: 'homework' | 'exam';
      assignmentType: 'homework' | 'quiz' | 'test' | 'examination' | 'written' | 'practical';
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
    }> = [];

    if (classroomIds.length > 0) {
      const placeholders = classroomIds.map(() => '?').join(', ');

      const hwRows = db
        .prepare(
          `SELECT
             ha.id, ha.classroom_id, c.name AS classroom_name, ha.title, ha.due_at,
             ha.max_marks, ha.created_at,
             (SELECT COUNT(*) FROM classroom_members cm WHERE cm.classroom_id = ha.classroom_id AND cm.role = 'student') AS total_students,
             (SELECT COUNT(*) FROM homework_submissions hs WHERE hs.assignment_id = ha.id AND hs.status IN ('submitted', 'under_review', 'marked')) AS submitted_count,
             (SELECT COUNT(*) FROM homework_submissions hs WHERE hs.assignment_id = ha.id AND hs.status IN ('submitted', 'under_review')) AS pending_count,
             (SELECT COUNT(*) FROM homework_submissions hs WHERE hs.assignment_id = ha.id AND hs.status = 'marked') AS graded_count
           FROM homework_assignments ha
           JOIN classrooms c ON c.id = ha.classroom_id
           WHERE ha.classroom_id IN (${placeholders})
           ORDER BY ha.created_at DESC`,
        )
        .all(...classroomIds) as Array<{
        id: string;
        classroom_id: string;
        classroom_name: string;
        title: string;
        due_at: string | null;
        max_marks: number | null;
        created_at: string;
        total_students: number;
        submitted_count: number;
        pending_count: number;
        graded_count: number;
      }>;

      for (const row of hwRows) {
        assignments.push({
          id: row.id,
          source: 'homework',
          assignmentType: 'homework',
          classroomId: row.classroom_id,
          classroomName: row.classroom_name,
          title: row.title,
          dueAt: row.due_at,
          startsAt: null,
          totalMarks: row.max_marks,
          totalStudents: Number(row.total_students),
          submittedCount: Number(row.submitted_count),
          pendingReviewCount: Number(row.pending_count),
          gradedCount: Number(row.graded_count),
          resultsReleased: true,
          createdAt: row.created_at,
        });
      }

      const examRows = db
        .prepare(
          `SELECT
             e.id, e.classroom_id, c.name AS classroom_name, e.title, e.starts_at, e.ends_at,
             e.total_marks, e.results_released, e.created_at,
             (SELECT COUNT(*) FROM classroom_members cm WHERE cm.classroom_id = e.classroom_id AND cm.role = 'student') AS total_students,
             (SELECT COUNT(*) FROM exam_submissions es WHERE es.exam_id = e.id) AS submitted_count,
             (SELECT COUNT(*) FROM exam_submissions es WHERE es.exam_id = e.id AND es.status = 'submitted') AS pending_count,
             (SELECT COUNT(*) FROM exam_submissions es WHERE es.exam_id = e.id AND es.status = 'graded') AS graded_count
           FROM exams e
           JOIN classrooms c ON c.id = e.classroom_id
           WHERE e.classroom_id IN (${placeholders})
           ORDER BY e.created_at DESC`,
        )
        .all(...classroomIds) as Array<{
        id: string;
        classroom_id: string;
        classroom_name: string;
        title: string;
        starts_at: string | null;
        ends_at: string | null;
        total_marks: number;
        results_released: number;
        created_at: string;
        total_students: number;
        submitted_count: number;
        pending_count: number;
        graded_count: number;
      }>;

      for (const row of examRows) {
        assignments.push({
          id: row.id,
          source: 'exam',
          assignmentType: 'examination',
          classroomId: row.classroom_id,
          classroomName: row.classroom_name,
          title: row.title,
          dueAt: row.ends_at,
          startsAt: row.starts_at,
          totalMarks: Number(row.total_marks),
          totalStudents: Number(row.total_students),
          submittedCount: Number(row.submitted_count),
          pendingReviewCount: Number(row.pending_count),
          gradedCount: Number(row.graded_count),
          resultsReleased: Boolean(row.results_released),
          createdAt: row.created_at,
        });
      }

      assignments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    res.json({
      classrooms: classrooms.map((c) => ({
        id: c.id,
        name: c.name,
        subject: c.subject,
        memberCount: Number(c.member_count),
        studentCount: Number(c.student_count),
      })),
      assignments,
    });
  });

  app.post('/api/teacher/assignments', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const classroomId = typeof body.classroomId === 'string' ? body.classroomId.trim() : '';
    const assignmentType = typeof body.assignmentType === 'string' ? body.assignmentType.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
    const maxMarks = typeof body.maxMarks === 'number' && Number.isFinite(body.maxMarks) ? body.maxMarks : null;
    const startsAt = typeof body.startsAt === 'string' && body.startsAt.trim() ? body.startsAt.trim() : null;
    const dueAt = typeof body.dueAt === 'string' && body.dueAt.trim() ? body.dueAt.trim() : null;

    if (!classroomId || !title) {
      res.status(400).json({ error: 'Classroom and title are required.' });
      return;
    }

    const membership = db
      .prepare('SELECT role FROM classroom_members WHERE classroom_id = ? AND user_id = ?')
      .get(classroomId, user.id) as { role: string } | undefined;

    if (!membership || membership.role !== 'teacher') {
      res.status(403).json({ error: 'You must be a teacher in this classroom.' });
      return;
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    if (VALID_EXAM_TYPES.has(assignmentType)) {
      db.prepare(
        `INSERT INTO exams (
           id, classroom_id, created_by, title, subject, instructions,
           total_marks, starts_at, ends_at, time_limit_minutes, results_released, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, 0, ?, ?)`,
      ).run(id, classroomId, user.id, title, instructions || null, maxMarks ?? 0, startsAt, dueAt, now, now);

      res.status(201).json({
        id,
        source: 'exam',
        assignmentType,
        createdAt: now,
      });
      return;
    }

    if (VALID_HOMEWORK_TYPES.has(assignmentType)) {
      db.prepare(
        `INSERT INTO homework_assignments (
           id, classroom_id, created_by, title, instructions, max_marks, due_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, classroomId, user.id, title, instructions, maxMarks, dueAt, now, now);

      res.status(201).json({
        id,
        source: 'homework',
        assignmentType,
        createdAt: now,
      });
      return;
    }

    res.status(400).json({ error: 'Invalid assignment type.' });
  });
}
