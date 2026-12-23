import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { CheckCircle2, Clock, Plus, Trash2 } from 'lucide-react';
import {
  createClassroomExam,
  fetchClassroomExams,
  fetchExamSubmissions,
  gradeExamSubmission,
  releaseExamResults,
  submitClassroomExam,
} from '../../lib/classroomApi';
import type {
  ExamItem,
  ExamQuestionType,
  TeacherExamSubmission,
} from '../../lib/classroomApi';
import { SmartMarkStudentSection } from '../smartmark/SmartMarkStudentSection';
import { useLanguage } from '../../lib/languageContext';

interface DraftQuestion {
  questionType: ExamQuestionType;
  prompt: string;
  optionsText: string;
  correctAnswer: string;
  marks: string;
}

const EMPTY_QUESTION: DraftQuestion = {
  questionType: 'multiple_choice',
  prompt: '',
  optionsText: 'Option A\nOption B\nOption C\nOption D',
  correctAnswer: 'Option A',
  marks: '1',
};

export function ClassroomExamsPanel({
  classroomId,
  isTeacher,
}: {
  classroomId: string;
  isTeacher: boolean;
}) {
  const { tx } = useLanguage();
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const formatExamSubStatus = (status: string) => {
    if (status === 'submitted') return tx('Submitted', 'تم التسليم');
    if (status === 'graded' || status === 'marked') return tx('Marked', 'تم التصحيح');
    if (status === 'pending') return tx('Pending', 'قيد الانتظار');
    return status;
  };

  const displayOption = (opt: string) => {
    if (opt === 'True') return tx('True', 'صحيح');
    if (opt === 'False') return tx('False', 'خطأ');
    return opt;
  };

  // Teacher builder state
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [instructions, setInstructions] = useState('');
  const [timeLimit, setTimeLimit] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [questions, setQuestions] = useState<DraftQuestion[]>([{ ...EMPTY_QUESTION }]);
  const [creating, setCreating] = useState(false);

  // Teacher submission grading state
  const [reviewingExam, setReviewingExam] = useState<ExamItem | null>(null);
  const [submissions, setSubmissions] = useState<TeacherExamSubmission[]>([]);
  const [manualDrafts, setManualDrafts] = useState<
    Record<string, { marks: Record<string, string>; feedback: string }>
  >({});

  // Student exam-taking state
  const [takingExam, setTakingExam] = useState<ExamItem | null>(null);
  const [studentAnswers, setStudentAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  const loadExams = async () => {
    setError(null);
    const res = await fetchClassroomExams(classroomId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setExams(res.exams);
  };

  useEffect(() => {
    setLoading(true);
    void loadExams();
  }, [classroomId]);

  useEffect(() => {
    if (!takingExam || !takingExam.timeLimitMinutes) {
      setRemainingSeconds(null);
      return;
    }
    setRemainingSeconds(takingExam.timeLimitMinutes * 60);
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev === null || prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [takingExam]);

  const handleCreateExam = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);

    const payloadQuestions = questions.map((q) => {
      const options =
        q.questionType === 'multiple_choice'
          ? q.optionsText
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
          : q.questionType === 'true_false'
            ? ['True', 'False']
            : undefined;
      return {
        questionType: q.questionType,
        prompt: q.prompt.trim(),
        options,
        correctAnswer:
          q.questionType === 'multiple_choice' || q.questionType === 'true_false'
            ? q.correctAnswer.trim()
            : undefined,
        marks: Number(q.marks) || 1,
      };
    });

    const res = await createClassroomExam(classroomId, {
      title: title.trim(),
      subject: subject.trim() || undefined,
      instructions: instructions.trim() || undefined,
      timeLimitMinutes: timeLimit.trim() ? Number(timeLimit) : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      questions: payloadQuestions,
    });
    setCreating(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setTitle('');
    setSubject('');
    setInstructions('');
    setTimeLimit('');
    setEndsAt('');
    setQuestions([{ ...EMPTY_QUESTION }]);
    setShowCreate(false);
    void loadExams();
  };

  const handleOpenReview = async (exam: ExamItem) => {
    setReviewingExam(exam);
    setError(null);
    const res = await fetchExamSubmissions(classroomId, exam.id);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSubmissions(res.submissions);
    const drafts: Record<string, { marks: Record<string, string>; feedback: string }> = {};
    for (const s of res.submissions) {
      const marksMap: Record<string, string> = {};
      for (const q of exam.questions) {
        if (q.questionType === 'short_answer' || q.questionType === 'written') {
          marksMap[q.id] =
            s.questionMarks[q.id] !== undefined ? String(s.questionMarks[q.id]) : '';
        }
      }
      drafts[s.id] = { marks: marksMap, feedback: s.feedback };
    }
    setManualDrafts(drafts);
  };

  const handleSaveExamGrade = async (exam: ExamItem, subId: string) => {
    const draft = manualDrafts[subId];
    if (!draft) return;
    const manualQuestionMarks: Record<string, number> = {};
    for (const [qId, val] of Object.entries(draft.marks)) {
      if (val.trim() !== '') manualQuestionMarks[qId] = Number(val);
    }
    const res = await gradeExamSubmission(classroomId, exam.id, subId, {
      manualQuestionMarks,
      feedback: draft.feedback.trim(),
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void handleOpenReview(exam);
    void loadExams();
  };

  const handleReleaseResults = async (examId: string) => {
    setError(null);
    const res = await releaseExamResults(classroomId, examId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadExams();
    if (reviewingExam && reviewingExam.id === examId) {
      setReviewingExam({ ...reviewingExam, resultsReleased: true });
    }
  };

  const handleSubmitExam = async (exam: ExamItem) => {
    setSubmitting(true);
    setError(null);
    const res = await submitClassroomExam(classroomId, exam.id, studentAnswers);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setTakingExam(null);
    setStudentAnswers({});
    void loadExams();
  };

  if (reviewingExam) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h3 dir="auto" className="font-display font-bold text-[17px] text-white">
              {reviewingExam.title}
            </h3>
            <p className="text-[12.5px] text-[#9A9A9A]">
              {tx(
                `Total: ${reviewingExam.totalMarks} marks`,
                `المجموع: ${reviewingExam.totalMarks} درجة`,
              )}{' '}
              ·{' '}
              {reviewingExam.resultsReleased
                ? tx('Results released', 'تم نشر النتائج')
                : tx('Results hidden from students', 'النتائج مخفية عن الطلاب')}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!reviewingExam.resultsReleased && (
              <button
                type="button"
                onClick={() => void handleReleaseResults(reviewingExam.id)}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer"
              >
                {tx('Release results', 'نشر النتائج')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setReviewingExam(null)}
              className="min-h-[38px] px-3 rounded-xl bg-[#151515] border border-[#2C2C2C] text-[13px] text-white cursor-pointer"
            >
              {tx('Back', 'رجوع')}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        {submissions.length === 0 ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx('No student submissions yet.', 'لا توجد تسليمات من الطلاب بعد.')}
          </p>
        ) : (
          <div className="space-y-3">
            {submissions.map((sub) => {
              const draft = manualDrafts[sub.id] ?? { marks: {}, feedback: '' };
              return (
                <div
                  key={sub.id}
                  className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p dir="auto" className="font-semibold text-[14.5px] text-white">
                        {sub.displayName}
                      </p>
                      <p className="text-[12px] text-[#8C8C8C]">
                        {tx(`Auto-marked: ${sub.autoMarks ?? 0}`, `تصحيح تلقائي: ${sub.autoMarks ?? 0}`)} ·{' '}
                        {tx('Total:', 'المجموع:')}{' '}
                        <span className="path-ltr">
                          {sub.totalMarksAwarded ?? tx('Pending', 'قيد الانتظار')} /{' '}
                          {reviewingExam.totalMarks}
                        </span>
                      </p>
                    </div>
                    <span className="text-[12px] font-semibold text-[#FFD600] shrink-0">
                      {formatExamSubStatus(sub.status)}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {reviewingExam.questions.map((q, idx) => {
                      const isManual =
                        q.questionType === 'short_answer' || q.questionType === 'written';
                      return (
                        <div
                          key={q.id}
                          className="rounded-xl bg-[#171717] p-3 space-y-1.5 text-[13px]"
                        >
                          <p dir="auto" className="text-white font-medium">
                            {idx + 1}. {q.prompt} ({q.marks} {tx('m', 'د')})
                          </p>
                          <p className="text-[#CFCFCF]">
                            {tx('Answer:', 'الإجابة:')}{' '}
                            <span dir="auto">{sub.answers[q.id] ? displayOption(sub.answers[q.id]) : '—'}</span>
                          </p>
                          {!isManual ? (
                            <p className="text-[#FFD600] text-[12px]">
                              {tx('Correct:', 'الصحيح:')}{' '}
                              <span dir="auto">{q.correctAnswer ? displayOption(q.correctAnswer) : '—'}</span> ·{' '}
                              {tx('Awarded:', 'الممنوحة:')}{' '}
                              <span className="path-ltr">
                                {sub.questionMarks[q.id] ?? 0} / {q.marks}
                              </span>
                            </p>
                          ) : (
                            <input
                              type="number"
                              dir="ltr"
                              min={0}
                              max={q.marks}
                              step="any"
                              value={draft.marks[q.id] ?? ''}
                              onChange={(e) =>
                                setManualDrafts((prev) => ({
                                  ...prev,
                                  [sub.id]: {
                                    ...draft,
                                    marks: { ...draft.marks, [q.id]: e.target.value },
                                  },
                                }))
                              }
                              placeholder={tx(`Marks (0–${q.marks})`, `الدرجة (0–${q.marks})`)}
                              className="w-36 min-h-[38px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-2.5 text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <input
                    type="text"
                    dir="auto"
                    value={draft.feedback}
                    onChange={(e) =>
                      setManualDrafts((prev) => ({
                        ...prev,
                        [sub.id]: { ...draft, feedback: e.target.value },
                      }))
                    }
                    placeholder={tx('Overall feedback…', 'ملاحظات عامة…')}
                    className="w-full min-h-[42px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                  />

                  <button
                    type="button"
                    onClick={() => void handleSaveExamGrade(reviewingExam, sub.id)}
                    className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer"
                  >
                    {tx('Save marks', 'حفظ الدرجات')}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (takingExam) {
    const mins = remainingSeconds !== null ? Math.floor(remainingSeconds / 60) : null;
    const secs = remainingSeconds !== null ? remainingSeconds % 60 : null;
    return (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 dir="auto" className="font-display font-bold text-[18px] text-white">
              {takingExam.title}
            </h3>
            <p className="text-[12.5px] text-[#9A9A9A]">
              {tx(
                `${takingExam.questions.length} questions · ${takingExam.totalMarks} marks`,
                `${takingExam.questions.length} أسئلة · ${takingExam.totalMarks} درجة`,
              )}
            </p>
          </div>
          {mins !== null && secs !== null && (
            <div
              dir="ltr"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1A1606] border border-[#FFD600]/45 px-3 py-1.5 text-[13px] font-semibold text-[#FFD600] tabular-nums shrink-0"
            >
              <Clock className="w-4 h-4" />
              <span>
                {mins}:{String(secs).padStart(2, '0')}
              </span>
            </div>
          )}
        </div>

        {takingExam.instructions && (
          <p dir="auto" className="text-[13.5px] text-[#D4D4D4]">
            {takingExam.instructions}
          </p>
        )}

        {error && (
          <p role="alert" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        <div className="space-y-3">
          {takingExam.questions.map((q, idx) => (
            <div
              key={q.id}
              className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3"
            >
              <p dir="auto" className="font-semibold text-[14.5px] text-white">
                {idx + 1}. {q.prompt}{' '}
                <span className="text-[#8C8C8C] font-normal">
                  ({q.marks} {tx('m', 'د')})
                </span>
              </p>

              {(q.questionType === 'multiple_choice' || q.questionType === 'true_false') && (
                <div className="space-y-2">
                  {q.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() =>
                        setStudentAnswers((prev) => ({ ...prev, [q.id]: opt }))
                      }
                      className={`w-full min-h-[44px] px-3.5 rounded-xl border text-start text-[14px] cursor-pointer transition-colors ${
                        studentAnswers[q.id] === opt
                          ? 'bg-[#1D1906] border-[#FFD600] text-[#FFD600] font-semibold'
                          : 'bg-[#181818] border-[#2B2B2B] text-white hover:border-[#444444]'
                      }`}
                    >
                      <span dir="auto">{displayOption(opt)}</span>
                    </button>
                  ))}
                </div>
              )}

              {(q.questionType === 'short_answer' || q.questionType === 'written') && (
                <textarea
                  dir="auto"
                  value={studentAnswers[q.id] ?? ''}
                  onChange={(e) =>
                    setStudentAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                  }
                  rows={q.questionType === 'written' ? 4 : 2}
                  placeholder={tx('Write your answer…', 'اكتب إجابتك…')}
                  className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
                />
              )}
            </div>
          ))}
        </div>

        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={() => setTakingExam(null)}
            className="min-h-[48px] px-5 rounded-2xl bg-[#1A1A1A] border border-[#2C2C2C] text-[14px] text-white cursor-pointer"
          >
            {tx('Cancel', 'إلغاء')}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleSubmitExam(takingExam)}
            className="flex-1 min-h-[48px] px-5 rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
          >
            {submitting
              ? tx('Submitting…', 'جارٍ التسليم…')
              : tx('Submit Exam', 'تسليم الامتحان')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[#9A9A9A]">
          {isTeacher
            ? tx(
                'Build exams, review answers, and release results.',
                'أنشئ الامتحانات وراجع الإجابات وانشر النتائج.',
              )
            : tx(
                'Take scheduled exams and view released results.',
                'قدّم الامتحانات المجدولة واطّلع على النتائج المنشورة.',
              )}
        </p>
        {isTeacher && (
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="min-h-[40px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" strokeWidth={2.5} />
            <span>{tx('New Exam', 'امتحان جديد')}</span>
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {!isTeacher && (
        <SmartMarkStudentSection classroomId={classroomId} category="exams" />
      )}

      {isTeacher && showCreate && (
        <form
          onSubmit={handleCreateExam}
          className="rounded-2xl bg-[#111111] border border-[#282828] p-4 space-y-3"
        >
          <input
            type="text"
            dir="auto"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={tx('Exam title', 'عنوان الامتحان')}
            required
            className="w-full min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              dir="auto"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={tx('Subject (optional)', 'المادة (اختياري)')}
              className="min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
            />
            <input
              type="number"
              dir="ltr"
              min={1}
              max={600}
              value={timeLimit}
              onChange={(e) => setTimeLimit(e.target.value)}
              placeholder={tx('Time limit in minutes', 'المدة بالدقائق')}
              className="min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
            />
          </div>
          <input
            type="datetime-local"
            dir="ltr"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
            className="w-full min-h-[44px] rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
          />
          <textarea
            dir="auto"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={tx('Instructions (optional)…', 'التعليمات (اختياري)…')}
            rows={2}
            className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3.5 py-2 text-[14px] text-white focus:border-[#FFD600] focus:outline-none"
          />

          <div className="space-y-3 pt-2 border-t border-[#222222]">
            {questions.map((q, idx) => (
              <div
                key={idx}
                className="rounded-xl bg-[#161616] border border-[#262626] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <select
                    value={q.questionType}
                    onChange={(e) => {
                      const nextType = e.target.value as ExamQuestionType;
                      setQuestions((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                questionType: nextType,
                                correctAnswer: nextType === 'true_false' ? 'True' : item.correctAnswer,
                              }
                            : item,
                        ),
                      );
                    }}
                    className="min-h-[38px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-2.5 text-[13px] text-white"
                  >
                    <option value="multiple_choice">{tx('Multiple choice', 'اختيار من متعدد')}</option>
                    <option value="true_false">{tx('True / False', 'صحيح / خطأ')}</option>
                    <option value="short_answer">{tx('Short answer', 'إجابة قصيرة')}</option>
                    <option value="written">{tx('Written', 'مقالي / كتابي')}</option>
                  </select>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      dir="ltr"
                      min={0.5}
                      step="any"
                      value={q.marks}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, marks: e.target.value } : item)),
                        )
                      }
                      className="w-16 min-h-[38px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-2 text-[13px] text-white"
                      aria-label={tx('Marks', 'الدرجة')}
                    />
                    {questions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-[#8C8C8C] hover:text-[#FF7A7A] cursor-pointer"
                        aria-label={tx('Remove question', 'حذف السؤال')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <input
                  type="text"
                  dir="auto"
                  value={q.prompt}
                  onChange={(e) =>
                    setQuestions((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item)),
                    )
                  }
                  placeholder={tx(`Question ${idx + 1} prompt`, `نص السؤال ${idx + 1}`)}
                  required
                  className="w-full min-h-[40px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-3 text-[13.5px] text-white"
                />

                {q.questionType === 'multiple_choice' && (
                  <>
                    <textarea
                      dir="auto"
                      value={q.optionsText}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, optionsText: e.target.value } : item,
                          ),
                        )
                      }
                      rows={3}
                      placeholder={tx('One option per line', 'خيار واحد في كل سطر')}
                      className="w-full rounded-lg bg-[#111111] border border-[#2C2C2C] px-3 py-2 text-[13px] text-white"
                    />
                    <input
                      type="text"
                      dir="auto"
                      value={q.correctAnswer}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, correctAnswer: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder={tx(
                        'Exact text of the correct option',
                        'النص المطابق للخيار الصحيح',
                      )}
                      className="w-full min-h-[38px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-3 text-[13px] text-[#FFD600]"
                    />
                  </>
                )}

                {q.questionType === 'true_false' && (
                  <select
                    value={q.correctAnswer}
                    onChange={(e) =>
                      setQuestions((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, correctAnswer: e.target.value } : item,
                        ),
                      )
                    }
                    className="min-h-[38px] rounded-lg bg-[#111111] border border-[#2C2C2C] px-3 text-[13px] text-[#FFD600]"
                  >
                    <option value="True">{tx('Correct answer: True', 'الإجابة الصحيحة: صحيح')}</option>
                    <option value="False">{tx('Correct answer: False', 'الإجابة الصحيحة: خطأ')}</option>
                  </select>
                )}
              </div>
            ))}

            <button
              type="button"
              onClick={() => setQuestions((prev) => [...prev, { ...EMPTY_QUESTION }])}
              className="min-h-[38px] px-3.5 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12.5px] font-medium text-white cursor-pointer"
            >
              {tx('+ Add question', '+ إضافة سؤال')}
            </button>
          </div>

          <div className="flex justify-end gap-2">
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
              {creating ? tx('Creating…', 'جارٍ الإنشاء…') : tx('Create Exam', 'إنشاء الامتحان')}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
          {tx('Loading exams…', 'جارٍ تحميل الامتحانات…')}
        </p>
      ) : exams.length === 0 ? (
        <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-8 text-center">
          <p className="text-[14px] text-[#9A9A9A]">
            {tx('No exams scheduled yet.', 'لا توجد امتحانات مجدولة بعد.')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {exams.map((exam) => (
            <div
              key={exam.id}
              className="rounded-2xl bg-[#111111] border border-[#242424] p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <h3 dir="auto" className="font-display font-bold text-[16px] text-white">
                    {exam.title}
                  </h3>
                  <p className="text-[12.5px] text-[#8C8C8C]">
                    {tx(
                      `${exam.questions.length} questions · ${exam.totalMarks} marks`,
                      `${exam.questions.length} أسئلة · ${exam.totalMarks} درجة`,
                    )}
                    {exam.timeLimitMinutes
                      ? ` · ${tx(`${exam.timeLimitMinutes} min`, `${exam.timeLimitMinutes} د`)}`
                      : ''}
                  </p>
                </div>
                {exam.resultsReleased && (
                  <span className="text-[12px] font-semibold text-[#FFD600] shrink-0">
                    {tx('Results released', 'تم نشر النتائج')}
                  </span>
                )}
              </div>

              {isTeacher && exam.teacherStats && (
                <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                  <span className="text-[12.5px] text-[#9A9A9A] tabular-nums">
                    {exam.teacherStats.submittedCount} {tx('submitted', 'مُسلّم')} ·{' '}
                    {exam.teacherStats.gradedCount} {tx('graded', 'مُصحّح')}
                  </span>
                  <div className="flex gap-2">
                    {!exam.resultsReleased && (
                      <button
                        type="button"
                        onClick={() => void handleReleaseResults(exam.id)}
                        className="min-h-[38px] px-3 rounded-xl bg-[#1A1606] border border-[#FFD600]/45 text-[12.5px] font-semibold text-[#FFD600] cursor-pointer"
                      >
                        {tx('Release results', 'نشر النتائج')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleOpenReview(exam)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer"
                    >
                      {tx('Review & mark', 'مراجعة وتصحيح')}
                    </button>
                  </div>
                </div>
              )}

              {!isTeacher && (
                exam.mySubmission ? (
                  exam.resultsReleased ? (
                    <div className="rounded-xl bg-[#171306] border border-[#FFD600]/40 p-3 space-y-1">
                      <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[#FFD600]">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {tx('Score:', 'الدرجة:')}{' '}
                          <span className="path-ltr">
                            {exam.mySubmission.totalMarksAwarded ?? 0} / {exam.totalMarks}
                          </span>
                        </span>
                      </div>
                      {exam.mySubmission.feedback && (
                        <p dir="auto" className="text-[13px] text-white/90">
                          {exam.mySubmission.feedback}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#B5B5B5]">
                      {tx(
                        'Submitted. Marks will appear here once your teacher releases results.',
                        'تم التسليم. ستظهر الدرجات هنا بعد أن ينشر المعلم النتائج.',
                      )}
                    </p>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setTakingExam(exam);
                      setStudentAnswers({});
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer"
                  >
                    {tx('Start Exam', 'بدء الامتحان')}
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
