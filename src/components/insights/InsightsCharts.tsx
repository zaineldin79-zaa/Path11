import type { ComputedSeriesPoint } from '../../lib/insightsData';
import { tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

export function ProgressRing({
  value,
  max,
  size = 76,
  strokeWidth = 6,
  centerLabel,
}: {
  value: number | null;
  max: number;
  size?: number;
  strokeWidth?: number;
  centerLabel: string;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const fraction =
    value === null || max <= 0 ? 0 : Math.max(0, Math.min(1, value / max));
  const offset = circumference * (1 - fraction);

  return (
    <div
      className="relative flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
      dir="ltr"
    >
      <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#222222"
          strokeWidth={strokeWidth}
        />
        {fraction > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#FFD600"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]"
          />
        )}
      </svg>
      <span className="absolute font-display font-bold text-[14px] text-white tabular-nums path-ltr">
        {centerLabel}
      </span>
    </div>
  );
}

export function PeriodBarChart({
  points,
  unit = 'm',
  emptyLabel,
}: {
  points: ComputedSeriesPoint[];
  unit?: string;
  emptyLabel: string;
}) {
  const { language } = useLanguage();
  const numericValues = points
    .map((p) => p.value)
    .filter((v): v is number => v !== null && v > 0);
  const maxVal = numericValues.length > 0 ? Math.max(...numericValues) : 0;

  if (numericValues.length === 0) {
    return (
      <div className="rounded-2xl bg-[#161616] border border-[#242424] px-4 py-6 text-center">
        <p className="text-[13px] text-[#8C8C8C]">{emptyLabel}</p>
      </div>
    );
  }

  const step = points.length > 10 ? Math.ceil(points.length / 6) : 1;

  return (
    <div className="pt-2 space-y-2" dir="ltr">
      <div className="h-[112px] flex items-end gap-1.5 px-1">
        {points.map((point, idx) => {
          const val = point.value ?? 0;
          const heightPct = maxVal > 0 ? Math.max(val > 0 ? 8 : 2, (val / maxVal) * 100) : 2;
          return (
            <div
              key={`${point.dateKey}-${idx}`}
              className="flex-1 h-full flex flex-col items-center justify-end min-w-0"
              title={`${point.label}: ${point.value === null ? tx(language, 'No data', 'لا توجد بيانات') : `${val}${unit}`}`}
            >
              <div
                className={`w-full rounded-t-md transition-[height,background-color] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  val > 0 ? 'bg-[#FFD600]' : 'bg-[#232323]'
                }`}
                style={{ height: `${heightPct}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-1 px-1">
        {points.map((point, idx) => (
          <span
            key={`lbl-${point.dateKey}-${idx}`}
            className={`flex-1 text-center text-[10px] text-[#7D7D7D] truncate ${
              idx % step === 0 || idx === points.length - 1 ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {point.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function TrendLineChart({
  points,
  emptyLabel,
}: {
  points: ComputedSeriesPoint[];
  emptyLabel: string;
}) {
  const { language } = useLanguage();
  const valid = points
    .map((p, idx) => ({ ...p, idx }))
    .filter((p): p is ComputedSeriesPoint & { value: number; idx: number } => p.value !== null);

  if (valid.length < 2) {
    return (
      <div className="rounded-2xl bg-[#161616] border border-[#242424] px-4 py-6 text-center">
        <p className="text-[13px] text-[#8C8C8C]">{emptyLabel}</p>
      </div>
    );
  }

  const width = 320;
  const height = 100;
  const padX = 12;
  const padY = 12;
  const maxVal = Math.max(...valid.map((v) => v.value));
  const minVal = Math.min(...valid.map((v) => v.value));
  const span = Math.max(1, maxVal - minVal);

  const coords = valid.map((p) => {
    const x = padX + (p.idx / Math.max(1, points.length - 1)) * (width - padX * 2);
    const y = height - padY - ((p.value - minVal) / span) * (height - padY * 2);
    return { x, y, label: p.label, value: p.value };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  return (
    <div className="space-y-1.5 pt-2" dir="ltr">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[104px]"
        aria-label={tx(language, 'Trend line chart', 'مخطط الاتجاه الزمني')}
      >
        <path
          d={linePath}
          fill="none"
          stroke="#FFD600"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {coords.map((c, i) => (
          <circle key={i} cx={c.x} cy={c.y} r="3.4" fill="#FFD600" stroke="#080808" strokeWidth="1.5" />
        ))}
      </svg>
      <div className="flex items-center justify-between text-[10.5px] text-[#7D7D7D] px-1">
        <span>{coords[0].label}</span>
        <span>{coords[coords.length - 1].label}</span>
      </div>
    </div>
  );
}
