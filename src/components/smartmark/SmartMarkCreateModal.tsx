import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  Camera,
  CheckSquare,
  FileText,
  ListChecks,
  Paperclip,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { TeacherClassroomBrief } from '../../lib/teacherApi';
import {
  SMARTMARK_FILE_ACCEPT,
  SMARTMARK_TYPE_META,
  analyzeSmartMarkScheme,
  createSmartMarkAssignment,
  formatSmartMarkFileSize,
  formatSmartMarkPurpose,
  isAllowedSmartMarkFile,
  uploadScanOriginals,
  uploadSmartMarkFile,
} from '../../lib/smartmarkApi';
import type {
  SmartMarkAssignmentType,
  SmartMarkFilePurpose,
  StructuredMarkScheme,
} from '../../lib/smartmarkApi';
import {
  SmartMarkMarkSchemeEditor,
  makeEmptyMarkScheme,
} from './SmartMarkMarkSchemeEditor';
import { PathScanModal } from '../scanner/PathScanModal';
import type { PathScanOriginalPage, PathScanResult } from '../scanner/PathScanModal';
import { useLanguage } from '../../lib/languageContext';

interface DraftMcqQuestion {
  prompt: string;
  options: string[];
  allowMultiple: boolean;
  correctOptions: number[];
  marks: string;
  explanation: string;
}

interface PendingUpload {
  id: string;
  file: File;
  purpose: SmartMarkFilePurpose;
  progress: number;
  originals?: PathScanOriginalPage[];
  error?: string;
}

function makeEmptyQuestion(): DraftMcqQuestion {
  return {
    prompt: '',
    options: ['', '', '', ''],
    allowMultiple: false,
    correctOptions: [0],
    marks: '1',
    explanation: '',
  };
}

interface SmartMarkCreateModalProps {
  classrooms: TeacherClassroomBrief[];
  initialClassroomId?: string;
  onClose: () => void;
  onCreated: (assignmentId: string) => void;
}

const THREE_TYPES: SmartMarkAssignmentType[] = ['mcq', 'theoretical', 'file_assignment'];

const TYPE_AR: Record<SmartMarkAssignmentType, { label: string; description: string }> = {
  mcq: {
    label: 'اختيار من متعدد',
    description: 'تصحيح تلقائي فوري مع مفتاح إجابة وشرح اختياري.',
  },
  theoretical: {
    label: 'امتحان نظري',
    description: 'ورقة أسئلة ونموذج تصحيح وتقييم دلالي ذكي للكتابات.',
  },
  file_assignment: {
    label: 'واجب ملف',
    description: 'رفع مستندات أو أوراق مصورة مع نموذج تصحيح ومراجعة.',
  },
};

const PURPOSE_AR: Record<SmartMarkFilePurpose, string> = {
  question_paper: 'ورقة الأسئلة',
  mark_scheme: 'نموذج التصحيح',
  supporting_material: 'مواد مساعدة',
  student_submission: 'تسليم طالب',
  attachment: 'مرفق',
};

