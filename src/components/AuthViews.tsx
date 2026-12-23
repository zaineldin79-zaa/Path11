import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Check } from 'lucide-react';
import { AuthField } from './AuthField';
import { BackButton } from './BackButton';
import { PathIcon } from './PathIcon';
import { UserAvatarCircle } from './settings/ProfileAvatarUploader';
import {
  checkUsernameAvailability,
  loginAccount,
  logoutAccount,
  registerAccount,
  requestPasswordReset,
  submitPasswordReset,
} from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import {
  DISCOVERY_SOURCE_LABELS,
} from '../lib/personalization';
import {
  formatDurationLocalized,
  formatRoleLabel,
  localizeDiscoverySource,
} from '../lib/i18n';
import { useLanguage } from '../lib/languageContext';

const USERNAME_FORMAT = /^[a-zA-Z0-9]{3,24}$/;
const EMAIL_FORMAT = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

function BackHeader({
  onBack,
  label,
}: {
  onBack: () => void;
  label?: string;
}) {
  return (
    <div className="w-full max-w-[400px] flex items-center justify-between pt-2 pb-4">
      <BackButton onClick={onBack} showLabel label={label} />
    </div>
  );
}

function BrandMarkCompact() {
  return (
    <div className="flex items-center gap-2.5 select-none w-fit" dir="ltr">
      <div className="w-9 h-9 shrink-0">
        <PathIcon
          size="100%"
          transparent
          subtleGlow
          className="w-full h-full block"
          title="PATH logo"
        />
      </div>
      <span className="font-brand-latin font-black text-[18px] tracking-[0.16em] text-white leading-none">
        PATH
      </span>
    </div>
  );
}

export function AuthOptionsView({
  onBackToWelcome,
  onSelectCreate,
  onSelectLogin,
}: {
  onBackToWelcome: () => void;
  onSelectCreate: () => void;
  onSelectLogin: () => void;
}) {
  const { tx } = useLanguage();
  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <BackHeader onBack={onBackToWelcome} />

      <div className="flex-1 flex flex-col items-center justify-center text-center w-full max-w-[380px] py-8">
        <div className="w-[104px] aspect-square flex items-center justify-center">
          <PathIcon
            size="100%"
            transparent
            subtleGlow
            className="w-full h-full block"
            title="PATH logo"
          />
        </div>

        <h1 className="mt-5 ps-[0.16em] font-brand-latin font-black text-[30px] leading-none tracking-[0.16em] text-white select-none" dir="ltr">
          PATH
        </h1>

        <p className="mt-4 text-[15px] leading-[1.6] text-[#A3A3A3] max-w-[30ch]">
          {tx('Your time. Your goals.', 'وقتك. أهدافك.')}{' '}
          <span className="text-[#FFD600]">{tx('Your direction.', 'اتجاهك.')}</span>
        </p>
      </div>

      <div className="w-full max-w-[360px] flex flex-col gap-3.5">
        <button
          type="button"
          onClick={onSelectCreate}
          className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
        >
          {tx('Create Account', 'إنشاء حساب')}
        </button>

        <button
          type="button"
          onClick={onSelectLogin}
          className="w-full min-h-[56px] px-8 rounded-2xl bg-[#151515] hover:bg-[#1E1E1E] active:bg-[#121212] active:scale-[0.98] border border-[#2A2A2A] font-display font-semibold text-[16px] tracking-[0.01em] text-white flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
        >
          {tx('Log In', 'تسجيل الدخول')}
        </button>
      </div>
    </section>
  );
}

