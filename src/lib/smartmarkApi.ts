import { apiFetch } from './apiClient';

export type SmartMarkAssignmentType = 'mcq' | 'theoretical' | 'file_assignment';

export type SmartMarkFilePurpose =
  | 'question_paper'
  | 'mark_scheme'
  | 'supporting_material'
  | 'attachment'
  | 'student_submission';

export type MarkSchemeStatus = 'not_set' | 'ready' | 'needs_attention';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export const SMARTMARK_FILE_ACCEPT =
  '.pdf,.doc,.docx,.jpg,.jpeg,.png,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png';

export const SMARTMARK_MAX_FILE_BYTES = 10 * 1024 * 1024;

export const SMARTMARK_TYPE_META: Record<
  SmartMarkAssignmentType,
  { label: string; shortLabel: string; description: string }
> = {
  mcq: {
    label: 'Multiple-Choice',
    shortLabel: 'MCQ',
    description: 'Auto-graded single or multi-select questions.',
  },
  theoretical: {
    label: 'Theoretical Exam',
    shortLabel: 'Theoretical',
    description: 'Written or handwritten papers graded by meaning.',
  },
  file_assignment: {
    label: 'File Assignment',
    shortLabel: 'File',
    description: 'PDF, Word, or image coursework submissions.',
  },
};

export interface MarkSchemeRules {
  partialMarking: boolean;
  methodMarks: boolean;
  errorCarriedForward: boolean;
  requireTerminology: boolean;
  unitsAndSigFigs: boolean;
  mathematicalWorking: boolean;
  diagramLabelling: boolean;
}

export interface MarkSchemePoint {
  id: string;
  description: string;
  marks: number;
  alternativeAnswers: string[];
  requiredTerminology: string[];
  isMethodMark: boolean;
  partialCreditRule: string;
}

export interface MarkSchemeQuestion {
  id: string;
  questionNumber: string;
  parentQuestion?: string;
  questionText: string;
  requiredKnowledge: string;
  maxMarks: number;
  markingPoints: MarkSchemePoint[];
  alternativeAnswers: string[];
  unitsOrSigFigs: string;
  specialInstructions: string;
  rules: MarkSchemeRules;
}

export interface StructuredMarkScheme {
  source: 'uploaded' | 'manual' | 'hybrid';
  subject: string;
  generalInstructions: string;
  totalMarks: number;
  questions: MarkSchemeQuestion[];
}

export interface MarkSchemeIssue {
  severity: 'error' | 'warning';
  questionNumber?: string;
  message: string;
}

export interface HandwritingTranscriptItem {
  questionNumber: string;
  transcribedText: string;
  notationNotes: string;
  legibility: 'clear' | 'partial' | 'unreadable';
  ambiguityNote: string;
}

export interface HandwritingTranscript {
  hasHandwrittenFiles: boolean;
  filesProcessed: number;
  items: HandwritingTranscriptItem[];
  overallNote: string;
}

export interface CriterionEvaluation {
  pointId: string;
  description: string;
  maxMarks: number;
  marksAwarded: number;
  status: 'met' | 'partial' | 'missed' | 'flagged';
  reason: string;
  matchedAlternative: string | null;
}

export interface SmartMarkFileMeta {
  id: string;
  assignmentId: string;
  purpose: SmartMarkFilePurpose;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  originalsCount?: number;
  createdAt: string;
}

export interface SmartMarkScanOriginalMeta {
  id: string;
  fileId: string;
  pageIndex: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: string;
}

export interface SmartMarkQuestion {
  id: string;
  prompt: string;
  options: string[];
  allowMultiple: boolean;
  marks: number;
  correctOptions?: number[];
  explanation?: string;
}

export interface SmartMarkQuestionResult {
  id: string;
  questionKey: string;
  questionLabel: string;
  maxMarks: number;
  autoMarksAwarded: number | null;
  officialMarksAwarded: number | null;
  isCorrect: boolean | null;
  studentResponseSummary: string;
  correctAnswerSummary: string | null;
  markingCriterionText?: string | null;
  criteriaBreakdown?: CriterionEvaluation[];
  confidence?: ConfidenceLevel;
  needsManualReview: boolean;
  flagReason: string | null;
  autoFeedback?: string;
  officialFeedback: string;
}

export interface SmartMarkAuditChange {
  questionKey?: string;
  field?: string;
  label?: string;
  fromMarks?: number | null;
  toMarks?: number | null;
  flagResolved?: boolean;
}

export interface SmartMarkAuditEntry {
  id: string;
  actorName: string;
  action: string;
  note: string | null;
  changes?: SmartMarkAuditChange[];
  createdAt: string;
}

