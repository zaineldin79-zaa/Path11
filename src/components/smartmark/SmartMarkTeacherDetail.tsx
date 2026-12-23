import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  History,
  Save,
  Trash2,
} from 'lucide-react';
import { SmartMarkFileManager } from './SmartMarkFileManager';
import {
  SmartMarkMarkSchemeEditor,
  makeEmptyMarkScheme,
} from './SmartMarkMarkSchemeEditor';
import {
  SMARTMARK_TYPE_META,
  analyzeSmartMarkScheme,
  deleteSmartMarkAssignment,
  fetchSmartMarkDetail,
  fetchSmartMarkSubmissionDetail,
  fetchSmartMarkSubmissions,
  formatFlagReason,
  formatSmartMarkFileSize,
  overrideSmartMarkSubmission,
  saveStructuredMarkScheme,
  updateSmartMarkAssignment,
} from '../../lib/smartmarkApi';
import type {
  MarkSchemeIssue,
  MarkSchemeStatus,
  SmartMarkAssignmentType,
  SmartMarkDetailPayload,
  SmartMarkSubmissionDetail,
  SmartMarkSubmissionRow,
  StructuredMarkScheme,
} from '../../lib/smartmarkApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import { useVoltActionRefresh } from '../../lib/voltApi';

const TYPE_LABEL_AR: Record<SmartMarkAssignmentType, string> = {
  mcq: 'اختيار من متعدد',
  theoretical: 'امتحان مقالي / نظري',
  file_assignment: 'واجب ملفات',
};

const CRITERIA_STATUS_AR: Record<string, string> = {
  met: 'مُحقَّق',
  partial: 'جزئي',
  missed: 'مفقود',
  flagged: 'يحتاج مراجعة',
};

const LEGIBILITY_AR: Record<string, string> = {
  clear: 'واضح',
  partial: 'واضح جزئيًا',
  unreadable: 'غير مقروء',
};

const CONFIDENCE_AR: Record<string, string> = {
  high: 'عالية',
  medium: 'متوسطة',
  low: 'منخفضة',
};

interface SmartMarkTeacherDetailProps {
  assignmentId: string;
  onBack: () => void;
  onDeleted: () => void;
}

