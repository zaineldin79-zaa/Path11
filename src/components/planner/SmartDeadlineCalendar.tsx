import { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Filter } from 'lucide-react';
import { fetchDeadlineCalendar } from '../../lib/expansionApi';
import type { DeadlineCalendarItem } from '../../lib/expansionApi';
import { useLanguage } from '../../lib/languageContext';

interface SmartDeadlineCalendarProps {
  onSelectDate: (dateKey: string) => void;
}

type ViewMode = 'month' | 'week' | 'day';

function toDateKey(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

function addDays(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return toDateKey(dt);
}

function getRangeForView(anchor: string, view: ViewMode): { start: string; end: string } {
  const [y, m, d] = anchor.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (view === 'day') return { start: anchor, end: anchor };
  if (view === 'week') {
    const day = dt.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    const start = addDays(anchor, diff);
    return { start, end: addDays(start, 6) };
  }
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start, end: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}` };
}

export function SmartDeadlineCalendar({ onSelectDate }: SmartDeadlineCalendarProps) {
  const { language, tx } = useLanguage();
  const [view, setView] = useState<ViewMode>('month');
  const [anchor, setAnchor] = useState<string>(() => toDateKey(new Date()));
  const [classroomFilter, setClassroomFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [items, setItems] = useState<DeadlineCalendarItem[]>([]);
  const [classrooms, setClassrooms] = useState<Array<{ id: string; name: string; subject: string | null }>>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const range = useMemo(() => getRangeForView(anchor, view), [anchor, view]);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetchDeadlineCalendar({
      start: range.start,
      end: range.end,
      classroomId: classroomFilter || undefined,
      subject: subjectFilter || undefined,
    });
    setLoading(false);
    if (res.ok) {
      setItems(res.data.items);
      setClassrooms(res.data.classrooms);
      setSubjects(res.data.subjects);
    }
  }, [range.start, range.end, classroomFilter, subjectFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const stepAnchor = (dir: -1 | 1) => {
    if (view === 'day') setAnchor((a) => addDays(a, dir));
    else if (view === 'week') setAnchor((a) => addDays(a, dir * 7));
    else {
      const [y, m] = anchor.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchor(toDateKey(dt));
    }
  };

  const itemsByDate = useMemo(() => {
    const map = new Map<string, DeadlineCalendarItem[]>();
    for (const item of items) {
      const list = map.get(item.date) ?? [];
      list.push(item);
      map.set(item.date, list);
    }
    return map;
  }, [items]);

  const groupedDates = useMemo(() => Array.from(itemsByDate.keys()).sort(), [itemsByDate]);

  const rangeLabel = (() => {
    if (view === 'month') {
      const [y, m] = anchor.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(
        language === 'ar' ? 'ar-EG-u-nu-latn' : language === 'fr' ? 'fr-FR' : 'en-US',
        { month: 'long', year: 'numeric', timeZone: 'UTC' },
      );
    }
    if (view === 'day') return anchor;
    return `${range.start} → ${range.end}`;
  })();

  const sourceLabel = (t: DeadlineCalendarItem['sourceType']) => {
    if (t === 'exam') return tx('Exam', 'امتحان');
    if (t === 'homework') return tx('Homework', 'واجب');
    if (t === 'smartmark') return 'SmartMark';
    return tx('Planner', 'المخطط');
  };

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#FFD600]" />
          <h2 className="font-display font-bold text-[15.5px] text-white">
            {tx('Smart Deadline Calendar', 'تقويم المواعيد الذكي')}
          </h2>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-[#171717] border border-[#262626]">
          {(['month', 'week', 'day'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setView(m)}
              className={`min-h-[30px] px-2.5 rounded-lg text-[11.5px] font-semibold cursor-pointer ${
                view === m ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
              }`}
            >
              {m === 'month' ? tx('Month', 'شهر') : m === 'week' ? tx('Week', 'أسبوع') : tx('Day', 'يوم')}
            </button>
          ))}
        </div>
      </div>

      {/* Period navigation & filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => stepAnchor(-1)}
            aria-label={tx('Previous period', 'الفترة السابقة')}
            className="w-8 h-8 rounded-lg bg-[#171717] border border-[#262626] flex items-center justify-center text-[#CFCFCF] cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
          </button>
          <span className="text-[13px] font-semibold text-white min-w-[120px] text-center path-ltr">
            {rangeLabel}
          </span>
          <button
            type="button"
            onClick={() => stepAnchor(1)}
            aria-label={tx('Next period', 'الفترة التالية')}
            className="w-8 h-8 rounded-lg bg-[#171717] border border-[#262626] flex items-center justify-center text-[#CFCFCF] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          </button>
        </div>

        {(classrooms.length > 0 || subjects.length > 0) && (
          <div className="flex items-center gap-2 flex-wrap">
            <Filter className="w-3.5 h-3.5 text-[#8C8C8C]" />
            {classrooms.length > 0 && (
              <select
                value={classroomFilter}
                onChange={(e) => setClassroomFilter(e.target.value)}
                aria-label={tx('Filter by classroom', 'تصفية حسب الصف')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[12px] text-[#E5E5E5]"
              >
                <option value="">{tx('All classrooms', 'كل الصفوف')}</option>
                {classrooms.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            )}
            {subjects.length > 0 && (
              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                aria-label={tx('Filter by subject', 'تصفية حسب المادة')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#171717] border border-[#262626] text-[12px] text-[#E5E5E5]"
              >
                <option value="">{tx('All subjects', 'كل المواد')}</option>
                {subjects.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* Upcoming & unified timeline */}
      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] py-4 text-center">
          {tx('Loading deadlines…', 'جارٍ تحميل المواعيد…')}
        </p>
      ) : groupedDates.length === 0 ? (
        <p className="text-[13px] text-[#9A9A9A] py-4 text-center">
          {tx(
            'No deadlines or planned activities in this range.',
            'لا توجد مواعيد نهائية أو أنشطة مجدولة في هذه الفترة.',
          )}
        </p>
      ) : (
        <div className="space-y-3 max-h-[360px] overflow-y-auto pe-1">
          {groupedDates.map((dateKey) => (
            <div key={dateKey} className="space-y-1.5">
              <button
                type="button"
                onClick={() => onSelectDate(dateKey)}
                className="text-[12px] font-display font-bold text-[#FFD600] hover:underline cursor-pointer path-ltr"
              >
                {dateKey}
              </button>
              {(itemsByDate.get(dateKey) ?? []).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectDate(item.date)}
                  className="w-full rounded-xl bg-[#161616] border border-[#242424] hover:border-[#FFD600]/40 px-3 py-2.5 flex items-center justify-between gap-2 text-start cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-white truncate" dir="auto">
                      {item.title}
                    </p>
                    <p className="text-[11px] text-[#8C8C8C] truncate">
                      {sourceLabel(item.sourceType)}
                      {item.classroomName ? ` · ${item.classroomName}` : ''}
                      {item.time ? ` · ${item.time}` : ''}
                    </p>
                  </div>
                  <span
                    className={`text-[10.5px] font-semibold shrink-0 ${
                      item.isCompleted
                        ? 'text-[#A3E635]'
                        : item.category === 'exam'
                          ? 'text-[#FFD600]'
                          : 'text-[#A3A3A3]'
                    }`}
                  >
                    {item.isCompleted ? tx('Done', 'مكتمل') : item.status}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
