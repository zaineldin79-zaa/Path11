import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { fetchChildAssignmentDetail } from '../../lib/parentApi';
import type {
  ParentAssignmentDetail,
  ParentAssignmentKind,
} from '../../lib/parentApi';
import { useLanguage } from '../../lib/languageContext';
import { ASSIGNMENT_STATUS_LABELS_AR, formatLocalizedDate } from '../../lib/i18n';
import type { AppLanguage } from '../../lib/settingsApi';

interface ParentAssignmentDetailModalProps {
  studentId: string;
  studentName: string;
  kind: ParentAssignmentKind;
  assignmentId: string;
  onClose: () => void;
}

const STATUS_LABELS_EN: Record<string, string> = {
  assigned: 'Assigned',
  in_progress: 'In progress',
  submitted: 'Submitted',
  marked: 'Marked',
  overdue: 'Overdue',
  pending_manual_review: 'Pending manual review',
};

const TEXT_STATUS_AR: Record<string, string> = {
  Assigned: 'مُعيَّن',
  'In progress': 'قيد التنفيذ',
  Submitted: 'تم التسليم',
  'Not submitted': 'لم يتم التسليم',
  Marked: 'تم التصحيح',
  'Not marked': 'لم يُصحَّح بعد',
  'Pending manual review': 'بانتظار المراجعة اليدوية',
  'Pending review': 'بانتظار المراجعة',
  Provisional: 'نتيجة مبدئية',
  'Auto-marked': 'تصحيح تلقائي',
  'Teacher reviewed': 'تمت مراجعة المعلم',
  Reviewed: 'تمت المراجعة',
  Released: 'نتيجة صادرة',
  Overdue: 'متأخر',
  Pending: 'قيد الانتظار',
};

