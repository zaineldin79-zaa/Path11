import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useLanguage } from '../lib/languageContext';

interface AuthFieldProps {
  id: string;
  label: string;
  optionalLabel?: string;
  type?: 'text' | 'password' | 'email';
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  error?: string | null;
  helper?: string | null;
  helperTone?: 'muted' | 'success' | 'warning';
  disabled?: boolean;
  maxLength?: number;
}

export function AuthField({
  id,
  label,
  optionalLabel,
  type = 'text',
  value,
  onChange,
  placeholder,
  autoComplete,
  autoCapitalize = 'none',
  error,
  helper,
  helperTone = 'muted',
  disabled = false,
  maxLength,
}: AuthFieldProps) {
  const { isRtl, tx } = useLanguage();
  const [showPassword, setShowPassword] = useState(false);
  const isPassword = type === 'password';
  const resolvedType = isPassword && showPassword ? 'text' : type;
  const inputSpacingClass = isPassword
    ? isRtl
      ? 'pl-14 pr-4 text-right'
      : 'pl-4 pr-14 text-left'
    : 'ps-4 pe-4 text-start';

  const helperColor =
    helperTone === 'success'
      ? 'text-[#FFD600]'
      : helperTone === 'warning'
        ? 'text-[#FFB347]'
        : 'text-[#8C8C8C]';

  return (
    <div className="space-y-2 text-start">
      <div className="flex items-baseline justify-between gap-2">
        <label
          htmlFor={id}
          className="text-[13px] font-medium text-[#E5E5E5] tracking-[0.01em]"
        >
          {label}
        </label>
        {optionalLabel && (
          <span className="text-[12px] text-[#8C8C8C]">{optionalLabel}</span>
        )}
      </div>

      <div className="relative">
        <input
          id={id}
          type={resolvedType}
          dir="ltr"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoCapitalize={autoCapitalize}
          spellCheck={false}
          disabled={disabled}
          maxLength={maxLength}
          aria-invalid={Boolean(error)}
          aria-describedby={error || helper ? `${id}-hint` : undefined}
          className={`w-full min-h-[54px] rounded-2xl bg-[#121212] ${inputSpacingClass} text-[16px] text-white placeholder:text-[#666666] border transition-colors duration-150 focus:outline-none disabled:opacity-60 ${
            error
              ? 'border-[#FF6B6B] focus:border-[#FF6B6B]'
              : 'border-[#242424] focus:border-[#FFD600]'
          }`}
        />

        {isPassword && (
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={
              showPassword
                ? tx('Hide password', 'إخفاء كلمة المرور')
                : tx('Show password', 'إظهار كلمة المرور')
            }
            className={`absolute z-10 ${
              isRtl ? 'left-1.5' : 'right-1.5'
            } top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#8C8C8C] hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-[#FFD600] cursor-pointer`}
          >
            {showPassword ? (
              <EyeOff className="w-[18px] h-[18px]" strokeWidth={1.9} />
            ) : (
              <Eye className="w-[18px] h-[18px]" strokeWidth={1.9} />
            )}
          </button>
        )}
      </div>

      {(error || helper) && (
        <p
          id={`${id}-hint`}
          className={`text-[12.5px] leading-[1.45] ${
            error ? 'text-[#FF7A7A]' : helperColor
          }`}
        >
          {error ?? helper}
        </p>
      )}
    </div>
  );
}