export interface SmartMarkSubmissionDetail {
  id: string;
  assignmentId: string;
  studentId: string;
  username: string;
  displayName: string;
  writtenAnswer: string;
  handwritingTranscript?: HandwritingTranscript | null;
  status: 'auto_marked' | 'provisional' | 'teacher_reviewed';
  autoTotalMarks: number | null;
  officialTotalMarks: number | null;
  maxMarks: number;
  percentage: number | null;
  isProvisional: boolean;
  pendingReviewCount: number;
  markingNote: string;
  overallFeedback: string;
  originalAiSnapshot?: {
    capturedAt: string;
    status: string;
    autoTotalMarks: number | null;
    maxMarks: number;
    percentage: number | null;
    markingNote: string;
  } | null;
  submittedAt: string;
  lastEditedAt: string | null;
  lastEditedByName?: string | null;
  files: SmartMarkFileMeta[];
  questionResults: SmartMarkQuestionResult[];
  auditLog: SmartMarkAuditEntry[];
}

export interface SmartMarkSubmissionRow {
  studentId: string;
  username: string;
  displayName: string;
  submissionId: string | null;
  status: string | null;
  autoTotalMarks?: number | null;
  officialTotalMarks: number | null;
  maxMarks: number;
  isProvisional: boolean;
  flaggedCount: number;
  submittedAt: string | null;
}

export interface SmartMarkSummaryItem {
  id: string;
  classroomId: string;
  classroomName: string;
  assignmentType: SmartMarkAssignmentType;
  title: string;
  totalMarks: number;
  startsAt: string | null;
  dueAt: string | null;
  timeLimitMinutes: number | null;
  markSchemeStatus?: MarkSchemeStatus;
  createdAt: string;
  teacherStats: {
    totalStudents: number;
    submittedCount: number;
    pendingReviewCount: number;
    finalizedCount: number;
  } | null;
  mySubmission: SmartMarkSubmissionDetail | null;
}

export interface SmartMarkDetailPayload {
  assignment: {
    id: string;
    classroomId: string;
    classroomName: string;
    assignmentType: SmartMarkAssignmentType;
    title: string;
    instructions: string;
    totalMarks: number;
    startsAt: string | null;
    dueAt: string | null;
    timeLimitMinutes: number | null;
    autoMarkEnabled: boolean;
    markSchemeText?: string;
    markScheme?: StructuredMarkScheme | null;
    markSchemeStatus?: MarkSchemeStatus;
    markSchemeIssues?: MarkSchemeIssue[];
    markSchemeAnalyzedAt?: string | null;
    createdAt: string;
  };
  questions: SmartMarkQuestion[];
  files: SmartMarkFileMeta[];
  mySubmission: SmartMarkSubmissionDetail | null;
  aiConfigured?: boolean;
}

export function isAllowedSmartMarkFile(file: File): string | null {
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > SMARTMARK_MAX_FILE_BYTES) {
    return `"${file.name}" exceeds the 10 MB maximum file size.`;
  }
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const allowedExt = new Set(['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png']);
  if (!allowedExt.has(ext)) {
    return `"${file.name}" is not supported. Upload PDF, DOC, DOCX, JPG, or PNG files only.`;
  }
  return null;
}

export function formatSmartMarkFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSmartMarkPurpose(purpose: SmartMarkFilePurpose): string {
  switch (purpose) {
    case 'question_paper':
      return 'Question Paper';
    case 'mark_scheme':
      return 'Mark Scheme';
    case 'supporting_material':
      return 'Supporting Material';
    case 'student_submission':
      return 'Student Submission';
    default:
      return 'Attachment';
  }
}

export function formatFlagReason(reason: string | null, lang: 'en' | 'ar' | 'fr' = 'en'): string {
  if (lang === 'ar') {
    if (!reason) return 'يحتاج إلى مراجعة المعلم قبل الاعتماد النهائي.';
    switch (reason) {
      case 'missing_mark_scheme':
        return 'تم تحديده لمراجعة المعلم — لا يوجد نموذج إجابة مُعتمد مرفق.';
      case 'mark_scheme_needs_attention':
        return 'تم تحديده لمراجعة المعلم — نموذج الإجابة يحتاج إلى مراجعة.';
      case 'manual_review_requested':
        return 'في انتظار التصحيح اليدوي من المعلم.';
      case 'ai_unconfigured':
        return 'في انتظار مراجعة المعلم — خدمة التصحيح التلقائي غير مُفعّلة.';
      case 'unreadable_handwriting':
        return 'تم تحديده لمراجعة المعلم — تعذّرت قراءة خط اليد بدقة موثوقة.';
      case 'unsupported_file_format':
        return 'تم تحديده لمراجعة المعلم — مستند Word المرفق يحتاج إلى فحص يدوي.';
      case 'ai_error':
        return 'تم تحديده لمراجعة المعلم — تعذّر إكمال طلب التصحيح التلقائي.';
      case 'low_confidence':
        return 'تم تحديده لمراجعة المعلم — مستوى الثقة غير كافٍ للإصدار التلقائي.';
      default:
        return reason;
    }
  }
  if (!reason) return 'Needs teacher review before finalizing.';
  switch (reason) {
    case 'missing_mark_scheme':
      return 'Flagged for teacher review — no validated mark scheme attached.';
    case 'mark_scheme_needs_attention':
      return 'Flagged for teacher review — mark scheme needs attention.';
    case 'manual_review_requested':
      return 'Queued for manual teacher marking.';
    case 'ai_unconfigured':
      return 'Queued for teacher review — automatic marking service is not configured.';
    case 'unreadable_handwriting':
      return 'Flagged for teacher review — handwriting could not be read reliably.';
    case 'unsupported_file_format':
      return 'Flagged for teacher review — attached Word document requires manual inspection.';
    case 'ai_error':
      return 'Flagged for teacher review — AI marking request failed.';
    case 'low_confidence':
      return 'Flagged for teacher review — insufficient confidence for automatic release.';
    default:
      return reason;
  }
}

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

