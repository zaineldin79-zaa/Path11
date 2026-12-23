import { useEffect, useState } from 'react';
import { Calendar, Clock, Lock, Trash2, X } from 'lucide-react';
import type {
  PlannerCategory,
  PlannerTask,
  SmartSuggestion,
} from '../../lib/plannerApi';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

export type PlannerModalMode =
  | { kind: 'create'; defaultDate: string }
  | { kind: 'edit'; task: PlannerTask }
  | { kind: 'suggestion'; suggestion: SmartSuggestion };

interface PlannerTaskModalProps {
  mode: PlannerModalMode;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSaveNew: (payload: {
    taskDate: string;
    title: string;
    notes: string;
    category: PlannerCategory;
    startTime: string | null;
    durationMinutes: number | null;
    isRequired: boolean;
  }) => void;
  onSaveEdit: (
    taskId: string,
    payload: {
      taskDate?: string;
      title?: string;
      notes: string;
      category?: PlannerCategory;
      startTime?: string | null;
      durationMinutes: number | null;
      isRequired?: boolean;
    },
  ) => void;
  onAcceptSuggestion: (
    suggestion: SmartSuggestion,
    payload: {
      taskDate: string;
      title: string;
      notes: string;
      category: PlannerCategory;
      startTime: string | null;
      durationMinutes: number | null;
      isRequired: boolean;
    },
  ) => void;
  onDelete: (taskId: string) => void;
}

const CATEGORY_OPTIONS: Array<{ id: PlannerCategory; labelEn: string; labelAr: string }> = [
  { id: 'study', labelEn: 'Study', labelAr: 'مذاكرة' },
  { id: 'homework', labelEn: 'Homework', labelAr: 'واجب' },
  { id: 'exam', labelEn: 'Exam Prep', labelAr: 'تحضير لاختبار' },
  { id: 'goal', labelEn: 'Goal', labelAr: 'هدف' },
  { id: 'break', labelEn: 'Break', labelAr: 'استراحة' },
  { id: 'personal', labelEn: 'Personal', labelAr: 'شخصي' },
];

const SUBMISSION_STATUS_LABELS: Record<string, { en: string; ar: string }> = {
  not_started: { en: 'Not submitted', ar: 'لم يُسلَّم' },
  in_progress: { en: 'Draft in progress', ar: 'مسودة قيد العمل' },
  submitted: { en: 'Submitted', ar: 'تم التسليم' },
  under_review: { en: 'Under review', ar: 'قيد المراجعة' },
  marked: { en: 'Marked', ar: 'تم التصحيح' },
  graded: { en: 'Graded', ar: 'مُقيَّم' },
};

