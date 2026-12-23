import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import {
  analyzeMarkSchemeWithAi,
  evaluateMcqSubmission,
  evaluateTheoreticalSubmission,
  isSmartMarkAiConfigured,
  normalizeMarkScheme,
  transcribeHandwrittenSubmission,
  validateStructuredMarkScheme,
} from './smartmarkEngine.ts';
import type {
  AiDocumentInput,
  CriterionEvaluation,
  HandwritingTranscript,
  MarkSchemeIssue,
  MarkSchemeStatus,
  StructuredMarkScheme,
} from './smartmarkEngine.ts';
import {
  SMARTMARK_MAX_FILE_BYTES,
  deleteSmartMarkFile,
  readSmartMarkBuffer,
  resolveSmartMarkMimeType,
  sanitizeFilename,
  saveSmartMarkBuffer,
  validateSmartMarkFileMagic,
} from './smartmarkStorage.ts';
import { createNotification } from './notifications.ts';
import { recordClassroomRankingChanges } from './classroomSummit.ts';
import {
  recordAcademicGradePoints,
  tryAwardFirstSubmissionBonus,
} from './autoPoints.ts';
import {
  evaluateAndNotifyParentsOfResult,
  notifyParentsOfNewAssignment,
} from './parentHelpers.ts';

interface SmartMarkRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const VALID_TYPES = new Set(['mcq', 'theoretical', 'file_assignment']);
const VALID_PURPOSES = new Set([
  'question_paper',
  'mark_scheme',
  'supporting_material',
  'attachment',
  'student_submission',
]);

