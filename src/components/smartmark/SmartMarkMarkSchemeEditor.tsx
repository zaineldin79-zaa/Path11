import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  MarkSchemeIssue,
  MarkSchemePoint,
  MarkSchemeQuestion,
  MarkSchemeRules,
  MarkSchemeStatus,
  StructuredMarkScheme,
} from '../../lib/smartmarkApi';
import { useLanguage } from '../../lib/languageContext';

const DEFAULT_RULES: MarkSchemeRules = {
  partialMarking: true,
  methodMarks: false,
  errorCarriedForward: false,
  requireTerminology: false,
  unitsAndSigFigs: false,
  mathematicalWorking: false,
  diagramLabelling: false,
};

const RULE_LABELS: Array<{ key: keyof MarkSchemeRules; en: string; ar: string }> = [
  { key: 'partialMarking', en: 'Partial marks', ar: 'درجات جزئية' },
  { key: 'methodMarks', en: 'Method marks', ar: 'درجات الخطوات' },
  { key: 'errorCarriedForward', en: 'Error carried forward', ar: 'الخطأ المرحّل' },
  { key: 'requireTerminology', en: 'Required terminology', ar: 'مصطلحات مطلوبة' },
  { key: 'unitsAndSigFigs', en: 'Units & sig figs', ar: 'الوحدات والأرقام المعنوية' },
  { key: 'mathematicalWorking', en: 'Math working', ar: 'الحل الرياضي' },
  { key: 'diagramLabelling', en: 'Diagrams & labels', ar: 'الرسومات والتسميات' },
];

export function makeEmptyMarkSchemePoint(index: number): MarkSchemePoint {
  return {
    id: `pt-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    description: '',
    marks: 1,
    alternativeAnswers: [],
    requiredTerminology: [],
    isMethodMark: false,
    partialCreditRule: '',
  };
}

export function makeEmptyMarkSchemeQuestion(index: number): MarkSchemeQuestion {
  return {
    id: `q-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    questionNumber: String(index + 1),
    questionText: '',
    requiredKnowledge: '',
    maxMarks: 1,
    markingPoints: [makeEmptyMarkSchemePoint(0)],
    alternativeAnswers: [],
    unitsOrSigFigs: '',
    specialInstructions: '',
    rules: { ...DEFAULT_RULES },
  };
}

export function makeEmptyMarkScheme(): StructuredMarkScheme {
  return {
    source: 'manual',
    subject: '',
    generalInstructions: '',
    totalMarks: 0,
    questions: [],
  };
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,،]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

interface SmartMarkMarkSchemeEditorProps {
  scheme: StructuredMarkScheme;
  onChange: (next: StructuredMarkScheme) => void;
  status?: MarkSchemeStatus;
  issues?: MarkSchemeIssue[];
  onSave?: () => Promise<void> | void;
  saving?: boolean;
  onAnalyze?: () => Promise<void> | void;
  analyzing?: boolean;
  aiConfigured?: boolean;
  showAnalyzeButton?: boolean;
  compact?: boolean;
}

