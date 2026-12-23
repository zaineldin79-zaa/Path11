import { useCallback, useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { BookMarked, ImagePlus, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import {
  attachQuestionToAssignment,
  createQuestionBankItem,
  deleteQuestionBankItem,
  fetchQuestionBank,
  updateQuestionBankItem,
} from '../../lib/expansionApi';
import type { QuestionBankItem } from '../../lib/expansionApi';
import type { SmartMarkSummaryItem } from '../../lib/smartmarkApi';
import { useLanguage } from '../../lib/languageContext';
import { playPathSound } from '../../lib/pathAudio';

interface QuestionBankPanelProps {
  assignments: SmartMarkSummaryItem[];
  onAttached?: () => void;
}

export function QuestionBankPanel({ assignments, onAttached }: QuestionBankPanelProps) {
  const { tx } = useLanguage();
  const [items, setItems] = useState<QuestionBankItem[]>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filterSubject, setFilterSubject] = useState('');
  const [filterDifficulty, setFilterDifficulty] = useState('');
  const [filterType, setFilterType] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [qType, setQType] = useState<'mcq' | 'theoretical' | 'file'>('mcq');
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState<string[]>(['', '', '', '']);
  const [correctIdx, setCorrectIdx] = useState<number>(0);
  const [marks, setMarks] = useState('2');
  const [criteria, setCriteria] = useState('');
  const [explanation, setExplanation] = useState('');
  const [imgName, setImgName] = useState<string | undefined>();
  const [imgMime, setImgMime] = useState<string | undefined>();
  const [imgDataUrl, setImgDataUrl] = useState<string | undefined>();

  const [attachTargetMap, setAttachTargetMap] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetchQuestionBank({
      subject: filterSubject || undefined,
      difficulty: filterDifficulty || undefined,
      type: filterType || undefined,
      includeDeleted: showDeleted,
    });
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setItems(res.data.items);
    setSubjects(res.data.subjects);
  }, [filterSubject, filterDifficulty, filterType, showDeleted]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleImagePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError(tx('Only PNG, JPEG, or WebP diagrams are allowed.', 'يُسمح فقط بصور PNG أو JPEG أو WebP.'));
      return;
    }
    if (file.size > 1.8 * 1024 * 1024) {
      setError(tx('Image must be under 1.8 MB.', 'يجب أن يكون حجم الصورة أقل من 1.8 ميجابايت.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImgName(file.name);
        setImgMime(file.type);
        setImgDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const cleanedOptions = options.map((o) => o.trim()).filter(Boolean);
    const res = await createQuestionBankItem({
      subject: subject.trim(),
      topic: topic.trim(),
      difficulty,
      questionType: qType,
      prompt: prompt.trim(),
      options: qType === 'mcq' ? cleanedOptions : undefined,
      correctOptions: qType === 'mcq' ? [Math.min(correctIdx, Math.max(0, cleanedOptions.length - 1))] : undefined,
      marks: Number(marks) || 1,
      markingCriteria: criteria.trim() || undefined,
      explanation: explanation.trim() || undefined,
      attachmentName: imgName,
      attachmentMime: imgMime,
      attachmentDataUrl: imgDataUrl,
    });

    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPrompt('');
    setTopic('');
    setCriteria('');
    setExplanation('');
    setOptions(['', '', '', '']);
    setImgDataUrl(undefined);
    setImgMime(undefined);
    setImgName(undefined);
    setShowForm(false);
    setNotice(tx('Question saved securely to your Question Bank.', 'تم حفظ السؤال في بنك الأسئلة بأمان.'));
    playPathSound('ui_success');
    void load();
  };

  const handleSoftDelete = async (id: string) => {
    const res = await deleteQuestionBankItem(id);
    if (res.ok) {
      setNotice(tx('Question moved to trash (recoverable).', 'تم نقل السؤال إلى المحذوفات (قابل للاستعادة).'));
      void load();
    }
  };

  const handleRestore = async (id: string) => {
    const res = await updateQuestionBankItem(id, { restore: true });
    if (res.ok) {
      setNotice(tx('Question restored.', 'تمت استعادة السؤال.'));
      void load();
    }
  };

  const handleAttach = async (question: QuestionBankItem) => {
    const targetId = attachTargetMap[question.id] || assignments[0]?.id;
    if (!targetId) {
      setError(tx('Create a SmartMark assignment first to reuse this question.', 'أنشئ واجب SmartMark أولاً لاستخدام هذا السؤال.'));
      return;
    }
    setError(null);
    const res = await attachQuestionToAssignment(question.id, targetId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(
      res.data.target === 'smartmark_mcq'
        ? tx('Question cloned into MCQ assignment.', 'تم نسخ السؤال إلى واجب الاختيار من متعدد.')
        : tx('Question and marking criteria added to assignment mark scheme.', 'تمت إضافة السؤال ومعايير التصحيح إلى نموذج التصحيح.'),
    );
    playPathSound('ui_success');
    onAttached?.();
  };

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4 text-start">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <BookMarked className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[16px] text-white">
              {tx('PATH Question Bank', 'بنك الأسئلة من PATH')}
            </h2>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx(
                'Private teacher repository — answer keys & criteria are never exposed to students',
                'مستودع خاص بالمعلم — لا تظهر مفاتيح الإجابة أو المعايير للطلاب مطلقاً',
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{tx('New Question', 'سؤال جديد')}</span>
        </button>
      </div>

      {notice && (
        <p className="rounded-xl bg-[#17160E] border border-[#4D4416] px-3 py-2 text-[12.5px] text-[#E8DFB0]">
          {notice}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-[#261414] border border-[#4D2424] px-3 py-2 text-[12.5px] text-[#FF9B92]">
          {error}
        </p>
      )}

      {showForm && (
        <form onSubmit={(e) => void handleCreate(e)} className="rounded-2xl bg-[#161616] border border-[#2A2A2A] p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={tx('Subject', 'المادة')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={tx('Topic', 'الموضوع')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={qType}
                onChange={(e) => setQType(e.target.value as 'mcq' | 'theoretical' | 'file')}
                className="min-h-[40px] px-2.5 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[12.5px] text-white"
              >
                <option value="mcq">MCQ</option>
                <option value="theoretical">{tx('Theoretical', 'نظري')}</option>
                <option value="file">{tx('File', 'ملف')}</option>
              </select>
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
                className="min-h-[40px] px-2.5 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[12.5px] text-white"
              >
                <option value="easy">{tx('Easy', 'سهل')}</option>
                <option value="medium">{tx('Medium', 'متوسط')}</option>
                <option value="hard">{tx('Hard', 'صعب')}</option>
              </select>
            </div>
          </div>

          <textarea
            required
            rows={3}
            dir="auto"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={tx(
              'Question prompt (supports math/science notation e.g., F = m·a, ∫x² dx)...',
              'نص السؤال (يدعم الرموز الرياضية والعلمية)...',
            )}
            className="w-full px-3 py-2 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white font-mono"
          />

          {qType === 'mcq' && (
            <div className="space-y-2">
              <p className="text-[11.5px] font-semibold text-[#9A9A9A]">
                {tx('Options (select the correct answer key)', 'الخيارات (اختر الإجابة الصحيحة)')}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {options.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="qb-correct"
                      checked={correctIdx === idx}
                      onChange={() => setCorrectIdx(idx)}
                      aria-label={`Correct option ${idx + 1}`}
                      className="accent-[#FFD600]"
                    />
                    <input
                      type="text"
                      dir="auto"
                      value={opt}
                      onChange={(e) =>
                        setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                      }
                      placeholder={`${tx('Option', 'خيار')} ${idx + 1}`}
                      className="flex-1 min-h-[38px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[12.5px] text-white"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="number"
              min={0.5}
              max={1000}
              step={0.5}
              value={marks}
              onChange={(e) => setMarks(e.target.value)}
              placeholder={tx('Marks', 'الدرجة')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
            <label className="sm:col-span-2 min-h-[40px] px-3 rounded-xl bg-[#111111] border border-dashed border-[#3A3A3A] text-[12.5px] text-[#CFCFCF] flex items-center gap-2 cursor-pointer">
              <ImagePlus className="w-4 h-4 text-[#FFD600]" />
              <span className="truncate">
                {imgName ? imgName : tx('Attach diagram/image (PNG/JPG/WebP)', 'إرفاق شكل أو صورة')}
              </span>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleImagePick} className="sr-only" />
            </label>
          </div>

          <textarea
            rows={2}
            dir="auto"
            value={criteria}
            onChange={(e) => setCriteria(e.target.value)}
            placeholder={tx(
              'Confidential marking criteria / rubric instructions (teacher only)',
              'معايير التصحيح السرية (للمعلم فقط)',
            )}
            className="w-full px-3 py-2 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[12.5px] text-white"
          />
          <input
            type="text"
            dir="auto"
            value={explanation}
            onChange={(e) => setExplanation(e.target.value)}
            placeholder={tx('Optional explanation / teacher note', 'شرح اختياري')}
            className="w-full min-h-[38px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[12.5px] text-white"
          />

          <div className="flex items-center gap-2">
            <button type="submit" className="min-h-[38px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer">
              {tx('Save Question', 'حفظ السؤال')}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="min-h-[38px] px-3 rounded-xl bg-[#1F1F1F] text-[#CFCFCF] text-[12.5px] cursor-pointer"
            >
              {tx('Cancel', 'إلغاء')}
            </button>
          </div>
        </form>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={filterSubject}
          onChange={(e) => setFilterSubject(e.target.value)}
          className="min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[12px] text-white"
        >
          <option value="">{tx('All subjects', 'كل المواد')}</option>
          {subjects.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[12px] text-white"
        >
          <option value="">{tx('All types', 'كل الأنواع')}</option>
          <option value="mcq">MCQ</option>
          <option value="theoretical">{tx('Theoretical', 'نظري')}</option>
          <option value="file">{tx('File', 'ملف')}</option>
        </select>
        <select
          value={filterDifficulty}
          onChange={(e) => setFilterDifficulty(e.target.value)}
          className="min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[12px] text-white"
        >
          <option value="">{tx('All levels', 'كل المستويات')}</option>
          <option value="easy">{tx('Easy', 'سهل')}</option>
          <option value="medium">{tx('Medium', 'متوسط')}</option>
          <option value="hard">{tx('Hard', 'صعب')}</option>
        </select>
        <button
          type="button"
          onClick={() => setShowDeleted((v) => !v)}
          className={`min-h-[34px] px-2.5 rounded-lg border text-[12px] cursor-pointer ${
            showDeleted
              ? 'bg-[#2A2020] border-[#5E3030] text-[#FF9B92]'
              : 'bg-[#171717] border-[#262626] text-[#9A9A9A]'
          }`}
        >
          {showDeleted ? tx('Showing deleted', 'إظهار المحذوفات') : tx('Show deleted', 'المحذوفات')}
        </button>
      </div>

      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] py-3">{tx('Loading Question Bank…', 'جارٍ تحميل بنك الأسئلة…')}</p>
      ) : items.length === 0 ? (
        <p className="text-[13px] text-[#9A9A9A] py-4 text-center">
          {tx(
            'No saved questions match your filters. Add reusable MCQ, theoretical, or diagram questions above.',
            'لا توجد أسئلة مطابقة. أضف أسئلة اختيار من متعدد أو نظرية أو مرفقة بصور لإعادة استخدامها.',
          )}
        </p>
      ) : (
        <ul className="space-y-2.5">
          {items.map((item) => (
            <li
              key={item.id}
              className={`rounded-2xl border p-3.5 space-y-2.5 ${
                item.deletedAt ? 'bg-[#1A1515] border-[#3A2424] opacity-80' : 'bg-[#161616] border-[#262626]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-[#FFD600]" dir="auto">{item.subject}</span>
                    {item.topic && <span className="text-[#9A9A9A]" dir="auto">· {item.topic}</span>}
                    <span className="text-[#8C8C8C] uppercase">· {item.questionType}</span>
                    <span className="text-[#8C8C8C] capitalize">· {item.difficulty}</span>
                    <span className="text-[#CFCFCF] tabular-nums">· {item.marks} {tx('pts', 'درجة')}</span>
                  </div>
                  <p className="text-[13.5px] text-white whitespace-pre-wrap font-mono" dir="auto">
                    {item.prompt}
                  </p>
                </div>
                {item.deletedAt ? (
                  <button
                    type="button"
                    onClick={() => void handleRestore(item.id)}
                    className="min-h-[30px] px-2.5 rounded-lg bg-[#FFD600] text-black text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{tx('Restore', 'استعادة')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSoftDelete(item.id)}
                    aria-label={tx('Delete question', 'حذف السؤال')}
                    className="w-7 h-7 rounded-lg hover:bg-[#2A2020] flex items-center justify-center text-[#737373] hover:text-[#FF9B92] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {item.attachmentDataUrl && (
                <img
                  src={item.attachmentDataUrl}
                  alt={item.attachmentName || 'Question diagram'}
                  className="max-h-36 rounded-xl border border-[#2C2C2C] object-contain bg-[#0D0D0D]"
                />
              )}

              {item.questionType === 'mcq' && item.options.length > 0 && (
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[12px]">
                  {item.options.map((opt, idx) => (
                    <li
                      key={idx}
                      dir="auto"
                      className={`rounded-lg px-2.5 py-1 border ${
                        item.correctOptions.includes(idx)
                          ? 'bg-[#17200D] border-[#A3E635]/40 text-[#C8F57A]'
                          : 'bg-[#111111] border-[#222222] text-[#A3A3A3]'
                      }`}
                    >
                      {opt}
                    </li>
                  ))}
                </ul>
              )}

              {item.markingCriteria && (
                <p className="text-[11.5px] text-[#9A9A9A]" dir="auto">
                  <span className="font-semibold text-[#CFCFCF]">{tx('Criteria:', 'المعايير:')}</span>{' '}
                  {item.markingCriteria}
                </p>
              )}

              {!item.deletedAt && assignments.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <select
                    value={attachTargetMap[item.id] ?? assignments[0]?.id ?? ''}
                    onChange={(e) =>
                      setAttachTargetMap((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    className="min-h-[32px] px-2.5 rounded-lg bg-[#111111] border border-[#2C2C2C] text-[11.5px] text-[#E5E5E5] max-w-[220px]"
                  >
                    {assignments.map((a) => (
                      <option key={a.id} value={a.id}>{a.title}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleAttach(item)}
                    className="min-h-[32px] px-3 rounded-lg bg-[#FFD600]/15 border border-[#FFD600]/40 text-[#FFD600] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    <span>{tx('Reuse in Assignment', 'إدراج في واجب')}</span>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