function formatDate(iso: string | null, lang: AppLanguage): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  return formatLocalizedDate(iso, lang, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function translateStatusText(raw: string, lang: AppLanguage): string {
  if (lang !== 'ar') return raw;
  return TEXT_STATUS_AR[raw] ?? ASSIGNMENT_STATUS_LABELS_AR[raw.toLowerCase()] ?? raw;
}

export function ParentAssignmentDetailModal({
  studentId,
  studentName,
  kind,
  assignmentId,
  onClose,
}: ParentAssignmentDetailModalProps) {
  const { language, tx } = useLanguage();
  const [detail, setDetail] = useState<ParentAssignmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchChildAssignmentDetail(studentId, kind, assignmentId).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDetail(res.assignment);
    });
    return () => {
      cancelled = true;
    };
  }, [studentId, kind, assignmentId]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Assignment details', 'تفاصيل الواجب')}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[88dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-white/[0.1] text-white p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p dir="auto" className="text-[12px] text-[#9A9A9A]">
              {studentName}
              {detail ? ` · ${detail.subject} · ${detail.assignmentTypeLabel}` : ''}
            </p>
            <h2 dir="auto" className="mt-1 font-display font-bold text-[20px] leading-snug text-white">
              {detail?.title ?? tx('Assignment details', 'تفاصيل الواجب')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] rounded-xl bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4 text-[#D4D4D4]" />
          </button>
        </div>

        {loading ? (
          <p className="text-[14px] text-[#8E8E8E] py-6">
            {tx('Loading assignment details…', 'جارٍ تحميل تفاصيل الواجب…')}
          </p>
        ) : error ? (
          <div dir="auto" className="rounded-xl bg-red-500/10 border border-red-400/25 px-4 py-3 text-[13px] text-red-200">
            {error}
          </div>
        ) : detail ? (
          <div className="space-y-5">
            {detail.isBelowThreshold && (
              <div className="rounded-2xl bg-red-500/10 border border-red-400/30 p-3.5 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-300 shrink-0 mt-0.5" />
                <div>
                  <p className="text-[13px] font-semibold text-red-200">
                    {tx('Academic Alert · Below 50%', 'تنبيه دراسي · أقل من 50%')}
                  </p>
                  <p className="mt-0.5 text-[12px] text-red-200/80">
                    {language === 'ar'
                      ? (
                        <>
                          حصل <span dir="auto">{studentName}</span> على{' '}
                          <span className="path-ltr tabular-nums">{Math.round(detail.percentage ?? 0)}%</span> (
                          <span className="path-ltr tabular-nums">{detail.marksObtained}/{detail.totalMarks}</span>).
                          يُنصح بمراجعة ملاحظات المعلم معًا.
                        </>
                      )
                      : `${studentName} scored ${Math.round(detail.percentage ?? 0)}% (${detail.marksObtained}/${detail.totalMarks}). Consider reviewing the teacher feedback together.`}
                  </p>
                </div>
              </div>
            )}

            {/* Released Score Highlight */}
            {detail.isResultReleased && detail.marksObtained !== null && detail.totalMarks !== null ? (
              <div className="rounded-2xl bg-[#16150A] border border-[#FFD600]/35 p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[12px] text-[#C8B968]">
                    {tx('Released result', 'النتيجة الصادرة')}
                  </p>
                  <p className="mt-0.5 font-display font-bold text-[28px] leading-none text-white tabular-nums path-ltr">
                    {detail.marksObtained}
                    <span className="text-[16px] text-[#9A9A9A] font-medium"> / {detail.totalMarks}</span>
                  </p>
                </div>
                <p
                  className={`font-display font-bold text-[28px] leading-none tabular-nums path-ltr ${
                    detail.isBelowThreshold ? 'text-red-300' : 'text-[#FFD600]'
                  }`}
                >
                  {detail.percentage !== null ? `${Math.round(detail.percentage)}%` : '—'}
                </p>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#151515] border border-white/[0.08] p-4">
                <p className="text-[13px] font-medium text-white">
                  {language === 'ar'
                    ? (ASSIGNMENT_STATUS_LABELS_AR[detail.status] ?? translateStatusText(detail.status, language))
                    : (STATUS_LABELS_EN[detail.status] ?? detail.status)}
                </p>
                <p className="mt-0.5 text-[12px] text-[#8E8E8E]">
                  {tx('Official results are not released yet.', 'لم تصدر النتائج الرسمية بعد.')}
                </p>
              </div>
            )}

            <dl className="divide-y divide-white/[0.07] border-t border-b border-white/[0.07] text-[13px]">
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-[#8E8E8E]">{tx('Classroom', 'الفصل')}</dt>
                <dd dir="auto" className="text-white text-end">{detail.classroomName}</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-[#8E8E8E]">{tx('Submission', 'حالة التسليم')}</dt>
                <dd dir="auto" className="text-white text-end">
                  {translateStatusText(detail.submissionStatus, language)}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-[#8E8E8E]">{tx('Marking', 'حالة التصحيح')}</dt>
                <dd dir="auto" className="text-white text-end">
                  {translateStatusText(detail.markingStatus, language)}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-[#8E8E8E]">{tx('Deadline', 'الموعد النهائي')}</dt>
                <dd className="text-white text-end tabular-nums">{formatDate(detail.deadline, language)}</dd>
              </div>
              {detail.totalMarks !== null && (
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-[#8E8E8E]">{tx('Total marks', 'إجمالي الدرجات')}</dt>
                  <dd className="text-white text-end tabular-nums path-ltr">{detail.totalMarks}</dd>
                </div>
              )}
              {detail.releasedAt && (
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-[#8E8E8E]">{tx('Released', 'تاريخ الإصدار')}</dt>
                  <dd className="text-white text-end tabular-nums">{formatDate(detail.releasedAt, language)}</dd>
                </div>
              )}
            </dl>

            {detail.instructions && (
              <div className="space-y-1.5">
                <h3 className="text-[13px] font-semibold text-[#D4D4D4]">
                  {tx('Overview', 'نظرة عامة')}
                </h3>
                <p dir="auto" className="text-[13px] leading-relaxed text-[#A3A3A3] whitespace-pre-wrap">
                  {detail.instructions}
                </p>
              </div>
            )}

            {detail.isResultReleased && detail.feedback && (
              <div className="space-y-1.5 rounded-2xl bg-[#151515] border border-white/[0.08] p-4">
                <h3 className="text-[13px] font-semibold text-[#FFD600]">
                  {tx('Teacher feedback', 'ملاحظات المعلم')}
                </h3>
                <p dir="auto" className="text-[13px] leading-relaxed text-white/90 whitespace-pre-wrap">
                  {detail.feedback}
                </p>
              </div>
            )}

            {detail.isResultReleased && detail.questionFeedback.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold text-[#D4D4D4]">
                  {tx('Question feedback', 'ملاحظات الأسئلة')}
                </h3>
                <div className="divide-y divide-white/[0.07] rounded-2xl bg-[#151515] border border-white/[0.08]">
                  {detail.questionFeedback.map((qf, idx) => (
                    <div key={`${qf.label}-${idx}`} className="p-3.5 space-y-1">
                      <div className="flex items-center justify-between gap-3">
                        <span dir="auto" className="text-[13px] font-medium text-white">{qf.label}</span>
                        <span className="text-[13px] font-mono text-[#FFD600] tabular-nums path-ltr">
                          {qf.marksAwarded ?? '—'}/{qf.maxMarks}
                        </span>
                      </div>
                      {qf.feedback && (
                        <p dir="auto" className="text-[12px] text-[#A3A3A3] leading-relaxed">{qf.feedback}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