export function fetchSmartMarkAssignments(params?: {
  classroomId?: string;
  category?: 'exams' | 'homework';
}) {
  const qs = new URLSearchParams();
  if (params?.classroomId) qs.set('classroomId', params.classroomId);
  if (params?.category) qs.set('category', params.category);
  const query = qs.toString();
  return requestJson<{ assignments: SmartMarkSummaryItem[] }>(
    `/api/smartmark/assignments${query ? `?${query}` : ''}`,
  );
}

export function createSmartMarkAssignment(payload: {
  classroomId: string;
  assignmentType: SmartMarkAssignmentType;
  title: string;
  instructions?: string;
  totalMarks: number;
  startsAt?: string | null;
  dueAt?: string | null;
  timeLimitMinutes?: number | null;
  autoMarkEnabled?: boolean;
  markSchemeText?: string;
  markScheme?: StructuredMarkScheme | null;
  questions?: Array<{
    prompt: string;
    options: string[];
    correctOptions: number[];
    allowMultiple: boolean;
    marks: number;
    explanation?: string;
  }>;
}) {
  return requestJson<{ id: string; createdAt: string; markSchemeStatus: MarkSchemeStatus }>(
    '/api/smartmark/assignments',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function fetchSmartMarkDetail(assignmentId: string) {
  return requestJson<SmartMarkDetailPayload>(
    `/api/smartmark/assignments/${encodeURIComponent(assignmentId)}`,
  );
}

export function updateSmartMarkAssignment(
  assignmentId: string,
  payload: {
    title?: string;
    instructions?: string;
    totalMarks?: number;
    autoMarkEnabled?: boolean;
    markSchemeText?: string;
  },
) {
  return requestJson<{ ok: true }>(
    `/api/smartmark/assignments/${encodeURIComponent(assignmentId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export function saveStructuredMarkScheme(
  assignmentId: string,
  markScheme: StructuredMarkScheme,
  syncTotalMarks = true,
) {
  return requestJson<{
    scheme: StructuredMarkScheme;
    status: MarkSchemeStatus;
    issues: MarkSchemeIssue[];
    totalMarks: number;
    analyzedAt: string;
  }>(`/api/smartmark/assignments/${encodeURIComponent(assignmentId)}/mark-scheme`, {
    method: 'PUT',
    body: JSON.stringify({ markScheme, syncTotalMarks }),
  });
}

export function analyzeSmartMarkScheme(assignmentId: string, markSchemeText?: string) {
  return requestJson<{
    scheme: StructuredMarkScheme | null;
    status: MarkSchemeStatus;
    issues: MarkSchemeIssue[];
    aiConfigured: boolean;
    error?: string;
    totalMarks: number;
    analyzedAt: string;
  }>(`/api/smartmark/assignments/${encodeURIComponent(assignmentId)}/mark-scheme/analyze`, {
    method: 'POST',
    body: JSON.stringify({ markSchemeText }),
  });
}

export function deleteSmartMarkAssignment(assignmentId: string) {
  return requestJson<{ ok: true }>(
    `/api/smartmark/assignments/${encodeURIComponent(assignmentId)}`,
    {
      method: 'DELETE',
    },
  );
}

function readFileAsDataUrl(file: File, onProgress?: (pct: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(70, Math.round((ev.loaded / ev.total) * 70)));
      }
    };
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

export async function uploadSmartMarkFile(params: {
  assignmentId: string;
  file: File;
  purpose: SmartMarkFilePurpose;
  onProgress?: (pct: number) => void;
}): Promise<{ ok: true; file: SmartMarkFileMeta } | { ok: false; error: string }> {
  const validationError = isAllowedSmartMarkFile(params.file);
  if (validationError) return { ok: false, error: validationError };

  try {
    const dataUrl = await readFileAsDataUrl(params.file, params.onProgress);
    params.onProgress?.(85);
    const res = await requestJson<{ file: SmartMarkFileMeta }>(
      `/api/smartmark/assignments/${encodeURIComponent(params.assignmentId)}/files`,
      {
        method: 'POST',
        body: JSON.stringify({
          filename: params.file.name,
          mimeType: params.file.type || 'application/octet-stream',
          purpose: params.purpose,
          dataUrl,
        }),
      },
    );
    if (!res.ok) return res;
    params.onProgress?.(100);
    return { ok: true, file: res.data.file };
  } catch {
    return { ok: false, error: 'Could not read or upload file.' };
  }
}

export async function replaceSmartMarkFile(params: {
  fileId: string;
  file: File;
  onProgress?: (pct: number) => void;
}): Promise<{ ok: true; file: SmartMarkFileMeta } | { ok: false; error: string }> {
  const validationError = isAllowedSmartMarkFile(params.file);
  if (validationError) return { ok: false, error: validationError };

  try {
    const dataUrl = await readFileAsDataUrl(params.file, params.onProgress);
    params.onProgress?.(85);
    const res = await requestJson<{ file: SmartMarkFileMeta }>(
      `/api/smartmark/files/${encodeURIComponent(params.fileId)}/replace`,
      {
        method: 'PUT',
        body: JSON.stringify({
          filename: params.file.name,
          mimeType: params.file.type || 'application/octet-stream',
          dataUrl,
        }),
      },
    );
    if (!res.ok) return res;
    params.onProgress?.(100);
    return { ok: true, file: res.data.file };
  } catch {
    return { ok: false, error: 'Could not read or replace file.' };
  }
}

export function deleteSmartMarkFile(fileId: string) {
  return requestJson<{ ok: true }>(
    `/api/smartmark/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  );
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read original image.'));
    };
    reader.onerror = () => reject(new Error('Could not read original image.'));
    reader.readAsDataURL(blob);
  });
}

