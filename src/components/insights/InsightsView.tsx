import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Clock, Lock, Smartphone, Target } from 'lucide-react';
import { PeriodBarChart, ProgressRing } from './InsightsCharts';
import { InsightsOverallView } from './InsightsOverallView';
import { StudyActivityHeatmap } from './StudyActivityHeatmap';
import { SmartRevisionPanel } from './SmartRevisionPanel';
import { AchievementsPanel } from '../achievements/AchievementsPanel';
import {
  computeOverallInsights,
  computePeriodInsights,
} from '../../lib/insightsData';
import type {
  InsightsPeriod,
  InsightsViewMode,
} from '../../lib/insightsData';
import type { PublicUser } from '../../lib/authApi';
import {
  formatCompactDurationLocalized,
  formatDurationLocalized,
  localizeGoal,
  tx,
} from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { PERSONAL_GOAL_LABELS } from '../../lib/personalization';
import { fetchFocusInsightsApi } from '../../lib/studyPlanApi';
import type { FocusInsightsResponse } from '../../lib/studyPlanApi';

interface InsightsViewProps {
  user: PublicUser;
  onEditGoals: () => void;
}

const SESSION_STATUS_AR: Record<string, string> = {
  completed: 'مكتملة',
  interrupted: 'متوقفة',
  in_progress: 'قيد التنفيذ',
  paused: 'موقوفة مؤقتاً',
};

