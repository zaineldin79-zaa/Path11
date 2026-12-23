import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, ChevronDown, ChevronUp, FileSpreadsheet, RefreshCw } from 'lucide-react';
import {
  fetchWeeklyParentReport,
  fetchWeeklyParentReportHistory,
} from '../../lib/expansionApi';
import type {
  WeeklyParentReport,
  WeeklyReportHistoryEntry,
} from '../../lib/expansionApi';
import { useLanguage } from '../../lib/languageContext';

interface ChildBrief {
  id: string;
  displayName: string;
}

interface WeeklyParentReportPanelProps {
  childrenList: ChildBrief[];
}

export function WeeklyParentReportPanel({ childrenList }: WeeklyParentReportPanelProps) {
  const { tx } = useLanguage();
  const [selectedChildId, setSelectedChildId] = useState<string>(childrenList[0]?.id ?? '');
  const [report, setReport] = useState<WeeklyParentReport | null>(null);
  const [history, setHistory] = useState<WeeklyReportHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [openSection, setOpenSection] = useState<'academic' | 'activity' | 'achievements' | 'alerts' | null>('academic');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedChildId && childrenList[0]?.id) {
      setSelectedChildId(childrenList[0].id);
    }
  }, [childrenList, selectedChildId]);

  const load = useCallback(async (childId: string, weekStart?: string, forceRefresh = false) => {
    if (!childId) return;
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    const [repRes, histRes] = await Promise.all([
      fetchWeeklyParentReport(childId, weekStart, forceRefresh),
      fetchWeeklyParentReportHistory(childId),
    ]);
    setLoading(false);
    setRefreshing(false);

    if (!repRes.ok) {
      setError(repRes.error);
      return;
    }
    setReport(repRes.data.report);
    if (histRes.ok) setHistory(histRes.data.history);
  }, []);

  useEffect(() => {
    if (selectedChildId) void load(selectedChildId);
  }, [selectedChildId, load]);

  if (childrenList.length === 0) return null;

  const toggle = (key: 'academic' | 'activity' | 'achievements' | 'alerts') => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  return (
    <section className="rounded-3xl bg-[#111111] border border-white/[0.08] p-5 space-y-4 text-start">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#FFD600]/12 border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-4 h-4 text-[#FFD600]" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[16px] text-white">
              {tx('Weekly Summary Report', 'التقرير الأسبوعي')}
            </h2>
            <p className="text-[12px] text-[#8E8E8E]">
              {tx(
                'Official results, completed focus activity & calm alerts',
                'النتائج الرسمية ونشاط المذاكرة والتنبيهات الهادئة',
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {childrenList.length > 1 && (
            <select
              value={selectedChildId}
              onChange={(e) => setSelectedChildId(e.target.value)}
              className="min-h-[34px] px-2.5 rounded-xl bg-[#171717] border border-white/[0.1] text-[12px] text-white"
            >
              {childrenList.map((c) => (
                <option key={c.id} value={c.id}>{c.displayName}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void load(selectedChildId, report?.weekStart, true)}
            className="min-h-[34px] px-3 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{tx('Update', 'تحديث')}</span>
          </button>
        </div>
      </div>

      {error && <p className="text-[12.5px] text-red-300">{error}</p>}

      {loading && !report ? (
        <div className="h-24 rounded-2xl bg-[#161616] animate-pulse" />
      ) : report ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#9A9A9A]">
            <span className="path-ltr">
              {report.weekStart} → {report.weekEnd}
            </span>
            <span>
              {report.dataStatus === 'no_data'
                ? tx('No tracked history for this week yet', 'لا توجد بيانات تاريخية لهذا الأسبوع بعد')
                : report.dataStatus === 'zero_activity'
                  ? tx('Zero recorded activity this week', 'لم يُسجَّل نشاط في هذا الأسبوع')
                  : tx('Active week summary', 'ملخص أسبوع نشط')}
            </span>
          </div>

          {/* Expandable Sections */}
          <div className="space-y-2">
            {/* Academic Progress */}
            <div className="rounded-2xl bg-[#161616] border border-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={() => toggle('academic')}
                className="w-full px-4 py-3 flex items-center justify-between text-[13.5px] font-semibold text-white cursor-pointer"
              >
                <span>
                  {tx('Academic Progress', 'التقدم الدراسي')} ·{' '}
                  <span className="text-[#FFD600] tabular-nums">
                    {report.academicProgress.averagePercentage !== null
                      ? `${report.academicProgress.averagePercentage}%`
                      : tx('No released marks', 'لا توجد درجات منشورة')}
                  </span>
                </span>
                {openSection === 'academic' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {openSection === 'academic' && (
                <div className="px-4 pb-3.5 text-[12.5px] space-y-2 border-t border-white/[0.05] pt-2.5">
                  {report.academicProgress.results.length === 0 ? (
                    <p className="text-[#8E8E8E]">
                      {tx('No official graded results were released during this week.', 'لم تصدر نتائج رسمية خلال هذا الأسبوع.')}
                    </p>
                  ) : (
                    report.academicProgress.results.map((r, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span className="text-white truncate" dir="auto">{r.title} · {r.subject}</span>
                        <span className="font-semibold text-[#FFD600] tabular-nums shrink-0 path-ltr">
                          {r.marksEarned}/{r.maxMarks} ({r.percentage}%)
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Study Activity */}
            <div className="rounded-2xl bg-[#161616] border border-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={() => toggle('activity')}
                className="w-full px-4 py-3 flex items-center justify-between text-[13.5px] font-semibold text-white cursor-pointer"
              >
                <span>
                  {tx('Study Activity', 'نشاط المذاكرة')} ·{' '}
                  <span className="text-[#FFD600] tabular-nums">
                    {report.studyActivity.totalFocusMinutes} {tx('min', 'د')}
                  </span>
                </span>
                {openSection === 'activity' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {openSection === 'activity' && (
                <div className="px-4 pb-3.5 grid grid-cols-3 gap-2 border-t border-white/[0.05] pt-2.5 text-[12px]">
                  <div>
                    <p className="text-[#8E8E8E]">{tx('Focus sessions', 'جلسات التركيز')}</p>
                    <p className="font-bold text-white tabular-nums">{report.studyActivity.completedFocusSessions}</p>
                  </div>
                  <div>
                    <p className="text-[#8E8E8E]">{tx('Active days', 'أيام نشطة')}</p>
                    <p className="font-bold text-white tabular-nums">{report.studyActivity.activeStudyDays}</p>
                  </div>
                  <div>
                    <p className="text-[#8E8E8E]">{tx('Tasks done', 'مهام منجزة')}</p>
                    <p className="font-bold text-white tabular-nums">
                      {report.studyActivity.completedTasks}/{report.studyActivity.plannedTasks}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Achievements */}
            <div className="rounded-2xl bg-[#161616] border border-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={() => toggle('achievements')}
                className="w-full px-4 py-3 flex items-center justify-between text-[13.5px] font-semibold text-white cursor-pointer"
              >
                <span>
                  {tx('Achievements', 'الإنجازات')} ·{' '}
                  <span className="text-[#FFD600] tabular-nums">
                    {report.achievements.topThree.length + report.achievements.badges.length}
                  </span>
                </span>
                {openSection === 'achievements' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {openSection === 'achievements' && (
                <div className="px-4 pb-3.5 space-y-1.5 border-t border-white/[0.05] pt-2.5 text-[12.5px]">
                  {report.achievements.topThree.length === 0 && report.achievements.badges.length === 0 ? (
                    <p className="text-[#8E8E8E]">
                      {tx('No new rankings or badges unlocked this week.', 'لا توجد إنجازات جديدة هذا الأسبوع.')}
                    </p>
                  ) : (
                    <>
                      {report.achievements.topThree.map((t, i) => (
                        <p key={`t-${i}`} className="text-white" dir="auto">
                          #{t.rankPosition} · {t.leaderboardName} ({t.points} {tx('pts', 'نقطة')})
                        </p>
                      ))}
                      {report.achievements.badges.map((b, i) => (
                        <p key={`b-${i}`} className="text-[#FFD600]" dir="auto">
                          {tx(b.titleEn, b.titleAr)}
                        </p>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Calm Alerts & Upcoming Deadlines */}
            <div className="rounded-2xl bg-[#161616] border border-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={() => toggle('alerts')}
                className="w-full px-4 py-3 flex items-center justify-between text-[13.5px] font-semibold text-white cursor-pointer"
              >
                <span>
                  {tx('Important Notes & Upcoming', 'ملاحظات ومواعيد قادمة')} ·{' '}
                  <span className="tabular-nums text-[#CFCFCF]">
                    {report.alerts.belowThresholdCount + report.alerts.upcomingDeadlines.length}
                  </span>
                </span>
                {openSection === 'alerts' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {openSection === 'alerts' && (
                <div className="px-4 pb-3.5 space-y-2 border-t border-white/[0.05] pt-2.5 text-[12.5px]">
                  {report.alerts.belowThresholdItems.map((item, i) => (
                    <p key={`low-${i}`} className="text-[#F5C78E]" dir="auto">
                      {item.title} ({item.subject}): {item.percentage}% —{' '}
                      {tx(
                        'A supportive review together may help reinforce this topic.',
                        'مراجعة هادئة معاً قد تساعد في ترسيخ هذا الموضوع.',
                      )}
                    </p>
                  ))}
                  {report.alerts.upcomingDeadlines.map((d, i) => (
                    <p key={`dl-${i}`} className="text-[#D4D4D4] flex items-center gap-1.5" dir="auto">
                      <CalendarClock className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                      <span>
                        {d.title} ({d.classroomName}) · <span className="path-ltr">{d.dueAt.slice(0, 10)}</span>
                      </span>
                    </p>
                  ))}
                  {report.alerts.belowThresholdItems.length === 0 &&
                    report.alerts.upcomingDeadlines.length === 0 && (
                      <p className="text-[#8E8E8E]">
                        {tx('Everything looks calm and on track this week.', 'كل شيء هادئ ويسير بشكل منتظم هذا الأسبوع.')}
                      </p>
                    )}
                </div>
              )}
            </div>
          </div>

          {/* Weekly History */}
          {history.length > 1 && (
            <div className="pt-2 space-y-1.5">
              <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[#8E8E8E]">
                {tx('Past Weekly Reports', 'التقارير الأسبوعية السابقة')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {history.slice(0, 6).map((h) => (
                  <button
                    key={h.reportId}
                    type="button"
                    onClick={() => void load(selectedChildId, h.weekStart)}
                    className={`min-h-[30px] px-2.5 rounded-lg text-[11.5px] border cursor-pointer path-ltr ${
                      report.weekStart === h.weekStart
                        ? 'bg-[#FFD600] border-[#FFD600] text-black font-bold'
                        : 'bg-[#171717] border-white/[0.08] text-[#CFCFCF]'
                    }`}
                  >
                    {h.weekStart}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
