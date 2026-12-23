import { GoogleGenAI } from '@google/genai';

export type MarkSchemeStatus = 'not_set' | 'ready' | 'needs_attention';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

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

export interface McqQuestionForGrading {
  id: string;
  orderIndex: number;
  prompt: string;
  options: string[];
  correctOptions: number[];
  allowMultiple: boolean;
  marks: number;
  explanation: string | null;
}

export interface GradedQuestionResult {
  questionKey: string;
  questionLabel: string;
  orderIndex: number;
  maxMarks: number;
  autoMarksAwarded: number | null;
  officialMarksAwarded: number | null;
  isCorrect: boolean | null;
  studentResponseSummary: string;
  correctAnswerSummary: string | null;
  markingCriterionText: string | null;
  criteriaBreakdown: CriterionEvaluation[];
  confidence: ConfidenceLevel;
  needsManualReview: boolean;
  flagReason: string | null;
  autoFeedback: string;
  officialFeedback: string;
}

export interface SmartMarkEvaluation {
  status: 'auto_marked' | 'provisional';
  autoTotalMarks: number | null;
  officialTotalMarks: number | null;
  maxMarks: number;
  percentage: number | null;
  isProvisional: boolean;
  pendingReviewCount: number;
  markingNote: string;
  questionResults: GradedQuestionResult[];
  aiError?: string;
}

export interface AiDocumentInput {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

const DEFAULT_RULES: MarkSchemeRules = {
  partialMarking: true,
  methodMarks: false,
  errorCarriedForward: false,
  requireTerminology: false,
  unitsAndSigFigs: false,
  mathematicalWorking: false,
  diagramLabelling: false,
};

let sharedAiClient: GoogleGenAI | null = null;

export function isSmartMarkAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!sharedAiClient) {
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAiClient;
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|503|500|UNAVAILABLE|RESOURCE_EXHAUSTED|timeout|network/i.test(msg);
}

function formatAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|403|PERMISSION_DENIED/i.test(raw)) {
    return 'Gemini API key is invalid or lacks permission. Check GEMINI_API_KEY in Settings > Secrets.';
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return 'Gemini API quota or rate limit exceeded. Try again shortly or verify billing in Settings > Secrets.';
  }
  return `AI service error: ${raw.slice(0, 220)}`;
}

async function runJsonInteraction<T>(params: {
  systemInstruction: string;
  input: string | Array<Record<string, unknown>>;
  schema: Record<string, unknown>;
  thinkingLevel?: 'low' | 'medium' | 'high';
}): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const ai = getAiClient();
  if (!ai) {
    return {
      ok: false,
      error:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable AI mark scheme analysis, handwriting recognition, and semantic marking.',
    };
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: params.systemInstruction,
        input: params.input as never,
        store: false,
        generation_config: params.thinkingLevel
          ? { thinking_level: params.thinkingLevel }
          : undefined,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        } as never,
      });

      const text = interaction.output_text?.trim();
      if (!text) {
        return { ok: false, error: 'AI returned an empty response. Please try again.' };
      }
      const parsed = JSON.parse(text) as T;
      return { ok: true, data: parsed };
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isRetryableError(err)) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }
      break;
    }
  }

  return { ok: false, error: formatAiError(lastErr) };
}

function toAiMediaBlocks(docs: AiDocumentInput[], labelPrefix: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const doc of docs) {
    const mime = doc.mimeType.toLowerCase();
    if (mime === 'application/pdf') {
      blocks.push({ type: 'text', text: `${labelPrefix}: ${doc.filename} (PDF document)` });
      blocks.push({
        type: 'document',
        mime_type: 'application/pdf',
        data: doc.buffer.toString('base64'),
      });
    } else if (mime === 'image/png' || mime === 'image/jpeg') {
      blocks.push({ type: 'text', text: `${labelPrefix}: ${doc.filename} (image)` });
      blocks.push({
        type: 'image',
        mime_type: mime,
        data: doc.buffer.toString('base64'),
      });
    } else {
      blocks.push({
        type: 'text',
        text: `${labelPrefix}: ${doc.filename} (${doc.mimeType}) — binary Word document format cannot be read directly by vision model. If key text is missing, please upload as PDF or enter criteria manually.`,
      });
    }
  }
  return blocks;
}

