import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { playPathSound } from '../../lib/pathAudio';

export function SettingsSwitch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        playPathSound('ui_click');
        onChange(!checked);
      }}
      className={`relative shrink-0 w-12 h-7 rounded-full border transition-[background-color,border-color,opacity] duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
        checked
          ? 'bg-[#FFD600] border-[#FFD600]'
          : 'bg-[#1D1D1D] border-[#303030] hover:border-[#424242]'
      }`}
    >
      <span
        className={`block w-5 h-5 rounded-full transition-transform duration-150 ${
          checked
            ? 'bg-black translate-x-[22px] rtl:-translate-x-[22px]'
            : 'bg-[#BDBDBD] translate-x-[3px] rtl:-translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function SettingsCard({
  title,
  description,
  children,
}: {
  title?: ReactNode;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl bg-[#111111] border border-[#232323] overflow-hidden">
      {(title || description) && (
        <div className="px-4 pt-4 pb-3 border-b border-[#1D1D1D]">
          {title && (
            <h2 className="font-display font-bold text-[15px] text-white leading-tight">
              {title}
            </h2>
          )}
          {description && (
            <p className="mt-1 text-[12.5px] leading-[1.45] text-[#8F8F8F]">
              {description}
            </p>
          )}
        </div>
      )}
      <div className="divide-y divide-[#1C1C1C]">{children}</div>
    </section>
  );
}

export function SettingsToggleRow({
  title,
  description,
  checked,
  disabled,
  badge,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  badge?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="px-4 py-3.5 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-[14.5px] font-medium text-white leading-snug">{title}</p>
          {badge && (
            <span className="text-[11px] font-semibold text-[#FFD600]">{badge}</span>
          )}
        </div>
        {description && (
          <p className="mt-0.5 text-[12.5px] leading-[1.45] text-[#8F8F8F]">
            {description}
          </p>
        )}
      </div>
      <SettingsSwitch
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        label={title}
      />
    </div>
  );
}

export function SettingsActionRow({
  icon,
  title,
  description,
  value,
  danger,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  value?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-start hover:bg-[#161616] active:bg-[#1A1A1A] cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#FFD600]"
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div
          className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center border ${
            danger
              ? 'bg-[#1D1212] border-[#3E2020] text-[#FF7A7A]'
              : 'bg-[#171717] border-[#262626] text-[#FFD600]'
          }`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <p
            className={`text-[15px] font-semibold leading-snug ${
              danger ? 'text-[#FF8C8C]' : 'text-white'
            }`}
          >
            {title}
          </p>
          {description && (
            <p className="mt-0.5 text-[12.5px] leading-[1.4] text-[#8F8F8F] line-clamp-2">
              {description}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {value && (
          <span className="text-[12.5px] text-[#9A9A9A] max-w-[110px] truncate">
            {value}
          </span>
        )}
        <ChevronRight
          className={`w-4 h-4 rtl:rotate-180 ${
            danger ? 'text-[#FF7A7A]/70' : 'text-[#666666]'
          }`}
          strokeWidth={2}
        />
      </div>
    </button>
  );
}

export function SettingsNotice({
  tone,
  message,
}: {
  tone: 'error' | 'success' | 'info';
  message: string;
}) {
  const styles =
    tone === 'error'
      ? 'bg-[#221212] border-[#4A2323] text-[#FF9A9A]'
      : tone === 'success'
        ? 'bg-[#17160C] border-[#4A4114] text-[#FFE26A]'
        : 'bg-[#141414] border-[#292929] text-[#CFCFCF]';

  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-xl border px-3.5 py-2.5 text-[13px] leading-[1.45] ${styles}`}
    >
      {message}
    </p>
  );
}