export function InsightsView({ user, onEditGoals }: InsightsViewProps) {
  const { language } = useLanguage();
  const [viewMode, setViewMode] = useState<InsightsViewMode>('time');
  const [period, setPeriod] = useState<InsightsPeriod>('weekly');
  const [serverFocus, setServerFocus] = useState<FocusInsightsResponse | null>(null);

  useEffect(() => {
    if (user.userType !== 'student') return;
    let active = true;
    void fetchFocusInsightsApi(period).then((res) => {
      if (active && res.ok) setServerFocus(res.data);
    });
    return () => {
      active = false;
    };
  }, [user.userType, period]);

  const periodData = useMemo(
    () => computePeriodInsights(user, period),
    [user, period],
  );
  const overallData = useMemo(() => computeOverallInsights(user), [user]);

  const periodLabelLocalized =
    period === 'daily'
      ? tx(language, 'Daily', 'يومي')
      : period === 'weekly'
        ? tx(language, 'Weekly', 'أسبوعي')
        : tx(language, 'Monthly', 'شهري');

  const focusCompleted = serverFocus ? serverFocus.completedSessions : periodData.focus.completedSessions;
  const focusInterrupted = serverFocus ? serverFocus.interruptedSessions : 0;
  const focusMinutes = serverFocus ? serverFocus.periodFocusMinutes : periodData.focus.totalMinutes;
  const focusPoints = serverFocus
    ? serverFocus.seriesPoints.map((p) => ({
        dateKey: p.date,
        label: p.label,
        value: p.value,
        hasData: p.value > 0,
      }))
    : periodData.focus.points;
  const focusHasData = serverFocus
    ? serverFocus.totalFocusSeconds > 0 || serverFocus.history.length > 0
    : periodData.focus.hasData;

  return (
    <main className="animate-screen-enter relative z-10 flex-1 w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-4 pb-[calc(116px+env(safe-area-inset-bottom))] space-y-6 text-start">
      {/* Main header */}
      <div className="space-y-1">
        <h1 className="font-display font-bold text-[clamp(1.85rem,6vw,2.25rem)] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
          {tx(language, 'Your Progress', 'تقدمك')}
        </h1>
        <p className="text-[15px] text-[#9A9A9A]">
          {tx(language, 'Every step forward matters.', 'كل خطوة للأمام تصنع فرقاً.')}
        </p>
      </div>

      {/* Primary view toggle */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-[#121212] border border-[#222222]">
        <button
          type="button"
          onClick={() => setViewMode('time')}
          className={`min-h-[42px] px-3 rounded-xl text-[13px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
            viewMode === 'time' ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
          }`}
        >
          {tx(language, 'Time-based Progress', 'التقدم الزمني')}
        </button>
        <button
          type="button"
          onClick={() => setViewMode('overall')}
          className={`min-h-[42px] px-3 rounded-xl text-[13px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
            viewMode === 'overall' ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
          }`}
        >
          {tx(language, 'Overall Progress', 'التقدم الكلي')}
        </button>
      </div>

      {viewMode === 'overall' ? (
        <InsightsOverallView overall={overallData} onEditGoals={onEditGoals} />
      ) : (
        <div className="space-y-5">
          {/* Segmented control for Daily / Weekly / Monthly */}
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[#111111] border border-[#222222]">
              {(
                [
                  { id: 'daily', label: tx(language, 'Daily', 'يومي') },
                  { id: 'weekly', label: tx(language, 'Weekly', 'أسبوعي') },
                  { id: 'monthly', label: tx(language, 'Monthly', 'شهري') },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPeriod(item.id)}
                  className={`min-h-[38px] px-2 rounded-xl text-[13px] font-semibold cursor-pointer transition-colors ${
                    period === item.id
                      ? 'bg-[#1F1C0E] text-[#FFD600] border border-[#FFD600]/45'
                      : 'text-[#9A9A9A] hover:text-white border border-transparent'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <p className="text-[12.5px] text-[#8C8C8C] px-1">
              {periodData.dateRangeLabel}
            </p>
          </div>

          {/* A. Screen-Time Reduction */}
          <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
                </div>
                <div>
                  <h2 className="font-display font-bold text-[16px] text-white">
                    {tx(language, 'Screen-Time Reduction', 'خفض وقت الشاشة')}
                  </h2>
                  <p className="text-[12px] text-[#8C8C8C]">
                    {language === 'ar'
                      ? `متوسط (${periodLabelLocalized}) مقارنةً بخط الأساس الخاص بك`
                      : `${periodData.periodLabel} average compared to your own baseline`}
                  </p>
                </div>
              </div>
              {periodData.screenTime.averageDailyMinutes !== null && (
                <span className="font-display font-bold text-[17px] text-[#FFD600] tabular-nums shrink-0">
                  {formatCompactDurationLocalized(periodData.screenTime.averageDailyMinutes, language)}
                </span>
              )}
            </div>

            {periodData.screenTime.hasData ? (
              <>
                <dl className="grid grid-cols-2 gap-3 text-[13px]">
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">
                      {period === 'daily'
                        ? tx(language, 'Recorded daily avg', 'المتوسط اليومي المسجّل')
                        : language === 'ar'
                          ? `المتوسط (${periodLabelLocalized})`
                          : `${periodData.periodLabel} average`}
                    </dt>
                    <dd className="mt-0.5 font-display font-bold text-[15px] text-white tabular-nums">
                      {periodData.screenTime.averageDailyMinutes !== null
                        ? formatDurationLocalized(periodData.screenTime.averageDailyMinutes, language)
                        : '—'}
                    </dd>
                  </div>
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">
                      {tx(language, 'Change vs previous', 'التغيّر عن الفترة السابقة')}
                    </dt>
                    <dd className="mt-0.5 font-display font-bold text-[15px] text-[#FFD600] tabular-nums path-ltr">
                      {periodData.screenTime.changeMinutes !== null
                        ? `${periodData.screenTime.changeMinutes >= 0 ? '−' : '+'}${formatCompactDurationLocalized(
                            Math.abs(periodData.screenTime.changeMinutes),
                            language,
                          )}`
                        : tx(language, 'Needs more days', 'يحتاج أياماً أكثر')}
                    </dd>
                  </div>
                </dl>

                <PeriodBarChart
                  points={periodData.screenTime.points}
                  unit="m"
                  emptyLabel={tx(
                    language,
                    'Daily screen-time history will appear here once recorded by your mobile device.',
                    'سيظهر سجل وقت الشاشة اليومي هنا فور تسجيله من جهازك المحمول.',
                  )}
                />
              </>
            ) : (
              <div className="rounded-2xl bg-[#161616] border border-[#242424] p-4 space-y-2">
                <p className="text-[13.5px] leading-[1.5] text-[#D4D4D4]">
                  {language === 'ar' ? (
                    <>
                      رحلة وقت الشاشة تبدأ هنا. ستظهر إحصائياتك بمجرد أن يجمع{' '}
                      <span className="font-brand-latin">PATH</span> بيانات كافية.
                    </>
                  ) : (
                    'Your screen-time journey starts here. Your statistics will appear once PATH has enough data.'
                  )}
                </p>
                {periodData.screenTime.permissionNotice && (
                  <p className="text-[12.5px] leading-[1.45] text-[#8C8C8C]" dir="auto">
                    {periodData.screenTime.permissionNotice}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* B. Focus Time */}
          <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
                </div>
                <div>
                  <h2 className="font-display font-bold text-[16px] text-white">
                    {tx(language, 'Focus Time', 'وقت التركيز')}
                  </h2>
                  <p className="text-[12px] text-[#8C8C8C]">
                    {language === 'ar'
                      ? `الجلسات المكتملة فقط · ${periodLabelLocalized}`
                      : `Completed sessions only · ${periodData.periodLabel}`}
                  </p>
                </div>
              </div>
              <ProgressRing
                value={focusCompleted}
                max={Math.max(1, focusCompleted + focusInterrupted)}
                size={56}
                strokeWidth={5}
                centerLabel={String(focusCompleted)}
              />
            </div>

            {focusHasData ? (
              <>
                <dl className="grid grid-cols-3 gap-2.5 text-[12.5px]">
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">{tx(language, 'Focus time', 'وقت التركيز')}</dt>
                    <dd className="mt-0.5 font-display font-bold text-[15px] text-white tabular-nums">
                      {formatCompactDurationLocalized(focusMinutes, language)}
                    </dd>
                  </div>
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">{tx(language, 'Completed', 'المكتملة')}</dt>
                    <dd className="mt-0.5 font-display font-bold text-[15px] text-[#FFD600] tabular-nums">
                      {focusCompleted}
                    </dd>
                  </div>
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">{tx(language, 'Interrupted', 'المتوقفة')}</dt>
                    <dd className="mt-0.5 font-display font-bold text-[15px] text-[#CFCFCF] tabular-nums">
                      {focusInterrupted}
                    </dd>
                  </div>
                </dl>

                {serverFocus && (
                  <div className="grid grid-cols-3 gap-2 text-center text-[11.5px]">
                    <div className="rounded-xl bg-[#151515] border border-[#222222] py-2 px-2">
                      <p className="text-[#8C8C8C]">{tx(language, 'Daily', 'يومي')}</p>
                      <p className="font-display font-bold text-white tabular-nums mt-0.5 path-ltr">
                        {serverFocus.dailyFocusHours}h
                      </p>
                    </div>
                    <div className="rounded-xl bg-[#151515] border border-[#222222] py-2 px-2">
                      <p className="text-[#8C8C8C]">{tx(language, 'Weekly', 'أسبوعي')}</p>
                      <p className="font-display font-bold text-white tabular-nums mt-0.5 path-ltr">
                        {serverFocus.weeklyFocusHours}h
                      </p>
                    </div>
                    <div className="rounded-xl bg-[#151515] border border-[#222222] py-2 px-2">
                      <p className="text-[#8C8C8C]">{tx(language, 'Monthly', 'شهري')}</p>
                      <p className="font-display font-bold text-white tabular-nums mt-0.5 path-ltr">
                        {serverFocus.monthlyFocusHours}h
                      </p>
                    </div>
                  </div>
                )}

                <PeriodBarChart
                  points={focusPoints}
                  unit="m"
                  emptyLabel={tx(
                    language,
                    'Your focus journey is waiting. Complete your first focus session to see your progress.',
                    'رحلة تركيزك في انتظارك. أكمل أول جلسة تركيز لترى تقدمك.',
                  )}
                />

                {serverFocus && serverFocus.bySubject.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] rtl:tracking-normal text-[#9A9A9A] flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-[#FFD600]" />
                      <span>{tx(language, 'Progress by Subject', 'التقدم حسب المادة')}</span>
                    </p>
                    <ul className="space-y-1.5">
                      {serverFocus.bySubject.map((sub) => (
                        <li
                          key={sub.subjectName}
                          className="rounded-xl bg-[#161616] border border-[#242424] px-3 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-[13px] font-semibold text-white truncate" dir="auto">
                              {sub.subjectName}
                            </p>
                            <p className="text-[11px] text-[#8C8C8C] tabular-nums">
                              {sub.completedSessions} {tx(language, 'completed', 'مكتملة')}
                              {sub.interruptedSessions > 0
                                ? ` · ${sub.interruptedSessions} ${tx(language, 'interrupted', 'متوقفة')}`
                                : ''}
                            </p>
                          </div>
                          <span className="font-display font-bold text-[13.5px] text-[#FFD600] tabular-nums shrink-0">
                            {formatCompactDurationLocalized(sub.focusMinutes, language)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {serverFocus && serverFocus.history.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] rtl:tracking-normal text-[#9A9A9A]">
                      {tx(language, 'Recent Study Sessions', 'أحدث جلسات المذاكرة')}
                    </p>
                    <ul className="space-y-1.5 max-h-[210px] overflow-y-auto pe-1">
                      {serverFocus.history.slice(0, 8).map((s) => (
                        <li
                          key={s.id}
                          className="rounded-xl bg-[#161616] border border-[#222222] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-white truncate" dir="auto">
                              {s.subjectName}
                              {s.topicName ? ` · ${s.topicName}` : ''}
                            </p>
                            <p className="text-[11px] text-[#8C8C8C] tabular-nums">
                              <span className="path-ltr">{s.sessionDate}</span> ·{' '}
                              {Math.max(0, Math.round(s.actualFocusSeconds / 60))}{' '}
                              {tx(language, 'min logged', 'دقيقة مسجّلة')}
                            </p>
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold shrink-0 capitalize ${
                              s.status === 'completed'
                                ? 'bg-[#FFD600]/18 text-[#FFD600]'
                                : s.status === 'interrupted'
                                  ? 'bg-[#2A2020] text-[#E6A29B]'
                                  : 'bg-[#1F1F1F] text-[#CFCFCF]'
                            }`}
                          >
                            {language === 'ar'
                              ? SESSION_STATUS_AR[s.status] ?? s.status.replace('_', ' ')
                              : s.status.replace('_', ' ')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-2xl bg-[#161616] border border-[#242424] p-4">
                <p className="text-[13.5px] leading-[1.5] text-[#D4D4D4]">
                  {tx(
                    language,
                    'Your focus journey is waiting. Complete your first 50/10 focus session to see your real progress here.',
                    'رحلة تركيزك في انتظارك. أكمل أول جلسة تركيز 50/10 لترى تقدمك الحقيقي هنا.',
                  )}
                </p>
              </div>
            )}
          </section>

          {/* C. PATH LOCK Usage */}
          <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
                  <Lock className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
                </div>
                <div>
                  <h2 className="font-display font-bold text-[16px] text-white">
                    {language === 'ar' ? (
                      <>
                        استخدام <span className="font-brand-latin">PATH LOCK</span>
                      </>
                    ) : (
                      'PATH LOCK Usage'
                    )}
                  </h2>
                  <p className="text-[12px] text-[#8C8C8C]">
                    {tx(
                      language,
                      'Successfully applied lock sessions only',
                      'جلسات القفل المطبَّقة بنجاح فقط',
                    )}
                  </p>
                </div>
              </div>
              <ProgressRing
                value={periodData.lockUsage.consistencyDays}
                max={periodData.lockUsage.totalPeriodDays}
                size={56}
                strokeWidth={5}
                centerLabel={`${periodData.lockUsage.consistencyDays}/${periodData.lockUsage.totalPeriodDays}`}
              />
            </div>

            {periodData.lockUsage.hasData ? (
              <>
                <dl className="grid grid-cols-2 gap-3 text-[13px]">
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">
                      {tx(language, 'Successful sessions', 'الجلسات الناجحة')}
                    </dt>
                    <dd className="mt-0.5 font-display font-bold text-[16px] text-[#FFD600] tabular-nums">
                      {periodData.lockUsage.successfulSessions}
                    </dd>
                  </div>
                  <div className="rounded-2xl bg-[#171717] p-3">
                    <dt className="text-[#8C8C8C]">
                      {tx(language, 'Active lock time', 'مدة القفل النشط')}
                    </dt>
                    <dd className="mt-0.5 font-display font-bold text-[16px] text-white tabular-nums">
                      {formatCompactDurationLocalized(periodData.lockUsage.totalActiveMinutes, language)}
                    </dd>
                  </div>
                </dl>
                <PeriodBarChart
                  points={periodData.lockUsage.points}
                  unit="m"
                  emptyLabel={tx(
                    language,
                    'Your first lock session will appear here.',
                    'ستظهر أول جلسة قفل هنا.',
                  )}
                />
              </>
            ) : (
              <div className="rounded-2xl bg-[#161616] border border-[#242424] p-4">
                <p className="text-[13.5px] leading-[1.5] text-[#D4D4D4]">
                  {tx(
                    language,
                    'Your first lock session will appear here.',
                    'ستظهر أول جلسة قفل هنا.',
                  )}
                </p>
              </div>
            )}
          </section>

          {/* D. Personal Goals */}
          <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
                  <Target className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
                </div>
                <div>
                  <h2 className="font-display font-bold text-[16px] text-white">
                    {tx(language, 'Personal Goals', 'الأهداف الشخصية')}
                  </h2>
                  <p className="text-[12px] text-[#8C8C8C]">
                    {language === 'ar' ? (
                      <>
                        من أهدافك المحفوظة في <span className="font-brand-latin">PATH</span>
                      </>
                    ) : (
                      'From your saved PATH goals'
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onEditGoals}
                className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] font-semibold text-white cursor-pointer"
              >
                {tx(language, 'Update Goals', 'تحديث الأهداف')}
              </button>
            </div>

            {periodData.goals.length === 0 ? (
              <div className="rounded-2xl bg-[#161616] border border-[#242424] p-4">
                <p className="text-[13.5px] leading-[1.5] text-[#D4D4D4]">
                  {tx(
                    language,
                    'Your goals will take shape as you make progress.',
                    'ستتشكّل أهدافك مع تقدمك.',
                  )}
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {periodData.goals.map((goal) => (
                  <li
                    key={goal.id}
                    className="rounded-2xl bg-[#161616] border border-[#242424] p-3.5 space-y-1"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[13.5px] font-semibold text-white">
                        {localizeGoal(goal.id, PERSONAL_GOAL_LABELS[goal.id], language).replace(/\.$/, '')}
                      </p>
                      <span className="text-[11.5px] font-medium text-[#FFD600] shrink-0">
                        {goal.hasSupportingData
                          ? tx(language, 'In progress', 'قيد التقدم')
                          : tx(language, 'Pending data', 'بانتظار البيانات')}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[#9A9A9A]" dir="auto">{goal.statusNote}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {user.userType === 'student' && (
            <>
              <StudyActivityHeatmap />
              <SmartRevisionPanel userId={user.id} />
            </>
          )}
          <AchievementsPanel />
        </div>
      )}
    </main>
  );
}