export function normalizeMarkScheme(
  raw: Partial<StructuredMarkScheme> | null | undefined,
  fallbackSource: 'uploaded' | 'manual' | 'hybrid' = 'manual',
): StructuredMarkScheme {
  const source =
    raw?.source === 'uploaded' || raw?.source === 'manual' || raw?.source === 'hybrid'
      ? raw.source
      : fallbackSource;
  const rawQuestions = Array.isArray(raw?.questions) ? raw.questions : [];
  const questions: MarkSchemeQuestion[] = rawQuestions.map((q, qIdx) => {
    const qId = typeof q?.id === 'string' && q.id.trim() ? q.id.trim() : `q-${qIdx + 1}`;
    const qNum =
      typeof q?.questionNumber === 'string' && q.questionNumber.trim()
        ? q.questionNumber.trim()
        : String(qIdx + 1);
    const rawPoints = Array.isArray(q?.markingPoints) ? q.markingPoints : [];
    const markingPoints: MarkSchemePoint[] = rawPoints.map((pt, pIdx) => ({
      id: typeof pt?.id === 'string' && pt.id.trim() ? pt.id.trim() : `${qId}-p${pIdx + 1}`,
      description: typeof pt?.description === 'string' ? pt.description.trim() : '',
      marks:
        typeof pt?.marks === 'number' && Number.isFinite(pt.marks) && pt.marks >= 0
          ? Math.round(pt.marks * 100) / 100
          : 0,
      alternativeAnswers: Array.isArray(pt?.alternativeAnswers)
        ? pt.alternativeAnswers.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
        : [],
      requiredTerminology: Array.isArray(pt?.requiredTerminology)
        ? pt.requiredTerminology.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
        : [],
      isMethodMark: Boolean(pt?.isMethodMark),
      partialCreditRule: typeof pt?.partialCreditRule === 'string' ? pt.partialCreditRule.trim() : '',
    }));

    const pointsSum = markingPoints.reduce((s, p) => s + p.marks, 0);
    const maxMarks =
      typeof q?.maxMarks === 'number' && Number.isFinite(q.maxMarks) && q.maxMarks >= 0
        ? Math.round(q.maxMarks * 100) / 100
        : Math.round(pointsSum * 100) / 100;

    return {
      id: qId,
      questionNumber: qNum,
      parentQuestion:
        typeof q?.parentQuestion === 'string' && q.parentQuestion.trim()
          ? q.parentQuestion.trim()
          : undefined,
      questionText: typeof q?.questionText === 'string' ? q.questionText.trim() : '',
      requiredKnowledge: typeof q?.requiredKnowledge === 'string' ? q.requiredKnowledge.trim() : '',
      maxMarks,
      markingPoints,
      alternativeAnswers: Array.isArray(q?.alternativeAnswers)
        ? q.alternativeAnswers.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
        : [],
      unitsOrSigFigs: typeof q?.unitsOrSigFigs === 'string' ? q.unitsOrSigFigs.trim() : '',
      specialInstructions:
        typeof q?.specialInstructions === 'string' ? q.specialInstructions.trim() : '',
      rules: {
        partialMarking:
          q?.rules?.partialMarking !== undefined
            ? Boolean(q.rules.partialMarking)
            : DEFAULT_RULES.partialMarking,
        methodMarks: Boolean(q?.rules?.methodMarks),
        errorCarriedForward: Boolean(q?.rules?.errorCarriedForward),
        requireTerminology: Boolean(q?.rules?.requireTerminology),
        unitsAndSigFigs: Boolean(q?.rules?.unitsAndSigFigs),
        mathematicalWorking: Boolean(q?.rules?.mathematicalWorking),
        diagramLabelling: Boolean(q?.rules?.diagramLabelling),
      },
    };
  });

  const computedTotal = Math.round(questions.reduce((s, q) => s + q.maxMarks, 0) * 100) / 100;
  return {
    source,
    subject: typeof raw?.subject === 'string' ? raw.subject.trim() : '',
    generalInstructions:
      typeof raw?.generalInstructions === 'string' ? raw.generalInstructions.trim() : '',
    totalMarks: computedTotal,
    questions,
  };
}