export async function uploadScanOriginals(
  fileId: string,
  pages: Array<{ pageIndex: number; filename: string; mimeType: string; blob: Blob }>,
): Promise<
  | { ok: true; originals: SmartMarkScanOriginalMeta[]; originalsCount: number }
  | { ok: false; error: string }
> {
  try {
    const saved: SmartMarkScanOriginalMeta[] = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const dataUrl = await blobToDataUrl(p.blob);
      const res = await requestJson<{
        originals: SmartMarkScanOriginalMeta[];
        originalsCount: number;
      }>(`/api/smartmark/files/${encodeURIComponent(fileId)}/originals`, {
        method: 'POST',
        body: JSON.stringify({
          replace: i === 0,
          pages: [
            {
              pageIndex: p.pageIndex,
              filename: p.filename,
              mimeType: p.mimeType || 'image/jpeg',
              dataUrl,
            },
          ],
        }),
      });
      if (!res.ok) return res;
      saved.push(...res.data.originals);
    }
    return {
      ok: true,
      originals: saved,
      originalsCount: saved.length,
    };
  } catch {
    return { ok: false, error: 'Could not upload original scan captures.' };
  }
}

export function fetchScanOriginals(fileId: string) {
  return requestJson<{ originals: SmartMarkScanOriginalMeta[] }>(
    `/api/smartmark/files/${encodeURIComponent(fileId)}/originals`,
  );
}

export function submitSmartMarkAssignment(
  assignmentId: string,
  payload: {
    mcqAnswers?: Record<string, number[]>;
    writtenAnswer?: string;
    fileIds?: string[];
  },
) {
  return requestJson<{ submission: SmartMarkSubmissionDetail }>(
    `/api/smartmark/assignments/${encodeURIComponent(assignmentId)}/submit`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function fetchSmartMarkSubmissions(assignmentId: string) {
  return requestJson<{ submissions: SmartMarkSubmissionRow[] }>(
    `/api/smartmark/assignments/${encodeURIComponent(assignmentId)}/submissions`,
  );
}

export function fetchSmartMarkSubmissionDetail(submissionId: string) {
  return requestJson<{ submission: SmartMarkSubmissionDetail }>(
    `/api/smartmark/submissions/${encodeURIComponent(submissionId)}`,
  );
}

export function overrideSmartMarkSubmission(
  submissionId: string,
  payload: {
    questionEdits: Array<{
      questionKey: string;
      marksAwarded: number | null;
      feedback: string;
      resolveFlag: boolean;
    }>;
    officialTotalMarksOverride?: number | null;
    overallFeedback: string;
    note?: string;
  },
) {
  return requestJson<{ submission: SmartMarkSubmissionDetail }>(
    `/api/smartmark/submissions/${encodeURIComponent(submissionId)}/override`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}