function formatIsoTimestamp(iso: string | null | undefined, lang: 'en' | 'ar' | 'fr'): string {
  if (!iso) return tx(lang, 'No deadline set', 'لا يوجد موعد نهائي');
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString(
    lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : undefined,
    {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function PlannerTaskModal({
  mode,
  busy,
  error,
  onClose,
  onSaveNew,
  onSaveEdit,
  onAcceptSuggestion,
  onDelete,
}: PlannerTaskModalProps) {
  const { language } = useLanguage();
  const isClassroomLocked = mode.kind === 'edit' && mode.task.isClassroomLocked;
  const isExamLocked = mode.kind === 'edit' && mode.task.sourceType === 'classroom_exam';
  const classroomMeta = mode.kind === 'edit' ? mode.task.classroomMeta : null;

  const [title, setTitle] = useState('');
  const [taskDate, setTaskDate] = useState('');
  const [category, setCategory] = useState<PlannerCategory>('study');
  const [startTime, setStartTime] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('45');
  const [notes, setNotes] = useState('');
  const [isRequired, setIsRequired] = useState(true);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    setConfirmingDelete(false);
    if (mode.kind === 'create') {
      setTitle('');
      setTaskDate(mode.defaultDate);
      setCategory('study');
      setStartTime('');
      setDurationMinutes('45');
      setNotes('');
      setIsRequired(true);
    } else if (mode.kind === 'edit') {
      setTitle(mode.task.title);
      setTaskDate(mode.task.taskDate);
      setCategory(mode.task.category);
      setStartTime(mode.task.startTime ?? '');
      setDurationMinutes(mode.task.durationMinutes ? String(mode.task.durationMinutes) : '');
      setNotes(mode.task.notes ?? '');
      setIsRequired(mode.task.isRequired);
    } else {
      setTitle(mode.suggestion.title);
      setTaskDate(mode.suggestion.taskDate);
      setCategory(mode.suggestion.category);
      setStartTime(mode.suggestion.suggestedStartTime);
      setDurationMinutes(String(mode.suggestion.suggestedDurationMinutes));
      setNotes(mode.suggestion.notes);
      setIsRequired(mode.suggestion.isRequired);
    }
  }, [mode]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedDur = durationMinutes.trim() ? Number(durationMinutes) : null;
    const cleanDuration =
      parsedDur !== null && Number.isFinite(parsedDur) && parsedDur >= 5 && parsedDur <= 720
        ? Math.round(parsedDur)
        : null;

    if (mode.kind === 'create') {
      onSaveNew({
        taskDate,
        title: title.trim(),
        notes: notes.trim(),
        category,
        startTime: startTime.trim() || null,
        durationMinutes: cleanDuration,
        isRequired,
      });
      return;
    }

    if (mode.kind === 'suggestion') {
      onAcceptSuggestion(mode.suggestion, {
        taskDate,
        title: title.trim(),
        notes: notes.trim(),
        category,
        startTime: startTime.trim() || null,
        durationMinutes: cleanDuration,
        isRequired,
      });
      return;
    }

    if (isClassroomLocked) {
      onSaveEdit(mode.task.id, {
        notes: notes.trim(),
        ...(isExamLocked ? {} : { startTime: startTime.trim() || null }),
        durationMinutes: cleanDuration,
      });
      return;
    }

    onSaveEdit(mode.task.id, {
      taskDate,
      title: title.trim(),
      notes: notes.trim(),
      category,
      startTime: startTime.trim() || null,
      durationMinutes: cleanDuration,
      isRequired,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-[460px] max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#111111] border border-[#242424] px-5 sm:px-6 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-start shadow-[0_-14px_48px_rgba(0,0,0,0.75)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[19px] text-white leading-tight">
              {mode.kind === 'create' && tx(language, 'Add Task', 'إضافة مهمة')}
              {mode.kind === 'suggestion' && tx(language, 'Modify Suggestion', 'تعديل الاقتراح')}
              {mode.kind === 'edit' &&
                (isClassroomLocked
                  ? tx(language, 'Classroom Item', 'مهمة صف دراسي')
                  : tx(language, 'Edit Task', 'تعديل المهمة'))}
            </h2>
            {isClassroomLocked && classroomMeta && (
              <p className="mt-1 text-[12.5px] text-[#FFD600] font-medium flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                <span className="truncate" dir="auto">{classroomMeta.classroomName}</span>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx(language, 'Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] -me-2 -mt-1 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#1C1C1C] cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>

        {/* Read-only official classroom details */}
        {isClassroomLocked && classroomMeta && (
          <div className="mb-5 rounded-2xl bg-[#161614] border border-[#2C2A1E] p-4 space-y-2.5 text-[13.5px]">
            <div className="flex items-start justify-between gap-3">
              <p className="font-semibold text-white leading-snug" dir="auto">
                {classroomMeta.officialTitle}
              </p>
              {classroomMeta.submissionStatus && (
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    classroomMeta.submissionStatus === 'submitted' ||
                    classroomMeta.submissionStatus === 'marked' ||
                    classroomMeta.submissionStatus === 'graded'
                      ? 'bg-[#FFD600]/20 text-[#FFD600]'
                      : 'bg-[#222222] text-[#CFCFCF]'
                  }`}
                >
                  {SUBMISSION_STATUS_LABELS[classroomMeta.submissionStatus]?.[language === 'ar' ? 'ar' : 'en'] ??
                    classroomMeta.submissionStatus}
                </span>
              )}
            </div>

            {classroomMeta.officialDueAt && (
              <p className="text-[12.5px] text-[#BDBDBD] flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#FFD600] shrink-0" strokeWidth={2} />
                <span>
                  {tx(language, 'Official deadline:', 'الموعد النهائي الرسمي:')}{' '}
                  {formatIsoTimestamp(classroomMeta.officialDueAt, language)}
                </span>
              </p>
            )}

            {classroomMeta.examStartsAt && (
              <p className="text-[12.5px] text-[#BDBDBD] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#FFD600] shrink-0" strokeWidth={2} />
                <span>
                  {tx(language, 'Exam schedule:', 'موعد الاختبار:')}{' '}
                  {formatIsoTimestamp(classroomMeta.examStartsAt, language)}
                </span>
              </p>
            )}

            {classroomMeta.officialInstructions && (
              <p
                className="text-[13px] leading-[1.55] text-[#D4D4D4] whitespace-pre-wrap pt-1 border-t border-[#25241C]"
                dir="auto"
              >
                {classroomMeta.officialInstructions}
              </p>
            )}

            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[#9A9A9A]">
              {typeof classroomMeta.maxMarks === 'number' && classroomMeta.maxMarks > 0 && (
                <span>
                  {tx(language, 'Max marks:', 'الدرجة العظمى:')}{' '}
                  <span className="path-ltr tabular-nums">{classroomMeta.maxMarks}</span>
                </span>
              )}
              {typeof classroomMeta.marksAwarded === 'number' && (
                <span className="text-[#FFD600] font-semibold">
                  {tx(language, 'Awarded:', 'الدرجة المستحقة:')}{' '}
                  <span className="path-ltr tabular-nums">{classroomMeta.marksAwarded}</span>
                </span>
              )}
              {classroomMeta.timeLimitMinutes && (
                <span>
                  {tx(language, 'Duration:', 'المدة:')}{' '}
                  <span className="tabular-nums">{classroomMeta.timeLimitMinutes}</span>{' '}
                  {tx(language, 'min', 'دقيقة')}
                </span>
              )}
            </div>

            <p className="text-[11.5px] text-[#8A8A8A] pt-1">
              {tx(
                language,
                'Official classroom details are set by your teacher and cannot be changed here.',
                'تفاصيل الصف الرسمي يحددها معلمك ولا يمكن تعديلها من هنا.',
              )}
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!isClassroomLocked && (
            <>
              <div>
                <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
                  {tx(language, 'Task title', 'عنوان المهمة')}
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  required
                  dir="auto"
                  placeholder={tx(
                    language,
                    'e.g. Study Biology chapter 4',
                    'مثال: مذاكرة الفصل الرابع في الأحياء',
                  )}
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#181818] border border-[#2A2A2A] text-white placeholder-[#666666] text-[14.5px] focus:outline-none focus:border-[#FFD600] transition-colors"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
                  {tx(language, 'Category', 'التصنيف')}
                </label>
                <div className="flex flex-wrap gap-2">
                  {CATEGORY_OPTIONS.map((opt) => {
                    const active = category === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setCategory(opt.id)}
                        className={`min-h-[36px] px-3.5 rounded-full text-[12.5px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#FFD600] text-black'
                            : 'bg-[#181818] border border-[#2A2A2A] text-[#C8C8C8] hover:border-[#3E3E3E]'
                        }`}
                      >
                        {language === 'ar' ? opt.labelAr : opt.labelEn}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            {!isClassroomLocked && (
              <div>
                <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
                  {tx(language, 'Day', 'اليوم')}
                </label>
                <input
                  type="date"
                  value={taskDate}
                  onChange={(e) => setTaskDate(e.target.value)}
                  required
                  dir="ltr"
                  className="w-full min-h-[46px] px-3 rounded-xl bg-[#181818] border border-[#2A2A2A] text-white text-[14px] focus:outline-none focus:border-[#FFD600] [color-scheme:dark]"
                />
              </div>
            )}

            <div className={isClassroomLocked ? 'col-span-1' : ''}>
              <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
                {isExamLocked
                  ? tx(language, 'Official time', 'الوقت الرسمي')
                  : tx(language, 'Planned time', 'الوقت المخطط')}
              </label>
              <input
                type="time"
                value={startTime}
                disabled={isExamLocked}
                dir="ltr"
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full min-h-[46px] px-3 rounded-xl bg-[#181818] border border-[#2A2A2A] text-white text-[14px] focus:outline-none focus:border-[#FFD600] disabled:opacity-55 [color-scheme:dark]"
              />
            </div>

            <div className={isClassroomLocked ? 'col-span-1' : 'col-span-2 sm:col-span-2'}>
              <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
                {tx(language, 'Duration (minutes)', 'المدة (بالدقائق)')}
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={5}
                max={720}
                step={5}
                dir="ltr"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                placeholder="45"
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#181818] border border-[#2A2A2A] text-white placeholder-[#666666] text-[14px] tabular-nums focus:outline-none focus:border-[#FFD600]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[#A3A3A3] mb-1.5">
              {isClassroomLocked
                ? tx(language, 'Your personal study notes', 'ملاحظاتك الدراسية الشخصية')
                : tx(language, 'Details / notes', 'التفاصيل / الملاحظات')}
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={2000}
              rows={3}
              dir="auto"
              placeholder={
                isClassroomLocked
                  ? tx(
                      language,
                      'Add your own checklist notes or prep reminder…',
                      'أضف ملاحظاتك أو تذكيرك للتحضير…',
                    )
                  : tx(
                      language,
                      'Optional notes, chapters, or goals…',
                      'ملاحظات أو فصول أو أهداف اختيارية…',
                    )
              }
              className="w-full px-3.5 py-3 rounded-xl bg-[#181818] border border-[#2A2A2A] text-white placeholder-[#666666] text-[14px] leading-[1.5] resize-none focus:outline-none focus:border-[#FFD600]"
            />
          </div>

          {!isClassroomLocked && (
            <button
              type="button"
              onClick={() => setIsRequired((prev) => !prev)}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#181818] border border-[#2A2A2A] flex items-center justify-between gap-3 cursor-pointer hover:border-[#3A3A3A] transition-colors"
            >
              <div className="text-start">
                <p className="text-[13.5px] font-semibold text-white">
                  {tx(language, 'Required for Daily Charge', 'مطلوبة للشحن اليومي')}
                </p>
                <p className="text-[11.5px] text-[#8E8E8E]">
                  {isRequired
                    ? tx(
                        language,
                        'Counts toward your Daily Charge percentage.',
                        'تُحتسب ضمن نسبة الشحن اليومي.',
                      )
                    : tx(
                        language,
                        'Optional task — excluded from Daily Charge.',
                        'مهمة اختيارية — مستثناة من الشحن اليومي.',
                      )}
                </p>
              </div>
              <span
                aria-hidden="true"
                className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                  isRequired ? 'bg-[#FFD600] justify-end' : 'bg-[#2C2C2C] justify-start'
                }`}
              >
                <span className="w-5 h-5 rounded-full bg-black shadow-sm" />
              </span>
            </button>
          )}

          {error && (
            <p className="text-[13px] text-[#FF8A80] bg-[#2A1414] border border-[#4D2222] rounded-xl px-3.5 py-2.5" dir="auto">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="submit"
              disabled={busy || (!isClassroomLocked && !title.trim())}
              className="w-full min-h-[50px] rounded-full bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] disabled:opacity-55 text-black font-display font-bold text-[15px] cursor-pointer transition-[transform,background-color] duration-150"
            >
              {busy
                ? tx(language, 'Saving…', 'جارٍ الحفظ…')
                : mode.kind === 'create'
                  ? tx(language, 'Add to Plan', 'إضافة إلى الخطة')
                  : mode.kind === 'suggestion'
                    ? tx(language, 'Add Suggested Task', 'إضافة المهمة المقترحة')
                    : tx(language, 'Save Changes', 'حفظ التغييرات')}
            </button>

            {mode.kind === 'edit' && !isClassroomLocked && (
              <>
                {!confirmingDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(true)}
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-full bg-[#191919] hover:bg-[#241616] border border-[#2B2B2B] text-[#C8C8C8] hover:text-[#FF8A80] text-[13.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.9} />
                    <span>{tx(language, 'Delete task', 'حذف المهمة')}</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(false)}
                      disabled={busy}
                      className="flex-1 min-h-[44px] rounded-full bg-[#1D1D1D] text-white text-[13.5px] font-medium cursor-pointer"
                    >
                      {tx(language, 'Cancel', 'إلغاء')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(mode.task.id)}
                      disabled={busy}
                      className="flex-1 min-h-[44px] rounded-full bg-[#D94A3D] hover:bg-[#E5584B] text-white text-[13.5px] font-semibold cursor-pointer"
                    >
                      {tx(language, 'Confirm Delete', 'تأكيد الحذف')}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