export function RegisterView({
  onBack,
  onGoToLogin,
  onSuccess,
}: {
  onBack: () => void;
  onGoToLogin: () => void;
  onSuccess: (user: PublicUser) => void;
}) {
  const { tx } = useLanguage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');

  const [usernameStatus, setUsernameStatus] = useState<{
    state: 'idle' | 'checking' | 'available' | 'taken' | 'invalid';
    message: string | null;
  }>({ state: 'idle', message: null });

  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Live server-side username uniqueness check (debounced)
  useEffect(() => {
    const trimmed = username.trim();
    if (!trimmed) {
      setUsernameStatus({ state: 'idle', message: null });
      return;
    }

    if (trimmed.length < 3) {
      setUsernameStatus({
        state: 'invalid',
        message: tx(
          'Username must be at least 3 characters.',
          'يجب أن يتكون اسم المستخدم من 3 أحرف على الأقل.',
        ),
      });
      return;
    }

    if (!USERNAME_FORMAT.test(trimmed)) {
      setUsernameStatus({
        state: 'invalid',
        message: tx(
          'Use letters and numbers only — no spaces or symbols.',
          'استخدم أحرفاً إنجليزية وأرقاماً فقط دون مسافات أو رموز.',
        ),
      });
      return;
    }

    let cancelled = false;
    setUsernameStatus({
      state: 'checking',
      message: tx('Checking availability…', 'جارٍ التحقق من التوفر…'),
    });

    const timer = window.setTimeout(async () => {
      const result = await checkUsernameAvailability(trimmed);
      if (cancelled) return;
      if (!result.valid) {
        setUsernameStatus({ state: 'invalid', message: result.message });
      } else if (result.available) {
        setUsernameStatus({
          state: 'available',
          message: tx('Username is available.', 'اسم المستخدم متاح.'),
        });
      } else {
        setUsernameStatus({
          state: 'taken',
          message: tx(
            'That username is already taken. Please choose another.',
            'اسم المستخدم مستخدم بالفعل. يرجى اختيار اسم آخر.',
          ),
        });
      }
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [username, tx]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const errors: Record<string, string | null> = {};

    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      errors.username = tx('Please enter a username.', 'يرجى إدخال اسم مستخدم.');
    } else if (!USERNAME_FORMAT.test(trimmedUsername)) {
      errors.username = tx(
        'Use 3–24 letters and numbers only.',
        'استخدم من 3 إلى 24 حرفاً إنجليزياً أو رقماً فقط.',
      );
    } else if (usernameStatus.state === 'taken') {
      errors.username = tx(
        'That username is already taken. Please choose another.',
        'اسم المستخدم مستخدم بالفعل. يرجى اختيار اسم آخر.',
      );
    }

    if (!password) {
      errors.password = tx('Please create a password.', 'يرجى إنشاء كلمة مرور.');
    } else if (password.length < 8) {
      errors.password = tx(
        'Password must be at least 8 characters.',
        'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.',
      );
    }

    if (!confirmPassword) {
      errors.confirmPassword = tx(
        'Please confirm your password.',
        'يرجى تأكيد كلمة المرور.',
      );
    } else if (confirmPassword !== password) {
      errors.confirmPassword = tx(
        'Passwords do not match.',
        'كلمتا المرور غير متطابقتين.',
      );
    }

    const trimmedEmail = recoveryEmail.trim();
    if (trimmedEmail && !EMAIL_FORMAT.test(trimmedEmail)) {
      errors.recoveryEmail = tx(
        'Please enter a valid email address or leave it blank.',
        'يرجى إدخال بريد إلكتروني صحيح أو ترك الحقل فارغاً.',
      );
    }

    setFieldErrors(errors);
    if (Object.values(errors).some(Boolean)) {
      return;
    }

    setIsSubmitting(true);
    const result = await registerAccount({
      username: trimmedUsername,
      password,
      confirmPassword,
      recoveryEmail: trimmedEmail || undefined,
    });
    setIsSubmitting(false);

    if (!result.ok) {
      if (result.field) {
        setFieldErrors((prev) => ({ ...prev, [result.field!]: result.error }));
      } else {
        setFormError(result.error);
      }
      if (result.field === 'username' && result.error.toLowerCase().includes('taken')) {
        setUsernameStatus({ state: 'taken', message: result.error });
      }
      return;
    }

    onSuccess(result.user);
  };

  const usernameError =
    fieldErrors.username ??
    (usernameStatus.state === 'taken' || usernameStatus.state === 'invalid'
      ? usernameStatus.message
      : null);

  const usernameHelper =
    !usernameError && usernameStatus.state === 'available'
      ? usernameStatus.message
      : !usernameError && usernameStatus.state === 'checking'
        ? usernameStatus.message
        : tx(
            'Letters and numbers only. Must be unique.',
            'أحرف إنجليزية وأرقام فقط، ويجب أن يكون فريداً.',
          );

  const usernameHelperTone =
    usernameStatus.state === 'available' ? 'success' : 'muted';

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <BackHeader onBack={onBack} />

      <div className="w-full max-w-[400px] flex-1 flex flex-col justify-center py-6">
        <div className="space-y-6 mb-8 text-start">
          <BrandMarkCompact />
          <div className="space-y-2">
            <h1 className="font-display font-bold text-[28px] leading-[1.18] tracking-[-0.02em] text-white">
              {tx('Create Account', 'إنشاء حساب')}
            </h1>
            <p className="text-[14px] leading-[1.55] text-[#A3A3A3]">
              {tx(
                'Choose a unique username and password to get started.',
                'اختر اسم مستخدم فريداً وكلمة مرور للبدء.',
              )}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <AuthField
            id="register-username"
            label={tx('Username', 'اسم المستخدم')}
            value={username}
            onChange={(val) => {
              setUsername(val);
              setFieldErrors((prev) => ({ ...prev, username: null }));
            }}
            placeholder={tx('e.g. alex24', 'مثال: alex24')}
            autoComplete="username"
            maxLength={24}
            error={usernameError}
            helper={usernameHelper}
            helperTone={usernameHelperTone}
            disabled={isSubmitting}
          />

          <AuthField
            id="register-password"
            label={tx('Password', 'كلمة المرور')}
            type="password"
            value={password}
            onChange={(val) => {
              setPassword(val);
              setFieldErrors((prev) => ({ ...prev, password: null }));
            }}
            placeholder={tx('At least 8 characters', '8 أحرف على الأقل')}
            autoComplete="new-password"
            maxLength={128}
            error={fieldErrors.password}
            helper={
              !fieldErrors.password
                ? tx('Minimum 8 characters.', '8 أحرف على الأقل.')
                : null
            }
            disabled={isSubmitting}
          />

          <AuthField
            id="register-confirm-password"
            label={tx('Confirm Password', 'تأكيد كلمة المرور')}
            type="password"
            value={confirmPassword}
            onChange={(val) => {
              setConfirmPassword(val);
              setFieldErrors((prev) => ({ ...prev, confirmPassword: null }));
            }}
            placeholder={tx('Re-enter your password', 'أعد إدخال كلمة المرور')}
            autoComplete="new-password"
            maxLength={128}
            error={
              fieldErrors.confirmPassword ??
              (confirmPassword.length > 0 && confirmPassword !== password
                ? tx('Passwords do not match.', 'كلمتا المرور غير متطابقتين.')
                : null)
            }
            helper={
              confirmPassword.length > 0 && confirmPassword === password
                ? tx('Passwords match.', 'كلمتا المرور متطابقتان.')
                : null
            }
            helperTone={
              confirmPassword.length > 0 && confirmPassword === password
                ? 'success'
                : 'muted'
            }
            disabled={isSubmitting}
          />

          <AuthField
            id="register-recovery-email"
            label={tx('Recovery Email', 'بريد الاسترداد')}
            optionalLabel={tx('Optional', 'اختياري')}
            type="email"
            value={recoveryEmail}
            onChange={(val) => {
              setRecoveryEmail(val);
              setFieldErrors((prev) => ({ ...prev, recoveryEmail: null }));
            }}
            placeholder="you@example.com"
            autoComplete="email"
            maxLength={254}
            error={fieldErrors.recoveryEmail}
            helper={
              !fieldErrors.recoveryEmail
                ? tx(
                    'Used only for forgotten-password recovery. No verification needed.',
                    'يُستخدم فقط لاسترداد كلمة المرور عند نسيانها. لا يحتاج لتأكيد.',
                  )
                : null
            }
            disabled={isSubmitting}
          />

          {formError && (
            <p className="text-[13px] leading-[1.5] text-[#FF7A7A]" role="alert">
              {formError}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting || usernameStatus.state === 'taken'}
            className="mt-2 w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            {isSubmitting
              ? tx('Creating account…', 'جارٍ إنشاء الحساب…')
              : tx('Create Account', 'إنشاء حساب')}
          </button>
        </form>

        <p className="mt-8 text-center text-[14px] text-[#8C8C8C]">
          {tx('Already have an account?', 'لديك حساب بالفعل؟')}{' '}
          <button
            type="button"
            onClick={onGoToLogin}
            className="text-[#FFD600] hover:underline font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] rounded"
          >
            {tx('Log In', 'تسجيل الدخول')}
          </button>
        </p>
      </div>
    </section>
  );
}

export function LoginView({
  onBack,
  onGoToRegister,
  onGoToForgot,
  onSuccess,
  notice,
}: {
  onBack: () => void;
  onGoToRegister: () => void;
  onGoToForgot: () => void;
  onSuccess: (user: PublicUser) => void;
  notice?: string | null;
}) {
  const { tx, language } = useLanguage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const errors: Record<string, string | null> = {};

    if (!username.trim()) {
      errors.username = tx('Please enter your username.', 'يرجى إدخال اسم المستخدم.');
    }
    if (!password) {
      errors.password = tx('Please enter your password.', 'يرجى إدخال كلمة المرور.');
    }

    setFieldErrors(errors);
    if (Object.values(errors).some(Boolean)) {
      return;
    }

    setIsSubmitting(true);
    const result = await loginAccount({
      username: username.trim(),
      password,
    });
    setIsSubmitting(false);

    if (!result.ok) {
      if (result.field) {
        setFieldErrors((prev) => ({ ...prev, [result.field!]: result.error }));
      } else {
        setFormError(result.error);
      }
      return;
    }

    onSuccess(result.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <BackHeader onBack={onBack} />

      <div className="w-full max-w-[400px] flex-1 flex flex-col justify-center py-6">
        <div className="space-y-6 mb-8 text-start">
          <BrandMarkCompact />
          <div className="space-y-2">
            <h1 className="font-display font-bold text-[28px] leading-[1.18] tracking-[-0.02em] text-white">
              {tx('Log In', 'تسجيل الدخول')}
            </h1>
            <p className="text-[14px] leading-[1.55] text-[#A3A3A3]">
              {tx(
                'Welcome back. Sign in with your username and password.',
                'مرحباً بعودتك. سجّل الدخول باسم المستخدم وكلمة المرور.',
              )}
            </p>
          </div>
        </div>

        {notice && (
          <div className="mb-6 rounded-2xl bg-[#151515] border border-[#2C2C2C] px-4 py-3 text-[13px] leading-[1.5] text-[#FFD600] text-start">
            {notice}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <AuthField
            id="login-username"
            label={tx('Username', 'اسم المستخدم')}
            value={username}
            onChange={(val) => {
              setUsername(val);
              setFieldErrors((prev) => ({ ...prev, username: null }));
            }}
            placeholder={tx('Your username', 'اسم المستخدم')}
            autoComplete="username"
            maxLength={24}
            error={fieldErrors.username}
            disabled={isSubmitting}
          />

          <div className="space-y-2">
            <AuthField
              id="login-password"
              label={tx('Password', 'كلمة المرور')}
              type="password"
              value={password}
              onChange={(val) => {
                setPassword(val);
                setFieldErrors((prev) => ({ ...prev, password: null }));
              }}
              placeholder={tx('Your password', 'كلمة المرور')}
              autoComplete="current-password"
              maxLength={128}
              error={fieldErrors.password}
              disabled={isSubmitting}
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onGoToForgot}
                className="min-h-[36px] text-[13px] font-medium text-[#FFD600] hover:underline cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600]"
              >
                {tx('Forgot Password?', 'نسيت كلمة المرور؟')}
              </button>
            </div>
          </div>

          {formError && (
            <p className="text-[13px] leading-[1.5] text-[#FF7A7A]" role="alert">
              {formError}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            {isSubmitting
              ? tx('Logging in…', 'جارٍ تسجيل الدخول…')
              : tx('Log In', 'تسجيل الدخول')}
          </button>
        </form>

        <p className="mt-8 text-center text-[14px] text-[#8C8C8C]">
          {language === 'ar' ? (
            <>
              جديد في{' '}
              <span className="font-brand-latin font-bold text-white" dir="ltr">
                PATH
              </span>
              ؟{' '}
            </>
          ) : (
            'New to PATH? '
          )}
          <button
            type="button"
            onClick={onGoToRegister}
            className="text-[#FFD600] hover:underline font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] rounded"
          >
            {tx('Create Account', 'إنشاء حساب')}
          </button>
        </p>
      </div>
    </section>
  );
}

export function ForgotPasswordView({
  onBack,
}: {
  onBack: () => void;
}) {
  const { tx } = useLanguage();
  const [identifier, setIdentifier] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<{
    message: string;
    emailDeliveryConfigured: boolean;
  } | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const trimmed = identifier.trim();
    if (!trimmed) {
      setError(
        tx(
          'Please enter your username or recovery email.',
          'يرجى إدخال اسم المستخدم أو بريد الاسترداد.',
        ),
      );
      return;
    }

    setIsSubmitting(true);
    const response = await requestPasswordReset(trimmed);
    setIsSubmitting(false);

    if (!response.ok) {
      setError(response.error);
      return;
    }

    setResult({
      message: response.message,
      emailDeliveryConfigured: response.emailDeliveryConfigured,
    });
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <BackHeader
        onBack={onBack}
        label={tx('Back to Log In', 'العودة لتسجيل الدخول', 'Retour à la connexion')}
      />

      <div className="w-full max-w-[400px] flex-1 flex flex-col justify-center py-6">
        <div className="space-y-6 mb-8 text-start">
          <BrandMarkCompact />
          <div className="space-y-2">
            <h1 className="font-display font-bold text-[28px] leading-[1.18] tracking-[-0.02em] text-white">
              {tx('Forgot Password', 'نسيت كلمة المرور')}
            </h1>
            <p className="text-[14px] leading-[1.55] text-[#A3A3A3]">
              {tx(
                'Enter your username or optional recovery email. If a recovery email is linked, we can send a reset link.',
                'أدخل اسم المستخدم أو بريد الاسترداد الاختياري. إذا كان هناك بريد مرتبط، يمكننا إرسال رابط إعادة التعيين.',
              )}
            </p>
          </div>
        </div>

        {result ? (
          <div className="space-y-6">
            <div className="rounded-2xl bg-[#151515] border border-[#2C2C2C] p-5 space-y-3 text-start">
              <p className="text-[14px] leading-[1.6] text-white" dir="auto">
                {result.message}
              </p>
              {!result.emailDeliveryConfigured && (
                <p className="text-[13px] leading-[1.55] text-[#A3A3A3]">
                  {tx(
                    'Password-reset emails are temporarily unavailable until email delivery is enabled for this app. You can continue using your username and password, and any optional recovery email remains saved on your account.',
                    'رسائل إعادة تعيين كلمة المرور غير متاحة مؤقتاً حتى يتم تفعيل خدمة البريد. يمكنك متابعة استخدام اسم المستخدم وكلمة المرور، وسيبقى بريد الاسترداد محفوظاً في حسابك.',
                  )}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={onBack}
              className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
            >
              {tx('Return to Log In', 'العودة لتسجيل الدخول')}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <AuthField
              id="forgot-identifier"
              label={tx('Username or recovery email', 'اسم المستخدم أو بريد الاسترداد')}
              value={identifier}
              onChange={(val) => {
                setIdentifier(val);
                setError(null);
              }}
              placeholder={tx('Username or email', 'اسم المستخدم أو البريد')}
              autoComplete="username"
              maxLength={254}
              error={error}
              disabled={isSubmitting}
            />

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
            >
              {isSubmitting
                ? tx('Checking…', 'جارٍ التحقق…')
                : tx('Send Reset Link', 'إرسال رابط الاسترداد')}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

export function ResetPasswordView({
  token,
  onDone,
}: {
  token: string;
  onDone: (message: string) => void;
}) {
  const { tx, language } = useLanguage();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | null>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const errors: Record<string, string | null> = {};

    if (password.length < 8) {
      errors.password = tx(
        'Password must be at least 8 characters.',
        'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.',
      );
    }
    if (confirmPassword !== password) {
      errors.confirmPassword = tx(
        'Passwords do not match.',
        'كلمتا المرور غير متطابقتين.',
      );
    }

    setFieldErrors(errors);
    if (Object.values(errors).some(Boolean)) {
      return;
    }

    setIsSubmitting(true);
    const result = await submitPasswordReset({
      token,
      password,
      confirmPassword,
    });
    setIsSubmitting(false);

    if (!result.ok) {
      if (result.field) {
        setFieldErrors((prev) => ({ ...prev, [result.field!]: result.error }));
      } else {
        setFormError(result.error);
      }
      return;
    }

    onDone(result.message);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-center px-6 sm:px-10 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-[400px]">
        <div className="space-y-6 mb-8 text-start">
          <BrandMarkCompact />
          <div className="space-y-2">
            <h1 className="font-display font-bold text-[28px] leading-[1.18] tracking-[-0.02em] text-white">
              {tx('Set a new password', 'تعيين كلمة مرور جديدة')}
            </h1>
            <p className="text-[14px] leading-[1.55] text-[#A3A3A3]">
              {language === 'ar' ? (
                <>
                  اختر كلمة مرور جديدة لحسابك في{' '}
                  <span className="font-brand-latin font-bold text-white" dir="ltr">
                    PATH
                  </span>
                  .
                </>
              ) : (
                'Choose a new password for your PATH account.'
              )}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <AuthField
            id="reset-password"
            label={tx('New Password', 'كلمة المرور الجديدة')}
            type="password"
            value={password}
            onChange={(val) => {
              setPassword(val);
              setFieldErrors((prev) => ({ ...prev, password: null }));
            }}
            placeholder={tx('At least 8 characters', '8 أحرف على الأقل')}
            autoComplete="new-password"
            maxLength={128}
            error={fieldErrors.password}
            disabled={isSubmitting}
          />

          <AuthField
            id="reset-confirm-password"
            label={tx('Confirm New Password', 'تأكيد كلمة المرور الجديدة')}
            type="password"
            value={confirmPassword}
            onChange={(val) => {
              setConfirmPassword(val);
              setFieldErrors((prev) => ({ ...prev, confirmPassword: null }));
            }}
            placeholder={tx('Re-enter your new password', 'أعد إدخال كلمة المرور الجديدة')}
            autoComplete="new-password"
            maxLength={128}
            error={fieldErrors.confirmPassword}
            disabled={isSubmitting}
          />

          {formError && (
            <p className="text-[13px] leading-[1.5] text-[#FF7A7A]" role="alert">
              {formError}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full min-h-[56px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] disabled:opacity-60 font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap cursor-pointer disabled:cursor-not-allowed transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            {isSubmitting
              ? tx('Updating…', 'جارٍ التحديث…')
              : tx('Update Password', 'تحديث كلمة المرور')}
          </button>
        </form>
      </div>
    </section>
  );
}

export function SignedInView({
  user,
  onOpenClassrooms,
  onOpenSettings,
  onEditPersonalization,
  onLogout,
}: {
  user: PublicUser;
  onOpenClassrooms?: () => void;
  onOpenSettings?: () => void;
  onEditPersonalization?: () => void;
  onLogout: () => void;
}) {
  const { language, tx } = useLanguage();
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    await logoutAccount();
    setIsLoggingOut(false);
    onLogout();
  };

  const individualGoalCount = user.personalGoals.filter((g) => g !== 'all').length;

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <div className="flex-1 min-h-[24px]" aria-hidden="true" />

      <div className="flex flex-col items-center text-center w-full max-w-[380px] space-y-6">
        <div className="flex flex-col items-center justify-center">
          {user.avatarUrl ? (
            <UserAvatarCircle
              name={user.displayName || user.username}
              avatarUrl={user.avatarUrl}
              size="lg"
            />
          ) : (
            <div className="w-[96px] aspect-square flex items-center justify-center">
              <PathIcon
                size="100%"
                transparent
                subtleGlow
                className="w-full h-full block"
                title="PATH logo"
              />
            </div>
          )}
        </div>

        <div className="inline-flex items-center gap-2 text-[13px] font-medium text-[#FFD600]">
          <Check className="w-4 h-4" strokeWidth={2.4} />
          <span>{tx('Personalization saved', 'تم حفظ التخصيص')}</span>
        </div>

        <div className="space-y-2">
          <h1 className="font-display font-bold text-[28px] tracking-[-0.02em] text-white path-ltr">
            @{user.username}
          </h1>
          <p className="text-[14px] leading-[1.6] text-[#A3A3A3]">
            {user.userType
              ? `${formatRoleLabel(language, user.userType)} · ${tx('Saved securely', 'محفوظ بأمان')}`
              : tx(
                  'Your PATH account is active and saved securely.',
                  'حسابك في PATH نشط ومحفوظ بأمان.',
                )}
          </p>
        </div>

        {/* Quiet unboxed summary of saved personalization choices */}
        <dl className="w-full border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A] text-start text-[13px]">
          {individualGoalCount > 0 && (
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8C8C8C]">{tx('Goals', 'الأهداف')}</dt>
              <dd className="text-white font-medium text-end tabular-nums">
                {user.personalGoals.includes('all')
                  ? tx('All areas selected', 'تم اختيار جميع المجالات')
                  : language === 'ar'
                    ? `${individualGoalCount} مجالات محددة`
                    : `${individualGoalCount} ${individualGoalCount === 1 ? 'area' : 'areas'} selected`}
              </dd>
            </div>
          )}
          {user.discoverySource && (
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8C8C8C]">{tx('Heard via', 'عرفتنا عبر')}</dt>
              <dd className="text-white font-medium text-end">
                {localizeDiscoverySource(
                  user.discoverySource,
                  DISCOVERY_SOURCE_LABELS[user.discoverySource].replace(/\.$/, ''),
                  language,
                )}
              </dd>
            </div>
          )}
          {user.estimatedScreenTimeMinutes !== null && (
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8C8C8C]">{tx('Daily guess', 'تقديرك اليومي')}</dt>
              <dd className="text-white font-medium text-end tabular-nums">
                {formatDurationLocalized(user.estimatedScreenTimeMinutes, language)}
              </dd>
            </div>
          )}
          {(user.userType === 'student' || user.actualScreenTimeMinutes !== null) && (
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8C8C8C]">{tx('Actual screen time', 'وقت الشاشة الفعلي')}</dt>
              <dd className="text-end tabular-nums">
                {user.actualScreenTimeMinutes !== null ? (
                  <span className="text-[#FFD600] font-semibold">
                    {formatDurationLocalized(user.actualScreenTimeMinutes, language)}
                  </span>
                ) : (
                  <span className="text-[#A3A3A3]">
                    {user.screenTimePermissionStatus === 'denied'
                      ? tx('Permission not granted', 'لم يتم منح الإذن')
                      : user.screenTimePermissionStatus === 'unavailable'
                        ? tx('Requires mobile app', 'يتطلب تطبيق الهاتف')
                        : user.screenTimePermissionStatus === 'skipped'
                          ? tx('Skipped', 'تم التخطّي')
                          : tx('Not checked yet', 'لم يُفحص بعد')}
                  </span>
                )}
              </dd>
            </div>
          )}
        </dl>
      </div>

      <div className="flex-1 min-h-[36px]" aria-hidden="true" />

      <div className="w-full max-w-[380px] flex flex-col gap-3">
        {user.userType === 'teacher' && onOpenClassrooms && (
          <button
            type="button"
            onClick={onOpenClassrooms}
            className="w-full min-h-[54px] px-8 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] font-display font-bold text-[15.5px] text-black flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            {tx('Open Classrooms', 'فتح الفصول')}
          </button>
        )}
        {onEditPersonalization && (
          <button
            type="button"
            onClick={onEditPersonalization}
            className={`w-full min-h-[52px] px-8 rounded-2xl active:scale-[0.98] font-display font-bold text-[15px] flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
              user.userType === 'teacher' && onOpenClassrooms
                ? 'bg-[#151515] hover:bg-[#1E1E1E] border border-[#2A2A2A] text-white'
                : 'bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] text-black'
            }`}
          >
            {tx('Update answers', 'تحديث الإجابات')}
          </button>
        )}
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="w-full min-h-[52px] px-8 rounded-2xl bg-[#151515] hover:bg-[#1E1E1E] border border-[#2A2A2A] active:scale-[0.98] font-display font-semibold text-[15px] text-white flex items-center justify-center whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
          >
            {tx('Settings', 'الإعدادات')}
          </button>
        )}
        <button
          type="button"
          onClick={handleLogout}
          disabled={isLoggingOut}
          className="w-full min-h-[56px] px-8 rounded-2xl bg-[#151515] hover:bg-[#1E1E1E] active:bg-[#121212] active:scale-[0.98] border border-[#2A2A2A] font-display font-semibold text-[16px] text-white flex items-center justify-center whitespace-nowrap cursor-pointer disabled:opacity-60 transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600]"
        >
          {isLoggingOut ? tx('Logging out…', 'جارٍ تسجيل الخروج…') : tx('Log Out', 'تسجيل الخروج')}
        </button>
      </div>
    </section>
  );
}