export function SmartMarkMarkSchemeEditor({
  scheme,
  onChange,
  status = 'not_set',
  issues = [],
  onSave,
  saving = false,
  onAnalyze,
  analyzing = false,
  aiConfigured,
  showAnalyzeButton = false,
  compact = false,
}: SmartMarkMarkSchemeEditorProps) {
  const { language, tx } = useLanguage();
  const [expandedQ, setExpandedQ] = useState<string | null>(
    scheme.questions[0]?.id ?? null,
  );

  const computedTotal = Math.round(
    scheme.questions.reduce((sum, q) => sum + (Number(q.maxMarks) || 0), 0) * 100,
  ) / 100;

  const updateQuestion = (qId: string, patch: Partial<MarkSchemeQuestion>) => {
    const nextQuestions = scheme.questions.map((q) =>
      q.id === qId ? { ...q, ...patch } : q,
    );
    const totalMarks = Math.round(
      nextQuestions.reduce((s, q) => s + (Number(q.maxMarks) || 0), 0) * 100,
    ) / 100;
    onChange({ ...scheme, questions: nextQuestions, totalMarks });
  };

  const updatePoint = (
    qId: string,
    pointId: string,
    patch: Partial<MarkSchemePoint>,
  ) => {
    const nextQuestions = scheme.questions.map((q) => {
      if (q.id !== qId) return q;
      const nextPoints = q.markingPoints.map((p) =>
        p.id === pointId ? { ...p, ...patch } : p,
      );
      return { ...q, markingPoints: nextPoints };
    });
    onChange({ ...scheme, questions: nextQuestions });
  };

  const addQuestion = () => {
    const nextQ = makeEmptyMarkSchemeQuestion(scheme.questions.length);
    const nextQuestions = [...scheme.questions, nextQ];
    onChange({
      ...scheme,
      questions: nextQuestions,
      totalMarks: Math.round(
        nextQuestions.reduce((s, q) => s + (Number(q.maxMarks) || 0), 0) * 100,
      ) / 100,
    });
    setExpandedQ(nextQ.id);
  };

  const removeQuestion = (qId: string) => {
    const nextQuestions = scheme.questions.filter((q) => q.id !== qId);
    onChange({
      ...scheme,
      questions: nextQuestions,
      totalMarks: Math.round(
        nextQuestions.reduce((s, q) => s + (Number(q.maxMarks) || 0), 0) * 100,
      ) / 100,
    });
  };

  return (
    <div className="space-y-4">
      {/* Status Banner */}
      {status === 'ready' && (
        <div className="rounded-2xl bg-[#161A08] border border-[#FFD600]/45 px-4 py-3 flex items-start gap-2.5">
          <CheckCircle2 className="w-5 h-5 text-[#FFD600] shrink-0 mt-0.5" />
          <div className="space-y-0.5 min-w-0">
            <p className="font-display font-bold text-[14px] text-[#FFD600]">
              {tx('Mark Scheme Ready ✓', 'نموذج التصحيح جاهز ✓')}
            </p>
            <p className="text-[12px] text-[#CFCFCF]">
              {language === 'ar' ? (
                <>
                  تم التحقق من {scheme.questions.length} سؤال · إجمالي {computedTotal} درجة. سيطبق{' '}
                  <span className="font-brand-latin">SmartMark</span> قواعد التصحيح المفعّلة أدناه فقط.
                </>
              ) : (
                `${scheme.questions.length} question(s) validated · ${computedTotal} total marks. SmartMark will apply only the marking rules enabled below.`
              )}
            </p>
          </div>
        </div>
      )}

      {status === 'needs_attention' && (
        <div className="rounded-2xl bg-[#221608] border border-[#FFB84D]/55 px-4 py-3 space-y-2">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-[#FFB84D] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-display font-bold text-[14px] text-[#FFB84D]">
                {tx('Needs Attention', 'يتطلب مراجعة')}
              </p>
              <p className="text-[12px] text-[#D8C5A0]">
                {tx(
                  'Resolve the issues below before automatic marking can treat this scheme as ready.',
                  'عالج الملاحظات أدناه قبل أن يتمكن التصحيح التلقائي من اعتبار النموذج جاهزًا.',
                )}
              </p>
            </div>
          </div>
          {issues.length > 0 && (
            <ul className="space-y-1 ps-7 list-disc text-[12px] text-[#F0DFBE]">
              {issues.map((issue, idx) => (
                <li key={idx} dir="auto">
                  {issue.questionNumber ? `Q${issue.questionNumber}: ` : ''}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* AI Analyze Action & Subject Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-[12.5px] text-[#B5B5B5] tabular-nums">
          {tx('Structured criteria:', 'المعايير المهيكلة:')}{' '}
          <span className="text-white font-semibold">{scheme.questions.length}</span>{' '}
          {tx('question(s)', 'سؤال')} ·{' '}
          <span className="text-[#FFD600] font-semibold">
            {computedTotal} {tx('marks', 'درجة')}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {showAnalyzeButton && onAnalyze && (
            <button
              type="button"
              disabled={analyzing}
              onClick={() => void onAnalyze()}
              className="min-h-[36px] px-3.5 rounded-xl bg-[#1D1805] border border-[#FFD600]/50 text-[#FFD600] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                {analyzing
                  ? tx('Analysing Papers…', 'جارٍ تحليل الأوراق…')
                  : tx('Analyse with AI', 'تحليل ذكي')}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={addQuestion}
            className="min-h-[36px] px-3 rounded-xl bg-[#1C1C1C] border border-[#303030] hover:border-[#FFD600]/50 text-white text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#FFD600]" />
            <span>{tx('Add Question', 'إضافة سؤال')}</span>
          </button>
        </div>
      </div>

      {aiConfigured === false && showAnalyzeButton && (
        <p className="text-[11.5px] text-[#FFB84D]">
          {tx(
            'AI document analysis is not configured on this server (missing GEMINI_API_KEY). You can still build and validate your complete structured mark scheme manually below.',
            'التحليل الذكي للمستندات غير مهيّأ على هذا الخادم حاليًا. يمكنك إنشاء نموذج التصحيح المهيكل والتحقق منه يدويًا أدناه.',
          )}
        </p>
      )}

      {!compact && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="text-[11.5px] text-[#9A9A9A]">
              {tx('Subject (optional)', 'المادة (اختياري)')}
            </span>
            <input
              type="text"
              dir="auto"
              value={scheme.subject}
              onChange={(e) => onChange({ ...scheme, subject: e.target.value })}
              placeholder={tx('e.g. Biology, Physics, History', 'مثال: الأحياء، الفيزياء، التاريخ')}
              className="w-full min-h-[38px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11.5px] text-[#9A9A9A]">
              {tx('General marking instructions', 'تعليمات التصحيح العامة')}
            </span>
            <input
              type="text"
              dir="auto"
              value={scheme.generalInstructions}
              onChange={(e) => onChange({ ...scheme, generalInstructions: e.target.value })}
              placeholder={tx(
                'e.g. Accept equivalent phrasing unless stated',
                'مثال: تقبل الصياغة المكافئة ما لم يُذكر غير ذلك',
              )}
              className="w-full min-h-[38px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
            />
          </label>
        </div>
      )}

      {scheme.questions.length === 0 ? (
        <div className="rounded-2xl bg-[#141414] border border-dashed border-[#303030] p-5 text-center space-y-2">
          <p className="text-[13px] text-[#B5B5B5]">
            {tx(
              'No structured questions yet. Upload a PDF/image mark scheme and click Analyse with AI, or click Add Question to create one manually.',
              'لا توجد أسئلة مهيكلة بعد. ارفع نموذج تصحيح PDF أو صورة واضغط على "تحليل ذكي"، أو اضغط "إضافة سؤال" لإنشائه يدويًا.',
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {scheme.questions.map((q) => {
            const pointSum = Math.round(
              q.markingPoints.reduce((s, p) => s + (Number(p.marks) || 0), 0) * 100,
            ) / 100;
            const sumMismatch = Math.abs(pointSum - (Number(q.maxMarks) || 0)) > 0.01;
            const isExpanded = expandedQ === q.id || scheme.questions.length <= 2;

            return (
              <div
                key={q.id}
                className={`rounded-2xl border p-4 space-y-3 ${
                  sumMismatch
                    ? 'bg-[#1C1608] border-[#FFB84D]/50'
                    : 'bg-[#151515] border-[#262626]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setExpandedQ(isExpanded ? null : q.id)}
                    className="text-start flex items-center gap-2 min-w-0 cursor-pointer"
                  >
                    <span className="px-2 py-0.5 rounded-lg bg-[#222222] text-[#FFD600] font-display font-bold text-[12px] path-ltr">
                      Q{q.questionNumber || '?'}
                    </span>
                    <span dir="auto" className="text-[13.5px] font-semibold text-white truncate max-w-[260px]">
                      {q.questionText || q.requiredKnowledge || tx('Untitled question', 'سؤال بدون عنوان')}
                    </span>
                  </button>

                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[11.5px] tabular-nums font-medium ${
                        sumMismatch ? 'text-[#FFB84D]' : 'text-[#9A9A9A]'
                      }`}
                    >
                      {tx('Points', 'النقاط')}{' '}
                      <span className="path-ltr">{pointSum}/{q.maxMarks}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeQuestion(q.id)}
                      aria-label={tx(`Remove question ${q.questionNumber}`, `حذف السؤال ${q.questionNumber}`)}
                      className="text-[#8C8C8C] hover:text-[#FF8A8A] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 sm:grid-cols-[100px_1fr_100px] gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8C8C8C]">{tx('Number', 'الرقم')}</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={q.questionNumber}
                          onChange={(e) =>
                            updateQuestion(q.id, { questionNumber: e.target.value })
                          }
                          placeholder="1a"
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[13px] text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8C8C8C]">
                          {tx('Question / subquestion', 'السؤال / السؤال الفرعي')}
                        </span>
                        <input
                          type="text"
                          dir="auto"
                          value={q.questionText}
                          onChange={(e) =>
                            updateQuestion(q.id, { questionText: e.target.value })
                          }
                          placeholder={tx(
                            'e.g. Explain the function of red blood cells.',
                            'مثال: اشرح وظيفة خلايا الدم الحمراء.',
                          )}
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[13px] text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8C8C8C]">{tx('Max marks', 'الدرجة القصوى')}</span>
                        <input
                          type="number"
                          dir="ltr"
                          min={0.5}
                          step="any"
                          value={q.maxMarks}
                          onChange={(e) =>
                            updateQuestion(q.id, {
                              maxMarks: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[13px] text-white"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8C8C8C]">
                          {tx('Required knowledge / meaning', 'المفهوم / المعنى المطلوب')}
                        </span>
                        <input
                          type="text"
                          dir="auto"
                          value={q.requiredKnowledge}
                          onChange={(e) =>
                            updateQuestion(q.id, { requiredKnowledge: e.target.value })
                          }
                          placeholder={tx(
                            'Concept the student must communicate',
                            'الفكرة التي يجب أن يوضحها الطالب',
                          )}
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[12.5px] text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8C8C8C]">
                          {tx(
                            'Units / significant figures (if required)',
                            'الوحدات / الأرقام المعنوية (إن وُجدت)',
                          )}
                        </span>
                        <input
                          type="text"
                          dir="auto"
                          value={q.unitsOrSigFigs}
                          onChange={(e) =>
                            updateQuestion(q.id, { unitsOrSigFigs: e.target.value })
                          }
                          placeholder={tx('e.g. m/s, 3 significant figures', 'مثال: m/s، 3 أرقام معنوية')}
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[12.5px] text-white"
                        />
                      </label>
                    </div>

                    {/* Question-level rules */}
                    <div className="space-y-1.5">
                      <span className="text-[11px] text-[#8C8C8C] block">
                        {tx(
                          'Enabled marking rules (only ticked rules are applied):',
                          'قواعد التصحيح المفعّلة (تُطبَّق القواعد المحددة فقط):',
                        )}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {RULE_LABELS.map((r) => (
                          <label
                            key={r.key}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11.5px] cursor-pointer ${
                              q.rules[r.key]
                                ? 'bg-[#1D1805] border-[#FFD600]/50 text-[#FFD600]'
                                : 'bg-[#101010] border-[#262626] text-[#9A9A9A]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={q.rules[r.key]}
                              onChange={(e) =>
                                updateQuestion(q.id, {
                                  rules: { ...q.rules, [r.key]: e.target.checked },
                                })
                              }
                              className="accent-[#FFD600]"
                            />
                            <span>{language === 'ar' ? r.ar : r.en}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    {/* Marking Points */}
                    <div className="space-y-2 pt-1 border-t border-[#242424]">
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] font-semibold text-[#FFD600]">
                          {tx(
                            `Marking Points (${q.markingPoints.length})`,
                            `نقاط التصحيح (${q.markingPoints.length})`,
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const nextPt = makeEmptyMarkSchemePoint(q.markingPoints.length);
                            updateQuestion(q.id, {
                              markingPoints: [...q.markingPoints, nextPt],
                            });
                          }}
                          className="text-[11.5px] text-[#FFD600] hover:underline cursor-pointer"
                        >
                          {tx('+ Add point', '+ إضافة نقطة')}
                        </button>
                      </div>

                      {q.markingPoints.map((pt, pIdx) => (
                        <div
                          key={pt.id}
                          className="rounded-xl bg-[#101010] border border-[#242424] p-3 space-y-2"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              dir="auto"
                              value={pt.description}
                              onChange={(e) =>
                                updatePoint(q.id, pt.id, { description: e.target.value })
                              }
                              placeholder={tx(
                                `Marking point ${pIdx + 1} (e.g. Transports oxygen via haemoglobin)`,
                                `نقطة التصحيح ${pIdx + 1} (مثال: نقل الأكسجين عبر الهيموغلوبين)`,
                              )}
                              className="flex-1 min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#2C2C2C] text-[12.5px] text-white"
                            />
                            <input
                              type="number"
                              dir="ltr"
                              min={0.5}
                              step="any"
                              aria-label={tx('Marks for point', 'درجة النقطة')}
                              value={pt.marks}
                              onChange={(e) =>
                                updatePoint(q.id, pt.id, {
                                  marks: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-16 min-h-[34px] px-2 rounded-lg bg-[#171717] border border-[#2C2C2C] text-[12.5px] text-white"
                            />
                            <span className="text-[11px] text-[#8C8C8C]">{tx('m', 'د')}</span>
                            {q.markingPoints.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateQuestion(q.id, {
                                    markingPoints: q.markingPoints.filter((p) => p.id !== pt.id),
                                  })
                                }
                                aria-label={tx('Remove point', 'حذف النقطة')}
                                className="text-[#7A7A7A] hover:text-[#FF8A8A] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              dir="auto"
                              value={pt.alternativeAnswers.join(', ')}
                              onChange={(e) =>
                                updatePoint(q.id, pt.id, {
                                  alternativeAnswers: splitCsv(e.target.value),
                                })
                              }
                              placeholder={tx(
                                'Acceptable alternatives (comma-separated)',
                                'بدائل مقبولة (مفصولة بفاصلة)',
                              )}
                              className="w-full min-h-[32px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[11.5px] text-[#D4D4D4]"
                            />
                            <input
                              type="text"
                              dir="auto"
                              value={pt.requiredTerminology.join(', ')}
                              onChange={(e) =>
                                updatePoint(q.id, pt.id, {
                                  requiredTerminology: splitCsv(e.target.value),
                                })
                              }
                              placeholder={tx(
                                'Required terms (optional, comma-separated)',
                                'مصطلحات مطلوبة (اختياري، مفصولة بفاصلة)',
                              )}
                              className="w-full min-h-[32px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[11.5px] text-[#D4D4D4]"
                            />
                          </div>

                          <div className="flex items-center gap-3 flex-wrap">
                            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#B5B5B5] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={pt.isMethodMark}
                                onChange={(e) =>
                                  updatePoint(q.id, pt.id, { isMethodMark: e.target.checked })
                                }
                                className="accent-[#FFD600]"
                              />
                              <span>{tx('Method mark (M)', 'درجة خطوات (M)')}</span>
                            </label>
                            <input
                              type="text"
                              dir="auto"
                              value={pt.partialCreditRule}
                              onChange={(e) =>
                                updatePoint(q.id, pt.id, { partialCreditRule: e.target.value })
                              }
                              placeholder={tx(
                                'Partial-credit rule (optional)',
                                'قاعدة الدرجات الجزئية (اختياري)',
                              )}
                              className="flex-1 min-w-[180px] min-h-[30px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[11.5px] text-[#D4D4D4]"
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <label className="block space-y-1">
                      <span className="text-[11px] text-[#8C8C8C]">
                        {tx(
                          'Special marking instructions (optional)',
                          'تعليمات تصحيح خاصة (اختياري)',
                        )}
                      </span>
                      <input
                        type="text"
                        dir="auto"
                        value={q.specialInstructions}
                        onChange={(e) =>
                          updateQuestion(q.id, { specialInstructions: e.target.value })
                        }
                        placeholder={tx(
                          'e.g. Award full marks for labelled diagram showing alveoli',
                          'مثال: امنح الدرجة الكاملة للرسم المسمّى للحويصلات',
                        )}
                        className="w-full min-h-[34px] px-2.5 rounded-lg bg-[#101010] border border-[#242424] text-[12px] text-[#D4D4D4]"
                      />
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {onSave && (
        <button
          type="button"
          disabled={saving}
          onClick={() => void onSave()}
          className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13px] cursor-pointer disabled:opacity-50"
        >
          {saving
            ? tx('Saving & Validating…', 'جارٍ الحفظ والتحقق…')
            : tx('Save & Validate Mark Scheme', 'حفظ والتحقق من نموذج التصحيح')}
        </button>
      )}
    </div>
  );
}
