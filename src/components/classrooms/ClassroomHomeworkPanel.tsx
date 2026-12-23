import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Camera, CheckCircle2, FileText, Paperclip, Plus, X } from 'lucide-react';
import {
  createHomework,
  fetchClassroomHomework,
  fetchHomeworkSubmissions,
  formatFileSize,
  formatHomeworkStatus,
  gradeHomeworkSubmission,
  readSafeAttachmentFile,
  submitHomework,
} from '../../lib/classroomApi';
import type {
  AttachmentPayload,
  HomeworkAssignment,
  TeacherHomeworkSubmission,
} from '../../lib/classroomApi';
import { SmartMarkStudentSection } from '../smartmark/SmartMarkStudentSection';
import { PathScanModal } from '../scanner/PathScanModal';
import { useLanguage } from '../../lib/languageContext';
import { ASSIGNMENT_STATUS_LABELS_AR, formatLocalizedDate } from '../../lib/i18n';
import { playPathSound, triggerPathHaptic } from '../../lib/pathAudio';
import { useVoltActionRefresh } from '../../lib/voltApi';

interface ClassroomHomeworkPanelProps {
  classroomId: string;
  isTeacher: boolean;
}

export function ClassroomHomeworkPanel({
  classroomId,
  isTeacher,
}: ClassroomHomeworkPanelProps) {
  const { language, tx } = useLanguage();
  const [assignments, setAssignments] = useState<HomeworkAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const statusLabel = (status: Parameters<typeof formatHomeworkStatus>[0]) =>
    language === 'ar'
      ? (ASSIGNMENT_STATUS_LABELS_AR[status] ?? formatHomeworkStatus(status))
      : formatHomeworkStatus(status);

  // Teacher create form
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [maxMarks, setMaxMarks] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [hwAttachments, setHwAttachments] = useState<AttachmentPayload[]>([]);
  const [creating, setCreating] = useState(false);
  const hwFileRef = useRef<HTMLInputElement | null>(null);

  // Teacher review modal/panel
  const [reviewingHw, setReviewingHw] = useState<HomeworkAssignment | null>(null);
  const [submissions, setSubmissions] = useState<TeacherHomeworkSubmission[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [gradeDrafts, setGradeDrafts] = useState<
    Record<string, { marks: string; feedback: string }>
  >({});

  // Student submit drafts
  const [activeStudentHwId, setActiveStudentHwId] = useState<string | null>(null);
  const [studentAnswer, setStudentAnswer] = useState('');
  const [studentFiles, setStudentFiles] = useState<AttachmentPayload[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const studentFileRef = useRef<HTMLInputElement | null>(null);
  const [scanTarget, setScanTarget] = useState<'teacher' | 'student' | null>(null);

  const loadHomework = async () => {
    setError(null);
    const res = await fetchClassroomHomework(classroomId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setAssignments(res.assignments);
  };

  useEffect(() => {
    setLoading(true);
    void loadHomework();
  }, [classroomId]);

  useVoltActionRefresh(['classrooms'], (detail) => {
    if (detail.action?.actionType !== 'create_homework_assignment') return;
    const targetClassroomId = detail.extra?.classroomId;
    if (typeof targetClassroomId === 'string' && targetClassroomId && targetClassroomId !== classroomId) {
      return;
    }
    void loadHomework();
  });

  const appendSafeFiles = async (
    files: File[],
    current: AttachmentPayload[],
    setter: (items: AttachmentPayload[]) => void,
  ) => {
    setError(null);
    const next = [...current];
    for (const file of files) {
      if (next.length >= 3) {
        setError(tx('You can attach up to 3 files.', 'يمكنك إرفاق 3 ملفات كحد أقصى.'));
        break;
      }
      const res = await readSafeAttachmentFile(file);
      if (!res.ok) {
        setError(res.error);
        break;
      }
      next.push(res.attachment);
    }
    setter(next);
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    const res = await createHomework(classroomId, {
      title: title.trim(),
      instructions: instructions.trim(),
      maxMarks: maxMarks.trim() ? Number(maxMarks) : null,
      dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      attachments: hwAttachments,
    });
    setCreating(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setTitle('');
    setInstructions('');
    setMaxMarks('');
    setDueAt('');
    setHwAttachments([]);
    setShowCreate(false);
    void loadHomework();
  };

  const handleOpenReview = async (hw: HomeworkAssignment) => {
    setReviewingHw(hw);
    setLoadingSubs(true);
    setError(null);
    const res = await fetchHomeworkSubmissions(classroomId, hw.id);
    setLoadingSubs(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSubmissions(res.submissions);
    const drafts: Record<string, { marks: string; feedback: string }> = {};
    for (const s of res.submissions) {
      if (s.submissionId) {
        drafts[s.submissionId] = {
          marks: s.marksAwarded !== null ? String(s.marksAwarded) : '',
          feedback: s.feedback ?? '',
        };
      }
    }
    setGradeDrafts(drafts);
  };

  const handleGrade = async (
    hwId: string,
    subId: string,
    status: 'under_review' | 'marked',
  ) => {
    const draft = gradeDrafts[subId] ?? { marks: '', feedback: '' };
    setError(null);
    const res = await gradeHomeworkSubmission(classroomId, hwId, subId, {
      status,
      marksAwarded: draft.marks.trim() === '' ? null : Number(draft.marks),
      feedback: draft.feedback.trim(),
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    playPathSound('ui_success');
    if (reviewingHw) void handleOpenReview(reviewingHw);
    void loadHomework();
  };

  const handleStudentSubmit = async (
    hwId: string,
    status: 'in_progress' | 'submitted',
  ) => {
    setSubmitting(true);
    setError(null);
    const res = await submitHomework(classroomId, hwId, {
      answerText: studentAnswer.trim(),
      status,
      attachments: studentFiles,
    });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (status === 'submitted') {
      playPathSound('assignment_submit');
      triggerPathHaptic(20);
    } else {
      playPathSound('ui_success');
    }
    setActiveStudentHwId(null);
    setStudentAnswer('');
    setStudentFiles([]);
    void loadHomework();
  };

  if (reviewingHw) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 dir="auto" className="font-display font-bold text-[17px] text-white">
              {reviewingHw.title}
            </h3>
            <p className="text-[12.5px] text-[#9A9A9A]">
              {tx('Student submissions', 'تسليمات الطلاب')}
              {reviewingHw.maxMarks !== null
                ? ` · ${tx(`Out of ${reviewingHw.maxMarks}`, `من ${reviewingHw.maxMarks}`)}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReviewingHw(null)}
            className="min-h-[38px] px-3 rounded-xl bg-[#151515] border border-[#2C2C2C] text-[13px] text-white cursor-pointer shrink-0"
          >
            {tx('Back', 'رجوع')}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        {loadingSubs ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx('Loading submissions…', 'جارٍ تحميل التسليمات…')}
          </p>
        ) : submissions.length === 0 ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx(
              'No students have joined this classroom yet.',
              'لم ينضم أي طلاب إلى هذا الفصل بعد.',
            )}
          </p>
        ) : (
          <div className="space-y-3">
            {submissions.map((sub) => {
              const draft = sub.submissionId
                ? gradeDrafts[sub.submissionId] ?? { marks: '', feedback: '' }
                : null;
              return (
                <div
                  key={sub.studentId}
                  className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p dir="auto" className="font-semibold text-[14.5px] text-white">
                        {sub.displayName}
                      </p>
                      <p className="text-[12px] text-[#8C8C8C] path-ltr">@{sub.username}</p>
                    </div>
                    <span
                      className={`text-[12px] font-semibold shrink-0 ${
                        sub.status === 'marked'
                          ? 'text-[#FFD600]'
                          : sub.status === 'submitted' || sub.status === 'under_review'
                            ? 'text-white'
                            : 'text-[#8C8C8C]'
                      }`}
                    >
                      {statusLabel(sub.status)}
                    </span>
                  </div>

                  {sub.submissionId && sub.status !== 'not_started' ? (
                    <>
                      {sub.answerText && (
                        <p
                          dir="auto"
                          className="rounded-xl bg-[#181818] p-3 text-[13.5px] text-white/90 whitespace-pre-wrap"
                        >
                          {sub.answerText}
                        </p>
                      )}
                      {sub.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {sub.attachments.map((att) => (
                            <a
                              key={att.id}
                              href={att.dataUrl}
                              download={att.filename}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B1B1B] border border-[#2C2C2C] px-3 py-1.5 text-[12px] text-white"
                            >
                              <FileText className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                              <span className="path-ltr">{att.filename}</span>
                            </a>
                          ))}
                        </div>
                      )}

                      {draft && (
                        <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr] gap-2.5 pt-1">
                          <input
                            type="number"
                            dir="ltr"
                            min={0}
                            max={reviewingHw.maxMarks ?? 10000}
                            step="any"
                            value={draft.marks}
                            onChange={(e) =>
                              setGradeDrafts((prev) => ({
                                ...prev,
                                [sub.submissionId!]: { ...draft, marks: e.target.value },
                              }))
                            }
                            placeholder={tx('Marks', 'الدرجة')}
                            className="min-h-[42px] rounded-xl bg-[#171717] border border-[#2C2C2C] px-3 text-[13.5px] text-white focus:border-[#FFD600] focus:outline-none"
                          />
                          <input
                            type="text"
                            dir="auto"
                            value={draft.feedback}
                            onChange={(e) =>
                              setGradeDrafts((prev) => ({
                                ...prev,
                                [sub.submissionId!]: { ...draft, feedback: e.target.value },
                              }))
                            }
                            placeholder={tx('Feedback for student…', 'ملاحظات للطالب…')}
                            className="min-h-[42px] rounded-xl bg-[#171717] border border-[#2C2C2C] px-3 text-[13.5px] text-white focus:border-[#FFD600] focus:outline-none"
                          />
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleGrade(reviewingHw.id, sub.submissionId!, 'under_review')
                          }
                          className="min-h-[38px] px-3.5 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12.5px] font-medium text-white cursor-pointer"
                        >
                          {tx('Under review', 'قيد المراجعة')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleGrade(reviewingHw.id, sub.submissionId!, 'marked')
                          }
                          className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer"
                        >
                          {tx('Mark & return', 'تصحيح وإعادة')}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="text-[12.5px] text-[#7A7A7A]">
                      {tx('Not submitted yet.', 'لم يتم التسليم بعد.')}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[#9A9A9A]">
          {isTeacher
            ? tx('Create and mark classroom homework.', 'أنشئ واجبات الفصل وقم بتصحيحها.')
            : tx('View and submit your homework.', 'اعرض واجباتك وقم بتسليمها.')}
        </p>
        {isTeacher && (
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="min-h-[40px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" strokeWidth={2.5} />
            <span>{tx('Assign', 'تعيين واجب')}</span>
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {!isTeacher && (
        <SmartMarkStudentSection classroomId={classroomId} category="homework" />
      )}

      {isTeacher && showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl bg-[#111111] border border-[#282828] p-4 space-y-3"
        >
          <input
            type="text"
            dir="auto"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={tx('Assignment title', 'عنوان الواجب')}
            required
            maxLength={120}
            className="w-full min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
          />
          <textarea
            dir="auto"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={tx('Instructions…', 'التعليمات…')}
            required
            rows={3}
            maxLength={4000}
            className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 py-2.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="number"
              dir="ltr"
              min={0}
              max={10000}
              step="any"
              value={maxMarks}
              onChange={(e) => setMaxMarks(e.target.value)}
              placeholder={tx('Max marks (optional)', 'الدرجة القصوى (اختياري)')}
              className="min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
            />
            <input
              type="datetime-local"
              dir="ltr"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <input
                ref={hwFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf,text/plain"
                multiple
                className="hidden"
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void appendSafeFiles(files, hwAttachments, setHwAttachments);
                }}
              />
              <button
                type="button"
                onClick={() => hwFileRef.current?.click()}
                className="min-h-[38px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12.5px] text-[#CFCFCF] flex items-center gap-1.5 cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>{tx('Attach files', 'إرفاق ملفات')}</span>
              </button>
              <button
                type="button"
                onClick={() => setScanTarget('teacher')}
                className="min-h-[38px] px-3 rounded-xl bg-[#FFD600] text-black text-[12.5px] font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{tx('Scan with Camera', 'مسح بالكاميرا')}</span>
              </button>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#1A1A1A] text-[13px] text-[#B5B5B5] cursor-pointer"
              >
                {tx('Cancel', 'إلغاء')}
              </button>
              <button
                type="submit"
                disabled={creating}
                className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer disabled:opacity-50"
              >
                {creating
                  ? tx('Saving…', 'جارٍ الحفظ…')
                  : tx('Create Homework', 'إنشاء الواجب')}
              </button>
            </div>
          </div>

          {hwAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {hwAttachments.map((att, idx) => (
                <span
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B1B1B] px-2.5 py-1 text-[12px] text-white"
                >
                  <span className="path-ltr">{att.filename}</span>
                  <button
                    type="button"
                    aria-label={tx('Remove attachment', 'إزالة المرفق')}
                    onClick={() => setHwAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="cursor-pointer text-[#8C8C8C]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </form>
      )}

      {loading ? (
        <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
          {tx('Loading homework…', 'جارٍ تحميل الواجبات…')}
        </p>
      ) : assignments.length === 0 ? (
        <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-8 text-center">
          <p className="text-[14px] text-[#9A9A9A]">
            {tx('No homework assigned yet.', 'لا توجد واجبات مُعيّنة بعد.')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {assignments.map((hw) => {
            const status = hw.mySubmission?.status ?? 'not_started';
            const locked = status === 'under_review' || status === 'marked';
            return (
              <div
                key={hw.id}
                className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <h3 dir="auto" className="font-display font-bold text-[16px] text-white">
                      {hw.title}
                    </h3>
                    <p className="text-[12.5px] text-[#8C8C8C]">
                      {hw.dueAt
                        ? tx(
                            `Due ${formatLocalizedDate(hw.dueAt, language, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`,
                            `موعد التسليم ${formatLocalizedDate(hw.dueAt, language, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`,
                          )
                        : tx('No deadline', 'بدون موعد نهائي')}
                      {hw.maxMarks !== null
                        ? ` · ${tx(`${hw.maxMarks} marks`, `${hw.maxMarks} درجة`)}`
                        : ''}
                    </p>
                  </div>
                  {!isTeacher && (
                    <span
                      className={`text-[12px] font-semibold shrink-0 ${
                        status === 'marked'
                          ? 'text-[#FFD600]'
                          : status === 'submitted' || status === 'under_review'
                            ? 'text-white'
                            : 'text-[#8C8C8C]'
                      }`}
                    >
                      {statusLabel(status)}
                    </span>
                  )}
                </div>

                <p
                  dir="auto"
                  className="text-[13.5px] leading-[1.5] text-[#D4D4D4] whitespace-pre-wrap"
                >
                  {hw.instructions}
                </p>

                {hw.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {hw.attachments.map((att) => (
                      <a
                        key={att.id}
                        href={att.dataUrl}
                        download={att.filename}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B1B1B] border border-[#2C2C2C] px-3 py-1.5 text-[12px] text-white"
                      >
                        <FileText className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                        <span className="path-ltr">{att.filename}</span>
                        <span className="text-[#8C8C8C] path-ltr">
                          {formatFileSize(att.sizeBytes)}
                        </span>
                      </a>
                    ))}
                  </div>
                )}

                {isTeacher && hw.teacherStats && (
                  <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                    <span className="text-[12.5px] text-[#9A9A9A] tabular-nums">
                      <span className="path-ltr">
                        {hw.teacherStats.submittedCount} / {hw.teacherStats.totalStudents}
                      </span>{' '}
                      {tx('submitted', 'مُسلّم')} · {hw.teacherStats.markedCount}{' '}
                      {tx('marked', 'مُصحّح')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleOpenReview(hw)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#191919] border border-[#2C2C2C] text-[12.5px] font-semibold text-white hover:border-[#FFD600]/60 cursor-pointer"
                    >
                      {tx('Review submissions', 'مراجعة التسليمات')}
                    </button>
                  </div>
                )}

                {!isTeacher && status === 'marked' && hw.mySubmission && (
                  <div className="rounded-xl bg-[#171306] border border-[#FFD600]/40 p-3 space-y-1">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#FFD600]">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {tx('Marked', 'تم التصحيح')}
                        {hw.mySubmission.marksAwarded !== null ? (
                          <>
                            :{' '}
                            <span className="path-ltr">
                              {hw.mySubmission.marksAwarded}
                              {hw.maxMarks !== null ? ` / ${hw.maxMarks}` : ''}
                            </span>
                          </>
                        ) : (
                          ''
                        )}
                      </span>
                    </div>
                    {hw.mySubmission.feedback && (
                      <p dir="auto" className="text-[13px] text-white/90">
                        {hw.mySubmission.feedback}
                      </p>
                    )}
                  </div>
                )}

                {!isTeacher && !locked && (
                  activeStudentHwId === hw.id ? (
                    <div className="space-y-2.5 pt-2 border-t border-[#222222]">
                      <textarea
                        dir="auto"
                        value={studentAnswer}
                        onChange={(e) => setStudentAnswer(e.target.value)}
                        rows={3}
                        placeholder={tx('Write your homework answer…', 'اكتب إجابة الواجب…')}
                        className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-[13.5px] text-white focus:border-[#FFD600] focus:outline-none"
                      />
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <input
                            ref={studentFileRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,application/pdf,text/plain"
                            multiple
                            className="hidden"
                            onChange={(e: ChangeEvent<HTMLInputElement>) => {
                              const files = Array.from(e.target.files ?? []);
                              e.target.value = '';
                              void appendSafeFiles(files, studentFiles, setStudentFiles);
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => studentFileRef.current?.click()}
                            className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] text-[#CFCFCF] flex items-center gap-1.5 cursor-pointer"
                          >
                            <Paperclip className="w-3.5 h-3.5 text-[#FFD600]" />
                            <span>
                              {tx(`Attach (${studentFiles.length})`, `إرفاق (${studentFiles.length})`)}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setScanTarget('student')}
                            className="min-h-[36px] px-3 rounded-xl bg-[#FFD600] text-black text-[12px] font-bold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>{tx('Scan', 'مسح')}</span>
                          </button>
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleStudentSubmit(hw.id, 'in_progress')}
                            className="min-h-[38px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12.5px] text-white cursor-pointer"
                          >
                            {tx('Save draft', 'حفظ المسودة')}
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleStudentSubmit(hw.id, 'submitted')}
                            className="min-h-[38px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer"
                          >
                            {submitting ? tx('Submitting…', 'جارٍ التسليم…') : tx('Submit', 'تسليم')}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveStudentHwId(hw.id);
                        setStudentAnswer(hw.mySubmission?.answerText ?? '');
                        setStudentFiles([]);
                      }}
                      className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer"
                    >
                      {status === 'not_started'
                        ? tx('Start & submit', 'البدء والتسليم')
                        : tx('Edit submission', 'تعديل التسليم')}
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}

      {scanTarget && (
        <PathScanModal
          title={
            scanTarget === 'teacher'
              ? tx('Scan Homework Sheet', 'مسح ورقة الواجب')
              : tx('Scan Homework Answer', 'مسح إجابة الواجب')
          }
          subtitle={tx(
            'Optimized multi-page PDF sized for classroom homework uploads (max 580 KB)',
            'ملف PDF متعدد الصفحات ومحسّن لرفع واجبات الفصل (الحد الأقصى 580 KB)',
          )}
          submitLabel={tx('Attach Scanned PDF', 'إرفاق ملف PDF الممسوح')}
          maxBytes={560_000}
          onClose={() => setScanTarget(null)}
          onComplete={async (result) => {
            if (scanTarget === 'teacher') {
              await appendSafeFiles([result.pdfFile], hwAttachments, setHwAttachments);
            } else {
              await appendSafeFiles([result.pdfFile], studentFiles, setStudentFiles);
            }
          }}
        />
      )}
    </div>
  );
}
