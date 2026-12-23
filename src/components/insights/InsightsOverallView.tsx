import { Clock, Lock, Smartphone, Target } from 'lucide-react';
import { PeriodBarChart, TrendLineChart } from './InsightsCharts';
import {
  formatCompactDurationLocalized,
  formatDurationLocalized,
  localizeGoal,
  tx,
} from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import { PERSONAL_GOAL_LABELS } from '../../lib/personalization';
import type { OverallInsights } from '../../lib/insightsData';

interface InsightsOverallViewProps {
  overall: OverallInsights;
  onEditGoals: () => void;
}

export function InsightsOverallView({
  overall,
  onEditGoals,
}: InsightsOverallViewProps) {
  const { language } = useLanguage();

  return (
    <div className="space-y-5 text-start">
      <div className="space-y-1">
        <h2 className="font-display font-bold text-[21px] text-white">
          {tx(language, 'Your Overall Progress', 'تقدمك الكلي')}
        </h2>
        <p className="text-[13.5px] text-[#9A9A9A]">
          {language === 'ar'
            ? `التقدم التراكمي منذ ${overall.joinedDateLabel} · اليوم ${overall.daysSinceJoining}. لا يُصفَّر أسبوعياً أو شهرياً.`
            : `Lifetime progress since ${overall.joinedDateLabel} · Day ${overall.daysSinceJoining}. Never resets weekly or monthly.`}
        </p>
      </div>

      {/* Screen-Time Improvement Since Joining */}
      <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
              <Smartphone className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
            </div>
            <div>
              <h3 className="font-display font-bold text-[16px] text-white">
                {tx(language, 'Screen-Time Improvement', 'تحسّن وقت الشاشة')}
              </h3>
              <p className="text-[12px] text-[#8C8C8C]">
                {tx(language, 'Compared with your own baseline', 'مقارنةً بخط الأساس الخاص بك')}
              </p>
            </div>
          </div>
          <span className="font-display font-bold text-[18px] text-[#FFD600] tabular-nums path-ltr">
            {overall.screenTime.improvementMinutes !== null
              ? `${overall.screenTime.improvementMinutes >= 0 ? '−' : '+'}${formatCompactDurationLocalized(
                  Math.abs(overall.screenTime.improvementMinutes),
                  language,
                )}`
              : '—'}
          </span>
        </div>

        {overall.screenTime.hasData ? (
          <>
            <dl className="grid grid-cols-2 gap-3 text-[13px]">
              <div className="rounded-2xl bg-[#171717] p-3">
                <dt className="text-[#8C8C8C]">
                  {tx(language, 'Starting baseline', 'خط الأساس الابتدائي')}
                </dt>
                <dd className="mt-0.5 font-display font-bold text-[16px] text-white tabular-nums">
                  {overall.screenTime.baselineMinutes !== null
                    ? formatDurationLocalized(overall.screenTime.baselineMinutes, language)
                    : '—'}
                </dd>
              </div>
              <div className="rounded-2xl bg-[#171717] p-3">
                <dt className="text-[#8C8C8C]">
                  {tx(language, 'Latest recorded', 'آخر تسجيل')}
                </dt>
                <dd className="mt-0.5 font-display font-bold text-[16px] text-white tabular-nums">
                  {overall.screenTime.latestMinutes !== null
                    ? formatDurationLocalized(overall.screenTime.latestMinutes, language)
                    : '—'}
                </dd>
              </div>
            </dl>
            <TrendLineChart
              points={overall.screenTime.points}
              emptyLabel={tx(
                language,
                'More daily screen-time records are needed to draw your lifetime trend line.',
                'يلزم تسجيل المزيد من بيانات وقت الشاشة اليومية لرسم خط اتجاهك الكلي.',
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
            {overall.screenTime.permissionNotice && (
              <p className="text-[12.5px] leading-[1.45] text-[#8C8C8C]" dir="auto">
                {overall.screenTime.permissionNotice}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Lifetime Focus & Lock Totals */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-3xl bg-[#111111] border border-[#222222] p-4 space-y-2">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
            <Clock className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <p className="text-[12.5px] text-[#8C8C8C]">
            {tx(language, 'Total Focus Time', 'إجمالي وقت التركيز')}
          </p>
          <p className="font-display font-bold text-[20px] text-white tabular-nums">
            {overall.focus.hasData
              ? formatCompactDurationLocalized(overall.focus.totalMinutes, language)
              : tx(language, '0m', '0 د')}
          </p>
          <p className="text-[12px] text-[#8C8C8C] tabular-nums">
            {overall.focus.completedSessions}{' '}
            {language === 'ar'
              ? 'جلسة'
              : overall.focus.completedSessions === 1
                ? 'session'
                : 'sessions'}
          </p>
        </div>

        <div className="rounded-3xl bg-[#111111] border border-[#222222] p-4 space-y-2">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
            <Lock className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <p className="text-[12.5px] text-[#8C8C8C]">
            {language === 'ar' ? (
              <>
                جلسات <span className="font-brand-latin">PATH LOCK</span>
              </>
            ) : (
              'PATH LOCK Sessions'
            )}
          </p>
          <p className="font-display font-bold text-[20px] text-white tabular-nums">
            {overall.lockUsage.successfulSessions}
          </p>
          <p className="text-[12px] text-[#8C8C8C] tabular-nums">
            {overall.lockUsage.hasData
              ? language === 'ar'
                ? `${formatCompactDurationLocalized(overall.lockUsage.totalActiveMinutes, language)} نشط`
                : `${formatCompactDurationLocalized(overall.lockUsage.totalActiveMinutes, language)} active`
              : tx(language, 'No active sessions', 'لا توجد جلسات نشطة')}
          </p>
        </div>
      </div>

      {/* Lifetime Historical Focus Trend */}
      <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-3">
        <h3 className="font-display font-bold text-[16px] text-white">
          {tx(language, 'Historical Focus Progress', 'تقدم التركيز التاريخي')}
        </h3>
        <PeriodBarChart
          points={overall.focus.points}
          unit="m"
          emptyLabel={tx(
            language,
            'Your focus journey is waiting. Complete your first focus session to see your progress.',
            'رحلة تركيزك في انتظارك. أكمل أول جلسة تركيز لترى تقدمك.',
          )}
        />
      </section>

      {/* Lifetime PATH LOCK History */}
      <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-3">
        <h3 className="font-display font-bold text-[16px] text-white">
          {language === 'ar' ? (
            <>
              سجل استخدام <span className="font-brand-latin">PATH LOCK</span>
            </>
          ) : (
            'Historical PATH LOCK Usage'
          )}
        </h3>
        <PeriodBarChart
          points={overall.lockUsage.points}
          unit="m"
          emptyLabel={tx(
            language,
            'Your first lock session will appear here.',
            'ستظهر أول جلسة قفل هنا.',
          )}
        />
      </section>

      {/* Lifetime Personal Goals */}
      <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
              <Target className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
            </div>
            <h3 className="font-display font-bold text-[16px] text-white">
              {tx(language, 'Personal Goals', 'الأهداف الشخصية')}
            </h3>
          </div>
          <button
            type="button"
            onClick={onEditGoals}
            className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] font-semibold text-white cursor-pointer"
          >
            {tx(language, 'Update Goals', 'تحديث الأهداف')}
          </button>
        </div>

        {overall.goals.length === 0 ? (
          <p className="text-[13.5px] text-[#9A9A9A]">
            {tx(
              language,
              'Your goals will take shape as you make progress.',
              'ستتشكّل أهدافك مع تقدمك.',
            )}
          </p>
        ) : (
          <ul className="space-y-2.5">
            {overall.goals.map((goal) => (
              <li
                key={goal.id}
                className="rounded-2xl bg-[#161616] border border-[#242424] p-3.5 space-y-1"
              >
                <p className="text-[13.5px] font-semibold text-white">
                  {localizeGoal(goal.id, PERSONAL_GOAL_LABELS[goal.id], language).replace(/\.$/, '')}
                </p>
                <p className="text-[12.5px] text-[#9A9A9A]" dir="auto">{goal.statusNote}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
