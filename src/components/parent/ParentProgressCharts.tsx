import type { ParentProgressData } from '../../lib/parentApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';

export function ResultTrendChart({
  points,
}: {
  points: ParentProgressData['trendPoints'];
}) {
  const { language, tx } = useLanguage();

  if (points.length === 0) {
    return (
      <p className="text-[13px] text-[#8E8E8E] py-8 text-center">
        {tx(
          'Released results will appear here as a progress curve once grades are published.',
          'ستظهر النتائج الصادرة هنا على شكل منحنى تقدم بمجرد نشر الدرجات.',
        )}
      </p>
    );
  }

  const width = 620;
  const height = 210;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const toX = (idx: number) =>
    points.length === 1 ? padL + innerW / 2 : padL + (idx / (points.length - 1)) * innerW;
  const toY = (pct: number) => padT + innerH - (Math.max(0, Math.min(100, pct)) / 100) * innerH;

  const linePath = points
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(pt.percentage).toFixed(1)}`)
    .join(' ');

  const areaPath =
    points.length > 1
      ? `${linePath} L ${toX(points.length - 1).toFixed(1)} ${(padT + innerH).toFixed(1)} L ${toX(0).toFixed(1)} ${(padT + innerH).toFixed(1)} Z`
      : '';

  const yThreshold = toY(50);

  return (
    <div className="w-full overflow-x-auto" dir="ltr">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[320px] h-auto block"
        role="img"
        aria-label={tx('Academic results trend over time', 'منحنى النتائج الدراسية مع الوقت')}
      >
        <defs>
          <linearGradient id="parentTrendFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFD600" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#FFD600" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[0, 50, 100].map((tick) => {
          const y = toY(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke={tick === 50 ? 'rgba(248,113,113,0.35)' : 'rgba(255,255,255,0.08)'}
                strokeDasharray={tick === 50 ? '4 4' : undefined}
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill={tick === 50 ? '#FCA5A5' : '#8E8E8E'}
                className="tabular-nums"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {areaPath && <path d={areaPath} fill="url(#parentTrendFill)" />}
        {points.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="#FFD600"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {points.map((pt, i) => {
          const cx = toX(i);
          const cy = toY(pt.percentage);
          const isLow = pt.percentage < 50;
          return (
            <g key={`${pt.id}-${i}`}>
              <circle
                cx={cx}
                cy={cy}
                r={isLow ? 5 : 4.5}
                fill={isLow ? '#FCA5A5' : '#FFD600'}
                stroke="#0B0B0B"
                strokeWidth="2"
              />
              <title>
                {`${pt.title} (${pt.subject}): ${Math.round(pt.percentage)}%`}
              </title>
            </g>
          );
        })}

        <text
          x={width - padR}
          y={yThreshold - 5}
          textAnchor="end"
          fontSize="9.5"
          fill="#FCA5A5"
        >
          {tx('50% alert line', 'حد التنبيه 50%')}
        </text>

        {points.length > 0 && (
          <>
            <text x={padL} y={height - 10} fontSize="10" fill="#8E8E8E">
              {formatLocalizedDate(points[0].date, language, {
                month: 'short',
                day: 'numeric',
              })}
            </text>
            {points.length > 1 && (
              <text x={width - padR} y={height - 10} textAnchor="end" fontSize="10" fill="#8E8E8E">
                {formatLocalizedDate(points[points.length - 1].date, language, {
                  month: 'short',
                  day: 'numeric',
                })}
              </text>
            )}
          </>
        )}
      </svg>
    </div>
  );
}

export function SubjectProgressBars({
  subjects,
}: {
  subjects: ParentProgressData['subjectBreakdown'];
}) {
  const { language, tx } = useLanguage();

  if (subjects.length === 0) {
    return (
      <p className="text-[13px] text-[#8E8E8E] py-4">
        {tx(
          'No subject averages yet. Averages calculate automatically from released marks.',
          'لا توجد متوسطات للمواد بعد. تُحسب المتوسطات تلقائيًا من الدرجات الصادرة.',
        )}
      </p>
    );
  }

  return (
    <div className="space-y-3.5">
      {subjects.map((sub) => {
        const pct = Math.max(0, Math.min(100, Math.round(sub.averagePercentage)));
        const isLow = pct < 50;
        const countLabel =
          language === 'ar'
            ? sub.gradedCount === 1
              ? 'نتيجة واحدة'
              : sub.gradedCount === 2
                ? 'نتيجتان'
                : sub.gradedCount >= 3 && sub.gradedCount <= 10
                  ? `${sub.gradedCount} نتائج`
                  : `${sub.gradedCount} نتيجة`
            : `${sub.gradedCount} ${sub.gradedCount === 1 ? 'result' : 'results'}`;
        return (
          <div key={sub.subject} className="space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-[13px]">
              <span dir="auto" className="font-medium text-white truncate">{sub.subject}</span>
              <span className="shrink-0 tabular-nums text-[#A3A3A3]">
                <strong className={isLow ? 'text-red-300' : 'text-[#FFD600]'}><span className="path-ltr">{pct}%</span></strong>
                {' · '}
                {countLabel}
              </span>
            </div>
            <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isLow ? 'bg-red-400' : 'bg-[#FFD600]'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