export function SmartMarkCreateModal({
  classrooms,
  initialClassroomId,
  onClose,
  onCreated,
}: SmartMarkCreateModalProps) {
  const { language, tx } = useLanguage();
  const [assignmentType, setAssignmentType] = useState<SmartMarkAssignmentType>('mcq');
  const [classroomId, setClassroomId] = useState(
    initialClassroomId || classrooms[0]?.id || '',
  );
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [totalMarks, setTotalMarks] = useState('20');
  const [startsAt, setStartsAt] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [timeLimitMinutes, setTimeLimitMinutes] = useState('');
  const [autoMarkEnabled, setAutoMarkEnabled] = useState(true);
  const [markSchemeText, setMarkSchemeText] = useState('');
  const [markSchemeMode, setMarkSchemeMode] = useState<'upload' | 'manual'>('upload');
  const [manualScheme, setManualScheme] = useState<StructuredMarkScheme>(makeEmptyMarkScheme);

  const typeLabel = (type: SmartMarkAssignmentType) =>
    language === 'ar' ? TYPE_AR[type].label : SMARTMARK_TYPE_META[type].label;
  const typeDesc = (type: SmartMarkAssignmentType) =>
    language === 'ar' ? TYPE_AR[type].description : SMARTMARK_TYPE_META[type].description;
  const purposeLabel = (purpose: SmartMarkFilePurpose) =>
    language === 'ar' ? (PURPOSE_AR[purpose] ?? formatSmartMarkPurpose(purpose)) : formatSmartMarkPurpose(purpose);

  // MCQ builder
  const [questions, setQuestions] = useState<DraftMcqQuestion[]>([makeEmptyQuestion()]);

  // Staged file uploads (uploaded with real progress right after assignment creation)
  const [pendingFiles, setPendingFiles] = useState<PendingUpload[]>([]);
  const qpInputRef = useRef<HTMLInputElement | null>(null);
  const msInputRef = useRef<HTMLInputElement | null>(null);
  const matInputRef = useRef<HTMLInputElement | null>(null);
  const [scanPurpose, setScanPurpose] = useState<SmartMarkFilePurpose | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [uploadPhase, setUploadPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mcqTotal = questions.reduce((sum, q) => {
    const n = Number(q.marks);
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);

  const stageFiles = (purpose: SmartMarkFilePurpose) => (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (list.length === 0) return;
    setError(null);
    const additions: PendingUpload[] = [];
    for (const file of list) {
      const validationErr = isAllowedSmartMarkFile(file);
      if (validationErr) {
        setError(validationErr);
        continue;
      }
      additions.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        purpose,
        progress: 0,
      });
    }
    setPendingFiles((prev) => [...prev, ...additions]);
  };

  const removePending = (id: string) => {
    setPendingFiles((prev) => prev.filter((p) => p.id !== id));
  };

  const handleScanComplete = (result: PathScanResult) => {
    const purpose = scanPurpose ?? 'question_paper';
    setPendingFiles((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file: result.pdfFile,
        purpose,
        progress: 0,
        originals: result.originals,
      },
    ]);
    setScanPurpose(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!classroomId) {
      setError(tx('Please select a classroom.', 'يرجى اختيار فصل دراسي.'));
      return;
    }

    setError(null);
    setSubmitting(true);

    let mcqPayload:
      | Array<{
          prompt: string;
          options: string[];
          correctOptions: number[];
          allowMultiple: boolean;
          marks: number;
          explanation?: string;
        }>
      | undefined;

    if (assignmentType === 'mcq') {
      mcqPayload = [];
      for (let i = 0; i < questions.length; i += 1) {
        const q = questions[i];
        const trimmedPrompt = q.prompt.trim();
        if (!trimmedPrompt) {
          setSubmitting(false);
          setError(
            tx(
              `Please enter a prompt for question ${i + 1}.`,
              `يرجى كتابة نص السؤال ${i + 1}.`,
            ),
          );
          return;
        }
        const optionPairs = q.options
          .map((opt, idx) => ({ text: opt.trim(), idx }))
          .filter((p) => p.text.length > 0);
        if (optionPairs.length < 2) {
          setSubmitting(false);
          setError(
            tx(
              `Question ${i + 1} needs at least 2 answer options.`,
              `السؤال ${i + 1} يحتاج إلى خيارَين على الأقل.`,
            ),
          );
          return;
        }
        const indexMap = new Map<number, number>();
        optionPairs.forEach((p, newIdx) => indexMap.set(p.idx, newIdx));
        const remappedCorrect = q.correctOptions
          .map((oldIdx) => indexMap.get(oldIdx))
          .filter((v): v is number => v !== undefined);
        if (remappedCorrect.length === 0) {
          setSubmitting(false);
          setError(
            tx(
              `Please mark at least one valid correct answer for question ${i + 1}.`,
              `يرجى تحديد إجابة صحيحة واحدة على الأقل للسؤال ${i + 1}.`,
            ),
          );
          return;
        }
        const marksNum = Number(q.marks);
        if (!Number.isFinite(marksNum) || marksNum <= 0) {
          setSubmitting(false);
          setError(
            tx(
              `Question ${i + 1} marks must be positive.`,
              `يجب أن تكون درجة السؤال ${i + 1} موجبة.`,
            ),
          );
          return;
        }
        mcqPayload.push({
          prompt: trimmedPrompt,
          options: optionPairs.map((p) => p.text),
          correctOptions: remappedCorrect,
          allowMultiple: q.allowMultiple,
          marks: marksNum,
          explanation: q.explanation.trim() || undefined,
        });
      }
    }

    const createRes = await createSmartMarkAssignment({
      classroomId,
      assignmentType,
      title: title.trim(),
      instructions: instructions.trim() || undefined,
      totalMarks:
        assignmentType === 'mcq'
          ? mcqTotal
          : markSchemeMode === 'manual' && manualScheme.totalMarks > 0
            ? manualScheme.totalMarks
            : Number(totalMarks) || 0,
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      timeLimitMinutes:
        assignmentType !== 'file_assignment' && timeLimitMinutes.trim()
          ? Number(timeLimitMinutes)
          : null,
      autoMarkEnabled: assignmentType === 'mcq' ? true : autoMarkEnabled,
      markSchemeText: assignmentType !== 'mcq' ? markSchemeText.trim() || undefined : undefined,
      markScheme:
        assignmentType !== 'mcq' &&
        markSchemeMode === 'manual' &&
        manualScheme.questions.length > 0
          ? manualScheme
          : undefined,
      questions: mcqPayload,
    });

    if (!createRes.ok) {
      setSubmitting(false);
      setError(createRes.error);
      return;
    }

    const newAssignmentId = createRes.data.id;

    // Upload any staged files with genuine progress
    const filesToUpload = assignmentType === 'mcq' ? [] : pendingFiles;
    let uploadedMarkSchemeFile = false;
    if (filesToUpload.length > 0) {
      for (const item of filesToUpload) {
        setUploadPhase(tx(`Uploading ${item.file.name}…`, `جارٍ رفع ${item.file.name}…`));
        const upRes = await uploadSmartMarkFile({
          assignmentId: newAssignmentId,
          file: item.file,
          purpose: item.purpose,
          onProgress: (pct) => {
            setPendingFiles((prev) =>
              prev.map((p) => (p.id === item.id ? { ...p, progress: pct } : p)),
            );
          },
        });
        if (!upRes.ok) {
          setPendingFiles((prev) =>
            prev.map((p) => (p.id === item.id ? { ...p, error: upRes.error } : p)),
          );
          setUploadPhase(null);
          setSubmitting(false);
          setError(
            tx(
              `Assignment created, but "${item.file.name}" failed to upload: ${upRes.error}. You can re-upload it inside the assignment.`,
              `تم إنشاء الواجب، لكن تعذّر رفع "${item.file.name}": ${upRes.error}. يمكنك إعادة رفعه داخل الواجب.`,
            ),
          );
          onCreated(newAssignmentId);
          return;
        }
        if (item.originals && item.originals.length > 0) {
          await uploadScanOriginals(upRes.file.id, item.originals);
        }
        if (item.purpose === 'mark_scheme') {
          uploadedMarkSchemeFile = true;
        }
      }
    }

    // If teacher uploaded a mark scheme file (or provided scheme text in Upload mode), analyze it right away
    if (
      assignmentType !== 'mcq' &&
      markSchemeMode === 'upload' &&
      (uploadedMarkSchemeFile || markSchemeText.trim().length > 0)
    ) {
      setUploadPhase(
        tx(
          'Analysing question paper & mark scheme with AI…',
          'جارٍ تحليل ورقة الأسئلة ونموذج التصحيح…',
        ),
      );
      await analyzeSmartMarkScheme(newAssignmentId, markSchemeText.trim() || undefined);
    }

    setUploadPhase(null);
    setSubmitting(false);
    onCreated(newAssignmentId);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Create Assignment', 'إنشاء واجب')}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[600px] max-h-[92vh] overflow-y-auto rounded-3xl bg-[#111111] border border-[#2A2A2A] p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FFD600] font-brand-latin">
              PATH SmartMark
            </p>
            <h2 className="font-display font-bold text-[20px] text-white">
              {tx('Create Assignment', 'إنشاء واجب')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close', 'إغلاق')}
            className="w-9 h-9 rounded-xl bg-[#1A1A1A] flex items-center justify-center text-[#9A9A9A] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Exactly three main assignment types */}
        <div className="space-y-2">
          <span className="text-[12.5px] font-medium text-[#A3A3A3] block">
            {tx('Select assignment type', 'اختر نوع الواجب')}
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {THREE_TYPES.map((type) => {
              const active = assignmentType === type;
              const Icon =
                type === 'mcq' ? ListChecks : type === 'theoretical' ? FileText : Paperclip;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setAssignmentType(type);
                    setError(null);
                  }}
                  className={`rounded-2xl border p-3.5 text-start cursor-pointer transition-colors space-y-1.5 ${
                    active
                      ? 'bg-[#1D1805] border-[#FFD600] text-white'
                      : 'bg-[#161616] border-[#262626] text-[#B5B5B5] hover:border-[#3A3A3A]'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      active ? 'bg-[#FFD600] text-black' : 'bg-[#222222] text-[#FFD600]'
                    }`}
                  >
                    <Icon className="w-4 h-4" strokeWidth={2.2} />
                  </div>
                  <p className="font-display font-bold text-[13.5px] text-white">
                    {typeLabel(type)}
                  </p>
                  <p className="text-[11px] leading-[1.35] text-[#8E8E8E]">
                    {typeDesc(type)}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1.5">
            <span className="text-[12.5px] text-[#A3A3A3]">{tx('Classroom', 'الفصل')}</span>
            <select
              value={classroomId}
              onChange={(e) => setClassroomId(e.target.value)}
              required
              className="w-full min-h-[44px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[14px] focus:border-[#FFD600] focus:outline-none"
            >
              {classrooms.map((cls) => (
                <option key={cls.id} value={cls.id} dir="auto">
                  {cls.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] text-[#A3A3A3]">{tx('Title', 'العنوان')}</span>
            <input
              type="text"
              dir="auto"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              maxLength={140}
              placeholder={
                assignmentType === 'mcq'
                  ? tx('e.g. Unit 3 Biology Quiz', 'مثال: اختبار الوحدة 3 في الأحياء')
                  : assignmentType === 'theoretical'
                    ? tx('e.g. Midterm Theory Paper', 'مثال: الورقة النظرية لنصف الفصل')
                    : tx('e.g. Lab Report Submission', 'مثال: تسليم تقرير المختبر')
              }
              className="w-full min-h-[44px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[14px] focus:border-[#FFD600] focus:outline-none"
            />
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="text-[12.5px] text-[#A3A3A3]">{tx('Instructions', 'التعليمات')}</span>
          <textarea
            dir="auto"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={2}
            maxLength={5000}
            placeholder={tx(
              'Guidelines, expectations, or formatting requirements…',
              'إرشادات أو توقعات أو متطلبات التنسيق…',
            )}
            className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-white text-[13.5px] focus:border-[#FFD600] focus:outline-none"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {assignmentType !== 'mcq' ? (
            <label className="block space-y-1.5">
              <span className="text-[12.5px] text-[#A3A3A3]">{tx('Total marks', 'الدرجة الكلية')}</span>
              <input
                type="number"
                dir="ltr"
                min={0}
                max={10000}
                step="any"
                value={totalMarks}
                onChange={(e) => setTotalMarks(e.target.value)}
                required
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[14px] focus:border-[#FFD600] focus:outline-none"
              />
            </label>
          ) : (
            <div className="space-y-1.5">
              <span className="text-[12.5px] text-[#A3A3A3] block">{tx('Total marks', 'الدرجة الكلية')}</span>
              <div className="min-h-[42px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] flex items-center text-[#FFD600] font-display font-bold text-[15px] tabular-nums">
                {mcqTotal} {tx('pts', 'درجة')}
              </div>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-[12.5px] text-[#A3A3A3]">{tx('Deadline', 'موعد التسليم')}</span>
            <input
              type="datetime-local"
              dir="ltr"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              className="w-full min-h-[42px] px-2.5 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[12.5px] focus:border-[#FFD600] focus:outline-none"
            />
          </label>

          {assignmentType !== 'file_assignment' ? (
            <label className="block space-y-1.5">
              <span className="text-[12.5px] text-[#A3A3A3]">{tx('Time limit (min)', 'المدة (دقيقة)')}</span>
              <input
                type="number"
                dir="ltr"
                min={1}
                max={600}
                value={timeLimitMinutes}
                onChange={(e) => setTimeLimitMinutes(e.target.value)}
                placeholder={tx('Optional', 'اختياري')}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[13.5px] focus:border-[#FFD600] focus:outline-none"
              />
            </label>
          ) : (
            <label className="block space-y-1.5">
              <span className="text-[12.5px] text-[#A3A3A3]">{tx('Start date (opt.)', 'تاريخ البدء (اختياري)')}</span>
              <input
                type="datetime-local"
                dir="ltr"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="w-full min-h-[42px] px-2.5 rounded-xl bg-[#181818] border border-[#2C2C2C] text-white text-[12.5px] focus:border-[#FFD600] focus:outline-none"
              />
            </label>
          )}
        </div>

        {/* TYPE A: MCQ Builder */}
        {assignmentType === 'mcq' && (
          <div className="space-y-3 pt-2 border-t border-[#242424]">
            <div className="flex items-center justify-between">
              <p className="text-[12.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#FFD600]">
                {tx(`Questions (${questions.length})`, `الأسئلة (${questions.length})`)}
              </p>
              <button
                type="button"
                onClick={() => setQuestions((prev) => [...prev, makeEmptyQuestion()])}
                className="min-h-[34px] px-3 rounded-xl bg-[#1D1805] border border-[#FFD600]/40 text-[#FFD600] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{tx('Add question', 'إضافة سؤال')}</span>
              </button>
            </div>

            {questions.map((q, qIdx) => (
              <div
                key={qIdx}
                className="rounded-2xl bg-[#161616] border border-[#262626] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[12.5px] font-display font-bold text-white">
                    {tx(`Question ${qIdx + 1}`, `السؤال ${qIdx + 1}`)}
                  </span>
                  <div className="flex items-center gap-2.5">
                    <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#B5B5B5] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={q.allowMultiple}
                        onChange={(e) => {
                          const multi = e.target.checked;
                          setQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx
                                ? {
                                    ...item,
                                    allowMultiple: multi,
                                    correctOptions: multi
                                      ? item.correctOptions
                                      : item.correctOptions.slice(0, 1),
                                  }
                                : item,
                            ),
                          );
                        }}
                        className="accent-[#FFD600]"
                      />
                      <span>{tx('Multiple answers', 'إجابات متعددة')}</span>
                    </label>
                    <input
                      type="number"
                      dir="ltr"
                      min={0.5}
                      step="any"
                      value={q.marks}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === qIdx ? { ...item, marks: e.target.value } : item,
                          ),
                        )
                      }
                      aria-label={tx(`Marks for question ${qIdx + 1}`, `درجة السؤال ${qIdx + 1}`)}
                      className="w-16 min-h-[32px] px-2 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[12.5px] text-white"
                    />
                    <span className="text-[11.5px] text-[#8C8C8C]">{tx('pts', 'درجة')}</span>
                    {questions.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setQuestions((prev) => prev.filter((_, i) => i !== qIdx))
                        }
                        aria-label={tx(`Remove question ${qIdx + 1}`, `حذف السؤال ${qIdx + 1}`)}
                        className="text-[#8C8C8C] hover:text-[#FF7A7A] cursor-pointer"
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
                      prev.map((item, i) =>
                        i === qIdx ? { ...item, prompt: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder={tx('Write your question…', 'اكتب سؤالك…')}
                  className="w-full min-h-[40px] px-3 rounded-xl bg-[#101010] border border-[#2C2C2C] text-[13.5px] text-white focus:border-[#FFD600] focus:outline-none"
                />

                <div className="space-y-1.5">
                  <p className="text-[11px] text-[#8C8C8C]">
                    {q.allowMultiple
                      ? tx('Tick the correct answers:', 'حدّد الإجابات الصحيحة:')
                      : tx('Tick the correct answer:', 'حدّد الإجابة الصحيحة:')}
                  </p>
                  {q.options.map((opt, optIdx) => {
                    const isCorrect = q.correctOptions.includes(optIdx);
                    return (
                      <div key={optIdx} className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label={tx(
                            `Mark option ${optIdx + 1} as correct`,
                            `تحديد الخيار ${optIdx + 1} كإجابة صحيحة`,
                          )}
                          onClick={() =>
                            setQuestions((prev) =>
                              prev.map((item, i) => {
                                if (i !== qIdx) return item;
                                if (!item.allowMultiple) {
                                  return { ...item, correctOptions: [optIdx] };
                                }
                                const exists = item.correctOptions.includes(optIdx);
                                const next = exists
                                  ? item.correctOptions.filter((v) => v !== optIdx)
                                  : [...item.correctOptions, optIdx];
                                return { ...item, correctOptions: next };
                              }),
                            )
                          }
                          className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                            isCorrect
                              ? 'bg-[#FFD600] border-[#FFD600] text-black'
                              : 'bg-[#101010] border-[#333333] text-transparent'
                          }`}
                        >
                          <CheckSquare className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="text"
                          dir="auto"
                          value={opt}
                          onChange={(e) =>
                            setQuestions((prev) =>
                              prev.map((item, i) => {
                                if (i !== qIdx) return item;
                                const nextOpts = [...item.options];
                                nextOpts[optIdx] = e.target.value;
                                return { ...item, options: nextOpts };
                              }),
                            )
                          }
                          placeholder={tx(
                            `Option ${String.fromCharCode(65 + optIdx)}`,
                            `خيار ${optIdx + 1}`,
                          )}
                          className="flex-1 min-h-[36px] px-3 rounded-lg bg-[#101010] border border-[#2C2C2C] text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                        />
                        {q.options.length > 2 && (
                          <button
                            type="button"
                            onClick={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) => {
                                  if (i !== qIdx) return item;
                                  const nextOpts = item.options.filter((_, idx) => idx !== optIdx);
                                  const nextCorrect = item.correctOptions
                                    .filter((c) => c !== optIdx)
                                    .map((c) => (c > optIdx ? c - 1 : c));
                                  return {
                                    ...item,
                                    options: nextOpts,
                                    correctOptions:
                                      nextCorrect.length > 0 ? nextCorrect : [0],
                                  };
                                }),
                              )
                            }
                            aria-label={tx('Remove option', 'إزالة الخيار')}
                            className="text-[#7A7A7A] hover:text-[#FF7A7A] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {q.options.length < 8 && (
                    <button
                      type="button"
                      onClick={() =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === qIdx ? { ...item, options: [...item.options, ''] } : item,
                          ),
                        )
                      }
                      className="text-[11.5px] font-medium text-[#FFD600] hover:underline cursor-pointer pt-1"
                    >
                      {tx('+ Add option', '+ إضافة خيار')}
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  dir="auto"
                  value={q.explanation}
                  onChange={(e) =>
                    setQuestions((prev) =>
                      prev.map((item, i) =>
                        i === qIdx ? { ...item, explanation: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder={tx(
                    'Optional explanation shown after submission…',
                    'شرح اختياري يظهر بعد التسليم…',
                  )}
                  className="w-full min-h-[34px] px-3 rounded-lg bg-[#101010] border border-[#242424] text-[12px] text-[#CFCFCF]"
                />
              </div>
            ))}
          </div>
        )}

        {/* TYPE B & C: File uploads & SmartMark criteria */}
        {assignmentType !== 'mcq' && (
          <div className="space-y-4 pt-2 border-t border-[#242424]">
            <div className="flex flex-wrap gap-2">
              <input
                ref={qpInputRef}
                type="file"
                accept={SMARTMARK_FILE_ACCEPT}
                multiple
                className="hidden"
                onChange={stageFiles('question_paper')}
              />
              <input
                ref={msInputRef}
                type="file"
                accept={SMARTMARK_FILE_ACCEPT}
                multiple
                className="hidden"
                onChange={stageFiles('mark_scheme')}
              />
              <input
                ref={matInputRef}
                type="file"
                accept={SMARTMARK_FILE_ACCEPT}
                multiple
                className="hidden"
                onChange={stageFiles('supporting_material')}
              />

              <button
                type="button"
                onClick={() => qpInputRef.current?.click()}
                className="min-h-[38px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] hover:border-[#FFD600]/60 text-[12px] text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>
                  {assignmentType === 'theoretical'
                    ? tx('Upload Question Paper', 'رفع ورقة الأسئلة')
                    : tx('Upload Assignment File', 'رفع ملف الواجب')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => msInputRef.current?.click()}
                className="min-h-[38px] px-3 rounded-xl bg-[#1D1805] border border-[#FFD600]/45 text-[12px] text-[#FFD600] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {assignmentType === 'theoretical'
                    ? tx('Upload Mark Scheme', 'رفع نموذج التصحيح')
                    : tx('Upload Mark Scheme (opt.)', 'رفع نموذج التصحيح (اختياري)')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => matInputRef.current?.click()}
                className="min-h-[38px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] hover:border-[#444444] text-[12px] text-[#CFCFCF] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>{tx('Supporting Material', 'مواد مساعدة')}</span>
              </button>

              <button
                type="button"
                onClick={() => setScanPurpose('question_paper')}
                className="min-h-[38px] px-3 rounded-xl bg-[#FFD600] text-black font-bold text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{tx('Scan Paper', 'مسح الورقة')}</span>
              </button>

              <button
                type="button"
                onClick={() => setScanPurpose('mark_scheme')}
                className="min-h-[38px] px-3 rounded-xl bg-[#1D1805] border border-[#FFD600]/50 text-[#FFD600] font-semibold text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{tx('Scan Mark Scheme', 'مسح نموذج التصحيح')}</span>
              </button>
            </div>

            {pendingFiles.length > 0 && (
              <ul className="space-y-1.5">
                {pendingFiles.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl bg-[#171717] border border-[#282828] px-3 py-2 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <div className="min-w-0 truncate text-white">
                        <span className="font-medium path-ltr">{item.file.name}</span>{' '}
                        <span className="text-[#8C8C8C]">
                          · {purposeLabel(item.purpose)} ·{' '}
                          <span className="path-ltr">{formatSmartMarkFileSize(item.file.size)}</span>
                        </span>
                      </div>
                      {!submitting && (
                        <button
                          type="button"
                          onClick={() => removePending(item.id)}
                          aria-label={tx(`Remove ${item.file.name}`, `إزالة ${item.file.name}`)}
                          className="text-[#8C8C8C] hover:text-[#FF7A7A] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {submitting && item.progress > 0 && (
                      <div className="h-1 w-full rounded-full bg-[#242424] overflow-hidden">
                        <div
                          className="h-full bg-[#FFD600] transition-[width] duration-150"
                          style={{ width: `${item.progress}%` }}
                        />
                      </div>
                    )}
                    {item.error && <p className="text-[11px] text-[#FF7A7A]">{item.error}</p>}
                  </li>
                ))}
              </ul>
            )}

            <div className="space-y-3 pt-2 border-t border-[#222222]">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[12.5px] font-semibold text-white">
                  {tx('Mark Scheme Creation', 'إنشاء نموذج التصحيح')}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMarkSchemeMode('upload')}
                    className={`min-h-[32px] px-3 rounded-lg text-[11.5px] font-semibold border cursor-pointer ${
                      markSchemeMode === 'upload'
                        ? 'bg-[#FFD600] border-[#FFD600] text-black'
                        : 'bg-[#171717] border-[#2C2C2C] text-[#A3A3A3]'
                    }`}
                  >
                    {tx('Method A · Upload', 'الطريقة أ · رفع')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMarkSchemeMode('manual')}
                    className={`min-h-[32px] px-3 rounded-lg text-[11.5px] font-semibold border cursor-pointer ${
                      markSchemeMode === 'manual'
                        ? 'bg-[#FFD600] border-[#FFD600] text-black'
                        : 'bg-[#171717] border-[#2C2C2C] text-[#A3A3A3]'
                    }`}
                  >
                    {tx('Method B · Manual', 'الطريقة ب · يدوي')}
                  </button>
                </div>
              </div>

              {markSchemeMode === 'upload' ? (
                <label className="block space-y-1.5">
                  <span className="text-[12px] text-[#A3A3A3]">
                    {tx(
                      'Additional mark scheme notes (kept confidential from students; uploaded PDF/image schemes are analysed together with the question paper on creation)',
                      'ملاحظات إضافية لنموذج التصحيح (تبقى سرية عن الطلاب؛ يتم تحليل الملفات المرفوعة مع ورقة الأسئلة عند الإنشاء)',
                    )}
                  </span>
                  <textarea
                    dir="auto"
                    value={markSchemeText}
                    onChange={(e) => setMarkSchemeText(e.target.value)}
                    rows={3}
                    maxLength={15000}
                    placeholder={tx(
                      'Paste marking points, method marks, and acceptable alternative answers…',
                      'الصق نقاط التصحيح، درجات الخطوات، والإجابات البديلة المقبولة…',
                    )}
                    className="w-full rounded-xl bg-[#181818] border border-[#2C2C2C] px-3 py-2 text-[13px] text-white focus:border-[#FFD600] focus:outline-none"
                  />
                </label>
              ) : (
                <SmartMarkMarkSchemeEditor
                  scheme={manualScheme}
                  onChange={(next) => {
                    setManualScheme(next);
                    if (next.totalMarks > 0) setTotalMarks(String(next.totalMarks));
                  }}
                  compact
                />
              )}
            </div>

            <label className="flex items-start gap-2.5 text-[12.5px] text-[#CFCFCF] cursor-pointer">
              <input
                type="checkbox"
                checked={autoMarkEnabled}
                onChange={(e) => setAutoMarkEnabled(e.target.checked)}
                className="mt-0.5 accent-[#FFD600]"
              />
              <span>
                {language === 'ar' ? (
                  <>
                    تفعيل التصحيح الدلالي التلقائي عبر{' '}
                    <span className="font-brand-latin">PATH SmartMark</span> عندما يكون نموذج التصحيح جاهزًا (الإجابات غير الواضحة تُحوّل دائمًا للمراجعة اليدوية).
                  </>
                ) : (
                  'Enable PATH SmartMark automatic semantic marking when a validated mark scheme is ready (uncertain or unreadable answers are always flagged for your manual review).'
                )}
              </span>
            </label>
          </div>
        )}

        {uploadPhase && (
          <p className="text-[12.5px] text-[#FFD600]">{uploadPhase}</p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full min-h-[50px] rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
        >
          {submitting
            ? uploadPhase || tx('Creating…', 'جارٍ الإنشاء…')
            : tx(`Create ${typeLabel(assignmentType)}`, `إنشاء ${typeLabel(assignmentType)}`)}
        </button>
      </form>

      {scanPurpose && (
        <PathScanModal
          title={
            scanPurpose === 'mark_scheme'
              ? tx('Scan Mark Scheme', 'مسح نموذج التصحيح')
              : tx('Scan Question Paper', 'مسح ورقة الأسئلة')
          }
          subtitle={tx(
            'Multi-page PDF with automatic enhancement and preserved originals',
            'ملف PDF متعدد الصفحات مع تحسين تلقائي وحفظ النسخ الأصلية',
          )}
          submitLabel={
            scanPurpose === 'mark_scheme'
              ? tx('Attach Mark Scheme PDF', 'إرفاق نموذج التصحيح PDF')
              : tx('Attach Question Paper PDF', 'إرفاق ورقة الأسئلة PDF')
          }
          onClose={() => setScanPurpose(null)}
          onComplete={handleScanComplete}
        />
      )}
    </div>
  );
}
