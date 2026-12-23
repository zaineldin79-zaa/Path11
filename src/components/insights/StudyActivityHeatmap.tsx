import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Clock, CheckCircle2, X } from 'lucide-react';
import { fetchStudyHeatmap, fetchStudyHeatmapDay } from '../../lib/expansionApi';
import type { HeatmapDay, HeatmapDayDetail, HeatmapResponse } from '../../lib/expansionApi';
import { useLanguage } from '../../lib/languageContext';
import { formatCompactDurationLocalized } from '../../lib/i18n';

const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAYS_AR = ['إثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت', 'أحد'];

function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey: string, language: 'en' | 'ar' | 'fr'): string {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleDateString(
    language === 'ar' ? 'ar-EG-u-nu-latn' : language === 'fr' ? 'fr-FR' : 'en-US',
    {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function getLevelCellClass(day: HeatmapDay): string {
  if (day.status === 'future') return 'bg-[#121212] border-[#1D1D1D] opacity-40';
  if (day.status === 'no_data') return 'bg-[#141414] border-dashed border-[#2F2F2F] text-[#6E6E6E]';
  if (day.status === 'zero_activity' || day.level === 0) return 'bg-[#1A1A1A] border-[#262626] text-[#9A9A9A]';
  switch (day.level) {
    case 1:
      return 'bg-[#FFD600]/22 border-[#FFD600]/35 text-white';
    case 2:
      return 'bg-[#FFD600]/42 border-[#FFD600]/55 text-white';
    case 3:
      return 'bg-[#FFD600]/70 border-[#FFD600]/80 text-black';
    case 4:
      return 'bg-[#FFD600] border-[#FFD600] text-black';
  }
}

export function StudyActivityHeatmap() {
  const { language, tx } = useLanguage();
  const [month, setMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<HeatmapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dayDetail, setDayDetail] = useState<HeatmapDayDetail | null>(null);
  const [dayLoading, setDayLoading] = useState(false);

  const currentMonth = new Date().toISOString().slice(0, 7);

  const loadMonth = useCallback(async (targetMonth: string) => {
    setLoading(true);
    setError(null);
    const res = await fetchStudyHeatmap(targetMonth);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData(res.data);
  }, []);

  useEffect(() => {
    void loadMonth(month);
  }, [month, loadMonth]);

  const handleSelectDay = async (dateKey: string) => {
    setSelectedDate(dateKey);
    setDayLoading(true);
    setDayDetail(null);
    const res = await fetchStudyHeatmapDay(dateKey);
    setDayLoading(false);
    if (res.ok) {
      setDayDetail(res.data);
    }
  };

  // Compute Monday-indexed leading empty cells for clean calendar grid
  const leadingBlanks = (() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
    return first === 0 ? 6 : first - 1;
  })();

  const weekdayLabels = language === 'ar' ? WEEKDAYS_AR : WEEKDAYS_EN;

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <CalendarDays className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[16px] text-white truncate">
              {tx('Study Activity Heatmap', 'خريطة نشاط المذاكرة')}
            </h2>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx(
                'Real completed focus sessions & planner tasks',
                'جلسات التركيز المكتملة ومهام المخطط الفعلية',
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setSelectedDate(null);
              setMonth((m) => shiftMonth(m, -1));
            }}
            aria-label={tx('Previous month', 'الشهر السابق')}
            className="w-8 h-8 rounded-lg bg-[#171717] border border-[#262626] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
          </button>
          <button
            type="button"
            disabled={month >= currentMonth}
            onClick={() => {
              setSelectedDate(null);
              setMonth((m) => shiftMonth(m, 1));
            }}
            aria-label={tx('Next month', 'الشهر التالي')}
            className="w-8 h-8 rounded-lg bg-[#171717] border border-[#262626] flex items-center justify-center text-[#CFCFCF] hover:text-white disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 text-[13px]">
        <span className="font-display font-bold text-white">{formatMonthLabel(month, language)}</span>
        {data && (
          <span className="text-[11.5px] text-[#9A9A9A] tabular-nums">
            {tx('Tracking since', 'بداية التتبع:')}{' '}
            <span className="path-ltr text-[#CFCFCF]">{data.trackingStartDate}</span>
          </span>
        )}
      </div>

      {error && <p className="text-[12.5px] text-[#FF9B92]">{error}</p>}

      {loading ? (
        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: 28 }).map((_, i) => (
            <div key={i} className="aspect-square rounded-lg bg-[#171717] animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <>
          <dl className="grid grid-cols-3 gap-2 text-[12px]">
            <div className="rounded-2xl bg-[#171717] p-2.5">
              <dt className="text-[#8C8C8C]">{tx('Active days', 'أيام نشطة')}</dt>
              <dd className="font-display font-bold text-[15px] text-[#FFD600] tabular-nums">
                {data.summary.activeDays}
              </dd>
            </div>
            <div className="rounded-2xl bg-[#171717] p-2.5">
              <dt className="text-[#8C8C8C]">{tx('Consistency', 'الاستمرارية')}</dt>
              <dd className="font-display font-bold text-[15px] text-white tabular-nums">
                {data.summary.consistencyPercent !== null ? `${data.summary.consistencyPercent}%` : '—'}
              </dd>
            </div>
            <div className="rounded-2xl bg-[#171717] p-2.5">
              <dt className="text-[#8C8C8C]">{tx('Focus time', 'وقت التركيز')}</dt>
              <dd className="font-display font-bold text-[15px] text-white tabular-nums">
                {formatCompactDurationLocalized(data.summary.totalFocusMinutes, language)}
              </dd>
            </div>
          </dl>

          {/* Weekday header */}
          <div className="grid grid-cols-7 gap-1.5 text-center text-[10.5px] font-semibold text-[#8C8C8C]">
            {weekdayLabels.map((label) => (
              <span key={label}>{label}</span>
            ))}
          </div>

          {/* Calendar heatmap grid */}
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: leadingBlanks }).map((_, i) => (
              <div key={`b-${i}`} aria-hidden="true" />
            ))}
            {data.days.map((day) => {
              const dayNum = Number(day.date.slice(8, 10));
              const isSelected = selectedDate === day.date;
              const statusHint =
                day.status === 'no_data'
                  ? tx('No historical data', 'لا توجد بيانات سابقة')
                  : day.status === 'zero_activity'
                    ? tx('No recorded activity', 'لا يوجد نشاط مسجل')
                    : day.status === 'future'
                      ? tx('Upcoming day', 'يوم قادم')
                      : `${day.focusMinutes}m · ${day.completedTasks} ${tx('tasks', 'مهام')}`;
              return (
                <button
                  key={day.date}
                  type="button"
                  onClick={() => void handleSelectDay(day.date)}
                  title={`${day.date} — ${statusHint}`}
                  aria-label={`${day.date}: ${statusHint}`}
                  className={`aspect-square rounded-lg border text-[11.5px] font-semibold tabular-nums flex flex-col items-center justify-center cursor-pointer transition-transform active:scale-95 ${getLevelCellClass(day)} ${
                    isSelected ? 'ring-2 ring-[#FFD600] ring-offset-1 ring-offset-[#111111]' : ''
                  }`}
                >
                  <span>{dayNum}</span>
                </button>
              );
            })}
          </div>

          {/* Legend distinguishing missing historical data vs zero activity vs intensity */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#8C8C8C]">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded bg-[#141414] border border-dashed border-[#2F2F2F]" />
                <span>{tx('No data', 'بلا بيانات')}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-3 rounded bg-[#1A1A1A] border border-[#262626]" />
                <span>{tx('0 activity', 'بدون نشاط')}</span>
              </span>
            </div>
            <div className="flex items-center gap-1">
              <span>{tx('Less', 'أقل')}</span>
              <span className="w-3 h-3 rounded bg-[#FFD600]/22 border border-[#FFD600]/35" />
              <span className="w-3 h-3 rounded bg-[#FFD600]/42 border border-[#FFD600]/55" />
              <span className="w-3 h-3 rounded bg-[#FFD600]/70 border border-[#FFD600]/80" />
              <span className="w-3 h-3 rounded bg-[#FFD600] border border-[#FFD600]" />
              <span>{tx('More', 'أكثر')}</span>
            </div>
          </div>

          <p className="text-[11.5px] text-[#808080] leading-relaxed">
            {tx(
              'Consistent, sustainable study sessions matter more than long hours. Intensity reflects balanced daily progress.',
              'الاستمرارية المتوازنة أهم من ساعات المذاكرة المفرطة. تعكس الدرجات التقدم اليومي المعتدل.',
            )}
          </p>
        </>
      ) : null}

      {/* Day Activity Detail Drawer */}
      {selectedDate && (
        <div className="rounded-2xl bg-[#161616] border border-[#2A2A2A] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display font-bold text-[14px] text-white path-ltr">{selectedDate}</h3>
            <button
              type="button"
              onClick={() => setSelectedDate(null)}
              aria-label={tx('Close', 'إغلاق')}
              className="w-7 h-7 rounded-lg hover:bg-[#242424] flex items-center justify-center text-[#A3A3A3] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {dayLoading ? (
            <p className="text-[12.5px] text-[#8C8C8C]">{tx('Loading day records…', 'جارٍ تحميل السجل…')}</p>
          ) : !dayDetail ? null : dayDetail.dayStatus === 'no_data' ? (
            <p className="text-[12.5px] text-[#9A9A9A]">
              {tx(
                'No historical data exists for this date (before your account tracking started).',
                'لا توجد بيانات تاريخية لهذا اليوم (قبل بدء تتبع حسابك).',
              )}
            </p>
          ) : dayDetail.focusSessions.length === 0 && dayDetail.plannerTasks.length === 0 ? (
            <p className="text-[12.5px] text-[#9A9A9A]">
              {tx(
                'Zero study activity was recorded on this day.',
                'لم يُسجَّل أي نشاط دراسي في هذا اليوم.',
              )}
            </p>
          ) : (
            <div className="space-y-3">
              {dayDetail.focusSessions.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FFD600] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{tx('Focus Sessions', 'جلسات التركيز')}</span>
                  </p>
                  {dayDetail.focusSessions.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-xl bg-[#111111] border border-[#242424] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <span className="text-white truncate" dir="auto">
                        {s.subjectName}
                        {s.topicName ? ` · ${s.topicName}` : ''}
                      </span>
                      <span className="text-[#FFD600] tabular-nums shrink-0">
                        {s.focusMinutes} {tx('min', 'د')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {dayDetail.plannerTasks.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FFD600] flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{tx('Planner Tasks', 'مهام المخطط')}</span>
                  </p>
                  {dayDetail.plannerTasks.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-xl bg-[#111111] border border-[#242424] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <span
                        dir="auto"
                        className={`truncate ${t.isCompleted ? 'text-white' : 'text-[#8C8C8C]'}`}
                      >
                        {t.title}
                      </span>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          t.isCompleted ? 'text-[#FFD600]' : 'text-[#737373]'
                        }`}
                      >
                        {t.isCompleted ? tx('Completed', 'مكتملة') : tx('Pending', 'قيد الانتظار')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