export function validateStructuredMarkScheme(
  scheme: StructuredMarkScheme,
  expectedTotalMarks?: number | null,
): { status: MarkSchemeStatus; issues: MarkSchemeIssue[] } {
  const issues: MarkSchemeIssue[] = [];

  if (scheme.questions.length === 0) {
    issues.push({
      severity: 'error',
      message: 'No questions or marking criteria are defined in this mark scheme yet.',
    });
    return { status: 'needs_attention', issues };
  }

  const seenNumbers = new Set<string>();
  for (const q of scheme.questions) {
    const label = q.questionNumber || '(unnumbered)';
    const key = label.toLowerCase();
    if (seenNumbers.has(key)) {
      issues.push({
        severity: 'error',
        questionNumber: label,
        message: `Duplicate question number "${label}". Ensure every question/subquestion has a unique identifier.`,
      });
    }
    seenNumbers.add(key);

    if (!q.questionText && !q.requiredKnowledge) {
      issues.push({
        severity: 'warning',
        questionNumber: label,
        message: `Question ${label} is missing its prompt or required knowledge description.`,
      });
    }

    if (q.maxMarks <= 0) {
      issues.push({
        severity: 'error',
        questionNumber: label,
        message: `Question ${label} must have maximum marks greater than 0.`,
      });
    }

    const validPoints = q.markingPoints.filter((p) => p.description.trim().length > 0);
    if (validPoints.length === 0) {
      issues.push({
        severity: 'error',
        questionNumber: label,
        message: `Question ${label} has no marking points defined.`,
      });
    } else {
      const pointSum = Math.round(validPoints.reduce((s, p) => s + p.marks, 0) * 100) / 100;
      if (Math.abs(pointSum - q.maxMarks) > 0.01) {
        issues.push({
          severity: 'error',
          questionNumber: label,
          message: `Question ${label} marking points sum to ${pointSum}, which does not match its maximum of ${q.maxMarks} mark(s).`,
        });
      }
    }
  }

  if (
    typeof expectedTotalMarks === 'number' &&
    Number.isFinite(expectedTotalMarks) &&
    expectedTotalMarks > 0 &&
    Math.abs(scheme.totalMarks - expectedTotalMarks) > 0.01
  ) {
    issues.push({
      severity: 'warning',
      message: `Mark scheme total (${scheme.totalMarks}) differs from assignment total marks (${expectedTotalMarks}).`,
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    status: hasError ? 'needs_attention' : 'ready',
    issues,
  };
}

export async function analyzeMarkSchemeWithAi(params: {
  assignmentTitle: string;
  instructions: string;
  expectedTotalMarks: number;
  markSchemeText: string;
  questionPaperFiles: AiDocumentInput[];
  markSchemeFiles: AiDocumentInput[];
}): Promise<{
  status: MarkSchemeStatus;
  scheme: StructuredMarkScheme | null;
  issues: MarkSchemeIssue[];
  aiConfigured: boolean;
  error?: string;
}> {
  if (!isSmartMarkAiConfigured()) {
    return {
      status: 'needs_attention',
      scheme: null,
      aiConfigured: false,
      issues: [
        {
          severity: 'error',
          message:
            'AI mark scheme analysis requires GEMINI_API_KEY on the server. Add GEMINI_API_KEY in Settings > Secrets, or build your structured mark scheme manually using Method B.',
        },
      ],
      error: 'GEMINI_API_KEY is not configured on the server.',
    };
  }

  const hasWordOnly =
    params.markSchemeFiles.some((f) => f.mimeType.includes('word') || f.mimeType.includes('msword')) &&
    !params.markSchemeFiles.some((f) => f.mimeType === 'application/pdf' || f.mimeType.startsWith('image/')) &&
    !params.markSchemeText.trim();

  if (hasWordOnly) {
    return {
      status: 'needs_attention',
      scheme: null,
      aiConfigured: true,
      issues: [
        {
          severity: 'error',
          message:
            'Uploaded mark scheme is only a .doc/.docx file. Export it as PDF (or paste its text below / use Manual Creation) so SmartMark can inspect every page reliably.',
        },
      ],
    };
  }

  if (params.markSchemeFiles.length === 0 && !params.markSchemeText.trim()) {
    return {
      status: 'needs_attention',
      scheme: null,
      aiConfigured: true,
      issues: [
        {
          severity: 'error',
          message: 'Upload a mark scheme PDF/image or enter mark scheme text before running AI analysis.',
        },
      ],
    };
  }

  const inputBlocks: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: [
        `Assignment Title: ${params.assignmentTitle}`,
        params.instructions ? `Teacher Instructions: ${params.instructions}` : '',
        `Expected Total Marks: ${params.expectedTotalMarks}`,
        params.markSchemeText.trim()
          ? `Teacher-Provided Mark Scheme Text:\n${params.markSchemeText.trim()}`
          : '',
        'Read ALL provided question papers and mark schemes together. Extract every question, subquestion, required knowledge, marking point, mark allocation, alternative acceptable answers, method marks, partial credit rules, required terminology, units/sig-figs, ECF, diagram labelling rules, and special instructions. Report ANY missing, unreadable, contradictory, or mismatched question numbers or mark totals honestly in "issues". Never invent criteria that are not present in the documents.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    ...toAiMediaBlocks(params.questionPaperFiles, 'QUESTION PAPER'),
    ...toAiMediaBlocks(params.markSchemeFiles, 'MARK SCHEME'),
  ];

  const schema = {
    type: 'object',
    properties: {
      subject: { type: 'string' },
      generalInstructions: { type: 'string' },
      isReadableAndComplete: { type: 'boolean' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionNumber: { type: 'string' },
            parentQuestion: { type: 'string' },
            questionText: { type: 'string' },
            requiredKnowledge: { type: 'string' },
            maxMarks: { type: 'number' },
            alternativeAnswers: { type: 'array', items: { type: 'string' } },
            unitsOrSigFigs: { type: 'string' },
            specialInstructions: { type: 'string' },
            rules: {
              type: 'object',
              properties: {
                partialMarking: { type: 'boolean' },
                methodMarks: { type: 'boolean' },
                errorCarriedForward: { type: 'boolean' },
                requireTerminology: { type: 'boolean' },
                unitsAndSigFigs: { type: 'boolean' },
                mathematicalWorking: { type: 'boolean' },
                diagramLabelling: { type: 'boolean' },
              },
              required: [
                'partialMarking',
                'methodMarks',
                'errorCarriedForward',
                'requireTerminology',
                'unitsAndSigFigs',
                'mathematicalWorking',
                'diagramLabelling',
              ],
            },
            markingPoints: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  description: { type: 'string' },
                  marks: { type: 'number' },
                  alternativeAnswers: { type: 'array', items: { type: 'string' } },
                  requiredTerminology: { type: 'array', items: { type: 'string' } },
                  isMethodMark: { type: 'boolean' },
                  partialCreditRule: { type: 'string' },
                },
                required: [
                  'description',
                  'marks',
                  'alternativeAnswers',
                  'requiredTerminology',
                  'isMethodMark',
                  'partialCreditRule',
                ],
              },
            },
          },
          required: [
            'questionNumber',
            'questionText',
            'requiredKnowledge',
            'maxMarks',
            'alternativeAnswers',
            'unitsOrSigFigs',
            'specialInstructions',
            'rules',
            'markingPoints',
          ],
        },
      },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            severity: { type: 'string', enum: ['error', 'warning'] },
            questionNumber: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['severity', 'message'],
        },
      },
    },
    required: ['subject', 'generalInstructions', 'isReadableAndComplete', 'questions', 'issues'],
  };

  const aiResult = await runJsonInteraction<{
    subject: string;
    generalInstructions: string;
    isReadableAndComplete: boolean;
    questions: Array<Partial<MarkSchemeQuestion>>;
    issues: MarkSchemeIssue[];
  }>({
    systemInstruction:
      'You are PATH SmartMark, a strict academic examiner and mark scheme analyst. Only mark a scheme readable and complete when every question, mark allocation, and marking point is clearly legible and internally consistent. Never hallucinate missing marking points or assume rules that are not stated.',
    input: inputBlocks,
    schema,
    thinkingLevel: 'medium',
  });

  if (!aiResult.ok) {
    return {
      status: 'needs_attention',
      scheme: null,
      aiConfigured: true,
      issues: [{ severity: 'error', message: aiResult.error }],
      error: aiResult.error,
    };
  }

  const scheme = normalizeMarkScheme(
    {
      source: 'uploaded',
      subject: aiResult.data.subject,
      generalInstructions: aiResult.data.generalInstructions,
      questions: aiResult.data.questions as MarkSchemeQuestion[],
    },
    'uploaded',
  );

  const deterministic = validateStructuredMarkScheme(scheme, params.expectedTotalMarks);
  const combinedIssues: MarkSchemeIssue[] = [
    ...deterministic.issues,
    ...(Array.isArray(aiResult.data.issues) ? aiResult.data.issues : []),
  ];

  const hasError =
    !aiResult.data.isReadableAndComplete ||
    combinedIssues.some((i) => i.severity === 'error');

  return {
    status: hasError ? 'needs_attention' : 'ready',
    scheme,
    issues: combinedIssues,
    aiConfigured: true,
  };
}

