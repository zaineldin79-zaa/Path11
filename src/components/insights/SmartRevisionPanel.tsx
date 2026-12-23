import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, Check, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import {
  createRevisionGoal,
  deleteRevisionRecommendation,
  fetchRevisionRecommendations,
  generateRevisionRecommendations,
  updateRevisionRecommendation,
} from '../../lib/expansionApi';
import type {
  RevisionRecommendation,
  RevisionSubjectProgress,
} from '../../lib/expansionApi';
import { enqueueOfflineOp } from '../../lib/offlineStore';
import { playPathSound } from '../../lib/pathAudio';
import { useLanguage } from '../../lib/languageContext';

interface SmartRevisionPanelProps {
  userId: string;
}

export function SmartRevisionPanel({ userId }: SmartRevisionPanelProps) {
  const { tx } = useLanguage();
  const [items, setItems] = useState<RevisionRecommendation[]>([]);
  const [subjectProgress, setSubjectProgress] = useState<RevisionSubjectProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showGoalForm, setShowGoalForm] = useState(false);
  const [subjectName, setSubjectName] = useState('');
  const [topicName, setTopicName] = useState('');
  const [notes, setNotes] = useState('');
  const [minutes, setMinutes] = useState('40');
  const [dueDate, setDueDate] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetchRevisionRecommendations();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setItems(res.data.recommendations);
    setSubjectProgress(res.data.subjectProgress);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    setNotice(null);
    const res = await generateRevisionRecommendations();
    setGenerating(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setItems(res.data.recommendations);
    setNotice(
      res.data.createdCount > 0
        ? tx(
            `Found ${res.data.createdCount} new topic(s) to revise from your real records.`,
            `تم العثور على ${res.data.createdCount} موضوعات جديدة للمراجعة من سجلاتك الفعلية.`,
          )
        : tx(
            'All current records are already reviewed. Add a custom revision goal anytime.',
            'تم تحليل جميع سجلاتك الحالية بالفعل. يمكنك إضافة هدف مراجعة مخصص في أي وقت.',
          ),
    );
    if (res.data.createdCount > 0) playPathSound('ui_success');
    void load();
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subjectName.trim() || !topicName.trim()) return;
    setError(null);
    const res = await createRevisionGoal({
      subjectName: subjectName.trim(),
      topicName: topicName.trim(),
      studentNotes: notes.trim() || undefined,
      suggestedMinutes: Number(minutes) || 40,
      dueDate: dueDate || null,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSubjectName('');
    setTopicName('');
    setNotes('');
    setDueDate('');
    setShowGoalForm(false);
    playPathSound('ui_success');
    void load();
  };

  const handleStatusChange = async (
    item: RevisionRecommendation,
    status: 'accepted' | 'rejected' | 'completed',
    addToPlanner = false,
  ) => {
    setError(null);
    if (!navigator.onLine && !addToPlanner) {
      enqueueOfflineOp(userId, {
        type: 'revision_update_status',
        payload: { recommendationId: item.id, status },
      });
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, status } : x)));
      setNotice(tx('Saved offline. Will sync when reconnected.', 'تم الحفظ محلياً وسيتم المزامنة عند الاتصال.'));
      return;
    }
    const todayKey = new Date().toISOString().slice(0, 10);
    const res = await updateRevisionRecommendation(item.id, {
      status,
      ...(addToPlanner ? { addToPlannerDate: todayKey } : {}),
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setItems((prev) => prev.map((x) => (x.id === item.id ? res.data.recommendation : x)));
    if (addToPlanner) {
      setNotice(tx('Added to your Daily Planner for today.', 'تمت الإضافة إلى مخططك اليومي لليوم.'));
    }
    if (status === 'completed' || status === 'accepted') playPathSound('task_complete');
    void load();
  };

  const handleDelete = async (id: string) => {
    const res = await deleteRevisionRecommendation(id);
    if (res.ok) {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }
  };

  const activeItems = items.filter((i) => i.status !== 'rejected');

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[16px] text-white">
              {tx('PATH Smart Revision', 'المراجعة الذكية من PATH')}
            </h2>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx(
                'Suggestions from your real marks & goals (separate from official grades)',
                'توصيات مبنية على درجاتك وأهدافك الفعلية (منفصلة عن الدرجات الرسمية)',
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGoalForm((v) => !v)}
            className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{tx('Add Goal', 'إضافة هدف')}</span>
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerate()}
            className="min-h-[36px] px-3 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[12px] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
            <span>{tx('Refresh', 'تحديث التوصيات')}</span>
          </button>
        </div>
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

      {showGoalForm && (
        <form onSubmit={(e) => void handleCreateGoal(e)} className="rounded-2xl bg-[#161616] border border-[#2A2A2A] p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
              placeholder={tx('Subject (e.g., Physics)', 'المادة (مثل: الفيزياء)')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
            <input
              type="text"
              required
              value={topicName}
              onChange={(e) => setTopicName(e.target.value)}
              placeholder={tx('Topic to review', 'الموضوع المطلوب مراجعته')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="number"
              min={10}
              max={240}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              placeholder={tx('Minutes', 'الدقائق')}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white"
            />
          </div>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            placeholder={tx('Optional note or target', 'ملاحظة اختيارية')}
            className="w-full px-3 py-2 rounded-xl bg-[#111111] border border-[#2C2C2C] text-[13px] text-white resize-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="min-h-[38px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12.5px] cursor-pointer"
            >
              {tx('Save Goal', 'حفظ الهدف')}
            </button>
            <button
              type="button"
              onClick={() => setShowGoalForm(false)}
              className="min-h-[38px] px-3 rounded-xl bg-[#1F1F1F] text-[#CFCFCF] text-[12.5px] cursor-pointer"
            >
              {tx('Cancel', 'إلغاء')}
            </button>
          </div>
        </form>
      )}

      {/* Subject Progress Bars */}
      {subjectProgress.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {subjectProgress.map((sp) => {
            const pct = sp.totalTopics > 0 ? Math.round((sp.completedTopics / sp.totalTopics) * 100) : 0;
            return (
              <div key={sp.subjectName} className="rounded-2xl bg-[#161616] border border-[#242424] p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-semibold text-white truncate" dir="auto">{sp.subjectName}</span>
                  <span className="text-[#FFD600] tabular-nums">{sp.completedTopics}/{sp.totalTopics}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#242424] overflow-hidden">
                  <div className="h-full bg-[#FFD600] transition-all" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] py-3">{tx('Loading revision topics…', 'جارٍ تحميل موضوعات المراجعة…')}</p>
      ) : activeItems.length === 0 ? (
        <div className="rounded-2xl bg-[#161616] border border-[#242424] p-4 space-y-2">
          <p className="text-[13.5px] text-[#D4D4D4]">
            {tx(
              'No revision recommendations yet. Tap "Refresh" to analyze your recorded results and study plan topics, or add a personal revision goal.',
              'لا توجد توصيات مراجعة بعد. اضغط "تحديث التوصيات" لتحليل نتائجك وموضوعات خطتك الدراسية، أو أضف هدف مراجعة خاصاً بك.',
            )}
          </p>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {activeItems.map((item) => (
            <li
              key={item.id}
              className={`rounded-2xl border p-3.5 space-y-2.5 ${
                item.status === 'completed'
                  ? 'bg-[#12120E] border-[#332E14]'
                  : 'bg-[#161616] border-[#262626]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold text-[#FFD600]" dir="auto">
                      {item.subjectName}
                    </span>
                    {item.priority === 'high' && (
                      <span className="text-[10.5px] font-semibold text-[#FF9B92]">
                        · {tx('High priority', 'أولوية عالية')}
                      </span>
                    )}
                    <span className="text-[10.5px] text-[#8C8C8C] tabular-nums">
                      · {item.suggestedMinutes} {tx('min', 'د')}
                    </span>
                  </div>
                  <p className="text-[14px] font-semibold text-white" dir="auto">{item.topicName}</p>
                  <p className="text-[12px] text-[#9A9A9A] leading-relaxed" dir="auto">
                    {item.studentNotes || item.reason}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(item.id)}
                  aria-label={tx('Delete', 'حذف')}
                  className="w-7 h-7 rounded-lg hover:bg-[#242424] flex items-center justify-center text-[#737373] hover:text-white cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {item.status === 'recommended' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStatusChange(item, 'accepted', true)}
                      className="min-h-[32px] px-3 rounded-lg bg-[#FFD600] text-black font-display font-bold text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      <span>{tx('Accept & Plan', 'قبول وإضافة للخطة')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleStatusChange(item, 'rejected')}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#1F1F1F] text-[#A3A3A3] text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>{tx('Dismiss', 'تجاهل')}</span>
                    </button>
                  </>
                )}
                {item.status === 'accepted' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStatusChange(item, 'completed')}
                      className="min-h-[32px] px-3 rounded-lg bg-[#FFD600] text-black font-display font-bold text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{tx('Mark Reviewed', 'تمت المراجعة')}</span>
                    </button>
                    {!item.plannerTaskId && (
                      <button
                        type="button"
                        onClick={() => void handleStatusChange(item, 'accepted', true)}
                        className="min-h-[32px] px-2.5 rounded-lg bg-[#1F1F1F] border border-[#2E2E2E] text-[#CFCFCF] text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                        <span>{tx('Schedule Today', 'جدولة اليوم')}</span>
                      </button>
                    )}
                  </>
                )}
                {item.status === 'completed' && (
                  <span className="text-[11.5px] font-semibold text-[#FFD600] inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    <span>{tx('Reviewed', 'تمت المراجعة')}</span>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
