import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  KeyRound,
  LogOut,
  MonitorSmartphone,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserX,
} from 'lucide-react';
import type { PublicUser } from '../../lib/authApi';
import {
  changeAccountPassword,
  deleteAccountPermanently,
  fetchActiveSessions,
  revokeOtherSessions,
  revokeSessionById,
  updatePrivacySettings,
  updateProfileSettings,
  updateRecoveryEmail,
} from '../../lib/settingsApi';
import type {
  ActiveSessionItem,
  FriendRequestPrivacy,
  ProfileVisibility,
  SettingsAccountData,
} from '../../lib/settingsApi';
import { fetchFriendsData, unblockUser } from '../../lib/socialApi';
import type { BlockedUserEntry } from '../../lib/socialApi';
import {
  SettingsCard,
  SettingsNotice,
  SettingsToggleRow,
} from './SettingsPrimitives';
import { ProfileAvatarUploader } from './ProfileAvatarUploader';
import {
  formatLocalizedDate,
  formatRoleLabel,
  t,
  tx,
} from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

function formatDateLabel(iso: string, lang: 'en' | 'ar' | 'fr'): string {
  return formatLocalizedDate(iso, lang, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatDateTimeLabel(iso: string, lang: 'en' | 'ar' | 'fr'): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  return new Date(ms).toLocaleString(
    lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : 'en-US',
    {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const INPUT_CLASS =
  'w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0B0B] border border-[#2C2C2C] text-white text-[14.5px] placeholder:text-[#666666] focus:outline-none focus:border-[#FFD600] transition-colors';

const PRIMARY_BTN_CLASS =
  'w-full min-h-[46px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[14.5px] cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed transition-[transform,background-color,opacity]';

const SECONDARY_BTN_CLASS =
  'w-full min-h-[44px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#232323] border border-[#2D2D2D] text-white text-[13.5px] font-medium cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed transition-colors';

export function AccountProfilePanel({
  account,
  emailDeliveryConfigured,
  onAccountUpdated,
  onEditPersonalization,
  onAccountDeleted,
  initialFocusPassword,
}: {
  account: SettingsAccountData;
  emailDeliveryConfigured: boolean;
  onAccountUpdated: (user: PublicUser, recoveryEmail: string | null) => void;
  onEditPersonalization: () => void;
  onAccountDeleted: () => void;
  initialFocusPassword?: boolean;
}) {
  const { language } = useLanguage();
  // Profile info
  const [displayName, setDisplayName] = useState(account.displayName || account.username);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileNotice, setProfileNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  // Recovery email
  const [recoveryEmail, setRecoveryEmail] = useState(account.recoveryEmail ?? '');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailNotice, setEmailNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  // Password change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwNotice, setPwNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  // Account deletion (strict two-step)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deletePhrase, setDeletePhrase] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(account.displayName || account.username);
    setRecoveryEmail(account.recoveryEmail ?? '');
  }, [account.displayName, account.username, account.recoveryEmail]);

  useEffect(() => {
    if (initialFocusPassword) {
      const el = document.getElementById('settings-password-section');
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [initialFocusPassword]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileNotice(null);
    setProfileBusy(true);
    const res = await updateProfileSettings({ displayName: displayName.trim() });
    setProfileBusy(false);
    if (!res.ok) {
      setProfileNotice({ tone: 'error', message: res.error });
      return;
    }
    onAccountUpdated(res.user, res.recoveryEmail);
    setProfileNotice({ tone: 'success', message: tx(language, 'Display name saved.', 'تم حفظ الاسم المعروض.') });
  };

  const handleSaveRecoveryEmail = async (e: FormEvent) => {
    e.preventDefault();
    setEmailNotice(null);
    if (!emailPassword) {
      setEmailNotice({
        tone: 'error',
        message: tx(language, 'Enter your current password to confirm this change.', 'أدخل كلمة المرور الحالية لتأكيد التغيير.'),
      });
      return;
    }
    setEmailBusy(true);
    const res = await updateRecoveryEmail({
      recoveryEmail: recoveryEmail.trim(),
      currentPassword: emailPassword,
    });
    setEmailBusy(false);
    if (!res.ok) {
      setEmailNotice({ tone: 'error', message: res.error });
      return;
    }
    setEmailPassword('');
    onAccountUpdated(res.user, res.recoveryEmail);
    setEmailNotice({
      tone: 'success',
      message: res.recoveryEmail
        ? tx(language, 'Optional recovery email updated.', 'تم تحديث بريد الاسترداد الاختياري.')
        : tx(language, 'Optional recovery email removed.', 'تم حذف بريد الاسترداد الاختياري.'),
    });
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwNotice(null);
    if (newPassword.length < 8) {
      setPwNotice({ tone: 'error', message: tx(language, 'New password must be at least 8 characters.', 'يجب أن تتكون كلمة المرور الجديدة من 8 أحرف على الأقل.') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwNotice({ tone: 'error', message: tx(language, 'New passwords do not match.', 'كلمتا المرور غير متطابقتين.') });
      return;
    }
    setPwBusy(true);
    const res = await changeAccountPassword({
      currentPassword,
      newPassword,
      confirmPassword,
    });
    setPwBusy(false);
    if (!res.ok) {
      setPwNotice({ tone: 'error', message: res.error });
      return;
    }
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPwNotice({
      tone: 'success',
      message:
        res.revokedOtherSessions > 0
          ? tx(
              language,
              `Password updated. ${res.revokedOtherSessions} other active ${res.revokedOtherSessions === 1 ? 'session was' : 'sessions were'} signed out.`,
              `تم تحديث كلمة المرور. وتم تسجيل الخروج من ${res.revokedOtherSessions} جلسات نشطة أخرى.`,
            )
          : tx(language, 'Password updated securely.', 'تم تحديث كلمة المرور بأمان.'),
    });
  };

  const handleDeleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    setDeleteError(null);
    if (deletePhrase.trim() !== 'DELETE') {
      setDeleteError(tx(language, 'Type DELETE exactly to confirm permanent account deletion.', 'اكتب DELETE بالضبط لتأكيد حذف الحساب نهائيًا.'));
      return;
    }
    if (!deletePassword) {
      setDeleteError(tx(language, 'Enter your current password to continue.', 'أدخل كلمة المرور الحالية للمتابعة.'));
      return;
    }
    setDeleteBusy(true);
    const res = await deleteAccountPermanently({
      currentPassword: deletePassword,
      confirmation: deletePhrase.trim(),
    });
    setDeleteBusy(false);
    if (!res.ok) {
      setDeleteError(res.error);
      return;
    }
    onAccountDeleted();
  };

  return (
    <div className="space-y-4">
      {/* Account Summary */}
      <SettingsCard
        title={tx(language, 'Account information', 'معلومات الحساب')}
        description={tx(language, 'Saved securely with your PATH account.', 'محفوظة بأمان ضمن حساب PATH الخاص بك.')}
      >
        <dl className="divide-y divide-[#1C1C1C] text-[14px]">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx(language, 'Username', 'اسم المستخدم')}</dt>
            <dd className="path-ltr text-white font-semibold">@{account.username}</dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx(language, 'Role', 'الدور')}</dt>
            <dd className="text-[#FFD600] font-semibold">
              {formatRoleLabel(language, account.userType)}
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx(language, 'Joined', 'تاريخ الانضمام')}</dt>
            <dd className="text-[#E5E5E5] tabular-nums">{formatDateLabel(account.createdAt, language)}</dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx(language, 'Recovery email', 'بريد الاسترداد')}</dt>
            <dd className="text-[#E5E5E5] truncate max-w-[200px]" dir={account.recoveryEmail ? 'ltr' : undefined}>
              {account.recoveryEmail ? account.recoveryEmail : tx(language, 'Not added', 'غير مضاف')}
            </dd>
          </div>
        </dl>
      </SettingsCard>

      {/* Personal info & profile editing */}
      <SettingsCard
        title={tx(language, 'Personal information', 'المعلومات الشخصية')}
        description={tx(
          language,
          'Customize your profile picture and how your name appears to classmates and friends.',
          'خصّص صورتك الشخصية وطريقة ظهور اسمك للزملاء والأصدقاء.',
        )}
      >
        <div className="p-4">
          <ProfileAvatarUploader
            user={account}
            onUpdated={(updatedUser, nextRecoveryEmail) =>
              onAccountUpdated(updatedUser, nextRecoveryEmail)
            }
          />
        </div>
        <form onSubmit={handleSaveProfile} className="p-4 space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="settings-display-name" className="text-[12.5px] text-[#A3A3A3]">
              {tx(language, 'Display name', 'الاسم المعروض')}
            </label>
            <input
              id="settings-display-name"
              type="text"
              dir="auto"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={40}
              placeholder={account.username}
              className={INPUT_CLASS}
            />
          </div>
          {profileNotice && (
            <SettingsNotice tone={profileNotice.tone} message={profileNotice.message} />
          )}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button type="submit" disabled={profileBusy} className={PRIMARY_BTN_CLASS}>
              {profileBusy ? t(language, 'saving') : tx(language, 'Save profile', 'حفظ الملف')}
            </button>
            <button
              type="button"
              onClick={onEditPersonalization}
              className={SECONDARY_BTN_CLASS}
            >
              {tx(language, 'Edit goals & profile answers', 'تعديل الأهداف وإجابات التخصيص')}
            </button>
          </div>
        </form>
      </SettingsCard>

      {/* Optional recovery email */}
      <SettingsCard
        title={tx(language, 'Optional recovery email', 'بريد الاسترداد الاختياري')}
        description={tx(
          language,
          'Used only for password recovery when email delivery is enabled. Leave blank to remove.',
          'يُستخدم فقط لاستعادة كلمة المرور عند تفعيل إرسال البريد. اتركه فارغًا لإزالته.',
        )}
      >
        <form onSubmit={handleSaveRecoveryEmail} className="p-4 space-y-3">
          {!emailDeliveryConfigured && (
            <SettingsNotice
              tone="info"
              message={tx(
                language,
                'Password-reset email delivery is currently turned off in this environment. You can still save or remove your optional recovery email.',
                'إرسال بريد إعادة تعيين كلمة المرور معطّل حاليًا في هذه البيئة. لا يزال بإمكانك حفظ بريد الاسترداد الاختياري أو حذفه.',
              )}
            />
          )}
          <div className="space-y-1.5">
            <label htmlFor="settings-recovery-email" className="text-[12.5px] text-[#A3A3A3]">
              {tx(language, 'Recovery email', 'بريد الاسترداد')}
            </label>
            <input
              id="settings-recovery-email"
              type="email"
              dir="ltr"
              value={recoveryEmail}
              onChange={(e) => setRecoveryEmail(e.target.value)}
              placeholder="name@example.com"
              maxLength={254}
              autoComplete="email"
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="settings-email-password" className="text-[12.5px] text-[#A3A3A3]">
              {tx(language, 'Current password (required to save)', 'كلمة المرور الحالية (مطلوبة للحفظ)')}
            </label>
            <input
              id="settings-email-password"
              type="password"
              dir="ltr"
              value={emailPassword}
              onChange={(e) => setEmailPassword(e.target.value)}
              placeholder={tx(language, 'Enter current password', 'أدخل كلمة المرور الحالية')}
              autoComplete="current-password"
              className={INPUT_CLASS}
            />
          </div>
          {emailNotice && (
            <SettingsNotice tone={emailNotice.tone} message={emailNotice.message} />
          )}
          <button type="submit" disabled={emailBusy} className={PRIMARY_BTN_CLASS}>
            {emailBusy ? t(language, 'saving') : tx(language, 'Update recovery email', 'تحديث بريد الاسترداد')}
          </button>
        </form>
      </SettingsCard>

      {/* Password change */}
      <div id="settings-password-section">
        <SettingsCard
          title={tx(language, 'Change password', 'تغيير كلمة المرور')}
          description={tx(
            language,
            'Updating your password automatically signs out all other active sessions.',
            'يؤدي تحديث كلمة المرور تلقائيًا إلى تسجيل الخروج من جميع الجلسات النشطة الأخرى.',
          )}
        >
          <form onSubmit={handleChangePassword} className="p-4 space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="settings-cur-pw" className="text-[12.5px] text-[#A3A3A3]">
                {tx(language, 'Current password', 'كلمة المرور الحالية')}
              </label>
              <input
                id="settings-cur-pw"
                type="password"
                dir="ltr"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="settings-new-pw" className="text-[12.5px] text-[#A3A3A3]">
                {tx(language, 'New password', 'كلمة المرور الجديدة')}
              </label>
              <input
                id="settings-new-pw"
                type="password"
                dir="ltr"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={tx(language, 'At least 8 characters', '8 أحرف على الأقل')}
                autoComplete="new-password"
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="settings-confirm-pw" className="text-[12.5px] text-[#A3A3A3]">
                {tx(language, 'Confirm new password', 'تأكيد كلمة المرور الجديدة')}
              </label>
              <input
                id="settings-confirm-pw"
                type="password"
                dir="ltr"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                className={INPUT_CLASS}
              />
            </div>
            {pwNotice && <SettingsNotice tone={pwNotice.tone} message={pwNotice.message} />}
            <button type="submit" disabled={pwBusy} className={PRIMARY_BTN_CLASS}>
              <span className="inline-flex items-center justify-center gap-2">
                <KeyRound className="w-4 h-4" strokeWidth={2.2} />
                {pwBusy ? tx(language, 'Updating…', 'جارٍ التحديث…') : tx(language, 'Update password', 'تحديث كلمة المرور')}
              </span>
            </button>
          </form>
        </SettingsCard>
      </div>

      {/* Secure Account Deletion */}
      <SettingsCard
        title={tx(language, 'Delete account', 'حذف الحساب')}
        description={tx(
          language,
          'Permanently remove your account, planner history, preferences, and sessions. This cannot be undone.',
          'حذف حسابك وسجل المخطط والتفضيلات والجلسات نهائيًا. لا يمكن التراجع عن هذا الإجراء.',
        )}
      >
        <div className="p-4 space-y-3">
          {!showDeleteConfirm ? (
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setShowDeleteConfirm(true);
              }}
              className="w-full min-h-[46px] px-4 rounded-xl bg-[#1D1111] hover:bg-[#291515] border border-[#4D2424] text-[#FF8C8C] font-semibold text-[14px] flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <Trash2 className="w-4 h-4" strokeWidth={2} />
              {tx(language, 'Request account deletion', 'طلب حذف الحساب')}
            </button>
          ) : (
            <form onSubmit={handleDeleteAccount} className="space-y-3">
              <div className="flex items-start gap-2.5 rounded-xl bg-[#221212] border border-[#4D2424] p-3 text-[12.5px] leading-[1.5] text-[#FFAAAA]">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                <p>
                  {tx(
                    language,
                    'To prevent accidental deletion, confirm with your current password and type ',
                    'لمنع الحذف غير المقصود، أكّد بكلمة المرور الحالية واكتب ',
                  )}
                  <strong className="text-white path-ltr">DELETE</strong>
                  {tx(language, ' below.', ' أدناه.')}
                </p>
              </div>
              <input
                type="password"
                dir="ltr"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder={tx(language, 'Current password', 'كلمة المرور الحالية')}
                autoComplete="current-password"
                className={INPUT_CLASS}
              />
              <input
                type="text"
                dir="ltr"
                value={deletePhrase}
                onChange={(e) => setDeletePhrase(e.target.value)}
                placeholder={tx(language, 'Type DELETE to confirm', 'اكتب DELETE للتأكيد')}
                autoComplete="off"
                className={INPUT_CLASS}
              />
              {deleteError && <SettingsNotice tone="error" message={deleteError} />}
              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="submit"
                  disabled={deleteBusy || deletePhrase.trim() !== 'DELETE'}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-[#C62828] hover:bg-[#B71C1C] disabled:opacity-45 text-white font-display font-bold text-[14px] cursor-pointer disabled:cursor-not-allowed transition-colors"
                >
                  {deleteBusy ? tx(language, 'Deleting…', 'جارٍ الحذف…') : tx(language, 'Permanently delete account', 'حذف الحساب نهائيًا')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDeleteConfirm(false);
                    setDeletePassword('');
                    setDeletePhrase('');
                    setDeleteError(null);
                  }}
                  className={SECONDARY_BTN_CLASS}
                >
                  {t(language, 'cancel')}
                </button>
              </div>
            </form>
          )}
        </div>
      </SettingsCard>
    </div>
  );
}

export function PrivacySecurityPanel({
  account,
  onAccountUpdated,
  onJumpToPassword,
}: {
  account: SettingsAccountData;
  onAccountUpdated: (user: PublicUser, recoveryEmail: string | null) => void;
  onJumpToPassword: () => void;
}) {
  const { language } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const [blockedUsers, setBlockedUsers] = useState<BlockedUserEntry[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(true);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionBusyId, setSessionBusyId] = useState<string | null>(null);
  const [revokeAllBusy, setRevokeAllBusy] = useState(false);

  const profileVisibility: ProfileVisibility = account.profileVisibility ?? 'everyone';
  const friendRequestPrivacy: FriendRequestPrivacy = account.friendRequestPrivacy ?? 'everyone';

  const loadSecurityLists = useCallback(async () => {
    setBlockedLoading(true);
    setSessionsLoading(true);
    const [friendsRes, sessionsRes] = await Promise.all([
      fetchFriendsData(),
      fetchActiveSessions(),
    ]);
    if (friendsRes.ok) setBlockedUsers(friendsRes.blockedUsers);
    setBlockedLoading(false);
    if (sessionsRes.ok) setSessions(sessionsRes.sessions);
    setSessionsLoading(false);
  }, []);

  useEffect(() => {
    void loadSecurityLists();
  }, [loadSecurityLists]);

  const patchPrivacy = async (patch: {
    profileVisibility?: ProfileVisibility;
    friendRequestPrivacy?: FriendRequestPrivacy;
    searchVisible?: boolean;
    globalLeaderboardVisible?: boolean;
  }) => {
    setSaving(true);
    setNotice(null);
    const res = await updatePrivacySettings(patch);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onAccountUpdated(res.user, account.recoveryEmail);
    setNotice({ tone: 'success', message: tx(language, 'Privacy setting saved.', 'تم حفظ إعداد الخصوصية.') });
  };

  const handleUnblock = async (targetUserId: string) => {
    setUnblockingId(targetUserId);
    const res = await unblockUser(targetUserId);
    setUnblockingId(null);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setBlockedUsers((prev) => prev.filter((u) => u.id !== targetUserId));
    setNotice({ tone: 'success', message: tx(language, 'User unblocked.', 'تم إلغاء حظر المستخدم.') });
  };

  const handleRevokeSession = async (sessionId: string) => {
    setSessionBusyId(sessionId);
    const res = await revokeSessionById(sessionId);
    setSessionBusyId(null);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
    setNotice({ tone: 'success', message: tx(language, 'Session signed out.', 'تم تسجيل الخروج من الجلسة.') });
  };

  const handleRevokeOthers = async () => {
    setRevokeAllBusy(true);
    const res = await revokeOtherSessions();
    setRevokeAllBusy(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setSessions((prev) => prev.filter((s) => s.isCurrent));
    setNotice({
      tone: 'success',
      message:
        res.revokedCount > 0
          ? tx(
              language,
              `Signed out ${res.revokedCount} other ${res.revokedCount === 1 ? 'session' : 'sessions'}.`,
              `تم تسجيل الخروج من ${res.revokedCount} جلسات أخرى.`,
            )
          : tx(language, 'No other active sessions found.', 'لا توجد جلسات نشطة أخرى.'),
    });
  };

  const hasOtherSessions = sessions.some((s) => !s.isCurrent);

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx(language, 'Profile & visibility', 'الملف الشخصي والظهور')}
        description={tx(
          language,
          'Private account details like your recovery email and password are never shared.',
          'لا تتم مشاركة تفاصيل حسابك الخاصة مثل بريد الاسترداد وكلمة المرور أبدًا.',
        )}
      >
        <div className="px-4 py-3.5 space-y-2.5">
          <div>
            <p className="text-[14.5px] font-medium text-white">
              {tx(language, 'Profile visibility', 'ظهور الملف الشخصي')}
            </p>
            <p className="text-[12.5px] text-[#8F8F8F]">
              {tx(language, 'Control who can discover your profile card.', 'تحكّم في من يمكنه رؤية بطاقة ملفك الشخصي.')}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['everyone', tx(language, 'Everyone', 'الجميع')],
                ['friends', tx(language, 'Friends', 'الأصدقاء')],
                ['private', tx(language, 'Private', 'خاص')],
              ] as Array<[ProfileVisibility, string]>
            ).map(([value, label]) => {
              const active = profileVisibility === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={saving}
                  onClick={() => void patchPrivacy({ profileVisibility: value })}
                  className={`min-h-[40px] px-2 rounded-xl text-[13px] font-semibold border cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#FFD600] text-black border-[#FFD600]'
                      : 'bg-[#171717] text-[#CFCFCF] border-[#292929] hover:border-[#3D3D3D]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <SettingsToggleRow
          title={tx(language, 'Appear in username search', 'الظهور في البحث باسم المستخدم')}
          description={tx(
            language,
            'Allow other PATH users to find you by your unique @username.',
            'اسمح لمستخدمي PATH الآخرين بالعثور عليك عبر اسم المستخدم @username الخاص بك.',
          )}
          checked={account.searchVisible !== false}
          disabled={saving}
          onChange={(next) => void patchPrivacy({ searchVisible: next })}
        />

        <SettingsToggleRow
          title={tx(language, 'Global leaderboard visibility', 'الظهور في لوحة المتصدرين العالمية')}
          description={tx(
            language,
            'Opt in to appear in the Global leaderboard ranking.',
            'اختر الظهور في تصنيف لوحة المتصدرين العالمية.',
          )}
          checked={account.globalLeaderboardVisible === true}
          disabled={saving}
          onChange={(next) => void patchPrivacy({ globalLeaderboardVisible: next })}
        />

        <SettingsToggleRow
          title={tx(language, 'Allow incoming friend requests', 'السماح بطلبات الصداقة الواردة')}
          description={tx(
            language,
            'When turned off, new friend requests to your account are blocked.',
            'عند إيقافه، تُحظر طلبات الصداقة الجديدة إلى حسابك.',
          )}
          checked={friendRequestPrivacy === 'everyone'}
          disabled={saving}
          onChange={(next) =>
            void patchPrivacy({ friendRequestPrivacy: next ? 'everyone' : 'nobody' })
          }
        />
      </SettingsCard>

      <SettingsCard
        title={tx(language, 'Password security', 'أمان كلمة المرور')}
        description={tx(
          language,
          'Use a strong unique password and update it if you ever suspect unauthorized access.',
          'استخدم كلمة مرور قوية وفريدة وحدّثها فور الاشتباه بأي دخول غير مصرح به.',
        )}
      >
        <div className="p-4">
          <button type="button" onClick={onJumpToPassword} className={SECONDARY_BTN_CLASS}>
            <span className="inline-flex items-center justify-center gap-2">
              <KeyRound className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
              {tx(language, 'Change password', 'تغيير كلمة المرور')}
            </span>
          </button>
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx(language, 'Blocked users', 'المستخدمون المحظورون')}
        description={tx(
          language,
          'Blocked users cannot send you friend requests or appear in your searches.',
          'لا يمكن للمستخدمين المحظورين إرسال طلبات صداقة أو الظهور في نتائج البحث.',
        )}
      >
        {blockedLoading ? (
          <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
            {tx(language, 'Loading blocked users…', 'جارٍ تحميل قائمة المحظورين…')}
          </p>
        ) : blockedUsers.length === 0 ? (
          <div className="px-4 py-4 flex items-center gap-2.5 text-[13.5px] text-[#8F8F8F]">
            <UserCheck className="w-4 h-4 text-[#FFD600]" strokeWidth={2} />
            <span>{tx(language, 'You have not blocked anyone.', 'لم تقم بحظر أي مستخدم.')}</span>
          </div>
        ) : (
          blockedUsers.map((entry) => (
            <div key={entry.id} className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[14.5px] font-medium text-white truncate" dir="auto">
                  {entry.displayName}
                </p>
                <p className="text-[12.5px] text-[#8F8F8F] truncate path-ltr">@{entry.username}</p>
              </div>
              <button
                type="button"
                disabled={unblockingId === entry.id}
                onClick={() => void handleUnblock(entry.id)}
                className="min-h-[36px] px-3 rounded-lg bg-[#1A1A1A] hover:bg-[#262626] border border-[#2F2F2F] text-[12.5px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <UserX className="w-3.5 h-3.5" strokeWidth={2} />
                {unblockingId === entry.id
                  ? tx(language, 'Unblocking…', 'جارٍ إلغاء الحظر…')
                  : tx(language, 'Unblock', 'إلغاء الحظر')}
              </button>
            </div>
          ))
        )}
      </SettingsCard>

      <SettingsCard
        title={tx(language, 'Active sessions', 'الجلسات النشطة')}
        description={tx(
          language,
          'Devices currently signed in to your PATH account.',
          'الأجهزة المسجَّلة دخولها حاليًا إلى حساب PATH الخاص بك.',
        )}
      >
        {sessionsLoading ? (
          <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
            {tx(language, 'Loading active sessions…', 'جارٍ تحميل الجلسات النشطة…')}
          </p>
        ) : sessions.length === 0 ? (
          <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
            {tx(language, 'No active sessions found.', 'لا توجد جلسات نشطة.')}
          </p>
        ) : (
          <>
            {sessions.map((session) => (
              <div
                key={session.sessionId}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <MonitorSmartphone
                    className={`w-4.5 h-4.5 mt-0.5 shrink-0 ${
                      session.isCurrent ? 'text-[#FFD600]' : 'text-[#8F8F8F]'
                    }`}
                    strokeWidth={2}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-[14px] font-medium text-white truncate" dir="auto">
                        {session.deviceLabel}
                      </p>
                      {session.isCurrent && (
                        <span className="text-[11px] font-semibold text-[#FFD600]">
                          {tx(language, 'This device', 'هذا الجهاز')}
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-[#8F8F8F]">
                      {tx(language, 'Last active', 'آخر نشاط')} {formatDateTimeLabel(session.lastActiveAt, language)}
                    </p>
                  </div>
                </div>
                {!session.isCurrent && (
                  <button
                    type="button"
                    disabled={sessionBusyId === session.sessionId}
                    onClick={() => void handleRevokeSession(session.sessionId)}
                    className="min-h-[34px] px-3 rounded-lg bg-[#1A1A1A] hover:bg-[#262626] border border-[#2F2F2F] text-[12px] font-semibold text-[#FF9A9A] cursor-pointer disabled:opacity-50"
                  >
                    {sessionBusyId === session.sessionId
                      ? tx(language, 'Signing out…', 'جارٍ الخروج…')
                      : tx(language, 'Sign out', 'تسجيل الخروج')}
                  </button>
                )}
              </div>
            ))}
            {hasOtherSessions && (
              <div className="p-4">
                <button
                  type="button"
                  disabled={revokeAllBusy}
                  onClick={() => void handleRevokeOthers()}
                  className={SECONDARY_BTN_CLASS}
                >
                  <span className="inline-flex items-center justify-center gap-2">
                    <LogOut className="w-4 h-4 text-[#FF9A9A] rtl:rotate-180" strokeWidth={2} />
                    {revokeAllBusy
                      ? tx(language, 'Signing out…', 'جارٍ الخروج…')
                      : tx(language, 'Sign out all other sessions', 'تسجيل الخروج من جميع الجلسات الأخرى')}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </SettingsCard>
    </div>
  );
}