interface AssignmentRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  created_by: string;
  assignment_type: 'mcq' | 'theoretical' | 'file_assignment';
  title: string;
  instructions: string | null;
  total_marks: number;
  starts_at: string | null;
  due_at: string | null;
  time_limit_minutes: number | null;
  auto_mark_enabled: number;
  mark_scheme_text: string | null;
  mark_scheme_json: string | null;
  mark_scheme_status: string | null;
  mark_scheme_issues_json: string | null;
  mark_scheme_analyzed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FileRow {
  id: string;
  assignment_id: string;
  uploader_id: string;
  purpose: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  storage_key: string;
  submission_id: string | null;
  created_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getOriginalsCount(fileId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM smartmark_scan_originals WHERE file_id = ?')
    .get(fileId) as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

function toFileMeta(row: FileRow) {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    purpose: row.purpose,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    downloadUrl: `/api/smartmark/files/${encodeURIComponent(row.id)}/download`,
    originalsCount: getOriginalsCount(row.id),
    createdAt: row.created_at,
  };
}

function getMembershipRole(classroomId: string, userId: string): 'teacher' | 'student' | null {
  const row = db
    .prepare('SELECT role FROM classroom_members WHERE classroom_id = ? AND user_id = ?')
    .get(classroomId, userId) as { role: string } | undefined;
  if (row?.role === 'teacher' || row?.role === 'student') return row.role;
  return null;
}

function requireTeacherAccess(user: UserRecord, classroomId: string): boolean {
  return user.user_type === 'teacher' && getMembershipRole(classroomId, user.id) === 'teacher';
}

function loadDocInputs(rows: FileRow[]): AiDocumentInput[] {
  const docs: AiDocumentInput[] = [];
  for (const r of rows) {
    const buffer = readSmartMarkBuffer(r.storage_key);
    if (buffer) {
      docs.push({ filename: r.original_name, mimeType: r.mime_type, buffer });
    }
  }
  return docs;
}

function loadSubmissionDetail(submissionId: string, includeTeacherFields = true) {
  const row = db
    .prepare(
      `SELECT ss.*, u.username, u.display_name
       FROM smartmark_submissions ss
       JOIN users u ON u.id = ss.student_id
       WHERE ss.id = ?`,
    )
    .get(submissionId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const qResults = db
    .prepare(
      `SELECT * FROM smartmark_question_results
       WHERE submission_id = ?
       ORDER BY order_index ASC`,
    )
    .all(submissionId) as Array<Record<string, unknown>>;

  const files = db
    .prepare(
      `SELECT * FROM smartmark_files
       WHERE submission_id = ?
       ORDER BY created_at ASC`,
    )
    .all(submissionId) as unknown as FileRow[];

  const auditLog = db
    .prepare(
      `SELECT id, actor_name, action, note, changes_json, created_at
       FROM smartmark_audit_log
       WHERE submission_id = ?
       ORDER BY created_at DESC`,
    )
    .all(submissionId) as Array<Record<string, unknown>>;

  const handwritingTranscript = safeJsonParse<HandwritingTranscript | null>(
    row.handwriting_transcript_json as string | null,
    null,
  );

  const originalAiSnapshot = includeTeacherFields
    ? safeJsonParse<Record<string, unknown> | null>(
        row.original_ai_snapshot_json as string | null,
        null,
      )
    : null;

  return {
    id: String(row.id),
    assignmentId: String(row.assignment_id),
    studentId: String(row.student_id),
    username: String(row.username),
    displayName: String(row.display_name || row.username),
    writtenAnswer: row.written_answer ? String(row.written_answer) : '',
    handwritingTranscript,
    status: String(row.status) as 'auto_marked' | 'provisional' | 'teacher_reviewed',
    autoTotalMarks:
      row.auto_total_marks === null || row.auto_total_marks === undefined
        ? null
        : Number(row.auto_total_marks),
    officialTotalMarks:
      row.official_total_marks === null || row.official_total_marks === undefined
        ? null
        : Number(row.official_total_marks),
    maxMarks: Number(row.max_marks ?? 0),
    percentage:
      row.percentage === null || row.percentage === undefined ? null : Number(row.percentage),
    isProvisional: Boolean(row.is_provisional),
    pendingReviewCount: Number(row.pending_review_count ?? 0),
    markingNote: row.marking_note ? String(row.marking_note) : '',
    overallFeedback: row.overall_feedback ? String(row.overall_feedback) : '',
    originalAiSnapshot,
    submittedAt: String(row.submitted_at),
    lastEditedAt: row.last_edited_at ? String(row.last_edited_at) : null,
    lastEditedByName: row.last_edited_by_name ? String(row.last_edited_by_name) : null,
    files: files.map(toFileMeta),
    questionResults: qResults.map((q) => ({
      id: String(q.id),
      questionKey: String(q.question_key),
      questionLabel: String(q.question_label),
      maxMarks: Number(q.max_marks ?? 0),
      autoMarksAwarded:
        q.auto_marks_awarded === null || q.auto_marks_awarded === undefined
          ? null
          : Number(q.auto_marks_awarded),
      officialMarksAwarded:
        q.official_marks_awarded === null || q.official_marks_awarded === undefined
          ? null
          : Number(q.official_marks_awarded),
      isCorrect:
        q.is_correct === null || q.is_correct === undefined ? null : Boolean(q.is_correct),
      studentResponseSummary: String(q.student_response_summary ?? ''),
      correctAnswerSummary: q.correct_answer_summary ? String(q.correct_answer_summary) : null,
      markingCriterionText: includeTeacherFields && q.marking_criterion_text
        ? String(q.marking_criterion_text)
        : null,
      criteriaBreakdown: safeJsonParse<CriterionEvaluation[]>(
        q.criteria_breakdown_json as string | null,
        [],
      ),
      confidence: (q.confidence ? String(q.confidence) : 'high') as 'high' | 'medium' | 'low',
      needsManualReview: Boolean(q.needs_manual_review),
      flagReason: q.flag_reason ? String(q.flag_reason) : null,
      autoFeedback: includeTeacherFields && q.auto_feedback ? String(q.auto_feedback) : '',
      officialFeedback: String(q.official_feedback ?? ''),
    })),
    auditLog: auditLog.map((a) => ({
      id: String(a.id),
      actorName: String(a.actor_name),
      action: String(a.action),
      note: a.note ? String(a.note) : null,
      changes: includeTeacherFields
        ? safeJsonParse<Array<Record<string, unknown>>>(a.changes_json as string | null, [])
        : [],
      createdAt: String(a.created_at),
    })),
  };
}

function getAssignmentRow(assignmentId: string): AssignmentRow | null {
  const row = db
    .prepare(
      `SELECT sa.*, c.name AS classroom_name
       FROM smartmark_assignments sa
       JOIN classrooms c ON c.id = sa.classroom_id
       WHERE sa.id = ?`,
    )
    .get(assignmentId) as unknown as AssignmentRow | undefined;
  return row ?? null;
}

function decodeUploadedFile(body: Record<string, unknown>):
  | { ok: true; originalName: string; mimeType: string; buffer: Buffer }
  | { ok: false; error: string } {
  const originalName = sanitizeFilename(typeof body.filename === 'string' ? body.filename : 'file');
  const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';
  const mimeType = resolveSmartMarkMimeType(rawMime, originalName);
  if (!mimeType) {
    return {
      ok: false,
      error: 'Unsupported file format. Only PDF, DOC, DOCX, JPG, and PNG files are allowed.',
    };
  }

  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
  const match = /^data:[^;]+;base64,(.+)$/.exec(dataUrl);
  if (!match?.[1]) {
    return { ok: false, error: 'Invalid file payload.' };
  }

  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length === 0 || buffer.length > SMARTMARK_MAX_FILE_BYTES) {
    return { ok: false, error: 'File must be between 1 byte and 10 MB.' };
  }

  if (!validateSmartMarkFileMagic(buffer, mimeType)) {
    return {
      ok: false,
      error: `The contents of "${originalName}" do not match its ${mimeType} file format.`,
    };
  }

  return { ok: true, originalName, mimeType, buffer };
}

export function registerSmartMarkRoutes(app: Express, deps: SmartMarkRouteDeps): void {
  const { getAuthenticatedUser } = deps;

  app.get('/api/smartmark/assignments', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const classroomId =
      typeof req.query.classroomId === 'string' ? req.query.classroomId.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';

    const clauses: string[] = [
      `sa.classroom_id IN (SELECT classroom_id FROM classroom_members WHERE user_id = ?)`,
    ];
    const params: unknown[] = [user.id];

    if (classroomId) {
      clauses.push('sa.classroom_id = ?');
      params.push(classroomId);
    }

    if (category === 'exams') {
      clauses.push(`sa.assignment_type IN ('mcq', 'theoretical')`);
    } else if (category === 'homework') {
      clauses.push(`sa.assignment_type = 'file_assignment'`);
    }

    const rows = db
      .prepare(
        `SELECT sa.*, c.name AS classroom_name, cm.role AS my_role
         FROM smartmark_assignments sa
         JOIN classrooms c ON c.id = sa.classroom_id
         JOIN classroom_members cm ON cm.classroom_id = sa.classroom_id AND cm.user_id = ?
         WHERE ${clauses.join(' AND ')}
         ORDER BY sa.created_at DESC`,
      )
      .all(user.id, ...params) as unknown as Array<AssignmentRow & { my_role: string }>;

    const assignments = rows.map((row) => {
      const isTeacher = user.user_type === 'teacher' && row.my_role === 'teacher';
      let teacherStats: {
        totalStudents: number;
        submittedCount: number;
        pendingReviewCount: number;
        finalizedCount: number;
      } | null = null;
      let mySubmission: ReturnType<typeof loadSubmissionDetail> = null;

      if (isTeacher) {
        const stats = db
          .prepare(
            `SELECT
               (SELECT COUNT(*) FROM classroom_members cm WHERE cm.classroom_id = ? AND cm.role = 'student') AS total_students,
               (SELECT COUNT(*) FROM smartmark_submissions ss WHERE ss.assignment_id = ?) AS submitted_count,
               (SELECT COUNT(*) FROM smartmark_submissions ss WHERE ss.assignment_id = ? AND ss.is_provisional = 1) AS pending_count,
               (SELECT COUNT(*) FROM smartmark_submissions ss WHERE ss.assignment_id = ? AND ss.is_provisional = 0) AS finalized_count`,
          )
          .get(row.classroom_id, row.id, row.id, row.id) as Record<string, number>;
        teacherStats = {
          totalStudents: Number(stats.total_students ?? 0),
          submittedCount: Number(stats.submitted_count ?? 0),
          pendingReviewCount: Number(stats.pending_count ?? 0),
          finalizedCount: Number(stats.finalized_count ?? 0),
        };
      } else {
        const subRow = db
          .prepare('SELECT id FROM smartmark_submissions WHERE assignment_id = ? AND student_id = ?')
          .get(row.id, user.id) as { id: string } | undefined;
        if (subRow) {
          mySubmission = loadSubmissionDetail(subRow.id, false);
        }
      }

      return {
        id: row.id,
        classroomId: row.classroom_id,
        classroomName: row.classroom_name,
        assignmentType: row.assignment_type,
        title: row.title,
        totalMarks: Number(row.total_marks),
        startsAt: row.starts_at,
        dueAt: row.due_at,
        timeLimitMinutes: row.time_limit_minutes,
        markSchemeStatus: isTeacher
          ? ((row.mark_scheme_status || 'not_set') as MarkSchemeStatus)
          : undefined,
        createdAt: row.created_at,
        teacherStats,
        mySubmission,
      };
    });

    res.json({ assignments });
  });

  app.post('/api/smartmark/assignments', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const classroomId = typeof body.classroomId === 'string' ? body.classroomId.trim() : '';
    const assignmentType =
      typeof body.assignmentType === 'string' ? body.assignmentType.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
    const startsAt =
      typeof body.startsAt === 'string' && body.startsAt.trim() ? body.startsAt.trim() : null;
    const dueAt = typeof body.dueAt === 'string' && body.dueAt.trim() ? body.dueAt.trim() : null;
    const timeLimitMinutes =
      typeof body.timeLimitMinutes === 'number' &&
      Number.isFinite(body.timeLimitMinutes) &&
      body.timeLimitMinutes > 0
        ? Math.min(600, Math.round(body.timeLimitMinutes))
        : null;
    const autoMarkEnabled = body.autoMarkEnabled !== false;
    const markSchemeText =
      typeof body.markSchemeText === 'string' ? body.markSchemeText.trim() : null;

    if (!classroomId || !title || !VALID_TYPES.has(assignmentType)) {
      res.status(400).json({ error: 'Classroom, valid assignment type, and title are required.' });
      return;
    }

    if (!requireTeacherAccess(user, classroomId)) {
      res.status(403).json({ error: 'Only classroom teachers can create SmartMark assignments.' });
      return;
    }

    const questionsInput = Array.isArray(body.questions) ? body.questions : [];
    let totalMarks =
      typeof body.totalMarks === 'number' && Number.isFinite(body.totalMarks) && body.totalMarks >= 0
        ? body.totalMarks
        : 0;

    if (assignmentType === 'mcq') {
      if (questionsInput.length === 0) {
        res.status(400).json({ error: 'Add at least one multiple-choice question.' });
        return;
      }
      totalMarks = 0;
      for (const rawQ of questionsInput) {
        const q = rawQ as Record<string, unknown>;
        const m =
          typeof q.marks === 'number' && Number.isFinite(q.marks) && q.marks > 0 ? q.marks : 1;
        totalMarks += m;
      }
    }

    let markSchemeJson: string | null = null;
    let markSchemeStatus: MarkSchemeStatus = 'not_set';
    let markSchemeIssuesJson: string | null = null;

    if (assignmentType !== 'mcq' && body.markScheme && typeof body.markScheme === 'object') {
      const normalized = normalizeMarkScheme(
        body.markScheme as Partial<StructuredMarkScheme>,
        'manual',
      );
      if (normalized.questions.length > 0) {
        if (totalMarks <= 0 && normalized.totalMarks > 0) {
          totalMarks = normalized.totalMarks;
        }
        const validation = validateStructuredMarkScheme(normalized, totalMarks);
        markSchemeJson = JSON.stringify(normalized);
        markSchemeStatus = validation.status;
        markSchemeIssuesJson = JSON.stringify(validation.issues);
      }
    } else if (assignmentType === 'mcq') {
      markSchemeStatus = 'ready';
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO smartmark_assignments (
         id, classroom_id, created_by, assignment_type, title, instructions,
         total_marks, starts_at, due_at, time_limit_minutes, auto_mark_enabled,
         mark_scheme_text, mark_scheme_json, mark_scheme_status, mark_scheme_issues_json,
         mark_scheme_analyzed_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      id,
      classroomId,
      user.id,
      assignmentType,
      title,
      instructions || null,
      Math.round(totalMarks * 100) / 100,
      startsAt,
      dueAt,
      timeLimitMinutes,
      autoMarkEnabled ? 1 : 0,
      markSchemeText || null,
      markSchemeJson,
      markSchemeStatus,
      markSchemeIssuesJson,
      now,
      now,
    );

    if (assignmentType === 'mcq') {
      const insertQ = db.prepare(
        `INSERT INTO smartmark_questions (
           id, assignment_id, order_index, prompt, options_json,
           correct_options_json, allow_multiple, marks, explanation
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      questionsInput.forEach((rawQ, idx) => {
        const q = rawQ as Record<string, unknown>;
        const prompt = typeof q.prompt === 'string' ? q.prompt.trim() : '';
        const options = Array.isArray(q.options)
          ? q.options
              .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
              .map((o) => o.trim())
          : [];
        const correctOptions = Array.isArray(q.correctOptions)
          ? q.correctOptions.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
          : [0];
        const allowMultiple = Boolean(q.allowMultiple);
        const marks =
          typeof q.marks === 'number' && Number.isFinite(q.marks) && q.marks > 0 ? q.marks : 1;
        const explanation =
          typeof q.explanation === 'string' && q.explanation.trim() ? q.explanation.trim() : null;
        insertQ.run(
          crypto.randomUUID(),
          id,
          idx,
          prompt,
          JSON.stringify(options),
          JSON.stringify(correctOptions),
          allowMultiple ? 1 : 0,
          marks,
          explanation,
        );
      });
    }

    notifyParentsOfNewAssignment({
      classroomId,
      assignmentKind: 'smartmark',
      assignmentId: id,
      title,
      dueAt,
    });

    res.status(201).json({ id, createdAt: now, markSchemeStatus });
  });

  app.get('/api/smartmark/assignments/:assignmentId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const role = getMembershipRole(row.classroom_id, user.id);
    if (!role) {
      res.status(403).json({ error: 'You do not have access to this assignment.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && role === 'teacher';
    const questions = db
      .prepare('SELECT * FROM smartmark_questions WHERE assignment_id = ? ORDER BY order_index ASC')
      .all(row.id) as Array<Record<string, unknown>>;

    const fileRows = isTeacher
      ? (db
          .prepare(
            `SELECT * FROM smartmark_files
             WHERE assignment_id = ? AND purpose != 'student_submission'
             ORDER BY created_at DESC`,
          )
          .all(row.id) as unknown as FileRow[])
      : (db
          .prepare(
            `SELECT * FROM smartmark_files
             WHERE assignment_id = ? AND purpose IN ('question_paper', 'supporting_material', 'attachment')
             ORDER BY created_at DESC`,
          )
          .all(row.id) as unknown as FileRow[]);

    let mySubmission: ReturnType<typeof loadSubmissionDetail> = null;
    if (!isTeacher) {
      const subRow = db
        .prepare('SELECT id FROM smartmark_submissions WHERE assignment_id = ? AND student_id = ?')
        .get(row.id, user.id) as { id: string } | undefined;
      if (subRow) {
        mySubmission = loadSubmissionDetail(subRow.id, false);
      }
    }

    // CONFIDENTIALITY: Never send markScheme, markSchemeText, markSchemeIssues, or MCQ answer keys to students
    res.json({
      assignment: {
        id: row.id,
        classroomId: row.classroom_id,
        classroomName: row.classroom_name,
        assignmentType: row.assignment_type,
        title: row.title,
        instructions: row.instructions ?? '',
        totalMarks: Number(row.total_marks),
        startsAt: row.starts_at,
        dueAt: row.due_at,
        timeLimitMinutes: row.time_limit_minutes,
        autoMarkEnabled: Boolean(row.auto_mark_enabled),
        markSchemeText: isTeacher ? row.mark_scheme_text ?? '' : undefined,
        markScheme: isTeacher
          ? safeJsonParse<StructuredMarkScheme | null>(row.mark_scheme_json, null)
          : undefined,
        markSchemeStatus: isTeacher
          ? ((row.mark_scheme_status || 'not_set') as MarkSchemeStatus)
          : undefined,
        markSchemeIssues: isTeacher
          ? safeJsonParse<MarkSchemeIssue[]>(row.mark_scheme_issues_json, [])
          : undefined,
        markSchemeAnalyzedAt: isTeacher ? row.mark_scheme_analyzed_at : undefined,
        createdAt: row.created_at,
      },
      questions: questions.map((q) => ({
        id: String(q.id),
        prompt: String(q.prompt),
        options: safeJsonParse<string[]>(String(q.options_json ?? '[]'), []),
        allowMultiple: Boolean(q.allow_multiple),
        marks: Number(q.marks ?? 1),
        correctOptions: isTeacher
          ? safeJsonParse<number[]>(String(q.correct_options_json ?? '[]'), [])
          : undefined,
        explanation: isTeacher && q.explanation ? String(q.explanation) : undefined,
      })),
      files: fileRows.map(toFileMeta),
      mySubmission,
      aiConfigured: isSmartMarkAiConfigured(),
    });
  });

  app.patch('/api/smartmark/assignments/:assignmentId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (!requireTeacherAccess(user, row.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can update this assignment.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const markSchemeText =
      typeof body.markSchemeText === 'string' ? body.markSchemeText.trim() : row.mark_scheme_text;
    const title =
      typeof body.title === 'string' && body.title.trim() ? body.title.trim() : row.title;
    const instructions =
      typeof body.instructions === 'string' ? body.instructions.trim() : row.instructions;
    const autoMarkEnabled =
      typeof body.autoMarkEnabled === 'boolean'
        ? body.autoMarkEnabled
          ? 1
          : 0
        : row.auto_mark_enabled;
    const totalMarks =
      typeof body.totalMarks === 'number' && Number.isFinite(body.totalMarks) && body.totalMarks >= 0
        ? Math.round(body.totalMarks * 100) / 100
        : row.total_marks;

    db.prepare(
      `UPDATE smartmark_assignments
       SET title = ?, instructions = ?, total_marks = ?, auto_mark_enabled = ?,
           mark_scheme_text = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      title,
      instructions,
      totalMarks,
      autoMarkEnabled,
      markSchemeText,
      new Date().toISOString(),
      row.id,
    );

    res.json({ ok: true });
  });

  // Save & validate structured manual mark scheme (Method B or teacher edits to Method A)
  app.put('/api/smartmark/assignments/:assignmentId/mark-scheme', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (!requireTeacherAccess(user, row.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can manage mark schemes.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawScheme = body.markScheme as Partial<StructuredMarkScheme> | undefined;
    if (!rawScheme || typeof rawScheme !== 'object') {
      res.status(400).json({ error: 'Structured mark scheme payload is required.' });
      return;
    }

    const syncTotalMarks = body.syncTotalMarks !== false;
    const normalized = normalizeMarkScheme(
      rawScheme,
      row.mark_scheme_json ? 'hybrid' : 'manual',
    );
    const nextTotal = syncTotalMarks && normalized.totalMarks > 0
      ? normalized.totalMarks
      : Number(row.total_marks);
    const validation = validateStructuredMarkScheme(normalized, nextTotal);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE smartmark_assignments
       SET mark_scheme_json = ?,
           mark_scheme_status = ?,
           mark_scheme_issues_json = ?,
           total_marks = ?,
           mark_scheme_analyzed_at = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(normalized),
      validation.status,
      JSON.stringify(validation.issues),
      nextTotal,
      now,
      now,
      row.id,
    );

    res.json({
      scheme: normalized,
      status: validation.status,
      issues: validation.issues,
      totalMarks: nextTotal,
      analyzedAt: now,
    });
  });

  // Analyze uploaded question paper + mark scheme together with AI (Method A)
  app.post('/api/smartmark/assignments/:assignmentId/mark-scheme/analyze', async (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (!requireTeacherAccess(user, row.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can run mark scheme analysis.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const markSchemeText =
      typeof body.markSchemeText === 'string'
        ? body.markSchemeText.trim()
        : row.mark_scheme_text ?? '';

    if (typeof body.markSchemeText === 'string') {
      db.prepare('UPDATE smartmark_assignments SET mark_scheme_text = ? WHERE id = ?').run(
        markSchemeText || null,
        row.id,
      );
    }

    const qpRows = db
      .prepare(
        `SELECT * FROM smartmark_files WHERE assignment_id = ? AND purpose = 'question_paper' ORDER BY created_at ASC`,
      )
      .all(row.id) as unknown as FileRow[];
    const msRows = db
      .prepare(
        `SELECT * FROM smartmark_files WHERE assignment_id = ? AND purpose = 'mark_scheme' ORDER BY created_at ASC`,
      )
      .all(row.id) as unknown as FileRow[];

    const result = await analyzeMarkSchemeWithAi({
      assignmentTitle: row.title,
      instructions: row.instructions ?? '',
      expectedTotalMarks: Number(row.total_marks),
      markSchemeText,
      questionPaperFiles: loadDocInputs(qpRows),
      markSchemeFiles: loadDocInputs(msRows),
    });

    const now = new Date().toISOString();
    const nextSchemeJson = result.scheme ? JSON.stringify(result.scheme) : row.mark_scheme_json;
    const nextTotal =
      result.scheme && result.scheme.totalMarks > 0 && Number(row.total_marks) === 0
        ? result.scheme.totalMarks
        : Number(row.total_marks);

    db.prepare(
      `UPDATE smartmark_assignments
       SET mark_scheme_json = ?,
           mark_scheme_status = ?,
           mark_scheme_issues_json = ?,
           mark_scheme_analyzed_at = ?,
           total_marks = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextSchemeJson,
      result.status,
      JSON.stringify(result.issues),
      now,
      nextTotal,
      now,
      row.id,
    );

    res.json({
      scheme: result.scheme ?? safeJsonParse<StructuredMarkScheme | null>(row.mark_scheme_json, null),
      status: result.status,
      issues: result.issues,
      aiConfigured: result.aiConfigured,
      error: result.error,
      totalMarks: nextTotal,
      analyzedAt: now,
    });
  });

  app.delete('/api/smartmark/assignments/:assignmentId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (!requireTeacherAccess(user, row.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can delete this assignment.' });
      return;
    }

    const files = db
      .prepare('SELECT id, storage_key FROM smartmark_files WHERE assignment_id = ?')
      .all(row.id) as Array<{ id: string; storage_key: string }>;
    for (const f of files) {
      const originals = db
        .prepare('SELECT storage_key FROM smartmark_scan_originals WHERE file_id = ?')
        .all(f.id) as Array<{ storage_key: string }>;
      for (const o of originals) {
        deleteSmartMarkFile(o.storage_key);
      }
      deleteSmartMarkFile(f.storage_key);
    }

    db.prepare('DELETE FROM smartmark_assignments WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  app.post('/api/smartmark/assignments/:assignmentId/files', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = getAssignmentRow(req.params.assignmentId);
    if (!row) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const role = getMembershipRole(row.classroom_id, user.id);
    if (!role) {
      res.status(403).json({ error: 'You do not have access to this assignment.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && role === 'teacher';
    const body = (req.body ?? {}) as Record<string, unknown>;
    const purpose = typeof body.purpose === 'string' ? body.purpose.trim() : 'attachment';

    if (!VALID_PURPOSES.has(purpose)) {
      res.status(400).json({ error: 'Invalid file purpose.' });
      return;
    }

    if (!isTeacher && purpose !== 'student_submission') {
      res.status(403).json({ error: 'Students can only upload submission files.' });
      return;
    }

    const decoded = decodeUploadedFile(body);
    if (!decoded.ok) {
      res.status(400).json({ error: decoded.error });
      return;
    }

    const storageKey = saveSmartMarkBuffer(decoded.buffer, decoded.originalName);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO smartmark_files (
         id, assignment_id, uploader_id, purpose, original_name, mime_type,
         size_bytes, storage_key, submission_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(
      id,
      row.id,
      user.id,
      purpose,
      decoded.originalName,
      decoded.mimeType,
      decoded.buffer.length,
      storageKey,
      now,
    );

    // Replacing/adding a mark scheme or question paper invalidates prior 'ready' status until re-analyzed
    if (isTeacher && (purpose === 'mark_scheme' || purpose === 'question_paper') && row.mark_scheme_status === 'ready') {
      const nextIssues: MarkSchemeIssue[] = [
        {
          severity: 'warning',
          message: `New ${purpose === 'mark_scheme' ? 'mark scheme' : 'question paper'} uploaded. Re-run AI analysis to verify consistency.`,
        },
      ];
      db.prepare(
        `UPDATE smartmark_assignments SET mark_scheme_status = 'needs_attention', mark_scheme_issues_json = ?, updated_at = ? WHERE id = ?`,
      ).run(JSON.stringify(nextIssues), now, row.id);
    }

    res.status(201).json({
      file: toFileMeta({
        id,
        assignment_id: row.id,
        uploader_id: user.id,
        purpose,
        original_name: decoded.originalName,
        mime_type: decoded.mimeType,
        size_bytes: decoded.buffer.length,
        storage_key: storageKey,
        submission_id: null,
        created_at: now,
      }),
    });
  });

  app.put('/api/smartmark/files/:fileId/replace', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;

    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const isTeacher = requireTeacherAccess(user, assignment.classroom_id);
    if (!isTeacher && fileRow.uploader_id !== user.id) {
      res.status(403).json({ error: 'You cannot replace this file.' });
      return;
    }

    if (fileRow.submission_id && !isTeacher) {
      res.status(403).json({ error: 'Submitted files cannot be replaced after submission.' });
      return;
    }

    const decoded = decodeUploadedFile((req.body ?? {}) as Record<string, unknown>);
    if (!decoded.ok) {
      res.status(400).json({ error: decoded.error });
      return;
    }

    const newStorageKey = saveSmartMarkBuffer(decoded.buffer, decoded.originalName);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE smartmark_files
       SET original_name = ?, mime_type = ?, size_bytes = ?, storage_key = ?, created_at = ?
       WHERE id = ?`,
    ).run(decoded.originalName, decoded.mimeType, decoded.buffer.length, newStorageKey, now, fileRow.id);

    deleteSmartMarkFile(fileRow.storage_key);

    if (
      isTeacher &&
      (fileRow.purpose === 'mark_scheme' || fileRow.purpose === 'question_paper')
    ) {
      db.prepare(
        `UPDATE smartmark_assignments
         SET mark_scheme_status = 'needs_attention',
             mark_scheme_issues_json = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        JSON.stringify([
          {
            severity: 'warning',
            message: `${fileRow.purpose === 'mark_scheme' ? 'Mark scheme' : 'Question paper'} was replaced. Re-run AI analysis to validate.`,
          },
        ]),
        now,
        assignment.id,
      );
    }

    res.json({
      file: toFileMeta({
        ...fileRow,
        original_name: decoded.originalName,
        mime_type: decoded.mimeType,
        size_bytes: decoded.buffer.length,
        storage_key: newStorageKey,
        created_at: now,
      }),
    });
  });

  app.get('/api/smartmark/files/:fileId/download', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;

    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const role = getMembershipRole(assignment.classroom_id, user.id);
    if (!role) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && role === 'teacher';
    if (!isTeacher && fileRow.purpose === 'mark_scheme') {
      res.status(403).json({ error: 'Mark schemes are confidential to teachers.' });
      return;
    }

    if (
      !isTeacher &&
      fileRow.purpose === 'student_submission' &&
      fileRow.uploader_id !== user.id
    ) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const buf = readSmartMarkBuffer(fileRow.storage_key);
    if (!buf) {
      res.status(404).json({ error: 'File contents are unavailable.' });
      return;
    }

    const safeOriginalName = String(fileRow.original_name || 'file')
      .replace(/[\r\n"\\]/g, '_')
      .slice(0, 180);
    const asciiName = safeOriginalName.replace(/[^\x20-\x7E]/g, '_') || 'file';
    res.setHeader('Content-Type', fileRow.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeOriginalName)}`,
    );
    res.send(buf);
  });

  app.delete('/api/smartmark/files/:fileId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;

    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const isTeacher = requireTeacherAccess(user, assignment.classroom_id);
    if (!isTeacher && fileRow.uploader_id !== user.id) {
      res.status(403).json({ error: 'You cannot delete this file.' });
      return;
    }

    const originals = db
      .prepare('SELECT storage_key FROM smartmark_scan_originals WHERE file_id = ?')
      .all(fileRow.id) as Array<{ storage_key: string }>;
    for (const o of originals) {
      deleteSmartMarkFile(o.storage_key);
    }
    deleteSmartMarkFile(fileRow.storage_key);
    db.prepare('DELETE FROM smartmark_files WHERE id = ?').run(fileRow.id);
    res.json({ ok: true });
  });

  // Preserve original unenhanced camera captures alongside an enhanced scanned PDF
  app.post('/api/smartmark/files/:fileId/originals', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;
    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const isTeacher = requireTeacherAccess(user, assignment.classroom_id);
    if (!isTeacher && fileRow.uploader_id !== user.id) {
      res.status(403).json({ error: 'You cannot attach original scans to this file.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawPages = Array.isArray(body.pages) ? body.pages : [];
    if (rawPages.length === 0 || rawPages.length > 20) {
      res.status(400).json({ error: 'Provide between 1 and 20 original scan pages.' });
      return;
    }

    const decodedPages: Array<{
      pageIndex: number;
      originalName: string;
      mimeType: string;
      buffer: Buffer;
    }> = [];

    for (let i = 0; i < rawPages.length; i++) {
      const p = rawPages[i] as Record<string, unknown>;
      const decoded = decodeUploadedFile(p);
      if (!decoded.ok) {
        res.status(400).json({ error: `Page ${i + 1}: ${decoded.error}` });
        return;
      }
      if (decoded.mimeType !== 'image/jpeg' && decoded.mimeType !== 'image/png') {
        res.status(400).json({ error: 'Original scan pages must be JPEG or PNG images.' });
        return;
      }
      const pageIndex =
        typeof p.pageIndex === 'number' && Number.isInteger(p.pageIndex) && p.pageIndex >= 0
          ? p.pageIndex
          : i;
      decodedPages.push({
        pageIndex,
        originalName: decoded.originalName,
        mimeType: decoded.mimeType,
        buffer: decoded.buffer,
      });
    }

    // Clear prior originals only when starting a fresh replacement batch
    const shouldReplace = body.replace !== false;
    if (shouldReplace) {
      const existing = db
        .prepare('SELECT storage_key FROM smartmark_scan_originals WHERE file_id = ?')
        .all(fileRow.id) as Array<{ storage_key: string }>;
      for (const old of existing) {
        deleteSmartMarkFile(old.storage_key);
      }
      db.prepare('DELETE FROM smartmark_scan_originals WHERE file_id = ?').run(fileRow.id);
    }

    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO smartmark_scan_originals (
         id, file_id, page_index, original_name, mime_type, size_bytes, storage_key, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const saved = decodedPages.map((p) => {
      const id = crypto.randomUUID();
      const storageKey = saveSmartMarkBuffer(p.buffer, p.originalName);
      insert.run(
        id,
        fileRow.id,
        p.pageIndex,
        p.originalName,
        p.mimeType,
        p.buffer.length,
        storageKey,
        now,
      );
      return {
        id,
        fileId: fileRow.id,
        pageIndex: p.pageIndex,
        originalName: p.originalName,
        mimeType: p.mimeType,
        sizeBytes: p.buffer.length,
        downloadUrl: `/api/smartmark/files/${encodeURIComponent(fileRow.id)}/originals/${encodeURIComponent(id)}/download`,
        createdAt: now,
      };
    });

    res.status(201).json({ originals: saved, originalsCount: saved.length });
  });

  app.get('/api/smartmark/files/:fileId/originals', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;
    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const role = getMembershipRole(assignment.classroom_id, user.id);
    if (!role) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && role === 'teacher';
    if (!isTeacher && fileRow.purpose === 'mark_scheme') {
      res.status(403).json({ error: 'Mark schemes are confidential to teachers.' });
      return;
    }
    if (
      !isTeacher &&
      fileRow.purpose === 'student_submission' &&
      fileRow.uploader_id !== user.id
    ) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT * FROM smartmark_scan_originals WHERE file_id = ? ORDER BY page_index ASC`,
      )
      .all(fileRow.id) as Array<Record<string, unknown>>;

    res.json({
      originals: rows.map((r) => ({
        id: String(r.id),
        fileId: String(r.file_id),
        pageIndex: Number(r.page_index),
        originalName: String(r.original_name),
        mimeType: String(r.mime_type),
        sizeBytes: Number(r.size_bytes),
        downloadUrl: `/api/smartmark/files/${encodeURIComponent(fileRow.id)}/originals/${encodeURIComponent(String(r.id))}/download`,
        createdAt: String(r.created_at),
      })),
    });
  });

  app.get('/api/smartmark/files/:fileId/originals/:originalId/download', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const fileRow = db
      .prepare('SELECT * FROM smartmark_files WHERE id = ?')
      .get(req.params.fileId) as unknown as FileRow | undefined;
    if (!fileRow) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const assignment = getAssignmentRow(fileRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const role = getMembershipRole(assignment.classroom_id, user.id);
    if (!role) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && role === 'teacher';
    if (!isTeacher && fileRow.purpose === 'mark_scheme') {
      res.status(403).json({ error: 'Mark schemes are confidential to teachers.' });
      return;
    }
    if (
      !isTeacher &&
      fileRow.purpose === 'student_submission' &&
      fileRow.uploader_id !== user.id
    ) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const orig = db
      .prepare('SELECT * FROM smartmark_scan_originals WHERE id = ? AND file_id = ?')
      .get(req.params.originalId, fileRow.id) as Record<string, unknown> | undefined;
    if (!orig) {
      res.status(404).json({ error: 'Original scan not found.' });
      return;
    }

    const buf = readSmartMarkBuffer(String(orig.storage_key));
    if (!buf) {
      res.status(404).json({ error: 'Original scan contents are unavailable.' });
      return;
    }

    const safeOriginalName = String(orig.original_name || 'file')
      .replace(/[\r\n"\\]/g, '_')
      .slice(0, 180);
    const asciiName = safeOriginalName.replace(/[^\x20-\x7E]/g, '_') || 'file';
    res.setHeader('Content-Type', String(orig.mime_type));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeOriginalName)}`,
    );
    res.send(buf);
  });

  app.post('/api/smartmark/assignments/:assignmentId/submit', async (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const assignment = getAssignmentRow(req.params.assignmentId);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (getMembershipRole(assignment.classroom_id, user.id) !== 'student') {
      res.status(403).json({ error: 'Only classroom students can submit assignments.' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM smartmark_submissions WHERE assignment_id = ? AND student_id = ?')
      .get(assignment.id, user.id) as { id: string } | undefined;
    if (existing) {
      res.status(409).json({ error: 'You have already submitted this assignment.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const mcqAnswers = (
      body.mcqAnswers && typeof body.mcqAnswers === 'object' ? body.mcqAnswers : {}
    ) as Record<string, number[]>;
    const writtenAnswer = typeof body.writtenAnswer === 'string' ? body.writtenAnswer.trim() : '';
    const fileIds = Array.isArray(body.fileIds)
      ? body.fileIds.filter((v): v is string => typeof v === 'string')
      : [];

    if (assignment.assignment_type !== 'mcq' && !writtenAnswer && fileIds.length === 0) {
      res.status(400).json({ error: 'Please write an answer or upload at least one file before submitting.' });
      return;
    }

    let evaluation;
    let handwritingTranscript: HandwritingTranscript | null = null;

    if (assignment.assignment_type === 'mcq') {
      const qRows = db
        .prepare(
          'SELECT * FROM smartmark_questions WHERE assignment_id = ? ORDER BY order_index ASC',
        )
        .all(assignment.id) as Array<Record<string, unknown>>;

      evaluation = evaluateMcqSubmission(
        qRows.map((q) => ({
          id: String(q.id),
          orderIndex: Number(q.order_index),
          prompt: String(q.prompt),
          options: safeJsonParse<string[]>(String(q.options_json ?? '[]'), []),
          correctOptions: safeJsonParse<number[]>(String(q.correct_options_json ?? '[]'), []),
          allowMultiple: Boolean(q.allow_multiple),
          marks: Number(q.marks ?? 1),
          explanation: q.explanation ? String(q.explanation) : null,
        })),
        mcqAnswers,
      );
    } else {
      const studentFileRows =
        fileIds.length > 0
          ? (db
              .prepare(
                `SELECT * FROM smartmark_files
                 WHERE assignment_id = ? AND uploader_id = ? AND purpose = 'student_submission'
                   AND id IN (${fileIds.map(() => '?').join(', ')})`,
              )
              .all(assignment.id, user.id, ...fileIds) as unknown as FileRow[])
          : [];

      const studentDocs = loadDocInputs(studentFileRows);
      const hasUnsupportedFiles = studentDocs.some(
        (d) =>
          d.mimeType === 'application/msword' ||
          d.mimeType ===
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );

      const markScheme = safeJsonParse<StructuredMarkScheme | null>(
        assignment.mark_scheme_json,
        null,
      );
      const markSchemeStatus = (assignment.mark_scheme_status || 'not_set') as MarkSchemeStatus;

      if (studentDocs.length > 0) {
        const ocr = await transcribeHandwrittenSubmission({
          files: studentDocs,
          markScheme,
        });
        handwritingTranscript = ocr.transcript;
      }

      const qpRows = db
        .prepare(
          `SELECT * FROM smartmark_files WHERE assignment_id = ? AND purpose = 'question_paper' ORDER BY created_at ASC`,
        )
        .all(assignment.id) as unknown as FileRow[];

      evaluation = await evaluateTheoreticalSubmission({
        assignmentTitle: assignment.title,
        maxMarks: Number(assignment.total_marks),
        markScheme,
        markSchemeStatus,
        autoMarkEnabled: Boolean(assignment.auto_mark_enabled),
        writtenAnswer,
        handwritingTranscript,
        hasUnsupportedFiles,
        questionPaperFiles: loadDocInputs(qpRows),
        studentFiles: studentDocs,
      });
    }

    const submissionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const originalSnapshot = {
      capturedAt: now,
      status: evaluation.status,
      autoTotalMarks: evaluation.autoTotalMarks,
      maxMarks: evaluation.maxMarks,
      percentage: evaluation.percentage,
      markingNote: evaluation.markingNote,
      questionResults: evaluation.questionResults.map((qr) => ({
        questionKey: qr.questionKey,
        questionLabel: qr.questionLabel,
        maxMarks: qr.maxMarks,
        autoMarksAwarded: qr.autoMarksAwarded,
        confidence: qr.confidence,
        needsManualReview: qr.needsManualReview,
        flagReason: qr.flagReason,
        autoFeedback: qr.autoFeedback,
      })),
    };

    db.prepare(
      `INSERT INTO smartmark_submissions (
         id, assignment_id, student_id, mcq_answers_json, written_answer,
         handwriting_transcript_json, status, auto_total_marks, official_total_marks,
         max_marks, percentage, is_provisional, pending_review_count, marking_note,
         overall_feedback, original_ai_snapshot_json, submitted_at, last_edited_at, last_edited_by_name
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, NULL, NULL)`,
    ).run(
      submissionId,
      assignment.id,
      user.id,
      assignment.assignment_type === 'mcq' ? JSON.stringify(mcqAnswers) : null,
      writtenAnswer || null,
      handwritingTranscript ? JSON.stringify(handwritingTranscript) : null,
      evaluation.status,
      evaluation.autoTotalMarks,
      evaluation.officialTotalMarks,
      evaluation.maxMarks,
      evaluation.percentage,
      evaluation.isProvisional ? 1 : 0,
      evaluation.pendingReviewCount,
      evaluation.markingNote,
      JSON.stringify(originalSnapshot),
      now,
    );

    const insertQR = db.prepare(
      `INSERT INTO smartmark_question_results (
         id, submission_id, question_key, question_label, order_index, max_marks,
         auto_marks_awarded, official_marks_awarded, is_correct, student_response_summary,
         correct_answer_summary, marking_criterion_text, criteria_breakdown_json,
         confidence, needs_manual_review, flag_reason, auto_feedback, official_feedback
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const qr of evaluation.questionResults) {
      insertQR.run(
        crypto.randomUUID(),
        submissionId,
        qr.questionKey,
        qr.questionLabel,
        qr.orderIndex,
        qr.maxMarks,
        qr.autoMarksAwarded,
        qr.officialMarksAwarded,
        qr.isCorrect === null ? null : qr.isCorrect ? 1 : 0,
        qr.studentResponseSummary,
        qr.correctAnswerSummary,
        qr.markingCriterionText,
        JSON.stringify(qr.criteriaBreakdown ?? []),
        qr.confidence,
        qr.needsManualReview ? 1 : 0,
        qr.flagReason,
        qr.autoFeedback,
        qr.officialFeedback,
      );
    }

    if (fileIds.length > 0) {
      const bindFile = db.prepare(
        `UPDATE smartmark_files
         SET submission_id = ?
         WHERE id = ? AND assignment_id = ? AND uploader_id = ? AND purpose = 'student_submission'`,
      );
      for (const fId of fileIds) {
        bindFile.run(submissionId, fId, assignment.id, user.id);
      }
    }

    db.prepare(
      `INSERT INTO smartmark_audit_log (id, submission_id, actor_id, actor_name, action, note, changes_json, created_at)
       VALUES (?, ?, NULL, 'PATH SmartMark', 'auto_marked', ?, NULL, ?)`,
    ).run(crypto.randomUUID(), submissionId, evaluation.markingNote, now);

    // Notify student when results are immediately released or provisional
    createNotification({
      userId: user.id,
      category: 'academic',
      preferenceKey: evaluation.isProvisional ? undefined : 'assignmentReleasedMarks',
      title: evaluation.isProvisional
        ? `Submission received: ${assignment.title}`
        : `Result released: ${assignment.title}`,
      message: evaluation.isProvisional
        ? 'Your work is saved. One or more items are awaiting teacher review.'
        : `Your score: ${evaluation.officialTotalMarks}/${evaluation.maxMarks}${
            evaluation.percentage !== null ? ` (${evaluation.percentage}%)` : ''
          }.`,
      refType: 'smartmark_submission',
      refId: submissionId,
      classroomId: assignment.classroom_id,
      targetScreen: 'signed-in',
      targetSection: 'classrooms',
      targetSubtab: assignment.assignment_type === 'file_assignment' ? 'homework' : 'exams',
      targetItemId: assignment.id,
    });

    const hasValidSmContent =
      (assignment.assignment_type === 'mcq' && Object.keys(mcqAnswers).length > 0) ||
      writtenAnswer.trim().length > 0 ||
      fileIds.length > 0;
    const wonSmBonus = tryAwardFirstSubmissionBonus({
      classroomId: assignment.classroom_id,
      assignmentKind: 'smartmark',
      assignmentId: assignment.id,
      studentId: user.id,
      submissionId,
      submittedAtIso: now,
      deadlineIso: assignment.due_at,
      isValidSubmission: hasValidSmContent,
    });

    if (
      !evaluation.isProvisional &&
      evaluation.officialTotalMarks !== null &&
      evaluation.maxMarks > 0
    ) {
      recordAcademicGradePoints({
        classroomId: assignment.classroom_id,
        assignmentKind: 'smartmark',
        assignmentId: assignment.id,
        studentId: user.id,
        marksEarned: evaluation.officialTotalMarks,
        totalMarks: evaluation.maxMarks,
        submissionTimestamp: now,
      });
      evaluateAndNotifyParentsOfResult({
        studentId: user.id,
        classroomId: assignment.classroom_id,
        assignmentKind: 'smartmark',
        assignmentId: assignment.id,
        submissionId,
        assignmentTitle: assignment.title,
        marksEarned: evaluation.officialTotalMarks,
        maxMarks: evaluation.maxMarks,
        feedback: evaluation.markingNote,
        isProvisional: false,
      });
    }

    if (wonSmBonus || (!evaluation.isProvisional && evaluation.officialTotalMarks !== null)) {
      recordClassroomRankingChanges(assignment.classroom_id);
    }

    const submission = loadSubmissionDetail(submissionId, false);
    res.status(201).json({ submission });
  });

  app.get('/api/smartmark/assignments/:assignmentId/submissions', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const assignment = getAssignmentRow(req.params.assignmentId);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    if (!requireTeacherAccess(user, assignment.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can view all submissions.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT
           u.id AS student_id,
           u.username,
           u.display_name,
           ss.id AS submission_id,
           ss.status,
           ss.official_total_marks,
           ss.auto_total_marks,
           ss.max_marks,
           ss.is_provisional,
           ss.pending_review_count,
           ss.submitted_at
         FROM classroom_members cm
         JOIN users u ON u.id = cm.user_id
         LEFT JOIN smartmark_submissions ss
           ON ss.assignment_id = ? AND ss.student_id = u.id
         WHERE cm.classroom_id = ? AND cm.role = 'student'
         ORDER BY LOWER(COALESCE(u.display_name, u.username)) ASC`,
      )
      .all(assignment.id, assignment.classroom_id) as Array<Record<string, unknown>>;

    res.json({
      submissions: rows.map((r) => ({
        studentId: String(r.student_id),
        username: String(r.username),
        displayName: String(r.display_name || r.username),
        submissionId: r.submission_id ? String(r.submission_id) : null,
        status: r.status ? String(r.status) : null,
        autoTotalMarks:
          r.auto_total_marks === null || r.auto_total_marks === undefined
            ? null
            : Number(r.auto_total_marks),
        officialTotalMarks:
          r.official_total_marks === null || r.official_total_marks === undefined
            ? null
            : Number(r.official_total_marks),
        maxMarks: Number(r.max_marks ?? assignment.total_marks),
        isProvisional: Boolean(r.is_provisional),
        flaggedCount: Number(r.pending_review_count ?? 0),
        submittedAt: r.submitted_at ? String(r.submitted_at) : null,
      })),
    });
  });

  app.get('/api/smartmark/submissions/:submissionId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const rawRow = db
      .prepare('SELECT assignment_id, student_id FROM smartmark_submissions WHERE id = ?')
      .get(req.params.submissionId) as { assignment_id: string; student_id: string } | undefined;

    if (!rawRow) {
      res.status(404).json({ error: 'Submission not found.' });
      return;
    }

    const assignment = getAssignmentRow(rawRow.assignment_id);
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const isTeacher = requireTeacherAccess(user, assignment.classroom_id);
    if (!isTeacher && rawRow.student_id !== user.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const sub = loadSubmissionDetail(req.params.submissionId, isTeacher);
    res.json({ submission: sub });
  });

  app.patch('/api/smartmark/submissions/:submissionId/override', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const subRow = db
      .prepare('SELECT * FROM smartmark_submissions WHERE id = ?')
      .get(req.params.submissionId) as Record<string, unknown> | undefined;

    if (!subRow) {
      res.status(404).json({ error: 'Submission not found.' });
      return;
    }

    const assignment = getAssignmentRow(String(subRow.assignment_id));
    if (!assignment || !requireTeacherAccess(user, assignment.classroom_id)) {
      res.status(403).json({ error: 'Only teachers can update official marks.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const edits = Array.isArray(body.questionEdits) ? body.questionEdits : [];
    const totalOverride =
      typeof body.officialTotalMarksOverride === 'number' &&
      Number.isFinite(body.officialTotalMarksOverride)
        ? body.officialTotalMarksOverride
        : null;
    const overallFeedback =
      typeof body.overallFeedback === 'string' ? body.overallFeedback.trim() : '';
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;

    const existingQRows = db
      .prepare(
        'SELECT question_key, question_label, official_marks_awarded, official_feedback, needs_manual_review, max_marks FROM smartmark_question_results WHERE submission_id = ?',
      )
      .all(req.params.submissionId) as Array<{
      question_key: string;
      question_label: string;
      official_marks_awarded: number | null;
      official_feedback: string;
      needs_manual_review: number;
      max_marks: number;
    }>;

    const existingMap = new Map(existingQRows.map((r) => [r.question_key, r]));
    const changes: Array<Record<string, unknown>> = [];
    let resolvedAnyFlag = false;

    const updateQ = db.prepare(
      `UPDATE smartmark_question_results
       SET official_marks_awarded = ?,
           official_feedback = ?,
           needs_manual_review = ?,
           is_correct = ?
       WHERE submission_id = ? AND question_key = ?`,
    );

    for (const rawEdit of edits) {
      const edit = rawEdit as Record<string, unknown>;
      const qKey = typeof edit.questionKey === 'string' ? edit.questionKey : '';
      const prev = existingMap.get(qKey);
      if (!prev) continue;

      const marks =
        typeof edit.marksAwarded === 'number' && Number.isFinite(edit.marksAwarded)
          ? Math.max(0, Math.min(prev.max_marks, Math.round(edit.marksAwarded * 100) / 100))
          : null;
      const feedback = typeof edit.feedback === 'string' ? edit.feedback.trim() : '';
      const resolveFlag = Boolean(edit.resolveFlag);
      if (resolveFlag && prev.needs_manual_review) resolvedAnyFlag = true;

      const isCorrect =
        marks === null ? null : prev.max_marks > 0 ? (marks >= prev.max_marks ? 1 : 0) : null;

      if (
        prev.official_marks_awarded !== marks ||
        prev.official_feedback !== feedback ||
        Boolean(prev.needs_manual_review) === resolveFlag
      ) {
        changes.push({
          questionKey: qKey,
          label: prev.question_label,
          fromMarks: prev.official_marks_awarded,
          toMarks: marks,
          flagResolved: resolveFlag && Boolean(prev.needs_manual_review),
        });
      }

      updateQ.run(marks, feedback, resolveFlag ? 0 : 1, isCorrect, req.params.submissionId, qKey);
    }

    const qRows = db
      .prepare(
        'SELECT official_marks_awarded, needs_manual_review FROM smartmark_question_results WHERE submission_id = ?',
      )
      .all(req.params.submissionId) as Array<{
      official_marks_awarded: number | null;
      needs_manual_review: number;
    }>;

    const pendingCount = qRows.filter((r) => Boolean(r.needs_manual_review)).length;
    const maxMarks = Number(subRow.max_marks ?? assignment.total_marks);
    const summedMarks = qRows.reduce((sum, r) => sum + (r.official_marks_awarded ?? 0), 0);
    const finalTotal =
      totalOverride !== null
        ? Math.max(0, Math.min(maxMarks, Math.round(totalOverride * 100) / 100))
        : qRows.some((r) => r.official_marks_awarded !== null)
          ? Math.max(0, Math.min(maxMarks, Math.round(summedMarks * 100) / 100))
          : null;
    const percentage =
      finalTotal !== null && maxMarks > 0 ? Math.round((finalTotal / maxMarks) * 100) : null;
    const isProvisional = pendingCount > 0 && totalOverride === null;
    const now = new Date().toISOString();
    const actorName = user.display_name || user.username;

    if (subRow.official_total_marks !== finalTotal) {
      changes.push({
        field: 'officialTotalMarks',
        fromMarks: subRow.official_total_marks,
        toMarks: finalTotal,
      });
    }

    db.prepare(
      `UPDATE smartmark_submissions
       SET status = 'teacher_reviewed',
           official_total_marks = ?,
           percentage = ?,
           is_provisional = ?,
           pending_review_count = ?,
           overall_feedback = ?,
           last_edited_at = ?,
           last_edited_by_name = ?
       WHERE id = ?`,
    ).run(
      finalTotal,
      percentage,
      isProvisional ? 1 : 0,
      pendingCount,
      overallFeedback,
      now,
      actorName,
      req.params.submissionId,
    );

    // NEVER overwrite original_ai_snapshot_json, auto_total_marks, or auto_feedback
    db.prepare(
      `INSERT INTO smartmark_audit_log (id, submission_id, actor_id, actor_name, action, note, changes_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      req.params.submissionId,
      user.id,
      actorName,
      resolvedAnyFlag ? 'flag_resolved' : 'teacher_edited',
      note || `Updated official mark${finalTotal !== null ? ` to ${finalTotal}/${maxMarks}` : ''}.`,
      JSON.stringify(changes),
      now,
    );

    createNotification({
      userId: String(subRow.student_id),
      category: 'academic',
      preferenceKey: 'assignmentCorrectedResults',
      title: `Result updated: ${assignment.title}`,
      message:
        finalTotal !== null
          ? `Your teacher updated your official result to ${finalTotal}/${maxMarks}${
              percentage !== null ? ` (${percentage}%)` : ''
            }.`
          : 'Your teacher reviewed and updated your submission.',
      refType: 'smartmark_submission',
      refId: req.params.submissionId,
      classroomId: assignment.classroom_id,
      targetScreen: 'signed-in',
      targetSection: 'classrooms',
      targetSubtab: assignment.assignment_type === 'file_assignment' ? 'homework' : 'exams',
      targetItemId: assignment.id,
    });

    if (finalTotal !== null && maxMarks > 0) {
      recordAcademicGradePoints({
        classroomId: assignment.classroom_id,
        assignmentKind: 'smartmark',
        assignmentId: assignment.id,
        studentId: String(subRow.student_id),
        marksEarned: finalTotal,
        totalMarks: maxMarks,
        submissionTimestamp: subRow.submitted_at ? String(subRow.submitted_at) : null,
      });
      if (!isProvisional) {
        evaluateAndNotifyParentsOfResult({
          studentId: String(subRow.student_id),
          classroomId: assignment.classroom_id,
          assignmentKind: 'smartmark',
          assignmentId: assignment.id,
          submissionId: req.params.submissionId,
          assignmentTitle: assignment.title,
          marksEarned: finalTotal,
          maxMarks,
          feedback: overallFeedback || undefined,
          isProvisional: false,
          isCorrection: true,
        });
      }
      recordClassroomRankingChanges(assignment.classroom_id);
    }

    const updated = loadSubmissionDetail(req.params.submissionId, true);
    res.json({ submission: updated });
  });
}