export function SmartMarkTeacherDetail({
  assignmentId,
  onBack,
  onDeleted,
}: SmartMarkTeacherDetailProps) {
  const { language, tx } = useLanguage();
  const [detail, setDetail] = useState<SmartMarkDetailPayload | null>(null);
  const [submissions, setSubmissions] = useState<SmartMarkSubmissionRow[]>([]);
  const [tab, setTab] = useState<'submissions' | 'files'>('submissions');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Selected submission editor
  const [activeSub, setActiveSub] = useState<SmartMarkSubmissionDetail | null>(null);
  const [qEdits, setQEdits] = useState<
    Record<string, { marks: string; feedback: string; resolveFlag: boolean }>
  >({});
  const [totalOverride, setTotalOverride] = useState('');
  const [overallFeedback, setOverallFeedback] = useState('');
  const [editNote, setEditNote] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  // Inline mark scheme editor (Method A + Method B)
  const [msTextDraft, setMsTextDraft] = useState('');
  const [schemeDraft, setSchemeDraft] = useState<StructuredMarkScheme>(makeEmptyMarkScheme);
  const [schemeStatus, setSchemeStatus] = useState<MarkSchemeStatus>('not_set');
  const [schemeIssues, setSchemeIssues] = useState<MarkSchemeIssue[]>([]);
  const [savingMs, setSavingMs] = useState(false);
  const [savingStructured, setSavingStructured] = useState(false);
  const [analyzingMs, setAnalyzingMs] = useState(false);

  const loadAll = async (silent = false) => {
    if (!silent) setError(null);
    const [dRes, sRes] = await Promise.all([
      fetchSmartMarkDetail(assignmentId),
      fetchSmartMarkSubmissions(assignmentId),
    ]);
    if (!silent) setLoading(false);
    if (!dRes.ok) {
      if (!silent) setError(dRes.error);
      return;
    }
    setDetail(dRes.data);
    if (!silent) {
      setMsTextDraft(dRes.data.assignment.markSchemeText ?? '');
      setSchemeDraft(dRes.data.assignment.markScheme ?? makeEmptyMarkScheme());
      setSchemeStatus(dRes.data.assignment.markSchemeStatus ?? 'not_set');
      setSchemeIssues(dRes.data.assignment.markSchemeIssues ?? []);
    }
    if (sRes.ok) {
      setSubmissions(sRes.data.submissions);
    }
  };

  useEffect(() => {
    setLoading(true);
    void loadAll();
  }, [assignmentId]);

  useVoltActionRefresh(['smartmark'], (detailPayload) => {
    const targetAssignmentId = detailPayload.extra?.assignmentId;
    if (typeof targetAssignmentId === 'string' && targetAssignmentId && targetAssignmentId !== assignmentId) {
      return;
    }
    void loadAll(true);
  });

  const openSubmission = async (subId: string) => {
    setError(null);
    setSaveSuccess(null);
    const res = await fetchSmartMarkSubmissionDetail(subId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    hydrateEditor(res.data.submission);
  };

  const hydrateEditor = (sub: SmartMarkSubmissionDetail) => {
    setActiveSub(sub);
    const map: Record<string, { marks: string; feedback: string; resolveFlag: boolean }> = {};
    for (const q of sub.questionResults) {
      map[q.questionKey] = {
        marks: q.officialMarksAwarded !== null ? String(q.officialMarksAwarded) : '',
        feedback: q.officialFeedback ?? '',
        resolveFlag: !q.needsManualReview,
      };
    }
    setQEdits(map);
    setTotalOverride('');
    setOverallFeedback(sub.overallFeedback);
    setEditNote('');
  };

  const handleSaveOverride = async () => {
    if (!activeSub) return;
    setSavingEdit(true);
    setError(null);
    setSaveSuccess(null);

    const questionEdits = activeSub.questionResults.map((q) => {
      const draft = qEdits[q.questionKey];
      return {
        questionKey: q.questionKey,
        marksAwarded: draft?.marks.trim() === '' ? null : Number(draft.marks),
        feedback: draft?.feedback ?? '',
        resolveFlag: draft?.resolveFlag ?? false,
      };
    });

    const res = await overrideSmartMarkSubmission(activeSub.id, {
      questionEdits,
      officialTotalMarksOverride:
        totalOverride.trim() === '' ? null : Number(totalOverride),
      overallFeedback: overallFeedback.trim(),
      note: editNote.trim() || undefined,
    });
    setSavingEdit(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    hydrateEditor(res.data.submission);
    setSaveSuccess(
      tx(
        'Official result saved and student notified.',
        'تم حفظ النتيجة الرسمية وإشعار الطالب.',
      ),
    );
    void loadAll();
  };

  const handleSaveMarkScheme = async () => {
    setSavingMs(true);
    setError(null);
    const res = await updateSmartMarkAssignment(assignmentId, {
      markSchemeText: msTextDraft.trim(),
    });
    setSavingMs(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSaveSuccess(tx('Mark scheme notes saved.', 'تم حفظ ملاحظات نموذج الإجابة.'));
  };

  const handleSaveStructuredScheme = async () => {
    setSavingStructured(true);
    setError(null);
    setSaveSuccess(null);
    const res = await saveStructuredMarkScheme(assignmentId, schemeDraft, true);
    setSavingStructured(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSchemeDraft(res.data.scheme);
    setSchemeStatus(res.data.status);
    setSchemeIssues(res.data.issues);
    setDetail((prev) =>
      prev
        ? {
            ...prev,
            assignment: {
              ...prev.assignment,
              totalMarks: res.data.totalMarks,
              markScheme: res.data.scheme,
              markSchemeStatus: res.data.status,
              markSchemeIssues: res.data.issues,
            },
          }
        : prev,
    );
    setSaveSuccess(
      res.data.status === 'ready'
        ? tx(
            'Mark Scheme Ready ✓ — validated for automatic semantic marking.',
            'نموذج الإجابة جاهز ✓ — تم التحقق منه للتصحيح التلقائي بالمعنى.',
          )
        : tx(
            'Mark scheme saved — please review the flagged items below.',
            'تم حفظ نموذج الإجابة — يرجى مراجعة العناصر المحددة أدناه.',
          ),
    );
  };

  const handleAnalyzeScheme = async () => {
    setAnalyzingMs(true);
    setError(null);
    setSaveSuccess(null);
    const res = await analyzeSmartMarkScheme(assignmentId, msTextDraft.trim());
    setAnalyzingMs(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data.scheme) {
      setSchemeDraft(res.data.scheme);
    }
    setSchemeStatus(res.data.status);
    setSchemeIssues(res.data.issues);
    if (res.data.status === 'ready') {
      setSaveSuccess(
        tx(
          'Mark Scheme Ready ✓ — question paper and mark scheme analysed together.',
          'نموذج الإجابة جاهز ✓ — تم تحليل ورقة الأسئلة ونموذج الإجابة معًا.',
        ),
      );
    } else if (res.data.error) {
      setError(res.data.error);
    }
    void loadAll();
  };

  const handleDeleteAssignment = async () => {
    const res = await deleteSmartMarkAssignment(assignmentId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDeleted();
  };

  if (loading) {
    return (
      <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
        {language === 'ar' ? (
          <>
            جارٍ تحميل <span className="font-brand-latin">SmartMark</span>…
          </>
        ) : (
          'Loading SmartMark…'
        )}
      </p>
    );
  }

  if (!detail) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx('Assignments', 'الواجبات')}</span>
        </button>
        <p role="alert" dir="auto" className="text-[14px] text-[#FF7A7A]">
          {error || tx('Assignment not found.', 'لم يتم العثور على الواجب.')}
        </p>
      </div>
    );
  }

  // Individual student submission review & teacher override editor
  if (activeSub) {
    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => {
            setActiveSub(null);
            setSaveSuccess(null);
          }}
          className="inline-flex items-center gap-2 min-h-[38px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx('All Submissions', 'كل التسليمات')}</span>
        </button>

        <div className="rounded-3xl bg-[#111111] border border-[#242424] p-5 space-y-2">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 dir="auto" className="font-display font-bold text-[19px] text-white">
                {activeSub.displayName}
              </h2>
              <p className="text-[12.5px] text-[#8C8C8C]">
                <span className="path-ltr">@{activeSub.username}</span> ·{' '}
                {tx('Submitted', 'تم التسليم')}{' '}
                {formatLocalizedDate(activeSub.submittedAt, language, {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </p>
            </div>
            <div className="text-end">
              <p className="font-display font-bold text-[22px] text-[#FFD600] tabular-nums path-ltr">
                {activeSub.officialTotalMarks ?? '—'} / {activeSub.maxMarks}
                {activeSub.percentage !== null ? ` (${activeSub.percentage}%)` : ''}
              </p>
              <p className="text-[11.5px] text-[#9A9A9A]">
                {activeSub.autoTotalMarks !== null
                  ? (
                    <>
                      {tx('Original auto mark:', 'الدرجة التلقائية الأصلية:')}{' '}
                      <span className="path-ltr tabular-nums">
                        {activeSub.autoTotalMarks} / {activeSub.maxMarks}
                      </span>
                    </>
                  )
                  : tx('No automatic mark yet', 'لا توجد درجة تلقائية بعد')}
              </p>
            </div>
          </div>

          {activeSub.isProvisional && (
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#FFD600] pt-1">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {language === 'ar'
                  ? `نتيجة مبدئية — ${activeSub.pendingReviewCount} عنصر بانتظار المراجعة اليدوية`
                  : `Provisional result — ${activeSub.pendingReviewCount} item(s) awaiting manual review`}
              </span>
            </div>
          )}

          {activeSub.markingNote && (
            <p dir="auto" className="text-[12.5px] text-[#A3A3A3] pt-1">{activeSub.markingNote}</p>
          )}
        </div>

        {error && (
          <p role="alert" dir="auto" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}
        {saveSuccess && (
          <p role="status" className="text-[13px] text-[#FFD600]">
            {saveSuccess}
          </p>
        )}

        {/* Student written text & files */}
        {(activeSub.writtenAnswer || activeSub.files.length > 0) && (
          <div className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3">
            <p className="text-[12px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#9A9A9A]">
              {tx('Student Submission', 'تسليم الطالب')}
            </p>
            {activeSub.writtenAnswer && (
              <p dir="auto" className="rounded-xl bg-[#171717] p-3.5 text-[13.5px] leading-[1.55] text-white whitespace-pre-wrap">
                {activeSub.writtenAnswer}
              </p>
            )}
            {activeSub.files.length > 0 && (
              <ul className="space-y-2">
                {activeSub.files.map((f) => (
                  <li
                    key={f.id}
                    className="rounded-xl bg-[#171717] border border-[#292929] px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] text-white truncate path-ltr">{f.originalName}</p>
                      <p className="text-[11px] text-[#8C8C8C] path-ltr">
                        {formatSmartMarkFileSize(f.sizeBytes)}
                      </p>
                    </div>
                    <a
                      href={f.downloadUrl}
                      download={f.originalName}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#242424] text-[12px] text-[#FFD600] inline-flex items-center gap-1 shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{tx('Open', 'فتح')}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Handwriting Recognition Transcript */}
        {activeSub.handwritingTranscript && activeSub.handwritingTranscript.hasHandwrittenFiles && (
          <div className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-[12px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#FFD600]">
                {tx('Handwriting Recognition Transcript', 'نص التعرف على خط اليد')}
              </p>
              <span className="text-[11px] text-[#9A9A9A]">
                {language === 'ar'
                  ? `تمت قراءة ${activeSub.handwritingTranscript.filesProcessed} ملف`
                  : `${activeSub.handwritingTranscript.filesProcessed} file(s) read`}
              </span>
            </div>
            <p dir="auto" className="text-[12px] text-[#B5B5B5]">
              {activeSub.handwritingTranscript.overallNote}
            </p>
            {activeSub.handwritingTranscript.items.length > 0 && (
              <div className="space-y-2 pt-1">
                {activeSub.handwritingTranscript.items.map((item, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl border p-3 space-y-1 text-[12.5px] ${
                      item.legibility === 'unreadable'
                        ? 'bg-[#211508] border-[#FFB84D]/50'
                        : item.legibility === 'partial'
                          ? 'bg-[#19160A] border-[#FFD600]/35'
                          : 'bg-[#161616] border-[#262626]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white path-ltr">
                        {language === 'ar' ? `س${item.questionNumber}` : `Q${item.questionNumber}`}
                      </span>
                      <span
                        className={`text-[11px] font-medium capitalize ${
                          item.legibility === 'clear'
                            ? 'text-[#A3E635]'
                            : item.legibility === 'partial'
                              ? 'text-[#FFD600]'
                              : 'text-[#FFB84D]'
                        }`}
                      >
                        {language === 'ar'
                          ? (LEGIBILITY_AR[item.legibility] ?? item.legibility)
                          : item.legibility}
                      </span>
                    </div>
                    <p dir="auto" className="text-[#E5E5E5] whitespace-pre-wrap">{item.transcribedText || '—'}</p>
                    {item.notationNotes && (
                      <p dir="auto" className="text-[11.5px] text-[#9A9A9A]">
                        {tx('Notation:', 'ملاحظة رموز:')} {item.notationNotes}
                      </p>
                    )}
                    {item.ambiguityNote && (
                      <p dir="auto" className="text-[11.5px] text-[#FFB84D]">
                        {tx('Flag:', 'تنبيه:')} {item.ambiguityNote}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Per-question marking & override controls */}
        <div className="space-y-3">
          <p className="text-[12px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#9A9A9A]">
            {tx(
              'Question-by-Question Marks & Teacher Corrections',
              'الدرجات سؤالًا بسؤال وتعديلات المعلم',
            )}
          </p>

          {activeSub.questionResults.map((q) => {
            const draft = qEdits[q.questionKey] ?? {
              marks: '',
              feedback: '',
              resolveFlag: true,
            };
            return (
              <div
                key={q.id}
                className={`rounded-2xl border p-4 space-y-2.5 ${
                  q.needsManualReview
                    ? 'bg-[#1A1506] border-[#FFD600]/45'
                    : 'bg-[#111111] border-[#242424]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <p dir="auto" className="font-semibold text-[14px] text-white">{q.questionLabel}</p>
                    <p className="text-[12.5px] text-[#CFCFCF]">
                      {tx('Response:', 'إجابة الطالب:')}{' '}
                      <span dir="auto">{q.studentResponseSummary || '—'}</span>
                    </p>
                    {q.correctAnswerSummary && (
                      <p className="text-[12px] text-[#FFD600]">
                        {tx('Answer key:', 'نموذج الإجابة:')}{' '}
                        <span dir="auto">{q.correctAnswerSummary}</span>
                      </p>
                    )}
                    {q.markingCriterionText && (
                      <p className="text-[12px] text-[#B5B5B5]">
                        {tx('Criterion:', 'المعيار:')}{' '}
                        <span dir="auto">{q.markingCriterionText}</span>
                      </p>
                    )}
                    {q.criteriaBreakdown && q.criteriaBreakdown.length > 0 && (
                      <ul className="space-y-1 pt-1">
                        {q.criteriaBreakdown.map((cb, idx) => (
                          <li
                            key={idx}
                            className="text-[11.5px] rounded-lg bg-[#181818] border border-[#262626] px-2.5 py-1.5 flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <span
                                className={`font-semibold uppercase rtl:normal-case me-1.5 ${
                                  cb.status === 'met'
                                    ? 'text-[#A3E635]'
                                    : cb.status === 'partial'
                                      ? 'text-[#FFD600]'
                                      : cb.status === 'flagged'
                                        ? 'text-[#FFB84D]'
                                        : 'text-[#FF8A8A]'
                                }`}
                              >
                                {language === 'ar'
                                  ? (CRITERIA_STATUS_AR[cb.status] ?? cb.status)
                                  : cb.status}
                              </span>
                              <span dir="auto" className="text-[#E5E5E5]">{cb.description}</span>
                              {cb.reason && (
                                <p dir="auto" className="text-[#9A9A9A] mt-0.5">{cb.reason}</p>
                              )}
                              {cb.matchedAlternative && (
                                <p className="text-[#FFD600] mt-0.5">
                                  {tx('Accepted alternative:', 'بديل مقبول:')}{' '}
                                  <span dir="auto">{cb.matchedAlternative}</span>
                                </p>
                              )}
                            </div>
                            <span className="text-[#FFD600] font-semibold shrink-0 tabular-nums path-ltr">
                              {cb.marksAwarded}/{cb.maxMarks}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {q.needsManualReview && (
                      <p className="text-[12px] text-[#FFD600] font-medium pt-0.5">
                        {formatFlagReason(q.flagReason, language)}
                      </p>
                    )}
                  </div>
                  <div className="text-end shrink-0">
                    <span className="text-[12px] text-[#9A9A9A] whitespace-nowrap tabular-nums block">
                      {tx('Auto:', 'تلقائي:')}{' '}
                      <span className="path-ltr">{q.autoMarksAwarded ?? '—'} / {q.maxMarks}</span>
                    </span>
                    {q.confidence && (
                      <span className="text-[10.5px] text-[#7A7A7A] capitalize">
                        {language === 'ar'
                          ? `ثقة ${CONFIDENCE_AR[q.confidence] ?? q.confidence}`
                          : `${q.confidence} confidence`}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr] gap-2.5 pt-1">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[#8C8C8C]">
                      {tx('Official mark', 'الدرجة الرسمية')}
                    </span>
                    <input
                      type="number"
                      dir="ltr"
                      min={0}
                      max={q.maxMarks}
                      step="any"
                      value={draft.marks}
                      onChange={(e) =>
                        setQEdits((prev) => ({
                          ...prev,
                          [q.questionKey]: {
                            ...draft,
                            marks: e.target.value,
                            resolveFlag: e.target.value !== '' ? true : draft.resolveFlag,
                          },
                        }))
                      }
                      placeholder={`0–${q.maxMarks}`}
                      className="w-full min-h-[38px] px-2.5 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[#8C8C8C]">
                      {tx('Feedback', 'الملاحظة')}
                    </span>
                    <input
                      type="text"
                      dir="auto"
                      value={draft.feedback}
                      onChange={(e) =>
                        setQEdits((prev) => ({
                          ...prev,
                          [q.questionKey]: { ...draft, feedback: e.target.value },
                        }))
                      }
                      placeholder={tx('Question feedback…', 'ملاحظة على السؤال…')}
                      className="w-full min-h-[38px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                    />
                  </label>
                </div>

                {q.needsManualReview && (
                  <label className="inline-flex items-center gap-2 text-[12px] text-[#FFD600] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.resolveFlag}
                      onChange={(e) =>
                        setQEdits((prev) => ({
                          ...prev,
                          [q.questionKey]: { ...draft, resolveFlag: e.target.checked },
                        }))
                      }
                      className="accent-[#FFD600]"
                    />
                    <span>
                      {tx(
                        'Mark manual review flag as resolved',
                        'تعيين تنبيه المراجعة اليدوية كمُعالَج',
                      )}
                    </span>
                  </label>
                )}
              </div>
            );
          })}
        </div>

        {/* Overall override & save */}
        <div className="rounded-2xl bg-[#111111] border border-[#282828] p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[12px] text-[#A3A3A3]">
                {tx(
                  `Override total marks (optional, max ${activeSub.maxMarks})`,
                  `تعديل الدرجة الكلية (اختياري، الحد الأقصى ${activeSub.maxMarks})`,
                )}
              </span>
              <input
                type="number"
                dir="ltr"
                min={0}
                max={activeSub.maxMarks}
                step="any"
                value={totalOverride}
                onChange={(e) => setTotalOverride(e.target.value)}
                placeholder={tx('Auto-summed from questions', 'تُجمع تلقائيًا من الأسئلة')}
                className="w-full min-h-[40px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[12px] text-[#A3A3A3]">
                {tx('Reason / note (saved in history)', 'السبب / ملاحظة (تُحفظ في السجل)')}
              </span>
              <input
                type="text"
                dir="auto"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder={tx(
                  'e.g. Awarded method mark for step 2',
                  'مثال: احتُسبت درجة الطريقة للخطوة 2',
                )}
                className="w-full min-h-[40px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[12px] text-[#A3A3A3]">
              {tx('Overall feedback', 'الملاحظات العامة')}
            </span>
            <textarea
              dir="auto"
              value={overallFeedback}
              onChange={(e) => setOverallFeedback(e.target.value)}
              rows={2}
              className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
            />
          </label>

          <button
            type="button"
            disabled={savingEdit}
            onClick={() => void handleSaveOverride()}
            className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>
              {savingEdit
                ? tx('Saving…', 'جارٍ الحفظ…')
                : tx('Save Corrections & Notify Student', 'حفظ التعديلات وإشعار الطالب')}
            </span>
          </button>
        </div>

        {/* Immutable Marking Audit Log */}
        {activeSub.auditLog.length > 0 && (
          <div className="rounded-2xl bg-[#111111] border border-[#222222] p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#A3A3A3]">
              <History className="w-4 h-4 text-[#FFD600] shrink-0" />
              <span>{tx('Marking History', 'سجل التصحيح')}</span>
            </div>
            <ul className="space-y-2">
              {activeSub.auditLog.map((entry) => (
                <li
                  key={entry.id}
                  className="text-[12px] text-[#B5B5B5] border-s-2 border-[#FFD600]/40 ps-3 py-0.5"
                >
                  <p className="text-white font-medium">
                    {entry.action === 'auto_marked'
                      ? (language === 'ar' ? (
                        <>تقييم <span className="font-brand-latin">SmartMark</span> التلقائي</>
                      ) : (
                        'Automatic SmartMark evaluation'
                      ))
                      : entry.action === 'flag_resolved'
                        ? (language === 'ar' ? (
                          <>تمت معالجة التنبيه والتحديث بواسطة <span dir="auto">{entry.actorName}</span></>
                        ) : (
                          `Flag resolved & updated by ${entry.actorName}`
                        ))
                        : (language === 'ar' ? (
                          <>تم التعديل بواسطة <span dir="auto">{entry.actorName}</span></>
                        ) : (
                          `Edited by ${entry.actorName}`
                        ))}
                  </p>
                  {entry.note && <p dir="auto" className="text-[#9A9A9A]">{entry.note}</p>}
                  {entry.changes && entry.changes.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[11px] text-[#D4D4D4]">
                      {entry.changes.map((ch, idx) => (
                        <li key={idx}>
                          <span dir="auto">
                            {ch.label ||
                              (ch.field === 'officialTotalMarks'
                                ? tx('Total score', 'الدرجة الكلية')
                                : tx('Updated', 'تم التحديث'))}
                          </span>
                          :{' '}
                          <span className="path-ltr tabular-nums">
                            {ch.fromMarks ?? '—'} → <span className="text-[#FFD600]">{ch.toMarks ?? '—'}</span>
                          </span>
                          {ch.flagResolved ? ` (${tx('flag resolved', 'تمت معالجة التنبيه')})` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[11px] text-[#7A7A7A]">
                    {formatLocalizedDate(entry.createdAt, language, {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 min-h-[38px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx('Assignments', 'الواجبات')}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleDeleteAssignment()}
          className="min-h-[36px] px-3 rounded-xl bg-[#201414] border border-[#442424] text-[12px] text-[#FF8A8A] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{tx('Delete', 'حذف')}</span>
        </button>
      </div>

      <div className="rounded-3xl bg-[#111111] border border-[#242424] p-5 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#FFD600]">
            {language === 'ar'
              ? TYPE_LABEL_AR[detail.assignment.assignmentType]
              : SMARTMARK_TYPE_META[detail.assignment.assignmentType].label}
          </span>
          <span dir="auto" className="text-[12px] text-[#7D7D7D]">· {detail.assignment.classroomName}</span>
          {detail.assignment.assignmentType !== 'mcq' && schemeStatus === 'ready' && (
            <span className="text-[11.5px] font-semibold text-[#A3E635]">
              · {tx('Mark Scheme Ready ✓', 'نموذج الإجابة جاهز ✓')}
            </span>
          )}
          {detail.assignment.assignmentType !== 'mcq' && schemeStatus === 'needs_attention' && (
            <span className="text-[11.5px] font-semibold text-[#FFB84D]">
              · {tx('Needs Attention', 'يحتاج مراجعة')}
            </span>
          )}
        </div>
        <h2 dir="auto" className="font-display font-bold text-[21px] text-white">
          {detail.assignment.title}
        </h2>
        {detail.assignment.instructions && (
          <p dir="auto" className="text-[13.5px] text-[#B5B5B5] whitespace-pre-wrap">
            {detail.assignment.instructions}
          </p>
        )}
        <p className="text-[12.5px] text-[#8C8C8C]">
          {tx('Total:', 'الإجمالي:')}{' '}
          <span className="path-ltr tabular-nums">{detail.assignment.totalMarks}</span>{' '}
          {tx('marks', 'درجة')}
          {detail.assignment.dueAt
            ? ` · ${tx('Due', 'التسليم')} ${formatLocalizedDate(detail.assignment.dueAt, language, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}`
            : ''}
          {detail.assignment.timeLimitMinutes
            ? ` · ${detail.assignment.timeLimitMinutes} ${tx('min', 'دقيقة')}`
            : ''}
        </p>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setTab('submissions')}
          className={`min-h-[40px] px-4 rounded-xl text-[13px] font-semibold cursor-pointer ${
            tab === 'submissions'
              ? 'bg-[#FFD600] text-black'
              : 'bg-[#141414] border border-[#262626] text-[#A3A3A3]'
          }`}
        >
          {tx('Submissions', 'التسليمات')} (
          <span className="path-ltr tabular-nums">
            {submissions.filter((s) => s.submissionId).length}/{submissions.length}
          </span>
          )
        </button>
        <button
          type="button"
          onClick={() => setTab('files')}
          className={`min-h-[40px] px-4 rounded-xl text-[13px] font-semibold cursor-pointer ${
            tab === 'files'
              ? 'bg-[#FFD600] text-black'
              : 'bg-[#141414] border border-[#262626] text-[#A3A3A3]'
          }`}
        >
          {detail.assignment.assignmentType === 'mcq'
            ? tx('Answer Key', 'مفتاح الإجابة')
            : tx('Papers & Mark Scheme', 'الأوراق ونموذج الإجابة')}
        </button>
      </div>

      {error && (
        <p role="alert" dir="auto" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}
      {saveSuccess && (
        <p role="status" className="text-[13px] text-[#FFD600]">
          {saveSuccess}
        </p>
      )}

      {tab === 'submissions' ? (
        submissions.length === 0 ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx(
              'No students have joined this classroom yet.',
              'لم ينضم أي طلاب إلى هذا الفصل بعد.',
            )}
          </p>
        ) : (
          <ul className="space-y-2.5">
            {submissions.map((row) => (
              <li
                key={row.studentId}
                className="rounded-2xl bg-[#111111] border border-[#242424] p-4 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <p dir="auto" className="font-semibold text-[14.5px] text-white truncate">
                    {row.displayName}
                  </p>
                  <p className="text-[12px] text-[#8C8C8C]">
                    <span className="path-ltr">@{row.username}</span>
                    {row.submittedAt
                      ? ` · ${formatLocalizedDate(row.submittedAt, language)}`
                      : ''}
                  </p>
                  {row.submissionId && (
                    <p className="text-[12px] inline-flex items-center gap-1.5 pt-0.5">
                      {row.isProvisional ? (
                        <>
                          <Clock className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                          <span className="text-[#FFD600] font-medium">
                            {language === 'ar'
                              ? `مبدئية · ${row.flaggedCount} مُحدّد`
                              : `Provisional · ${row.flaggedCount} flagged`}
                          </span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                          <span className="text-[#D4D4D4]">
                            {row.status === 'teacher_reviewed'
                              ? tx('Reviewed', 'تمت المراجعة')
                              : tx('Auto-marked', 'تصحيح تلقائي')}
                          </span>
                        </>
                      )}
                    </p>
                  )}
                </div>

                {row.submissionId ? (
                  <button
                    type="button"
                    onClick={() => void openSubmission(row.submissionId!)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] shrink-0 cursor-pointer tabular-nums"
                  >
                    {row.officialTotalMarks !== null
                      ? (
                        <>
                          <span className="path-ltr">{row.officialTotalMarks}/{row.maxMarks}</span> ·{' '}
                          {tx('Edit', 'تعديل')}
                        </>
                      )
                      : tx('Review', 'مراجعة')}
                  </button>
                ) : (
                  <span className="text-[12px] text-[#7A7A7A] shrink-0">
                    {tx('Not submitted', 'لم يسلّم')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )
      ) : detail.assignment.assignmentType === 'mcq' ? (
        <div className="space-y-2.5">
          {detail.questions.map((q, idx) => (
            <div
              key={q.id}
              className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <p dir="auto" className="font-semibold text-[14px] text-white">
                  {idx + 1}. {q.prompt}
                </p>
                <span className="text-[12px] text-[#FFD600] font-semibold shrink-0 path-ltr tabular-nums">
                  {q.marks} {tx('m', 'د')}
                </span>
              </div>
              <ul className="space-y-1">
                {q.options.map((opt, optIdx) => {
                  const isCorrect = q.correctOptions?.includes(optIdx);
                  return (
                    <li
                      key={optIdx}
                      dir="auto"
                      className={`text-[13px] px-2.5 py-1 rounded-lg ${
                        isCorrect
                          ? 'bg-[#1D1805] text-[#FFD600] font-semibold'
                          : 'text-[#A3A3A3]'
                      }`}
                    >
                      {isCorrect ? '✓ ' : '• '}
                      {opt}
                    </li>
                  );
                })}
              </ul>
              {q.explanation && (
                <p className="text-[12px] text-[#8C8C8C]">
                  {tx('Explanation:', 'الشرح:')} <span dir="auto">{q.explanation}</span>
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          <div className="rounded-2xl bg-[#111111] border border-[#242424] p-4">
            <SmartMarkFileManager
              assignmentId={assignmentId}
              files={detail.files}
              canManage
              allowedPurposes={[
                'question_paper',
                'mark_scheme',
                'supporting_material',
                'attachment',
              ]}
              defaultPurpose="mark_scheme"
              label={tx(
                'Question Papers, Mark Schemes & Files',
                'أوراق الأسئلة ونماذج الإجابة والملفات',
              )}
              onChanged={(nextFiles) =>
                setDetail((prev) => (prev ? { ...prev, files: nextFiles } : prev))
              }
            />
          </div>

          <div className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-4">
            <SmartMarkMarkSchemeEditor
              scheme={schemeDraft}
              onChange={setSchemeDraft}
              status={schemeStatus}
              issues={schemeIssues}
              onSave={handleSaveStructuredScheme}
              saving={savingStructured}
              onAnalyze={handleAnalyzeScheme}
              analyzing={analyzingMs}
              aiConfigured={detail.aiConfigured}
              showAnalyzeButton
            />
          </div>

          <div className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3">
            <p className="text-[12.5px] font-semibold uppercase tracking-[0.05em] rtl:tracking-normal text-[#9A9A9A]">
              {tx(
                'Additional Mark Scheme Notes (Private)',
                'ملاحظات إضافية لنموذج الإجابة (خاصة بالمعلم)',
              )}
            </p>
            <textarea
              dir="auto"
              value={msTextDraft}
              onChange={(e) => setMsTextDraft(e.target.value)}
              rows={4}
              placeholder={tx(
                'Paste supplementary marking points, method marks, or accepted alternative answers…',
                'ألصق نقاط التصحيح الإضافية أو درجات الطريقة أو الإجابات البديلة المقبولة…',
              )}
              className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
            />
            <button
              type="button"
              disabled={savingMs}
              onClick={() => void handleSaveMarkScheme()}
              className="min-h-[38px] px-4 rounded-xl bg-[#242424] hover:bg-[#303030] text-white font-display font-bold text-[12.5px] cursor-pointer disabled:opacity-50"
            >
              {savingMs ? tx('Saving…', 'جارٍ الحفظ…') : tx('Save Notes', 'حفظ الملاحظات')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
