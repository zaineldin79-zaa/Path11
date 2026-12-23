import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BookOpen,
  CalendarClock,
  CheckSquare,
  ClipboardCheck,
  DatabaseBackup,
  Globe,
  HelpCircle,
  Lock,
  LogOut,
  Palette,
  QrCode,
  Shield,
  Sparkles,
  Timer,
  Trophy,
  User,
  Users,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { logoutAccount } from '../../lib/authApi';
import type { PublicUser } from '../../lib/authApi';
import { formatRoleLabel, t, tx } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';
import type { NotificationPreferences } from '../../lib/notificationsApi';
import {
  applyAllUserSettings,
  fetchSettingsBundle,
} from '../../lib/settingsApi';
import { useVoltActionRefresh } from '../../lib/voltApi';
import type {
  AppLanguage,
  SettingsAccountData,
  UserSettingsData,
} from '../../lib/settingsApi';
import { SettingsActionRow, SettingsCard, SettingsNotice } from './SettingsPrimitives';
import { UserAvatarCircle } from './ProfileAvatarUploader';
import {
  AccountProfilePanel,
  PrivacySecurityPanel,
} from './SettingsAccountSecurityPanels';
import {
  AppearanceSettingsPanel,
  HelpSupportPanel,
  LanguageSettingsPanel,
  NotificationsSettingsPanel,
  PathLockSettingsPanel,
  PlannerPreferencesPanel,
} from './SettingsExperiencePanels';
import {
  FocusTimerSettingsPanel,
  ParentAlertsAchievementsPanel,
  ParentAssignmentsExamsPanel,
  ParentConnectionsSettingsPanel,
  StudentAssignmentsSettingsPanel,
  StudentChallengesSummitPanel,
  TeacherAssignmentsSettingsPanel,
  TeacherClassroomsSummitPanel,
  TeacherSmartMarkSettingsPanel,
  VoltSettingsPanel,
} from './SettingsRolePanels';
import { SoundHapticsSettingsPanel } from './SettingsSoundPanel';
import { DataBackupPanel } from './DataBackupPanel';

type SettingsSection =
  | 'main'
  | 'account'
  | 'notifications'
  | 'privacy'
  | 'path_lock'
  | 'planner'
  | 'focus_timer'
  | 'challenges_summit'
  | 'student_assignments'
  | 'teacher_assignments'
  | 'teacher_smartmark'
  | 'teacher_classrooms'
  | 'parent_alerts'
  | 'parent_assignments'
  | 'parent_children'
  | 'parent_qr'
  | 'volt'
  | 'sound'
  | 'backup'
  | 'appearance'
  | 'language'
  | 'help';

interface SettingsViewProps {
  user: PublicUser;
  initialSection?: string;
  onClose: () => void;
  onUserUpdated: (user: PublicUser) => void;
  onSettingsUpdated?: (settings: UserSettingsData) => void;
  onEditPersonalization: () => void;
  onOpenPathLock?: () => void;
  onLogout: () => void;
}