export async function transcribeHandwrittenSubmission(params: {
  files: AiDocumentInput[];
  markScheme: StructuredMarkScheme | null;
}): Promise<{ transcript: HandwritingTranscript; error?: string }> {
  const readableDocs = params.files.filter(
    (f) => f.mimeType === 'application/pdf' || f.mimeType === 'image/png' || f.mimeType === 'image/jpeg',
  );

  if (readableDocs.length === 0) {
    return {
      transcript: {
        hasHandwrittenFiles: false,
        filesProcessed: 0,
        items: [],
        overallNote:
          params.files.length > 0
            ? 'Attached file(s) are not PDF/JPG/PNG images and require teacher download for review.'
            : 'No handwritten files submitted.',
      },
    };
  }

  if (!isSmartMarkAiConfigured()) {
    return {
      transcript: {
        hasHandwrittenFiles: true,
        filesProcessed: 0,
        items: [],
        overallNote:
          'Handwriting recognition requires GEMINI_API_KEY on the server. Files saved for manual teacher review.',
      },
      error: 'GEMINI_API_KEY is not configured on the server.',
    };
  }

  const questionListHint = params.markScheme?.questions
    .map((q) => `${q.questionNumber}: ${q.questionText || '(see paper)'}`)
    .join('\n');

  const schema = {
    type: 'object',
    properties: {
      overallNote: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionNumber: { type: 'string' },
            transcribedText: { type: 'string' },
            notationNotes: { type: 'string' },
            legibility: { type: 'string', enum: ['clear', 'partial', 'unreadable'] },
            ambiguityNote: { type: 'string' },
          },
          required: ['questionNumber', 'transcribedText', 'notationNotes', 'legibility', 'ambiguityNote'],
        },
      },
    },
    required: ['overallNote', 'items'],
  };

  const res = await runJsonInteraction<{
    overallNote: string;
    items: HandwritingTranscriptItem[];
  }>({
    systemInstruction:
      'You are an exact handwriting transcription engine for academic exam papers. Preserve question numbers, subquestion labels, answer order, mathematical equations, units, chemical symbols, and labelled diagrams. CRITICAL: NEVER guess unclear words, numbers, or symbols. If handwriting is illegible, crossed out ambiguously, or cut off, set legibility to "unreadable" or "partial" and explain exactly what is unclear in ambiguityNote.',
    input: [
      {
        type: 'text',
        text: [
          'Transcribe all handwritten or typed student answers from the attached exam sheets in question order.',
          questionListHint ? `Expected question numbers:\n${questionListHint}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      ...toAiMediaBlocks(readableDocs, 'STUDENT ANSWER SHEET'),
    ],
    schema,
    thinkingLevel: 'medium',
  });

  if (!res.ok) {
    return {
      transcript: {
        hasHandwrittenFiles: true,
        filesProcessed: 0,
        items: [],
        overallNote: res.error,
      },
      error: res.error,
    };
  }

  return {
    transcript: {
      hasHandwrittenFiles: true,
      filesProcessed: readableDocs.length,
      items: Array.isArray(res.data.items) ? res.data.items : [],
      overallNote: res.data.overallNote || 'Handwritten sheets transcribed.',
    },
  };
}

export function evaluateMcqSubmission(
  questions: McqQuestionForGrading[],
  mcqAnswers: Record<string, number[]>,
): SmartMarkEvaluation {
  let maxMarks = 0;
  let earned = 0;

  const questionResults: GradedQuestionResult[] = questions.map((q, idx) => {
    maxMarks += q.marks;
    const expected = [...new Set(q.correctOptions)].sort((a, b) => a - b);
    const chosenRaw = Array.isArray(mcqAnswers[q.id]) ? mcqAnswers[q.id] : [];
    const chosen = [
      ...new Set(chosenRaw.filter((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)),
    ].sort((a, b) => a - b);

    const isExact =
      expected.length === chosen.length && expected.every((val, i) => val === chosen[i]);

    const award = isExact ? q.marks : 0;
    earned += award;

    const studentResponseSummary =
      chosen.length > 0
        ? chosen.map((i) => q.options[i] ?? `Option ${i + 1}`).join(', ')
        : 'No answer';
    const correctAnswerSummary =
      expected.length > 0
        ? expected.map((i) => q.options[i] ?? `Option ${i + 1}`).join(', ')
        : null;

    return {
      questionKey: q.id,
      questionLabel: `Q${idx + 1}. ${q.prompt}`,
      orderIndex: idx,
      maxMarks: q.marks,
      autoMarksAwarded: award,
      officialMarksAwarded: award,
      isCorrect: isExact,
      studentResponseSummary,
      correctAnswerSummary,
      markingCriterionText: correctAnswerSummary ? `Answer key: ${correctAnswerSummary}` : null,
      criteriaBreakdown: [],
      confidence: 'high',
      needsManualReview: false,
      flagReason: null,
      autoFeedback: q.explanation ?? (isExact ? 'Correct answer.' : 'Incorrect answer.'),
      officialFeedback: q.explanation ?? (isExact ? 'Correct answer.' : 'Incorrect answer.'),
    };
  });

  const roundedEarned = Math.round(earned * 100) / 100;
  const roundedMax = Math.round(maxMarks * 100) / 100;
  const percentage = roundedMax > 0 ? Math.round((roundedEarned / roundedMax) * 100) : null;

  return {
    status: 'auto_marked',
    autoTotalMarks: roundedEarned,
    officialTotalMarks: roundedEarned,
    maxMarks: roundedMax,
    percentage,
    isProvisional: false,
    pendingReviewCount: 0,
    markingNote: 'Automatically marked immediately using the teacher answer key.',
    questionResults,
  };
}

export async function evaluateTheoreticalSubmission(params: {
  assignmentTitle: string;
  maxMarks: number;
  markScheme: StructuredMarkScheme | null;
  markSchemeStatus: MarkSchemeStatus;
  autoMarkEnabled: boolean;
  writtenAnswer: string;
  handwritingTranscript: HandwritingTranscript | null;
  hasUnsupportedFiles: boolean;
  questionPaperFiles?: AiDocumentInput[];
  studentFiles?: AiDocumentInput[];
}): Promise<SmartMarkEvaluation> {
  const canUseScheme =
    params.markScheme !== null &&
    params.markSchemeStatus === 'ready' &&
    params.markScheme.questions.length > 0;

  if (!canUseScheme || !params.autoMarkEnabled || !isSmartMarkAiConfigured()) {
    const flagReason = !params.markScheme || params.markScheme.questions.length === 0
      ? 'missing_mark_scheme'
      : params.markSchemeStatus !== 'ready'
        ? 'mark_scheme_needs_attention'
        : !params.autoMarkEnabled
          ? 'manual_review_requested'
          : 'ai_unconfigured';

    const markingNote =
      flagReason === 'missing_mark_scheme'
        ? 'Submitted and awaiting teacher marking — no validated mark scheme attached.'
        : flagReason === 'mark_scheme_needs_attention'
          ? 'Submitted and awaiting teacher marking — mark scheme needs attention before auto-marking.'
          : flagReason === 'manual_review_requested'
            ? 'Submitted and queued for manual teacher marking.'
            : 'Submitted and queued for teacher review — GEMINI_API_KEY is not configured on the server.';

    const items: GradedQuestionResult[] =
      params.markScheme && params.markScheme.questions.length > 0
        ? params.markScheme.questions.map((q, idx) => {
            const matchedTranscript = params.handwritingTranscript?.items.find(
              (t) => t.questionNumber.toLowerCase() === q.questionNumber.toLowerCase(),
            );
            return {
              questionKey: q.id,
              questionLabel: `Q${q.questionNumber}. ${q.questionText || q.requiredKnowledge}`,
              orderIndex: idx,
              maxMarks: q.maxMarks,
              autoMarksAwarded: null,
              officialMarksAwarded: null,
              isCorrect: null,
              studentResponseSummary:
                matchedTranscript?.transcribedText ||
                params.writtenAnswer.slice(0, 260) ||
                (params.studentFiles?.length ? `${params.studentFiles.length} file(s) submitted` : 'No response'),
              correctAnswerSummary: null,
              markingCriterionText: q.markingPoints
                .map((p) => `[${p.marks}m] ${p.description}`)
                .join(' | '),
              criteriaBreakdown: [],
              confidence: 'low',
              needsManualReview: true,
              flagReason,
              autoFeedback: '',
              officialFeedback: '',
            };
          })
        : [
            {
              questionKey: 'overall',
              questionLabel: 'Submission Review',
              orderIndex: 0,
              maxMarks: params.maxMarks,
              autoMarksAwarded: null,
              officialMarksAwarded: null,
              isCorrect: null,
              studentResponseSummary:
                params.writtenAnswer.slice(0, 260) ||
                (params.studentFiles?.length
                  ? `${params.studentFiles.length} attached file(s)`
                  : 'No written answer or files'),
              correctAnswerSummary: null,
              markingCriterionText: null,
              criteriaBreakdown: [],
              confidence: 'low',
              needsManualReview: true,
              flagReason,
              autoFeedback: '',
              officialFeedback: '',
            },
          ];

    return {
      status: 'provisional',
      autoTotalMarks: null,
      officialTotalMarks: null,
      maxMarks: params.maxMarks,
      percentage: null,
      isProvisional: true,
      pendingReviewCount: items.length,
      markingNote,
      questionResults: items,
    };
  }

  const scheme = params.markScheme!;
  const transcriptText = params.handwritingTranscript?.items.length
    ? params.handwritingTranscript.items
        .map(
          (i) =>
            `[Q${i.questionNumber} | legibility=${i.legibility}] ${i.transcribedText}${
              i.notationNotes ? ` (Notation: ${i.notationNotes})` : ''
            }${i.ambiguityNote ? ` (Ambiguity: ${i.ambiguityNote})` : ''}`,
        )
        .join('\n')
    : '';

  const schema = {
    type: 'object',
    properties: {
      overallNote: { type: 'string' },
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            questionId: { type: 'string' },
            studentResponseSummary: { type: 'string' },
            marksAwarded: { type: 'number' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            needsManualReview: { type: 'boolean' },
            flagReason: { type: 'string' },
            feedback: { type: 'string' },
            criteriaBreakdown: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  pointId: { type: 'string' },
                  description: { type: 'string' },
                  maxMarks: { type: 'number' },
                  marksAwarded: { type: 'number' },
                  status: { type: 'string', enum: ['met', 'partial', 'missed', 'flagged'] },
                  reason: { type: 'string' },
                  matchedAlternative: { type: 'string' },
                },
                required: [
                  'pointId',
                  'description',
                  'maxMarks',
                  'marksAwarded',
                  'status',
                  'reason',
                  'matchedAlternative',
                ],
              },
            },
          },
          required: [
            'questionId',
            'studentResponseSummary',
            'marksAwarded',
            'confidence',
            'needsManualReview',
            'flagReason',
            'feedback',
            'criteriaBreakdown',
          ],
        },
      },
    },
    required: ['overallNote', 'results'],
  };

  const readableStudentDocs = (params.studentFiles ?? []).filter(
    (f) => f.mimeType === 'application/pdf' || f.mimeType === 'image/png' || f.mimeType === 'image/jpeg',
  );

  const aiResult = await runJsonInteraction<{
    overallNote: string;
    results: Array<{
      questionId: string;
      studentResponseSummary: string;
      marksAwarded: number;
      confidence: ConfidenceLevel;
      needsManualReview: boolean;
      flagReason: string;
      feedback: string;
      criteriaBreakdown: Array<{
        pointId: string;
        description: string;
        maxMarks: number;
        marksAwarded: number;
        status: 'met' | 'partial' | 'missed' | 'flagged';
        reason: string;
        matchedAlternative: string;
      }>;
    }>;
  }>({
    systemInstruction: [
      'You are PATH SmartMark, an advanced academic examiner.',
      'FUNDAMENTAL PRINCIPLE: Understand the question. Understand the mark scheme. Understand the student\'s answer. Then award marks accurately.',
      'RULES:',
      '1. Evaluate answers by SEMANTIC MEANING, never exact keyword matching.',
      '2. Recognize academically/scientifically valid alternative wording that conveys the required meaning.',
      '3. NEVER award marks merely because similar keywords appear if the statement is scientifically or academically wrong.',
      '4. ONLY apply advanced marking rules (partialMarking, methodMarks, errorCarriedForward, requireTerminology, unitsAndSigFigs, mathematicalWorking, diagramLabelling) when enabled (true) in that specific question\'s rules object.',
      '5. If handwriting/notation is unreadable, ambiguous, diagram-dependent beyond confidence, or a Word file could not be read, set confidence="low", needsManualReview=true, and explain the exact reason in flagReason. NEVER guess.',
      '6. Feedback must clearly state which marking points were earned and which concepts were missed or incorrect.',
      '7. Award marks strictly between 0 and maxMarks for each question.',
    ].join('\n'),
    input: [
      {
        type: 'text',
        text: [
          `Assignment: ${params.assignmentTitle}`,
          `Structured Mark Scheme (JSON):\n${JSON.stringify(scheme, null, 2)}`,
          params.writtenAnswer ? `Student Typed Answer:\n${params.writtenAnswer}` : '',
          transcriptText ? `Handwriting Transcription:\n${transcriptText}` : '',
          params.hasUnsupportedFiles
            ? 'NOTE: Student also attached a .doc/.docx file that cannot be visually read directly — flag any question that might depend on that file for teacher review.'
            : '',
          'Return one evaluation object in "results" for EVERY question id in the mark scheme.',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      ...toAiMediaBlocks(params.questionPaperFiles ?? [], 'QUESTION PAPER'),
      ...toAiMediaBlocks(readableStudentDocs, 'STUDENT ANSWER SHEET'),
    ],
    schema,
    thinkingLevel: 'high',
  });

  if (!aiResult.ok) {
    const items: GradedQuestionResult[] = scheme.questions.map((q, idx) => ({
      questionKey: q.id,
      questionLabel: `Q${q.questionNumber}. ${q.questionText || q.requiredKnowledge}`,
      orderIndex: idx,
      maxMarks: q.maxMarks,
      autoMarksAwarded: null,
      officialMarksAwarded: null,
      isCorrect: null,
      studentResponseSummary:
        params.writtenAnswer.slice(0, 220) ||
        (params.studentFiles?.length ? `${params.studentFiles.length} file(s) submitted` : 'No response'),
      correctAnswerSummary: null,
      markingCriterionText: q.markingPoints.map((p) => `[${p.marks}m] ${p.description}`).join(' | '),
      criteriaBreakdown: [],
      confidence: 'low',
      needsManualReview: true,
      flagReason: 'ai_error',
      autoFeedback: '',
      officialFeedback: '',
    }));
    return {
      status: 'provisional',
      autoTotalMarks: null,
      officialTotalMarks: null,
      maxMarks: scheme.totalMarks || params.maxMarks,
      percentage: null,
      isProvisional: true,
      pendingReviewCount: items.length,
      markingNote: `Saved for teacher review — ${aiResult.error}`,
      questionResults: items,
      aiError: aiResult.error,
    };
  }

  let autoTotal = 0;
  let pendingReviewCount = 0;
  const maxMarks = scheme.totalMarks || params.maxMarks;

  const questionResults: GradedQuestionResult[] = scheme.questions.map((q, idx) => {
    const evaluated = aiResult.data.results.find((r) => r.questionId === q.id);
    const matchingTranscript = params.handwritingTranscript?.items.find(
      (t) => t.questionNumber.toLowerCase() === q.questionNumber.toLowerCase(),
    );
    const forcedFlag =
      params.hasUnsupportedFiles ||
      matchingTranscript?.legibility === 'unreadable' ||
      !evaluated;
    const confidence: ConfidenceLevel = forcedFlag ? 'low' : evaluated.confidence;
    const needsManualReview =
      forcedFlag || Boolean(evaluated.needsManualReview) || confidence === 'low';

    const clampedAward = evaluated
      ? Math.max(0, Math.min(q.maxMarks, Math.round(evaluated.marksAwarded * 100) / 100))
      : 0;

    if (needsManualReview) {
      pendingReviewCount += 1;
    } else {
      autoTotal += clampedAward;
    }

    const criterionSummary = q.markingPoints
      .map(
        (p) =>
          `[${p.marks}m${p.isMethodMark ? ' M' : ''}] ${p.description}${
            p.alternativeAnswers.length ? ` (Alt: ${p.alternativeAnswers.join('; ')})` : ''
          }`,
      )
      .join(' · ');

    return {
      questionKey: q.id,
      questionLabel: `Q${q.questionNumber}. ${q.questionText || q.requiredKnowledge}`,
      orderIndex: idx,
      maxMarks: q.maxMarks,
      autoMarksAwarded: needsManualReview ? null : clampedAward,
      officialMarksAwarded: needsManualReview ? null : clampedAward,
      isCorrect: needsManualReview ? null : clampedAward >= q.maxMarks && q.maxMarks > 0,
      studentResponseSummary:
        evaluated?.studentResponseSummary ||
        matchingTranscript?.transcribedText ||
        params.writtenAnswer.slice(0, 220) ||
        'No response',
      correctAnswerSummary: null,
      markingCriterionText: criterionSummary || q.requiredKnowledge || null,
      criteriaBreakdown: (evaluated?.criteriaBreakdown ?? []).map((cb) => ({
        pointId: cb.pointId,
        description: cb.description,
        maxMarks: cb.maxMarks,
        marksAwarded: cb.marksAwarded,
        status: cb.status,
        reason: cb.reason,
        matchedAlternative: cb.matchedAlternative?.trim() ? cb.matchedAlternative.trim() : null,
      })),
      confidence,
      needsManualReview,
      flagReason: needsManualReview
        ? evaluated?.flagReason ||
          (matchingTranscript?.legibility === 'unreadable'
            ? 'unreadable_handwriting'
            : params.hasUnsupportedFiles
              ? 'unsupported_file_format'
              : 'low_confidence')
        : null,
      autoFeedback: evaluated?.feedback || '',
      officialFeedback: evaluated?.feedback || '',
    };
  });

  const roundedAutoTotal = Math.round(autoTotal * 100) / 100;
  const isProvisional = pendingReviewCount > 0;
  const percentage =
    !isProvisional && maxMarks > 0 ? Math.round((roundedAutoTotal / maxMarks) * 100) : null;

  return {
    status: isProvisional ? 'provisional' : 'auto_marked',
    autoTotalMarks: isProvisional ? (questionResults.some((q) => q.autoMarksAwarded !== null) ? roundedAutoTotal : null) : roundedAutoTotal,
    officialTotalMarks: isProvisional ? (questionResults.some((q) => q.officialMarksAwarded !== null) ? roundedAutoTotal : null) : roundedAutoTotal,
    maxMarks,
    percentage,
    isProvisional,
    pendingReviewCount,
    markingNote: isProvisional
      ? `Provisional result: ${pendingReviewCount} question(s) flagged for teacher review before final release.`
      : aiResult.data.overallNote || 'Evaluated semantically by PATH SmartMark against your teacher mark scheme.',
    questionResults,
  };
}
