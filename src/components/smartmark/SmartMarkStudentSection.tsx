import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  FileText,
  ListChecks,
  Paperclip,
  XCircle,
} from 'lucide-react';
import { SmartMarkFileManager } from './SmartMarkFileManager';
import {
  SMARTMARK_TYPE_META,
  fetchSmartMarkAssignments,
  fetchSmartMarkDetail,
  formatFlagReason,
  submitSmartMarkAssignment,
} from '../../lib/smartmarkApi';
import type {
  SmartMarkAssignmentType,
  SmartMarkDetailPayload,
  SmartMarkFileMeta,
  SmartMarkSummaryItem,
} from '../../lib/smartmarkApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import { playPathSound, triggerPathHaptic } from '../../lib/pathAudio';
import { readOfflineCache, saveOfflineCache } from '../../lib/offlineStore';
import { useVoltActionRefresh } from '../../lib/voltApi';

const TYPE_LABEL_AR: Record<SmartMarkAssignmentType, string> = {
  mcq: 'اختيار من متعدد',
  theoretical: 'امتحان مقالي / نظري',
  file_assignment: 'واجب ملفات',
};

const TYPE_SHORT_AR: Record<SmartMarkAssignmentType, string> = {
  mcq: 'اختياري',
  theoretical: 'نظري',
  file_assignment: 'ملف',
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

interface SmartMarkStudentSectionProps {
  classroomId: string;
  category: 'exams' | 'homework';
}

export function SmartMarkStudentSection({
  classroomId,
  category,
}: SmartMarkStudentSectionProps) {
  const { language, tx } = useLanguage();
  const [items, setItems] = useState<SmartMarkSummaryItem[]>([]);
  const [activeDetail, setActiveDetail] = useState<SmartMarkDetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Student draft submission state
  const [mcqAnswers, setMcqAnswers] = useState<Record<string, number[]>>({});
  const [writtenAnswer, setWrittenAnswer] = useState('');
  const [stagedFiles, setStagedFiles] = useState<SmartMarkFileMeta[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const loadList = async () => {
    const res = await fetchSmartMarkAssignments({ classroomId, category });
    if (res.ok) {
      setItems(res.data.assignments);
      saveOfflineCache('shared', `sm_list:${classroomId}:${category}`, res.data.assignments);
    } else if (!navigator.onLine) {
      const cached = readOfflineCache<SmartMarkSummaryItem[]>('shared', `sm_list:${classroomId}:${category}`);
      if (cached) setItems(cached.data);
    }
  };

  useEffect(() => {
    void loadList();
  }, [classroomId, category]);

  useVoltActionRefresh(['smartmark'], (detail) => {
    void loadList();
    const targetAssignmentId = detail.extra?.assignmentId;
    if (
      activeDetail &&
      (typeof targetAssignmentId !== 'string' || !targetAssignmentId || targetAssignmentId === activeDetail.assignment.id)
    ) {
      void fetchSmartMarkDetail(activeDetail.assignment.id).then((res) => {
        if (res.ok) setActiveDetail(res.data);
      });
    }
  });

  const openAssignment = async (id: string) => {
    setError(null);
    setLoadingDetail(true);
    const res = await fetchSmartMarkDetail(id);
    setLoadingDetail(false);
    if (!res.ok) {
      if (!navigator.onLine) {
        const cached = readOfflineCache<SmartMarkDetailPayload>('shared', `sm_detail:${id}`);
        if (cached) {
          setActiveDetail(cached.data);
          setError(
            tx(
              'Offline view: instructions shown from cache. Submitting requires an internet connection.',
              'عرض دون اتصال: التعليمات معروضة من النسخة المحفوظة. يتطلب التسليم اتصالاً بالإنترنت.',
            ),
          );
          return;
        }
      }
      setError(res.error);
      return;
    }
    saveOfflineCache('shared', `sm_detail:${id}`, res.data);
    setActiveDetail(res.data);
    setMcqAnswers({});
    setWrittenAnswer('');
    setStagedFiles([]);
  };

  const handleSubmit = async () => {
    if (!activeDetail) return;
    if (!navigator.onLine) {
      setError(
        tx(
          'You are currently offline. Your assignment was NOT submitted. Please reconnect to submit safely.',
          'أنت غير متصل حالياً. لم يتم تسليم الواجب. يرجى إعادة الاتصال لإتمام التسليم.',
        ),
      );
      return;
    }
    setError(null);
    setSubmitting(true);
    const res = await submitSmartMarkAssignment(activeDetail.assignment.id, {
      mcqAnswers,
      writtenAnswer: writtenAnswer.trim() || undefined,
      fileIds: stagedFiles.map((f) => f.id),
    });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    playPathSound('assignment_submit');
    triggerPathHaptic(20);
    // Reload full assignment detail so answer key & immediate released results show accurately
    const refreshed = await fetchSmartMarkDetail(activeDetail.assignment.id);
    if (refreshed.ok) {
      setActiveDetail(refreshed.data);
    } else {
      setActiveDetail({ ...activeDetail, mySubmission: res.data.submission });
    }
    void loadList();
  };

  if (loadingDetail) {
    return (
      <p className="py-6 text-center text-[13.5px] text-[#8C8C8C]">
        {tx('Loading assignment…', 'جارٍ تحميل الواجب…')}
      </p>
    );
  }

  if (activeDetail) {
    const { assignment, questions, files, mySubmission } = activeDetail;
    const isMcq = assignment.assignmentType === 'mcq';
    const typeLabel =
      language === 'ar'
        ? TYPE_LABEL_AR[assignment.assignmentType]
        : SMARTMARK_TYPE_META[assignment.assignmentType].label;

    return (
      <div className="space-y-4 rounded-2xl bg-[#101010] border border-[#262626] p-4">
        <button
          type="button"
          onClick={() => setActiveDetail(null)}
          className="inline-flex items-center gap-1.5 text-[13px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx('Back', 'رجوع')}</span>
        </button>

        <div className="space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] rtl:tracking-normal text-[#FFD600]">
            {typeLabel}
          </p>
          <h3 dir="auto" className="font-display font-bold text-[18px] text-white">
            {assignment.title}
          </h3>
          <p className="text-[12.5px] text-[#8C8C8C]">
            <span className="path-ltr tabular-nums">{assignment.totalMarks}</span>{' '}
            {tx('marks', 'درجة')}
            {assignment.dueAt
              ? ` · ${tx('Due', 'التسليم')} ${formatLocalizedDate(assignment.dueAt, language, {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}`
              : ''}
            {assignment.timeLimitMinutes
              ? ` · ${assignment.timeLimitMinutes} ${tx('min', 'دقيقة')}`
              : ''}
          </p>
          {assignment.instructions && (
            <p dir="auto" className="text-[13.5px] text-[#D4D4D4] whitespace-pre-wrap pt-1">
              {assignment.instructions}
            </p>
          )}
        </div>

        {/* Teacher-attached question paper & supporting materials (mark schemes are never sent) */}
        {files.length > 0 && (
          <SmartMarkFileManager
            assignmentId={assignment.id}
            files={files}
            canManage={false}
            label={tx('Assignment Documents', 'مستندات الواجب')}
            onChanged={() => {}}
          />
        )}

        {error && (
          <p role="alert" dir="auto" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        {mySubmission ? (
          <div className="space-y-4 pt-2 border-t border-[#222222]">
            <div
              className={`rounded-2xl border p-4 space-y-2 ${
                mySubmission.isProvisional
                  ? 'bg-[#191406] border-[#FFD600]/45'
                  : 'bg-[#141409] border-[#FFD600]/35'
              }`}
            >
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#FFD600]">
                    {mySubmission.isProvisional ? (
                      <>
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>{tx('Provisional Result', 'نتيجة مبدئية')}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {mySubmission.status === 'teacher_reviewed'
                            ? tx(
                                'Official Result (Reviewed by Teacher)',
                                'النتيجة الرسمية (تمت مراجعتها من المعلم)',
                              )
                            : tx('Result Released', 'تم إصدار النتيجة')}
                        </span>
                      </>
                    )}
                  </div>
                  <p dir="auto" className="text-[12px] text-[#B5B5B5]">
                    {mySubmission.overallFeedback || mySubmission.markingNote}
                  </p>
                </div>

                <div className="text-end">
                  <p className="font-display font-bold text-[22px] text-[#FFD600] tabular-nums path-ltr">
                    {mySubmission.officialTotalMarks !== null
                      ? `${mySubmission.officialTotalMarks} / ${mySubmission.maxMarks}`
                      : tx('Pending', 'قيد الانتظار')}
                  </p>
                  {mySubmission.percentage !== null && (
                    <p className="text-[12.5px] text-white font-semibold tabular-nums path-ltr">
                      {mySubmission.percentage}%
                    </p>
                  )}
                </div>
              </div>

              {mySubmission.lastEditedAt && (
                <p className="text-[11.5px] text-[#9A9A9A]">
                  {language === 'ar' ? (
                    <>
                      آخر تحديث{' '}
                      {mySubmission.lastEditedByName ? (
                        <>
                          بواسطة <span dir="auto">{mySubmission.lastEditedByName}</span>
                        </>
                      ) : (
                        'بواسطة المعلم'
                      )}{' '}
                      في{' '}
                      {formatLocalizedDate(mySubmission.lastEditedAt, language, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </>
                  ) : language === 'fr' ? (
                    <>
                      Mis à jour{' '}
                      {mySubmission.lastEditedByName ? (
                        <>
                          par <span dir="auto">{mySubmission.lastEditedByName}</span>
                        </>
                      ) : (
                        'par l’enseignant'
                      )}{' '}
                      le{' '}
                      {formatLocalizedDate(mySubmission.lastEditedAt, language, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </>
                  ) : (
                    `Updated${mySubmission.lastEditedByName ? ` by ${mySubmission.lastEditedByName}` : ' by teacher'} on ${new Date(mySubmission.lastEditedAt).toLocaleString()}`
                  )}
                </p>
              )}
            </div>

            {mySubmission.handwritingTranscript &&
              mySubmission.handwritingTranscript.hasHandwrittenFiles &&
              mySubmission.handwritingTranscript.items.length > 0 && (
                <div className="rounded-xl bg-[#141414] border border-[#262626] p-3 space-y-2">
                  <p className="text-[11.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#FFD600]">
                    {tx('Handwritten Sheet Reading', 'قراءة ورقة الإجابة المكتوبة بخط اليد')}
                  </p>
                  <div className="space-y-1.5">
                    {mySubmission.handwritingTranscript.items.map((item, idx) => (
                      <div key={idx} className="text-[12px] text-[#CFCFCF]">
                        <span className="font-semibold text-white path-ltr">
                          {language === 'ar' ? `س${item.questionNumber}:` : `Q${item.questionNumber}:`}
                        </span>{' '}
                        <span dir="auto">{item.transcribedText || '—'}</span>
                        {item.legibility !== 'clear' && (
                          <span className="text-[#FFB84D]">
                            {' '}
                            ({language === 'ar' ? (LEGIBILITY_AR[item.legibility] ?? item.legibility) : item.legibility}
                            {item.ambiguityNote ? ` — ${item.ambiguityNote}` : ''})
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {mySubmission.questionResults.length > 0 && (
              <div className="space-y-2.5">
                <p className="text-[12px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#9A9A9A]">
                  {tx('Question-by-Question Breakdown', 'تفصيل الدرجات سؤالًا بسؤال')}
                </p>
                {mySubmission.questionResults.map((qr) => (
                  <div
                    key={qr.id}
                    className={`rounded-xl border p-3 space-y-1.5 text-[13px] ${
                      qr.needsManualReview
                        ? 'bg-[#191406] border-[#FFD600]/40'
                        : 'bg-[#151515] border-[#262626]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p dir="auto" className="font-semibold text-white">{qr.questionLabel}</p>
                      <span className="text-[12.5px] font-bold text-[#FFD600] shrink-0 tabular-nums path-ltr">
                        {qr.needsManualReview
                          ? tx('Pending review', 'بانتظار المراجعة')
                          : `${qr.officialMarksAwarded ?? '—'} / ${qr.maxMarks}`}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[#CFCFCF] inline-flex items-center gap-1.5">
                      {qr.isCorrect === true && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                      )}
                      {qr.isCorrect === false && (
                        <XCircle className="w-3.5 h-3.5 text-[#FF8A8A] shrink-0" />
                      )}
                      {qr.needsManualReview && (
                        <Clock className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                      )}
                      <span>
                        {tx('Your answer:', 'إجابتك:')}{' '}
                        <span dir="auto">{qr.studentResponseSummary || '—'}</span>
                      </span>
                    </p>
                    {qr.correctAnswerSummary && (
                      <p className="text-[12px] text-[#FFD600]">
                        {tx('Correct answer:', 'الإجابة الصحيحة:')}{' '}
                        <span dir="auto">{qr.correctAnswerSummary}</span>
                      </p>
                    )}
                    {qr.needsManualReview && (
                      <p className="text-[12px] text-[#FFD600]">
                        {formatFlagReason(qr.flagReason, language)}
                      </p>
                    )}
                    {qr.criteriaBreakdown && qr.criteriaBreakdown.length > 0 && (
                      <ul className="space-y-1 pt-1">
                        {qr.criteriaBreakdown.map((cb, idx) => (
                          <li
                            key={idx}
                            className="text-[11.5px] rounded-lg bg-[#1A1A1A] border border-[#262626] px-2.5 py-1.5 flex items-start justify-between gap-2"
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
                            </div>
                            <span className="text-[#FFD600] font-semibold shrink-0 tabular-nums path-ltr">
                              {cb.marksAwarded}/{cb.maxMarks}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {qr.officialFeedback && (
                      <p dir="auto" className="text-[12px] text-[#A3A3A3]">{qr.officialFeedback}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4 pt-2 border-t border-[#222222]">
            {isMcq ? (
              <div className="space-y-3">
                {questions.map((q, idx) => {
                  const selected = mcqAnswers[q.id] ?? [];
                  return (
                    <div
                      key={q.id}
                      className="rounded-xl bg-[#151515] border border-[#262626] p-3.5 space-y-2.5"
                    >
                      <p dir="auto" className="font-semibold text-[14px] text-white">
                        {idx + 1}. {q.prompt}{' '}
                        <span className="text-[#8C8C8C] font-normal">
                          ({q.marks} {tx('m', 'د')}
                          {q.allowMultiple
                            ? ` · ${tx('select all that apply', 'اختر كل ما ينطبق')}`
                            : ''}
                          )
                        </span>
                      </p>
                      <div className="space-y-1.5">
                        {q.options.map((opt, optIdx) => {
                          const active = selected.includes(optIdx);
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              dir="auto"
                              onClick={() =>
                                setMcqAnswers((prev) => {
                                  const curr = prev[q.id] ?? [];
                                  if (!q.allowMultiple) {
                                    return { ...prev, [q.id]: [optIdx] };
                                  }
                                  const exists = curr.includes(optIdx);
                                  return {
                                    ...prev,
                                    [q.id]: exists
                                      ? curr.filter((v) => v !== optIdx)
                                      : [...curr, optIdx],
                                  };
                                })
                              }
                              className={`w-full min-h-[42px] px-3.5 rounded-xl border text-start text-[13.5px] cursor-pointer transition-colors ${
                                active
                                  ? 'bg-[#1D1906] border-[#FFD600] text-[#FFD600] font-semibold'
                                  : 'bg-[#1A1A1A] border-[#2C2C2C] text-white hover:border-[#444444]'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="text-[12.5px] text-[#A3A3A3]">
                    {tx('Written answer', 'الإجابة المكتوبة')}{' '}
                    {assignment.assignmentType === 'theoretical'
                      ? ''
                      : tx('(optional if uploading files)', '(اختياري عند رفع الملفات)')}
                  </span>
                  <textarea
                    dir="auto"
                    value={writtenAnswer}
                    onChange={(e) => setWrittenAnswer(e.target.value)}
                    rows={5}
                    placeholder={tx(
                      'Write your complete answer here…',
                      'اكتب إجابتك الكاملة هنا…',
                    )}
                    className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 py-2.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
                  />
                </label>

                <SmartMarkFileManager
                  assignmentId={assignment.id}
                  files={stagedFiles}
                  canManage
                  allowedPurposes={['student_submission']}
                  defaultPurpose="student_submission"
                  label={tx(
                    'Upload Handwritten Paper / Files (PDF, DOC, DOCX, JPG, PNG)',
                    'رفع ورقة الإجابة / الملفات (PDF, DOC, DOCX, JPG, PNG)',
                  )}
                  onChanged={setStagedFiles}
                />
              </div>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit()}
              className="w-full min-h-[46px] rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14.5px] cursor-pointer disabled:opacity-50"
            >
              {submitting
                ? tx('Submitting & Checking…', 'جارٍ التسليم والفحص…')
                : tx('Submit Assignment', 'تسليم الواجب')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (items.length === 0) return null;

  return (
    <div className="space-y-2.5 pb-2">
      <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] rtl:tracking-normal text-[#FFD600]">
        {language === 'ar' ? (
          <>
            {category === 'exams' ? 'تقييمات' : 'واجبات ملفات'}{' '}
            <span className="font-brand-latin">SmartMark</span>
          </>
        ) : (
          <>
            SmartMark {category === 'exams' ? 'Assessments' : 'File Assignments'}
          </>
        )}
      </p>
      {items.map((item) => {
        const Icon =
          item.assignmentType === 'mcq'
            ? ListChecks
            : item.assignmentType === 'theoretical'
              ? FileText
              : Paperclip;
        const sub = item.mySubmission;
        const shortType =
          language === 'ar'
            ? TYPE_SHORT_AR[item.assignmentType]
            : SMARTMARK_TYPE_META[item.assignmentType].shortLabel;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => void openAssignment(item.id)}
            className="w-full rounded-2xl bg-[#121212] hover:bg-[#171717] border border-[#242424] hover:border-[#FFD600]/45 p-4 flex items-center justify-between gap-3 text-start cursor-pointer transition-colors"
          >
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center text-[#FFD600] shrink-0">
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <p dir="auto" className="font-display font-bold text-[15px] text-white truncate">
                  {item.title}
                </p>
                <p className="text-[12px] text-[#8C8C8C]">
                  {shortType} · <span className="path-ltr tabular-nums">{item.totalMarks}</span>{' '}
                  {tx('pts', 'درجة')}
                  {item.dueAt
                    ? ` · ${tx('Due', 'التسليم')} ${formatLocalizedDate(item.dueAt, language)}`
                    : ''}
                </p>
              </div>
            </div>

            <div className="text-end shrink-0">
              {sub ? (
                <span className="text-[12px] font-semibold text-[#FFD600] tabular-nums">
                  {sub.isProvisional
                    ? sub.officialTotalMarks !== null
                      ? (
                        <>
                          <span className="path-ltr">{sub.officialTotalMarks}/{sub.maxMarks}</span>{' '}
                          ({tx('Provisional', 'مبدئية')})
                        </>
                      )
                      : tx('Pending review', 'بانتظار المراجعة')
                    : sub.officialTotalMarks !== null
                      ? <span className="path-ltr">{sub.officialTotalMarks}/{sub.maxMarks}</span>
                      : tx('Submitted', 'تم التسليم')}
                </span>
              ) : (
                <span className="text-[12px] font-semibold text-white">
                  {language === 'ar' ? 'فتح ←' : 'Open →'}
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}