export function SettingsView({
  user,
  initialSection,
  onClose,
  onUserUpdated,
  onSettingsUpdated,
  onEditPersonalization,
  onOpenPathLock,
  onLogout,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>(() =>
    initialSection &&
    [
      'account',
      'notifications',
      'privacy',
      'path_lock',
      'planner',
      'focus_timer',
      'challenges_summit',
      'student_assignments',
      'teacher_assignments',
      'teacher_smartmark',
      'teacher_classrooms',
      'parent_alerts',
      'parent_assignments',
      'parent_children',
      'parent_qr',
      'volt',
      'sound',
      'backup',
      'appearance',
      'language',
      'help',
    ].includes(initialSection)
      ? (initialSection as SettingsSection)
      : 'main',
  );
  const [focusPassword, setFocusPassword] = useState(false);

  const [account, setAccount] = useState<SettingsAccountData>({
    ...user,
    recoveryEmail: null,
  });
  const [settings, setSettings] = useState<UserSettingsData | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [emailDeliveryConfigured, setEmailDeliveryConfigured] = useState(false);
  const [appVersion, setAppVersion] = useState('0.0.0');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const { language: contextLang } = useLanguage();
  const lang: AppLanguage = settings?.language ?? contextLang;

  const loadBundle = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    const res = await fetchSettingsBundle();
    if (!silent) setLoading(false);
    if (!res.ok) {
      if (!silent) setLoadError(res.error);
      return;
    }
    setAccount(res.data.account);
    setSettings(res.data.settings);
    setNotifPrefs(res.data.notificationPreferences);
    setEmailDeliveryConfigured(res.data.emailDeliveryConfigured);
    setAppVersion(res.data.appVersion);
    applyAllUserSettings(res.data.settings);
    onSettingsUpdated?.(res.data.settings);
  }, [onSettingsUpdated]);

  useEffect(() => {
    void loadBundle();
  }, [loadBundle]);

  useVoltActionRefresh(['settings'], () => {
    void loadBundle(true);
  });

  const handleAccountUpdated = (updatedUser: PublicUser, recoveryEmail: string | null) => {
    setAccount({ ...updatedUser, recoveryEmail });
    onUserUpdated(updatedUser);
  };

  const handleSettingsUpdated = (next: UserSettingsData) => {
    setSettings(next);
    applyAllUserSettings(next);
    onSettingsUpdated?.(next);
  };

  const handleLogoutConfirmed = async () => {
    setIsLoggingOut(true);
    await logoutAccount();
    setIsLoggingOut(false);
    onLogout();
  };

  const isStudent = account.userType === 'student';
  const isTeacher = account.userType === 'teacher';
  const isParent = account.userType === 'parent';

  const themeModeLabel =
    settings?.themeMode === 'light'
      ? tx(lang, 'Light', 'فاتح')
      : settings?.themeMode === 'system'
        ? tx(lang, 'System', 'النظام')
        : tx(lang, 'Dark', 'داكن');

  const headerTitle =
    section === 'main'
      ? t(lang, 'settingsTitle')
      : section === 'account'
        ? t(lang, 'accountTitle')
        : section === 'notifications'
          ? t(lang, 'notificationsTitle')
          : section === 'privacy'
            ? t(lang, 'privacyTitle')
            : section === 'path_lock'
              ? t(lang, 'pathLockTitle')
              : section === 'planner'
                ? t(lang, 'plannerTitle')
                : section === 'focus_timer'
                  ? tx(lang, 'Focus Timer', 'مؤقت التركيز')
                  : section === 'challenges_summit'
                    ? tx(lang, 'Challenges & Summit', 'التحديات وقمة الفصل')
                    : section === 'student_assignments'
                      ? tx(lang, 'Assignments', 'الواجبات والامتحانات')
                      : section === 'teacher_assignments'
                        ? tx(lang, 'Assignment Management', 'إدارة الواجبات')
                        : section === 'teacher_smartmark'
                          ? 'PATH SmartMark'
                          : section === 'teacher_classrooms'
                            ? tx(lang, 'Classrooms & Summit', 'الفصول وقمة الفصل')
                            : section === 'parent_alerts'
                              ? tx(lang, 'Alerts & Achievements', 'التنبيهات والإنجازات')
                              : section === 'parent_assignments'
                                ? tx(lang, 'Assignments & Exams', 'الواجبات والامتحانات')
                                : section === 'parent_children'
                                  ? tx(lang, 'Children & Connections', 'الأبناء والارتباطات')
                                  : section === 'parent_qr'
                                    ? tx(lang, 'QR Connections', 'ارتباطات QR')
                                    : section === 'volt'
                                      ? tx(lang, 'VOLT Assistant', 'مساعد VOLT')
                                      : section === 'sound'
                                        ? tx(lang, 'Sound & Haptics', 'الصوت والاهتزاز')
                                        : section === 'backup'
                                          ? tx(lang, 'Data Backup & Recovery', 'النسخ الاحتياطي والاستعادة')
                                          : section === 'appearance'
                                            ? t(lang, 'appearanceTitle')
                                            : section === 'language'
                                              ? t(lang, 'languageTitle')
                                              : t(lang, 'helpTitle');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={headerTitle}
      className="fixed inset-0 z-50 bg-[#080808] text-white flex flex-col overflow-hidden"
    >
      {/* Top Bar */}
      <header className="shrink-0 w-full max-w-[680px] mx-auto px-4 sm:px-6 pt-[max(0.9rem,env(safe-area-inset-top))] pb-3 border-b border-[#1A1A1A] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (section === 'main') onClose();
              else {
                setSection('main');
                setFocusPassword(false);
              }
            }}
            aria-label={section === 'main' ? t(lang, 'close') : t(lang, 'back')}
            className="min-w-[42px] min-h-[42px] -ms-1.5 rounded-xl flex items-center justify-center text-[#CFCFCF] hover:text-white hover:bg-[#161616] cursor-pointer active:scale-[0.95] transition-colors shrink-0"
          >
            <ArrowLeft className="w-5 h-5 rtl:rotate-180" strokeWidth={2} />
          </button>
          <div className="min-w-0">
            <h1 className="font-display font-bold text-[20px] leading-tight text-white truncate">
              {headerTitle}
            </h1>
            {section === 'main' && (
              <p className="text-[12.5px] text-[#8F8F8F] truncate">
                {t(lang, 'settingsSubtitle')}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={t(lang, 'close')}
          className="min-w-[42px] min-h-[42px] -me-1.5 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white hover:bg-[#161616] cursor-pointer transition-colors shrink-0"
        >
          <X className="w-5 h-5" strokeWidth={2} />
        </button>
      </header>

      {/* Scrollable Body */}
      <main className="flex-1 overflow-y-auto overscroll-contain w-full">
        <div className="w-full max-w-[680px] mx-auto px-4 sm:px-6 py-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] space-y-4">
          {loadError && (
            <div className="space-y-3">
              <SettingsNotice tone="error" message={loadError} />
              <button
                type="button"
                onClick={() => void loadBundle()}
                className="min-h-[42px] px-4 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[13.5px] font-medium text-white cursor-pointer"
              >
                {t(lang, 'retry')}
              </button>
            </div>
          )}

          {loading ? (
            <p className="py-12 text-center text-[14px] text-[#8F8F8F]">
              {tx(lang, 'Loading settings…', 'جارٍ تحميل الإعدادات…')}
            </p>
          ) : section === 'main' ? (
            <>
              {/* Signed-in identity chip */}
              <div className="rounded-2xl bg-[#111111] border border-[#232323] px-4 py-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatarCircle
                    name={account.displayName || account.username}
                    avatarUrl={account.avatarUrl}
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="font-display font-bold text-[16px] text-white truncate" dir="auto">
                      {account.displayName || account.username}
                    </p>
                    <p className="text-[13px] text-[#8F8F8F] truncate">
                      <span className="path-ltr">@{account.username}</span> ·{' '}
                      {formatRoleLabel(lang, account.userType)}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 text-[11.5px] font-semibold text-[#FFD600] path-ltr">
                  v{appVersion}
                </span>
              </div>

              {/* General Settings (all roles) */}
              <div className="space-y-2">
                <p className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8F8F8F]">
                  {tx(lang, 'General', 'عام')}
                </p>
                <SettingsCard>
                  <SettingsActionRow
                    icon={<User className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'accountTitle')}
                    description={t(lang, 'accountDesc')}
                    onClick={() => setSection('account')}
                  />
                  <SettingsActionRow
                    icon={<Palette className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'appearanceTitle')}
                    description={tx(lang, 'Dark, Light, or System Default theme and display comfort.', 'الوضع الداكن أو الفاتح أو افتراضي النظام وراحة العرض.')}
                    value={themeModeLabel}
                    onClick={() => setSection('appearance')}
                  />
                  <SettingsActionRow
                    icon={<Globe className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'languageTitle')}
                    description={t(lang, 'languageDesc')}
                    value={lang === 'ar' ? 'العربية' : lang === 'fr' ? 'Français' : 'English'}
                    onClick={() => setSection('language')}
                  />
                  <SettingsActionRow
                    icon={<Volume2 className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={tx(lang, 'Sound & Haptics', 'الصوت والاهتزاز')}
                    description={tx(
                      lang,
                      'Futuristic audio effects, Classroom Summit achievements, VOLT sounds, and volume.',
                      'المؤثرات الصوتية المستقبلية، إنجازات قمة الفصل، أصوات VOLT ومستوى الصوت.',
                    )}
                    value={
                      settings?.soundEnabled === false || settings?.soundVolume === 0
                        ? tx(lang, 'Muted', 'صامت')
                        : `${settings?.soundVolume ?? 75}%`
                    }
                    onClick={() => setSection('sound')}
                  />
                  <SettingsActionRow
                    icon={<Bell className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'notificationsTitle')}
                    description={t(lang, 'notificationsDesc')}
                    onClick={() => setSection('notifications')}
                  />
                  <SettingsActionRow
                    icon={<Shield className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'privacyTitle')}
                    description={t(lang, 'privacyDesc')}
                    onClick={() => setSection('privacy')}
                  />
                  <SettingsActionRow
                    icon={<DatabaseBackup className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={tx(lang, 'Data Backup & Recovery', 'النسخ الاحتياطي والاستعادة')}
                    description={tx(lang, 'Create server-side snapshots, verify SHA-256 integrity, and recover deleted items.', 'إنشاء نسخ احتياطية على الخادم والتحقق من سلامتها واستعادة العناصر.')}
                    onClick={() => setSection('backup')}
                  />
                  <SettingsActionRow
                    icon={<Zap className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={tx(lang, 'VOLT Assistant', 'مساعد VOLT')}
                    description={tx(lang, 'Daily usage allowance and conversation history.', 'الاستخدام اليومي وسجل محادثات VOLT.')}
                    value="30 / 24h"
                    onClick={() => setSection('volt')}
                  />
                  <SettingsActionRow
                    icon={<HelpCircle className="w-[18px] h-[18px]" strokeWidth={2} />}
                    title={t(lang, 'helpTitle')}
                    description={t(lang, 'helpDesc')}
                    onClick={() => setSection('help')}
                  />
                </SettingsCard>
              </div>

              {/* Student-only Settings */}
              {isStudent && (
                <div className="space-y-2">
                  <p className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8F8F8F]">
                    {tx(lang, 'Student preferences', 'تفضيلات الطالب')}
                  </p>
                  <SettingsCard>
                    <SettingsActionRow
                      icon={<CalendarClock className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={t(lang, 'plannerTitle')}
                      description={tx(lang, 'Study, upcoming task, and daily planning reminders.', 'تذكيرات المذاكرة والمهام القادمة والتخطيط اليومي.')}
                      value={
                        settings?.plannerWeekStart === 'sunday'
                          ? tx(lang, 'Sun', 'الأحد')
                          : tx(lang, 'Mon', 'الإثنين')
                      }
                      onClick={() => setSection('planner')}
                    />
                    <SettingsActionRow
                      icon={<Timer className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Focus Timer', 'مؤقت التركيز')}
                      description={tx(lang, 'Sound, break reminders, and vibration. Fixed 50/10 cycle.', 'الصوت وتذكيرات الاستراحة والاهتزاز. دورة 50/10 ثابتة.')}
                      value="50 / 10"
                      onClick={() => setSection('focus_timer')}
                    />
                    <SettingsActionRow
                      icon={<Trophy className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Challenges & Summit', 'التحديات وقمة الفصل')}
                      description={tx(lang, 'Invitations, results, rank changes, and overtaking alerts.', 'الدعوات والنتائج وتغيّر الترتيب وتنبيهات التجاوز.')}
                      onClick={() => setSection('challenges_summit')}
                    />
                    <SettingsActionRow
                      icon={<CheckSquare className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Assignments', 'الواجبات والامتحانات')}
                      description={tx(lang, 'Deadlines, released marks, feedback, and AutoPoints rules.', 'المواعيد والدرجات والملاحظات وقواعد النقاط.')}
                      onClick={() => setSection('student_assignments')}
                    />
                    <SettingsActionRow
                      icon={<Lock className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={t(lang, 'pathLockTitle')}
                      description={t(lang, 'pathLockDesc')}
                      onClick={() => setSection('path_lock')}
                    />
                  </SettingsCard>
                </div>
              )}

              {/* Teacher-only Settings */}
              {isTeacher && (
                <div className="space-y-2">
                  <p className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8F8F8F]">
                    {tx(lang, 'Teacher preferences', 'تفضيلات المعلم')}
                  </p>
                  <SettingsCard>
                    <SettingsActionRow
                      icon={<ClipboardCheck className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Assignment Management', 'إدارة الواجبات')}
                      description={tx(lang, 'New submissions, deadlines, and assignment activity.', 'التسليمات الجديدة والمواعيد النهائية ونشاط الواجبات.')}
                      onClick={() => setSection('teacher_assignments')}
                    />
                    <SettingsActionRow
                      icon={<Sparkles className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title="PATH SmartMark"
                      description={tx(lang, 'Marking completion, manual review, and result corrections.', 'اكتمال التصحيح والمراجعة اليدوية وتعديل النتائج.')}
                      onClick={() => setSection('teacher_smartmark')}
                    />
                    <SettingsActionRow
                      icon={<Users className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Classrooms & Summit', 'الفصول وقمة الفصل')}
                      description={tx(lang, 'Student requests, announcements, and leaderboard updates.', 'طلبات الطلاب والإعلانات وتحديثات قمة الفصل.')}
                      onClick={() => setSection('teacher_classrooms')}
                    />
                  </SettingsCard>
                </div>
              )}

              {/* Parent-only Settings */}
              {isParent && (
                <div className="space-y-2">
                  <p className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8F8F8F]">
                    {tx(lang, 'Parent preferences', 'تفضيلات ولي الأمر')}
                  </p>
                  <SettingsCard>
                    <SettingsActionRow
                      icon={<AlertTriangle className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Academic Alerts & Achievements', 'التنبيهات والإنجازات')}
                      description={tx(lang, 'Below 50% official alerts and top 3 leaderboard milestones.', 'تنبيهات أقل من 50% المعتمدة وإنجازات المراكز الثلاثة الأولى.')}
                      onClick={() => setSection('parent_alerts')}
                    />
                    <SettingsActionRow
                      icon={<BookOpen className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Assignments & Examinations', 'الواجبات والامتحانات')}
                      description={tx(lang, 'Deadlines, submissions, released results, and corrections.', 'المواعيد والتسليمات والنتائج الصادرة والتصحيحات.')}
                      onClick={() => setSection('parent_assignments')}
                    />
                    <SettingsActionRow
                      icon={<Users className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'Children & Connections', 'الأبناء والارتباطات')}
                      description={tx(lang, 'View connected children and manage or revoke access.', 'عرض الأبناء المرتبطين وإدارة أو إلغاء الارتباط.')}
                      onClick={() => setSection('parent_children')}
                    />
                    <SettingsActionRow
                      icon={<QrCode className="w-[18px] h-[18px]" strokeWidth={2} />}
                      title={tx(lang, 'QR Connections', 'ارتباطات QR')}
                      description={tx(lang, 'Active QR/link requests, validity, and refresh scanner.', 'طلبات QR النشطة والصلاحية وإعادة المسح.')}
                      onClick={() => setSection('parent_qr')}
                    />
                  </SettingsCard>
                </div>
              )}

              <SettingsCard>
                <SettingsActionRow
                  icon={<LogOut className="w-[18px] h-[18px]" strokeWidth={2} />}
                  title={t(lang, 'logoutTitle')}
                  description={t(lang, 'logoutDesc')}
                  danger
                  onClick={() => setShowLogoutConfirm(true)}
                />
              </SettingsCard>
            </>
          ) : section === 'account' ? (
            <AccountProfilePanel
              account={account}
              emailDeliveryConfigured={emailDeliveryConfigured}
              onAccountUpdated={handleAccountUpdated}
              onEditPersonalization={() => {
                onClose();
                onEditPersonalization();
              }}
              onAccountDeleted={() => {
                onClose();
                onLogout();
              }}
              initialFocusPassword={focusPassword}
            />
          ) : section === 'notifications' && notifPrefs ? (
            <NotificationsSettingsPanel
              preferences={notifPrefs}
              userType={account.userType}
              onPreferencesUpdated={setNotifPrefs}
            />
          ) : section === 'privacy' ? (
            <PrivacySecurityPanel
              account={account}
              onAccountUpdated={handleAccountUpdated}
              onJumpToPassword={() => {
                setFocusPassword(true);
                setSection('account');
              }}
            />
          ) : section === 'path_lock' && settings && isStudent ? (
            <PathLockSettingsPanel
              userId={user.id}
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
              onOpenPathLock={
                onOpenPathLock
                  ? () => {
                      onClose();
                      onOpenPathLock();
                    }
                  : undefined
              }
            />
          ) : section === 'planner' && settings && isStudent ? (
            <PlannerPreferencesPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'focus_timer' && settings && isStudent ? (
            <FocusTimerSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'challenges_summit' && settings && isStudent ? (
            <StudentChallengesSummitPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'student_assignments' && settings && isStudent ? (
            <StudentAssignmentsSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'teacher_assignments' && settings && isTeacher ? (
            <TeacherAssignmentsSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'teacher_smartmark' && settings && isTeacher ? (
            <TeacherSmartMarkSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'teacher_classrooms' && settings && isTeacher ? (
            <TeacherClassroomsSummitPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'parent_alerts' && settings && isParent ? (
            <ParentAlertsAchievementsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'parent_assignments' && settings && isParent ? (
            <ParentAssignmentsExamsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'parent_children' && isParent ? (
            <ParentConnectionsSettingsPanel mode="children" />
          ) : section === 'parent_qr' && isParent ? (
            <ParentConnectionsSettingsPanel mode="qr" />
          ) : section === 'volt' ? (
            <VoltSettingsPanel />
          ) : section === 'sound' && settings ? (
            <SoundHapticsSettingsPanel
              settings={settings}
              userType={account.userType}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'backup' ? (
            <DataBackupPanel />
          ) : section === 'appearance' && settings ? (
            <AppearanceSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : section === 'language' && settings ? (
            <LanguageSettingsPanel
              settings={settings}
              onSettingsUpdated={handleSettingsUpdated}
            />
          ) : (
            <HelpSupportPanel appVersion={appVersion} />
          )}
        </div>
      </main>

      {/* Inline Log Out Confirmation Modal (no window.confirm) */}
      {showLogoutConfirm && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-4"
          onClick={() => !isLoggingOut && setShowLogoutConfirm(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-[380px] rounded-3xl bg-[#111111] border border-[#282828] p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2 className="font-display font-bold text-[19px] text-white">
                {t(lang, 'logoutConfirmTitle')}
              </h2>
              <p className="text-[13.5px] leading-[1.55] text-[#9A9A9A]">
                {t(lang, 'logoutConfirmBody')}
              </p>
            </div>
            <div className="flex flex-col gap-2.5 pt-1">
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => void handleLogoutConfirmed()}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-60 transition-colors"
              >
                {isLoggingOut ? t(lang, 'loggingOut') : t(lang, 'confirmLogout')}
              </button>
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="w-full min-h-[46px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-white text-[14px] font-medium cursor-pointer disabled:opacity-60 transition-colors"
              >
                {t(lang, 'cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
