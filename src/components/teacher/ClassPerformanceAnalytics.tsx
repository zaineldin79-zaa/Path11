import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BarChart3, BookOpen, TrendingUp } from 'lucide-react';
import { fetchTeacherAnalytics } from '../../lib/expansionApi';
import type { TeacherAnalyticsResponse } from '../../lib/expansionApi';
import { useLanguage } from '../../lib/languageContext';

export function ClassPerformanceAnalytics() {
  const { tx } = useLanguage();
  const [classroomId, setClassroomId] = useState('');
  const [data, setData] = useState<TeacherAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (cid: string) => {
    setLoading(true);
    setError(null);
    const res = await fetchTeacherAnalytics(cid || undefined);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData(res.data);
  }, []);

  useEffect(() => {
    void load(classroomId);
  }, [classroomId, load]);

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-5 text-start">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <BarChart3 className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-[16px] text-white">
              {tx('Class Performance Analytics', 'تحليلات أداء الفصول')}
            </h2>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx(
                'Released official results kept separate from provisional marks',
                'فصل النتائج الرسمية المنشورة عن الدرجات المؤقتة',
              )}
            </p>
          </div>
        </div>

        {data && data.classrooms.length > 0 && (
          <select
            aria-label={tx('Select classroom', 'اختر الفصل')}
            value={classroomId}
            onChange={(e) => setClassroomId(e.target.value)}
            className="min-h-[36px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12.5px] text-white"
          >
            <option value="">{tx('All authorized classrooms', 'جميع فصولي')}</option>
            {data.classrooms.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
      </div>

      {error && <p className="text-[13px] text-[#FF9B92]">{error}</p>}

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[74px] rounded-2xl bg-[#171717] animate-pulse" />
          ))}
        </div>
      ) : !data ? null : (
        <>
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px]">
            <div className="rounded-2xl bg-[#161616] border border-[#242424] p-3">
              <dt className="text-[#8C8C8C]">{tx('Completion Rate', 'نسبة الإنجاز')}</dt>
              <dd className="mt-1 font-display font-bold text-[20px] text-white tabular-nums">
                {data.overview.completionRatePercent !== null ? `${data.overview.completionRatePercent}%` : '—'}
              </dd>
            </div>
            <div className="rounded-2xl bg-[#161616] border border-[#FFD600]/30 p-3">
              <dt className="text-[#8C8C8C]">{tx('Released Avg', 'متوسط المنشور')}</dt>
              <dd className="mt-1 font-display font-bold text-[20px] text-[#FFD600] tabular-nums">
                {data.overview.releasedAveragePercent !== null ? `${data.overview.releasedAveragePercent}%` : '—'}
              </dd>
              <dd className="text-[10.5px] text-[#7A7A7A] tabular-nums">
                {data.overview.releasedCount} {tx('graded', 'مُصحّح')}
              </dd>
            </div>
            <div className="rounded-2xl bg-[#161616] border border-[#2A2A2A] p-3">
              <dt className="text-[#8C8C8C]">{tx('Provisional Avg', 'متوسط المؤقت')}</dt>
              <dd className="mt-1 font-display font-bold text-[20px] text-[#D4D4D4] tabular-nums">
                {data.overview.provisionalAveragePercent !== null ? `${data.overview.provisionalAveragePercent}%` : '—'}
              </dd>
              <dd className="text-[10.5px] text-[#7A7A7A] tabular-nums">
                {data.overview.provisionalCount} {tx('awaiting review', 'بانتظار المراجعة')}
              </dd>
            </div>
            <div className="rounded-2xl bg-[#161616] border border-[#242424] p-3">
              <dt className="text-[#8C8C8C]">{tx('Exam Avg', 'متوسط الامتحانات')}</dt>
              <dd className="mt-1 font-display font-bold text-[20px] text-white tabular-nums">
                {data.overview.examAveragePercent !== null ? `${data.overview.examAveragePercent}%` : '—'}
              </dd>
            </div>
          </dl>

          {/* Trends over time */}
          {data.trends.length > 0 && (
            <div className="space-y-2.5">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-[#9A9A9A] flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>{tx('Performance Trends', 'اتجاهات الأداء')}</span>
              </p>
              <div className="space-y-2">
                {data.trends.map((t) => (
                  <div key={t.period} className="rounded-xl bg-[#161616] border border-[#222222] px-3 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-white path-ltr">{t.period}</span>
                      <span className="text-[11px] text-[#9A9A9A] tabular-nums">
                        {tx('Released:', 'منشور:')}{' '}
                        <span className="text-[#FFD600] font-semibold">
                          {t.releasedAverage !== null ? `${t.releasedAverage}%` : '—'}
                        </span>
                        {t.provisionalAverage !== null ? (
                          <>
                            {' · '}
                            {tx('Provisional:', 'مؤقت:')} {t.provisionalAverage}%
                          </>
                        ) : null}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#242424] overflow-hidden">
                      <div
                        className="h-full bg-[#FFD600] transition-all"
                        style={{ width: `${t.releasedAverage ?? 0}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Question Analysis */}
          {data.questionAnalysis.length > 0 && (
            <div className="space-y-2.5">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-[#9A9A9A] flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>{tx('Question Analysis (SmartMark)', 'تحليل الأسئلة (SmartMark)')}</span>
              </p>
              <ul className="space-y-2 max-h-[260px] overflow-y-auto pe-1">
                {data.questionAnalysis.slice(0, 10).map((q, idx) => (
                  <li
                    key={`${q.assignmentId}-${q.questionLabel}-${idx}`}
                    className={`rounded-xl border px-3.5 py-2.5 space-y-1 ${
                      q.needsExplanation
                        ? 'bg-[#1B140C] border-[#FFD600]/35'
                        : 'bg-[#161616] border-[#242424]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 text-[12.5px]">
                      <div className="min-w-0">
                        <p className="font-semibold text-white truncate" dir="auto">
                          {q.questionLabel} · {q.assignmentTitle}
                        </p>
                        {q.commonWrongAnswer && (
                          <p className="text-[11px] text-[#B8B8B8] truncate" dir="auto">
                            {tx('Common wrong answer:', 'إجابة خاطئة شائعة:')} {q.commonWrongAnswer}
                          </p>
                        )}
                      </div>
                      <span className="text-[11.5px] font-bold text-[#FFD600] tabular-nums shrink-0">
                        {q.missRatePercent}% {tx('missed', 'خطأ')}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C8C8C] tabular-nums">
                      {q.attempts} {tx('attempts', 'محاولة')}
                      {q.avgScorePercent !== null ? ` · ${tx('Avg', 'المتوسط')} ${q.avgScorePercent}%` : ''}
                      {q.needsExplanation ? ` · ${tx('Needs explanation', 'يحتاج شرحاً')}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Subject Breakdown */}
          {data.subjectBreakdown.length > 0 && (
            <div className="space-y-2">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-[#9A9A9A] flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-[#FFD600]" />
                <span>{tx('Subject Analysis', 'تحليل المواد')}</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {data.subjectBreakdown.map((s) => (
                  <div
                    key={s.subject}
                    className="rounded-xl bg-[#161616] border border-[#242424] px-3 py-2.5 flex items-center justify-between gap-2 text-[12.5px]"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-white truncate" dir="auto">{s.subject}</p>
                      <p className="text-[11px] text-[#8C8C8C] tabular-nums">
                        {s.submissions} {tx('submissions', 'تسليم')}
                      </p>
                    </div>
                    <span className="font-display font-bold text-[#FFD600] tabular-nums shrink-0">
                      {s.releasedAverage !== null ? `${s.releasedAverage}%` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {data.assignmentBreakdown.length === 0 && data.questionAnalysis.length === 0 && (
            <p className="text-[13px] text-[#9A9A9A] text-center py-3">
              {tx(
                'No graded submissions yet. Real class analytics will populate once students submit assignments and exams.',
                'لا توجد تسليمات مصححة بعد. ستظهر التحليلات الفعلية فور تسليم الطلاب للواجبات والامتحانات.',
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
