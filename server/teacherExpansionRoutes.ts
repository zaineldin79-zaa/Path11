import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';

interface Deps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const ALLOWED_IMG_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function requireTeacher(deps: Deps, req: Request, res: Response): UserRecord | null {
  const user = deps.getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return null;
  }
  if (user.user_type !== 'teacher') {
    res.status(403).json({ error: 'This feature is available for Teacher accounts only.' });
    return null;
  }
  return user;
}

function getTeacherAuthorizedClassrooms(teacherId: string) {
  return db
    .prepare(
      `SELECT DISTINCT c.id, c.name, c.subject
       FROM classrooms c
       LEFT JOIN classroom_members m ON m.classroom_id = c.id AND m.user_id = ? AND m.role = 'teacher'
       WHERE c.created_by = ? OR m.user_id IS NOT NULL
       ORDER BY c.name ASC`,
    )
    .all(teacherId, teacherId) as Array<{ id: string; name: string; subject: string | null }>;
}

function isTeacherAuthorizedForClassroom(teacherId: string, classroomId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS ok
       FROM classrooms c
       LEFT JOIN classroom_members m ON m.classroom_id = c.id AND m.user_id = ? AND m.role = 'teacher'
       WHERE c.id = ? AND (c.created_by = ? OR m.user_id IS NOT NULL)
       LIMIT 1`,
    )
    .get(teacherId, classroomId, teacherId) as { ok: number } | undefined;
  return Boolean(row?.ok);
}

function computeQuestionHash(params: {
  subject: string;
  topic: string;
  questionType: string;
  prompt: string;
  options: string[];
}): string {
  const normalized = [
    params.subject.trim().toLowerCase(),
    params.topic.trim().toLowerCase(),
    params.questionType,
    params.prompt.trim().toLowerCase().replace(/\s+/g, ' '),
    params.options.map((o) => o.trim().toLowerCase()).join('|'),
  ].join('::');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function mapQuestionBankRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    subject: String(row.subject),
    topic: String(row.topic ?? ''),
    difficulty: String(row.difficulty) as 'easy' | 'medium' | 'hard',
    questionType: String(row.question_type) as 'mcq' | 'theoretical' | 'file',
    prompt: String(row.prompt),
    options: parseJsonArray<string>(row.options_json),
    correctOptions: parseJsonArray<number>(row.correct_options_json),
    allowMultiple: Number(row.allow_multiple) === 1,
    marks: Number(row.marks ?? 1),
    markingCriteria: row.marking_criteria ? String(row.marking_criteria) : '',
    explanation: row.explanation ? String(row.explanation) : '',
    attachmentName: row.attachment_name ? String(row.attachment_name) : null,
    attachmentMime: row.attachment_mime ? String(row.attachment_mime) : null,
    attachmentDataUrl: row.attachment_data_url ? String(row.attachment_data_url) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function validateSafeImageDataUrl(rawUrl: unknown, rawMime: unknown): { mime: string; dataUrl: string } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const mime = typeof rawMime === 'string' ? rawMime.trim().toLowerCase() : '';
  if (!ALLOWED_IMG_MIMES.has(mime)) return null;
  const prefix = `data:${mime};base64,`;
  if (!rawUrl.startsWith(prefix)) return null;
  const b64 = rawUrl.slice(prefix.length);
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes > MAX_ATTACHMENT_BYTES) return null;
  return { mime, dataUrl: rawUrl };
}

export function registerTeacherExpansionRoutes(app: Express, deps: Deps): void {
  // ─── 5. CLASS PERFORMANCE ANALYTICS (provisional vs released separated) ────
  app.get('/api/teacher/analytics', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const authorizedClassrooms = getTeacherAuthorizedClassrooms(teacher.id);
    const requestedClassroomId = typeof req.query.classroomId === 'string' ? req.query.classroomId.trim() : '';

    if (requestedClassroomId && !isTeacherAuthorizedForClassroom(teacher.id, requestedClassroomId)) {
      res.status(403).json({ error: 'You are not authorized to view analytics for this classroom.' });
      return;
    }

    const targetClassrooms = requestedClassroomId
      ? authorizedClassrooms.filter((c) => c.id === requestedClassroomId)
      : authorizedClassrooms;

    if (targetClassrooms.length === 0) {
      res.json({
        classrooms: authorizedClassrooms,
        selectedClassroomId: requestedClassroomId || 'all',
        overview: {
          classroomCount: 0,
          studentCount: 0,
          assignmentCount: 0,
          examCount: 0,
          completionRatePercent: null,
          releasedAveragePercent: null,
          provisionalAveragePercent: null,
          releasedCount: 0,
          provisionalCount: 0,
          examAveragePercent: null,
        },
        trends: [],
        questionAnalysis: [],
        subjectBreakdown: [],
        assignmentBreakdown: [],
      });
      return;
    }

    const clsIds = targetClassrooms.map((c) => c.id);
    const placeholders = clsIds.map(() => '?').join(', ');

    const studentRows = db
      .prepare(
        `SELECT DISTINCT user_id FROM classroom_members
         WHERE role = 'student' AND classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{ user_id: string }>;
    const studentCount = studentRows.length;

    const clsStudentCounts = new Map<string, number>();
    for (const c of targetClassrooms) {
      const cnt = db
        .prepare("SELECT COUNT(*) AS c FROM classroom_members WHERE classroom_id = ? AND role = 'student'")
        .get(c.id) as { c: number };
      clsStudentCounts.set(c.id, Number(cnt.c ?? 0));
    }

    // SmartMark Assignments & Submissions
    const smAssignments = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.title, a.assignment_type, a.total_marks, a.created_at,
                c.name AS classroom_name, c.subject
         FROM smartmark_assignments a
         INNER JOIN classrooms c ON c.id = a.classroom_id
         WHERE a.classroom_id IN (${placeholders})
         ORDER BY a.created_at ASC`,
      )
      .all(...clsIds) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      assignment_type: string;
      total_marks: number;
      created_at: string;
      classroom_name: string;
      subject: string | null;
    }>;

    const smSubs = db
      .prepare(
        `SELECT s.id, s.assignment_id, s.status, s.is_provisional, s.auto_total_marks,
                s.official_total_marks, s.max_marks, s.percentage, s.submitted_at,
                a.classroom_id, a.title, a.assignment_type, c.subject, c.name AS classroom_name
         FROM smartmark_submissions s
         INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
         INNER JOIN classrooms c ON c.id = a.classroom_id
         WHERE a.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      id: string;
      assignment_id: string;
      status: string;
      is_provisional: number;
      auto_total_marks: number | null;
      official_total_marks: number | null;
      max_marks: number;
      percentage: number | null;
      submitted_at: string;
      classroom_id: string;
      title: string;
      assignment_type: string;
      subject: string | null;
      classroom_name: string;
    }>;

    // Legacy Homework & Exams
    const hwAssignments = db
      .prepare(
        `SELECT h.id, h.classroom_id, h.title, h.max_marks, h.created_at, c.name AS classroom_name, c.subject
         FROM homework_assignments h
         INNER JOIN classrooms c ON c.id = h.classroom_id
         WHERE h.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      max_marks: number | null;
      created_at: string;
      classroom_name: string;
      subject: string | null;
    }>;

    const hwSubs = db
      .prepare(
        `SELECT s.assignment_id, s.status, s.marks_awarded, h.max_marks, h.classroom_id, s.submitted_at, c.subject, c.name AS classroom_name
         FROM homework_submissions s
         INNER JOIN homework_assignments h ON h.id = s.assignment_id
         INNER JOIN classrooms c ON c.id = h.classroom_id
         WHERE h.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      assignment_id: string;
      status: string;
      marks_awarded: number | null;
      max_marks: number | null;
      classroom_id: string;
      submitted_at: string | null;
      subject: string | null;
      classroom_name: string;
    }>;

    const exams = db
      .prepare(
        `SELECT e.id, e.classroom_id, e.title, e.subject, e.total_marks, e.results_released, e.created_at,
                c.name AS classroom_name, c.subject AS cls_subject
         FROM exams e
         INNER JOIN classrooms c ON c.id = e.classroom_id
         WHERE e.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      subject: string | null;
      total_marks: number;
      results_released: number;
      created_at: string;
      classroom_name: string;
      cls_subject: string | null;
    }>;

    const examSubs = db
      .prepare(
        `SELECT s.exam_id, s.status, s.total_marks_awarded, s.auto_marks, s.submitted_at,
                e.total_marks, e.results_released, e.classroom_id, COALESCE(e.subject, c.subject) AS subject, c.name AS classroom_name
         FROM exam_submissions s
         INNER JOIN exams e ON e.id = s.exam_id
         INNER JOIN classrooms c ON c.id = e.classroom_id
         WHERE e.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      exam_id: string;
      status: string;
      total_marks_awarded: number | null;
      auto_marks: number | null;
      submitted_at: string;
      total_marks: number;
      results_released: number;
      classroom_id: string;
      subject: string | null;
      classroom_name: string;
    }>;

    const releasedPercentages: number[] = [];
    const provisionalPercentages: number[] = [];
    const examReleasedPercentages: number[] = [];
    const trendByMonth = new Map<string, { label: string; released: number[]; provisional: number[] }>();
    const subjectMap = new Map<
      string,
      { subject: string; released: number[]; provisional: number[]; submissions: number; expected: number }
    >();

    const recordTrend = (iso: string | null | undefined, pct: number, isProvisional: boolean) => {
      if (!iso || iso.length < 7) return;
      const key = iso.slice(0, 7);
      const entry = trendByMonth.get(key) ?? { label: key, released: [], provisional: [] };
      if (isProvisional) entry.provisional.push(pct);
      else entry.released.push(pct);
      trendByMonth.set(key, entry);
    };

    const recordSubject = (subjectLabel: string, pct: number | null, isProvisional: boolean) => {
      const key = subjectLabel.trim() || 'General';
      const entry = subjectMap.get(key) ?? {
        subject: key,
        released: [],
        provisional: [],
        submissions: 0,
        expected: 0,
      };
      entry.submissions += 1;
      if (pct !== null) {
        if (isProvisional) entry.provisional.push(pct);
        else entry.released.push(pct);
      }
      subjectMap.set(key, entry);
    };

    let totalExpectedSubmissions = 0;
    let totalActualSubmissions = 0;

    const assignmentBreakdown: Array<{
      id: string;
      kind: 'smartmark' | 'homework' | 'exam';
      title: string;
      classroomName: string;
      typeLabel: string;
      submittedCount: number;
      totalStudents: number;
      completionRatePercent: number | null;
      releasedAveragePercent: number | null;
      provisionalAveragePercent: number | null;
    }> = [];

    for (const a of smAssignments) {
      const expected = clsStudentCounts.get(a.classroom_id) ?? 0;
      const subs = smSubs.filter((s) => s.assignment_id === a.id);
      totalExpectedSubmissions += expected;
      totalActualSubmissions += subs.length;
      const subj = a.subject?.trim() || a.classroom_name;
      const se = subjectMap.get(subj) ?? { subject: subj, released: [], provisional: [], submissions: 0, expected: 0 };
      se.expected += expected;
      subjectMap.set(subj, se);

      const rel: number[] = [];
      const prov: number[] = [];
      for (const s of subs) {
        const isProv = Number(s.is_provisional) === 1 || s.status === 'provisional';
        const score = isProv ? (s.auto_total_marks ?? s.official_total_marks) : s.official_total_marks;
        const pct =
          score !== null && s.max_marks > 0 ? Math.max(0, Math.min(100, (score / s.max_marks) * 100)) : null;
        if (pct !== null) {
          if (isProv) {
            prov.push(pct);
            provisionalPercentages.push(pct);
          } else {
            rel.push(pct);
            releasedPercentages.push(pct);
          }
          recordTrend(s.submitted_at, pct, isProv);
        }
        recordSubject(subj, pct, isProv);
      }
      assignmentBreakdown.push({
        id: a.id,
        kind: 'smartmark',
        title: a.title,
        classroomName: a.classroom_name,
        typeLabel: a.assignment_type === 'mcq' ? 'MCQ' : a.assignment_type === 'theoretical' ? 'Theoretical' : 'File',
        submittedCount: subs.length,
        totalStudents: expected,
        completionRatePercent: expected > 0 ? round1((subs.length / expected) * 100) : null,
        releasedAveragePercent: rel.length > 0 ? round1(rel.reduce((x, y) => x + y, 0) / rel.length) : null,
        provisionalAveragePercent: prov.length > 0 ? round1(prov.reduce((x, y) => x + y, 0) / prov.length) : null,
      });
    }

    for (const h of hwAssignments) {
      const expected = clsStudentCounts.get(h.classroom_id) ?? 0;
      const subs = hwSubs.filter((s) => s.assignment_id === h.id && s.status !== 'in_progress');
      totalExpectedSubmissions += expected;
      totalActualSubmissions += subs.length;
      const subj = h.subject?.trim() || h.classroom_name;
      const rel: number[] = [];
      for (const s of subs) {
        const pct =
          s.status === 'marked' && s.marks_awarded !== null && h.max_marks && h.max_marks > 0
            ? Math.max(0, Math.min(100, (s.marks_awarded / h.max_marks) * 100))
            : null;
        if (pct !== null) {
          rel.push(pct);
          releasedPercentages.push(pct);
          recordTrend(s.submitted_at, pct, false);
        }
        recordSubject(subj, pct, false);
      }
      assignmentBreakdown.push({
        id: h.id,
        kind: 'homework',
        title: h.title,
        classroomName: h.classroom_name,
        typeLabel: 'Homework',
        submittedCount: subs.length,
        totalStudents: expected,
        completionRatePercent: expected > 0 ? round1((subs.length / expected) * 100) : null,
        releasedAveragePercent: rel.length > 0 ? round1(rel.reduce((x, y) => x + y, 0) / rel.length) : null,
        provisionalAveragePercent: null,
      });
    }

    for (const ex of exams) {
      const expected = clsStudentCounts.get(ex.classroom_id) ?? 0;
      const subs = examSubs.filter((s) => s.exam_id === ex.id);
      totalExpectedSubmissions += expected;
      totalActualSubmissions += subs.length;
      const subj = ex.subject?.trim() || ex.cls_subject?.trim() || ex.classroom_name;
      const rel: number[] = [];
      const prov: number[] = [];
      for (const s of subs) {
        const isReleased = Number(ex.results_released) === 1 && s.status === 'graded' && s.total_marks_awarded !== null;
        const pct =
          ex.total_marks > 0
            ? isReleased
              ? Math.max(0, Math.min(100, ((s.total_marks_awarded ?? 0) / ex.total_marks) * 100))
              : s.auto_marks !== null
                ? Math.max(0, Math.min(100, (s.auto_marks / ex.total_marks) * 100))
                : null
            : null;
        if (pct !== null) {
          if (isReleased) {
            rel.push(pct);
            releasedPercentages.push(pct);
            examReleasedPercentages.push(pct);
            recordTrend(s.submitted_at, pct, false);
          } else {
            prov.push(pct);
            provisionalPercentages.push(pct);
            recordTrend(s.submitted_at, pct, true);
          }
        }
        recordSubject(subj, pct, !isReleased);
      }
      assignmentBreakdown.push({
        id: ex.id,
        kind: 'exam',
        title: ex.title,
        classroomName: ex.classroom_name,
        typeLabel: 'Exam',
        submittedCount: subs.length,
        totalStudents: expected,
        completionRatePercent: expected > 0 ? round1((subs.length / expected) * 100) : null,
        releasedAveragePercent: rel.length > 0 ? round1(rel.reduce((x, y) => x + y, 0) / rel.length) : null,
        provisionalAveragePercent: prov.length > 0 ? round1(prov.reduce((x, y) => x + y, 0) / prov.length) : null,
      });
    }

    // Question Analysis from SmartMark question results
    const qRows = db
      .prepare(
        `SELECT qr.question_key, qr.question_label, qr.max_marks, qr.auto_marks_awarded,
                qr.official_marks_awarded, qr.is_correct, qr.student_response_summary,
                qr.needs_manual_review, a.id AS assignment_id, a.title AS assignment_title,
                s.is_provisional
         FROM smartmark_question_results qr
         INNER JOIN smartmark_submissions s ON s.id = qr.submission_id
         INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
         WHERE a.classroom_id IN (${placeholders})`,
      )
      .all(...clsIds) as Array<{
      question_key: string;
      question_label: string;
      max_marks: number;
      auto_marks_awarded: number | null;
      official_marks_awarded: number | null;
      is_correct: number | null;
      student_response_summary: string;
      needs_manual_review: number;
      assignment_id: string;
      assignment_title: string;
      is_provisional: number;
    }>;

    const qAgg = new Map<
      string,
      {
        assignmentId: string;
        assignmentTitle: string;
        questionLabel: string;
        attempts: number;
        missedCount: number;
        reviewCount: number;
        scoreRatios: number[];
        wrongAnswerCounts: Map<string, number>;
      }
    >();

    for (const qr of qRows) {
      const key = `${qr.assignment_id}:${qr.question_key}`;
      const agg = qAgg.get(key) ?? {
        assignmentId: qr.assignment_id,
        assignmentTitle: qr.assignment_title,
        questionLabel: qr.question_label,
        attempts: 0,
        missedCount: 0,
        reviewCount: 0,
        scoreRatios: [] as number[],
        wrongAnswerCounts: new Map<string, number>(),
      };
      agg.attempts += 1;
      if (Number(qr.needs_manual_review) === 1) agg.reviewCount += 1;
      const awarded = Number(qr.is_provisional) === 1 ? qr.auto_marks_awarded : (qr.official_marks_awarded ?? qr.auto_marks_awarded);
      if (awarded !== null && qr.max_marks > 0) {
        agg.scoreRatios.push(Math.max(0, Math.min(100, (awarded / qr.max_marks) * 100)));
      }
      if (qr.is_correct === 0 || (awarded !== null && qr.max_marks > 0 && awarded / qr.max_marks < 0.5)) {
        agg.missedCount += 1;
        const ans = qr.student_response_summary.trim().slice(0, 80);
        if (ans && ans !== '—') {
          agg.wrongAnswerCounts.set(ans, (agg.wrongAnswerCounts.get(ans) ?? 0) + 1);
        }
      }
      qAgg.set(key, agg);
    }

    const questionAnalysis = Array.from(qAgg.values())
      .map((q) => {
        const missRatePercent = q.attempts > 0 ? round1((q.missedCount / q.attempts) * 100) : 0;
        const avgScorePercent =
          q.scoreRatios.length > 0 ? round1(q.scoreRatios.reduce((a, b) => a + b, 0) / q.scoreRatios.length) : null;
        const topWrong = Array.from(q.wrongAnswerCounts.entries()).sort((a, b) => b[1] - a[1])[0];
        return {
          assignmentId: q.assignmentId,
          assignmentTitle: q.assignmentTitle,
          questionLabel: q.questionLabel,
          attempts: q.attempts,
          missedCount: q.missedCount,
          missRatePercent,
          avgScorePercent,
          needsExplanation: missRatePercent >= 40 || (avgScorePercent !== null && avgScorePercent < 60),
          commonWrongAnswer: topWrong ? `${topWrong[0]} (${topWrong[1]})` : null,
          pendingReviewCount: q.reviewCount,
        };
      })
      .sort((a, b) => b.missRatePercent - a.missRatePercent)
      .slice(0, 20);

    const avgOf = (arr: number[]) =>
      arr.length > 0 ? round1(arr.reduce((sum, v) => sum + v, 0) / arr.length) : null;

    res.json({
      classrooms: authorizedClassrooms,
      selectedClassroomId: requestedClassroomId || 'all',
      overview: {
        classroomCount: targetClassrooms.length,
        studentCount,
        assignmentCount: smAssignments.length + hwAssignments.length,
        examCount: exams.length,
        completionRatePercent:
          totalExpectedSubmissions > 0 ? round1((totalActualSubmissions / totalExpectedSubmissions) * 100) : null,
        releasedAveragePercent: avgOf(releasedPercentages),
        provisionalAveragePercent: avgOf(provisionalPercentages),
        releasedCount: releasedPercentages.length,
        provisionalCount: provisionalPercentages.length,
        examAveragePercent: avgOf(examReleasedPercentages),
      },
      trends: Array.from(trendByMonth.values())
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((t) => ({
          period: t.label,
          releasedAverage: avgOf(t.released),
          provisionalAverage: avgOf(t.provisional),
          releasedCount: t.released.length,
          provisionalCount: t.provisional.length,
        })),
      questionAnalysis,
      subjectBreakdown: Array.from(subjectMap.values()).map((s) => ({
        subject: s.subject,
        submissions: s.submissions,
        releasedAverage: avgOf(s.released),
        provisionalAverage: avgOf(s.provisional),
      })),
      assignmentBreakdown,
    });
  });

  // ─── 6. PATH QUESTION BANK (Teacher-only; answer keys NEVER leak) ─────────
  app.get('/api/teacher/question-bank', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const includeDeleted = req.query.includeDeleted === '1';
    const subject = typeof req.query.subject === 'string' ? req.query.subject.trim() : '';
    const difficulty = typeof req.query.difficulty === 'string' ? req.query.difficulty.trim() : '';
    const questionType = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const where: string[] = ['teacher_id = ?'];
    const params: Array<string | number> = [teacher.id];

    if (!includeDeleted) where.push('deleted_at IS NULL');
    if (subject) {
      where.push('LOWER(subject) = LOWER(?)');
      params.push(subject);
    }
    if (difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard') {
      where.push('difficulty = ?');
      params.push(difficulty);
    }
    if (questionType === 'mcq' || questionType === 'theoretical' || questionType === 'file') {
      where.push('question_type = ?');
      params.push(questionType);
    }
    if (search) {
      const escaped = search.replace(/[\\%_]/g, '\\$&');
      const pat = `%${escaped}%`;
      where.push("(prompt LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')");
      params.push(pat, pat, pat);
    }

    const rows = db
      .prepare(`SELECT * FROM question_bank_items WHERE ${where.join(' AND ')} ORDER BY updated_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;

    const subjects = (
      db
        .prepare('SELECT DISTINCT subject FROM question_bank_items WHERE teacher_id = ? AND deleted_at IS NULL ORDER BY subject ASC')
        .all(teacher.id) as Array<{ subject: string }>
    ).map((r) => r.subject);

    res.json({
      items: rows.map(mapQuestionBankRow),
      subjects,
    });
  });

  app.post('/api/teacher/question-bank', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const subject = sanitizeText(req.body?.subject, 80);
    const topic = sanitizeText(req.body?.topic, 120);
    const difficulty = req.body?.difficulty === 'easy' || req.body?.difficulty === 'hard' ? req.body.difficulty : 'medium';
    const questionType =
      req.body?.questionType === 'mcq' || req.body?.questionType === 'theoretical' || req.body?.questionType === 'file'
        ? req.body.questionType
        : 'mcq';
    const prompt = sanitizeText(req.body?.prompt, 3000);
    const marksRaw = Number(req.body?.marks ?? 1);
    const marks = Number.isFinite(marksRaw) && marksRaw > 0 && marksRaw <= 1000 ? round1(marksRaw) : 1;
    const markingCriteria = sanitizeText(req.body?.markingCriteria, 3000) || null;
    const explanation = sanitizeText(req.body?.explanation, 2000) || null;
    const allowMultiple = req.body?.allowMultiple ? 1 : 0;

    if (!subject || !prompt) {
      res.status(400).json({ error: 'Subject and question prompt are required.' });
      return;
    }

    const options: string[] =
      questionType === 'mcq' && Array.isArray(req.body?.options)
        ? req.body.options
            .map((o: unknown) => sanitizeText(o, 400))
            .filter((o: string) => o.length > 0)
            .slice(0, 10)
        : [];
    const correctOptions: number[] =
      questionType === 'mcq' && Array.isArray(req.body?.correctOptions)
        ? req.body.correctOptions
            .map((n: unknown) => Number(n))
            .filter((n: number) => Number.isInteger(n) && n >= 0 && n < options.length)
        : [];

    if (questionType === 'mcq' && (options.length < 2 || correctOptions.length === 0)) {
      res.status(400).json({ error: 'MCQ questions require at least 2 options and 1 marked correct answer.' });
      return;
    }

    const contentHash = computeQuestionHash({ subject, topic, questionType, prompt, options });
    const allowDuplicate = req.body?.allowDuplicate === true;
    if (!allowDuplicate) {
      const dup = db
        .prepare('SELECT id FROM question_bank_items WHERE teacher_id = ? AND content_hash = ? AND deleted_at IS NULL LIMIT 1')
        .get(teacher.id, contentHash) as { id: string } | undefined;
      if (dup) {
        res.status(409).json({
          error: 'An identical question already exists in your Question Bank.',
          duplicateId: dup.id,
        });
        return;
      }
    }

    const validatedImg = validateSafeImageDataUrl(req.body?.attachmentDataUrl, req.body?.attachmentMime);
    const attachmentName = validatedImg ? sanitizeText(req.body?.attachmentName, 140) || 'diagram' : null;
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO question_bank_items (
         id, teacher_id, subject, topic, difficulty, question_type, prompt,
         options_json, correct_options_json, allow_multiple, marks, marking_criteria,
         explanation, attachment_name, attachment_mime, attachment_data_url,
         content_hash, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      teacher.id,
      subject,
      topic,
      difficulty,
      questionType,
      prompt,
      questionType === 'mcq' ? JSON.stringify(options) : null,
      questionType === 'mcq' ? JSON.stringify(correctOptions) : null,
      allowMultiple,
      marks,
      markingCriteria,
      explanation,
      attachmentName,
      validatedImg?.mime ?? null,
      validatedImg?.dataUrl ?? null,
      contentHash,
      nowIso,
      nowIso,
    );

    const row = db.prepare('SELECT * FROM question_bank_items WHERE id = ?').get(id) as Record<string, unknown>;
    res.status(201).json({ item: mapQuestionBankRow(row) });
  });

  app.patch('/api/teacher/question-bank/:id', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const existing = db
      .prepare('SELECT * FROM question_bank_items WHERE id = ? AND teacher_id = ?')
      .get(req.params.id, teacher.id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }

    if (req.body?.restore === true) {
      db.prepare('UPDATE question_bank_items SET deleted_at = NULL, updated_at = ? WHERE id = ? AND teacher_id = ?').run(
        new Date().toISOString(),
        req.params.id,
        teacher.id,
      );
      const restored = db.prepare('SELECT * FROM question_bank_items WHERE id = ?').get(req.params.id) as Record<string, unknown>;
      res.json({ item: mapQuestionBankRow(restored) });
      return;
    }

    const subject = sanitizeText(req.body?.subject ?? existing.subject, 80);
    const topic = sanitizeText(req.body?.topic ?? existing.topic, 120);
    const difficulty =
      req.body?.difficulty === 'easy' || req.body?.difficulty === 'hard' || req.body?.difficulty === 'medium'
        ? req.body.difficulty
        : String(existing.difficulty);
    const questionType = String(existing.question_type);
    const prompt = sanitizeText(req.body?.prompt ?? existing.prompt, 3000);
    const marksRaw = Number(req.body?.marks ?? existing.marks);
    const marks = Number.isFinite(marksRaw) && marksRaw > 0 && marksRaw <= 1000 ? round1(marksRaw) : Number(existing.marks);
    const markingCriteria =
      req.body?.markingCriteria !== undefined
        ? sanitizeText(req.body.markingCriteria, 3000) || null
        : (existing.marking_criteria ? String(existing.marking_criteria) : null);
    const explanation =
      req.body?.explanation !== undefined
        ? sanitizeText(req.body.explanation, 2000) || null
        : (existing.explanation ? String(existing.explanation) : null);
    const options =
      questionType === 'mcq'
        ? Array.isArray(req.body?.options)
          ? req.body.options.map((o: unknown) => sanitizeText(o, 400)).filter((o: string) => o.length > 0).slice(0, 10)
          : parseJsonArray<string>(existing.options_json)
        : [];
    const correctOptions =
      questionType === 'mcq'
        ? Array.isArray(req.body?.correctOptions)
          ? req.body.correctOptions
              .map((n: unknown) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 0 && n < options.length)
          : parseJsonArray<number>(existing.correct_options_json)
        : [];

    if (!subject || !prompt) {
      res.status(400).json({ error: 'Subject and question prompt are required.' });
      return;
    }

    const contentHash = computeQuestionHash({ subject, topic, questionType, prompt, options });
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE question_bank_items
       SET subject = ?, topic = ?, difficulty = ?, prompt = ?, options_json = ?,
           correct_options_json = ?, marks = ?, marking_criteria = ?, explanation = ?,
           content_hash = ?, updated_at = ?
       WHERE id = ? AND teacher_id = ?`,
    ).run(
      subject,
      topic,
      difficulty,
      prompt,
      questionType === 'mcq' ? JSON.stringify(options) : null,
      questionType === 'mcq' ? JSON.stringify(correctOptions) : null,
      marks,
      markingCriteria,
      explanation,
      contentHash,
      nowIso,
      req.params.id,
      teacher.id,
    );

    const updated = db.prepare('SELECT * FROM question_bank_items WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    res.json({ item: mapQuestionBankRow(updated) });
  });

  app.delete('/api/teacher/question-bank/:id', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const nowIso = new Date().toISOString();
    // Soft-delete preserves recoverability
    const result = db
      .prepare('UPDATE question_bank_items SET deleted_at = ?, updated_at = ? WHERE id = ? AND teacher_id = ? AND deleted_at IS NULL')
      .run(nowIso, nowIso, req.params.id, teacher.id);

    if (Number(result.changes ?? 0) === 0) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }
    res.json({ deleted: true, recoverable: true });
  });

  // Clone a Question Bank MCQ directly into a teacher-owned SmartMark MCQ assignment
  app.post('/api/teacher/question-bank/:id/attach', (req, res) => {
    const teacher = requireTeacher(deps, req, res);
    if (!teacher) return;

    const qRow = db
      .prepare('SELECT * FROM question_bank_items WHERE id = ? AND teacher_id = ? AND deleted_at IS NULL')
      .get(req.params.id, teacher.id) as Record<string, unknown> | undefined;
    if (!qRow) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }

    const assignmentId = typeof req.body?.assignmentId === 'string' ? req.body.assignmentId : '';
    const assignment = db
      .prepare('SELECT * FROM smartmark_assignments WHERE id = ? AND created_by = ?')
      .get(assignmentId, teacher.id) as { id: string; assignment_type: string; total_marks: number; mark_scheme_text: string | null } | undefined;

    if (!assignment) {
      res.status(404).json({ error: 'Target assignment not found or unauthorized.' });
      return;
    }

    const nowIso = new Date().toISOString();
    if (String(qRow.question_type) === 'mcq' && assignment.assignment_type === 'mcq') {
      const nextIdxRow = db
        .prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS idx FROM smartmark_questions WHERE assignment_id = ?')
        .get(assignment.id) as { idx: number };
      const qId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO smartmark_questions (
           id, assignment_id, order_index, prompt, options_json, correct_options_json,
           allow_multiple, marks, explanation
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        qId,
        assignment.id,
        Number(nextIdxRow.idx ?? 0),
        String(qRow.prompt),
        String(qRow.options_json ?? '[]'),
        String(qRow.correct_options_json ?? '[]'),
        Number(qRow.allow_multiple ?? 0),
        Number(qRow.marks ?? 1),
        qRow.explanation ? String(qRow.explanation) : null,
      );
      db.prepare('UPDATE smartmark_assignments SET total_marks = total_marks + ?, updated_at = ? WHERE id = ?').run(
        Number(qRow.marks ?? 1),
        nowIso,
        assignment.id,
      );
      res.json({ attached: true, questionId: qId, target: 'smartmark_mcq' });
      return;
    }

    // For theoretical/file questions, append prompt & marking criteria safely to teacher-only mark scheme text
    const appendCriterion = `\n\n[Bank Question · ${String(qRow.marks)} marks]\n${String(qRow.prompt)}${
      qRow.marking_criteria ? `\nMarking Criteria: ${String(qRow.marking_criteria)}` : ''
    }`;
    db.prepare('UPDATE smartmark_assignments SET mark_scheme_text = ?, updated_at = ? WHERE id = ?').run(
      `${assignment.mark_scheme_text ?? ''}${appendCriterion}`.trim(),
      nowIso,
      assignment.id,
    );
    res.json({ attached: true, target: 'smartmark_mark_scheme' });
  });
}
