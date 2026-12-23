import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Link2,
  QrCode,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  UserMinus,
  Zap,
} from 'lucide-react';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import {
  clearVoltHistory,
  fetchVoltState,
  formatNextAvailableTime,
} from '../../lib/voltApi';
import type { VoltActionQuota } from '../../lib/voltApi';
import {
  cancelParentLink,
  fetchParentConnections,
} from '../../lib/parentApi';
import type { ParentConnectionsData } from '../../lib/parentApi';
import { updateUserPreferences } from '../../lib/settingsApi';
import type { AppLanguage, UserSettingsData } from '../../lib/settingsApi';
import { UserAvatarCircle } from './ProfileAvatarUploader';
import { ConnectChildModal } from '../parent/ConnectChildModal';
import {
  SettingsCard,
  SettingsNotice,
  SettingsToggleRow,
} from './SettingsPrimitives';

function useRoleNotifPatch(
  settings: UserSettingsData,
  onSettingsUpdated: (next: UserSettingsData) => void,
  successText: string,
) {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const toggle = async (key: string, nextVal: boolean) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences({
      roleNotifPrefs: { [key]: nextVal },
    });
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setNotice({ tone: 'success', message: successText });
  };

  const getVal = (key: string) => settings.roleNotifPrefs?.[key] !== false;

  return { saving, notice, toggle, getVal };
}

function formatDateTime(iso: string, lang: AppLanguage): string {
  return formatLocalizedDate(iso, lang, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// =========================================================================
// STUDENT: Focus Timer Preferences (50m focus / 10m break strictly fixed)
// =========================================================================
export function FocusTimerSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );
  const supportsVibration =
    typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

  const patch = async (next: Partial<Omit<UserSettingsData, 'updatedAt'>>) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences(next);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setNotice({
      tone: 'success',
      message: tx('Focus Timer preferences saved.', 'تم حفظ تفضيلات مؤقت التركيز.'),
    });
  };

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Alerts & feedback', 'التنبيهات والتفاعل')}
        description={tx(
          'Control sound, break reminders, and vibration when each phase ends.',
          'تحكم في الصوت وتذكيرات الاستراحة والاهتزاز عند انتهاء كل فترة.',
        )}
      >
        <SettingsToggleRow
          title={tx('Focus-session sound alerts', 'تنبيهات صوتية لجلسات التركيز')}
          description={tx(
            'Play a gentle chime when a focus or break block completes.',
            'تشغيل نغمة هادئة عند اكتمال فترة التركيز أو الاستراحة.',
          )}
          checked={settings.focusSoundEnabled !== false}
          disabled={saving}
          onChange={(next) => void patch({ focusSoundEnabled: next })}
        />
        <SettingsToggleRow
          title={tx('Break reminders', 'تذكيرات الاستراحة')}
          description={tx(
            'Notify you when it is time to take your 10-minute break or resume focus.',
            'إشعارك عندما يحين وقت أخذ استراحة 10 دقائق أو استئناف التركيز.',
          )}
          checked={settings.focusBreakRemindersEnabled !== false}
          disabled={saving}
          onChange={(next) => void patch({ focusBreakRemindersEnabled: next })}
        />
        <SettingsToggleRow
          title={tx('Vibration feedback', 'الاهتزاز')}
          description={
            supportsVibration
              ? tx(
                  'Vibrate lightly on phase completion when allowed by your device.',
                  'اهتزاز خفيف عند اكتمال الفترة عندما يسمح جهازك بذلك.',
                )
              : tx(
                  'Saved for supported mobile devices. Not available in this browser.',
                  'محفوظ للأجهزة المحمولة المدعومة. غير متاح في هذا المتصفح.',
                )
          }
          checked={settings.focusVibrationEnabled !== false}
          disabled={saving}
          onChange={(next) => void patch({ focusVibrationEnabled: next })}
        />
      </SettingsCard>

      <SettingsCard
        title={tx('Fixed Focus Timer cycle', 'دورة التركيز الثابتة')}
        description={tx(
          'PATH uses a fixed study rhythm to protect consistency and fair tracking.',
          'يعتمد PATH إيقاع مذاكرة ثابتاً للحفاظ على الاستمرارية ودقة المتابعة.',
        )}
      >
        <dl className="divide-y divide-[#1C1C1C] text-[14px]">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Focus session', 'جلسة التركيز')}</dt>
            <dd className="text-[#FFD600] font-semibold tabular-nums">
              {tx('50 minutes', '50 دقيقة')}
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Break duration', 'مدة الاستراحة')}</dt>
            <dd className="text-white font-semibold tabular-nums">
              {tx('10 minutes', '10 دقائق')}
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Extended break', 'الاستراحة الممتدة')}</dt>
            <dd className="text-[#34D399] font-semibold tabular-nums text-end">
              {tx('1 hour (every 4h study)', 'ساعة واحدة (كل 4 ساعات)')}
            </dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Max study duration', 'أقصى مدة للدراسة')}</dt>
            <dd className="text-white font-semibold tabular-nums">
              {tx('12 hours', '12 ساعة')}
            </dd>
          </div>
        </dl>
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// STUDENT: Challenges & Classroom Summit Preferences
// =========================================================================
export function StudentChallengesSummitPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Challenge & Summit preferences saved.', 'تم حفظ تفضيلات التحديات وقمة الفصل.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Challenges', 'التحديات')}
        description={tx(
          'Choose which updates you receive for 1v1, 1v1v1, and 1v1v1v1 challenges.',
          'اختر التحديثات التي ترغب في استقبالها لتحديات 1v1 و1v1v1 و1v1v1v1.',
        )}
      >
        <SettingsToggleRow
          title={tx('Challenge invitations', 'دعوات التحديات')}
          description={tx('Alerts when friends invite you to a challenge.', 'تنبيهات عند دعوتك إلى تحدٍّ جديد.')}
          checked={getVal('challengeInvitations')}
          disabled={saving}
          onChange={(next) => void toggle('challengeInvitations', next)}
        />
        <SettingsToggleRow
          title={tx('Acceptance updates', 'تحديثات القبول')}
          description={tx('Alerts when participants accept, decline, or start a challenge.', 'تنبيهات عند قبول المشاركين أو بدء التحدي.')}
          checked={getVal('challengeAcceptance')}
          disabled={saving}
          onChange={(next) => void toggle('challengeAcceptance', next)}
        />
        <SettingsToggleRow
          title={tx('Challenge completion', 'اكتمال التحديات')}
          description={tx('Notify you when an active challenge window finishes.', 'إشعارك عند انتهاء مدة التحدي النشط.')}
          checked={getVal('challengeCompletion')}
          disabled={saving}
          onChange={(next) => void toggle('challengeCompletion', next)}
        />
        <SettingsToggleRow
          title={tx('Final results', 'النتائج النهائية')}
          description={tx('Notify you when final challenge rankings are posted.', 'إشعارك عند إعلان الترتيب النهائي للتحدي.')}
          checked={getVal('challengeFinalResults')}
          disabled={saving}
          onChange={(next) => void toggle('challengeFinalResults', next)}
        />
        <div className="px-4 py-3 flex items-center justify-between gap-4 text-[12.5px]">
          <span className="text-[#8F8F8F]">{tx('Supported formats (fixed)', 'الأنماط المتاحة (ثابتة)')}</span>
          <span className="text-[#FFD600] font-semibold path-ltr">1v1 · 1v1v1 · 1v1v1v1</span>
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx('Classroom Summit', 'قمة الفصل')}
        description={tx(
          'Control rank movement and summit achievement alerts inside your classrooms.',
          'تحكم في تنبيهات تغيّر الترتيب وإنجازات قمة الفصل.',
        )}
      >
        <SettingsToggleRow
          title={tx('Rank-change notifications', 'تغيّر الترتيب')}
          description={tx('Alerts when you climb to a higher position.', 'تنبيهات عند تقدمك إلى مركز أعلى.')}
          checked={getVal('summitRankChanges')}
          disabled={saving}
          onChange={(next) => void toggle('summitRankChanges', next)}
        />
        <SettingsToggleRow
          title={tx('Overtaking notifications', 'تنبيهات التجاوز')}
          description={tx('Alerts when a classmate overtakes your position.', 'تنبيهات عند تجاوز أحد زملائك لمركزك.')}
          checked={getVal('summitOvertaking')}
          disabled={saving}
          onChange={(next) => void toggle('summitOvertaking', next)}
        />
        <SettingsToggleRow
          title={tx('Summit achievement notifications', 'إنجازات القمة')}
          description={tx('Celebrate reaching #1 on a Classroom Summit leaderboard.', 'الاحتفال بالوصول إلى المركز الأول في قمة الفصل.')}
          checked={getVal('summitAchievements')}
          disabled={saving}
          onChange={(next) => void toggle('summitAchievements', next)}
        />
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// STUDENT: Assignments Preferences (+ fixed AutoPoints info)
// =========================================================================
export function StudentAssignmentsSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Assignment notification preferences saved.', 'تم حفظ تفضيلات إشعارات الواجبات.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Assignment notifications', 'إشعارات الواجبات والامتحانات')}
        description={tx(
          'Choose which updates you receive from your classrooms.',
          'اختر التحديثات التي تريد استقبالها من فصولك الدراسية.',
        )}
      >
        <SettingsToggleRow
          title={tx('New assignments', 'الواجبات الجديدة')}
          description={tx('Alerts when teachers post new homework or exams.', 'تنبيهات عند نشر واجب أو امتحان جديد.')}
          checked={getVal('assignmentNew')}
          disabled={saving}
          onChange={(next) => void toggle('assignmentNew', next)}
        />
        <SettingsToggleRow
          title={tx('Upcoming deadlines', 'المواعيد النهائية القادمة')}
          description={tx('Reminders within 24 hours of a due date or exam.', 'تذكيرات خلال 24 ساعة قبل موعد التسليم أو الامتحان.')}
          checked={getVal('assignmentDeadlines')}
          disabled={saving}
          onChange={(next) => void toggle('assignmentDeadlines', next)}
        />
        <SettingsToggleRow
          title={tx('Released marks', 'الدرجات الصادرة')}
          description={tx('Alerts when official grades are published.', 'تنبيهات عند إعلان الدرجات الرسمية.')}
          checked={getVal('assignmentReleasedMarks')}
          disabled={saving}
          onChange={(next) => void toggle('assignmentReleasedMarks', next)}
        />
        <SettingsToggleRow
          title={tx('Teacher feedback', 'ملاحظات المعلم')}
          description={tx('Alerts when your teacher attaches written feedback.', 'تنبيهات عند إضافة المعلم لملاحظات على عملك.')}
          checked={getVal('assignmentTeacherFeedback')}
          disabled={saving}
          onChange={(next) => void toggle('assignmentTeacherFeedback', next)}
        />
        <SettingsToggleRow
          title={tx('Corrected results', 'النتائج المصحّحة')}
          description={tx('Alerts when an official mark is updated after review.', 'تنبيهات عند تعديل درجة رسمية بعد المراجعة.')}
          checked={getVal('assignmentCorrectedResults')}
          disabled={saving}
          onChange={(next) => void toggle('assignmentCorrectedResults', next)}
        />
      </SettingsCard>

      <SettingsCard
        title={tx('Fixed PATH AutoPoints rules', 'قواعد نقاط PATH الثابتة')}
        description={tx(
          'Scoring rules are identical for every student and cannot be customized.',
          'قواعد الاحتساب ثابتة لجميع الطلاب ولا يمكن تعديلها.',
        )}
      >
        <dl className="divide-y divide-[#1C1C1C] text-[13.5px]">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('Maximum academic points / assignment', 'الحد الأقصى للنقاط الأكاديمية لكل واجب')}</dt>
            <dd className="text-[#FFD600] font-semibold tabular-nums">100</dd>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <dt className="text-[#8F8F8F]">{tx('First valid on-time submission', 'أول تسليم صحيح في الموعد')}</dt>
            <dd className="text-white font-semibold tabular-nums path-ltr">+10</dd>
          </div>
        </dl>
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// TEACHER: Assignment Management Preferences
// =========================================================================
export function TeacherAssignmentsSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Assignment management preferences saved.', 'تم حفظ تفضيلات إدارة الواجبات.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}
      <SettingsCard
        title={tx('Assignment management', 'إدارة الواجبات')}
        description={tx(
          'Stay informed about student work across your assigned classrooms.',
          'تابع نشاط تسليمات الطلاب في فصولك الدراسية.',
        )}
      >
        <SettingsToggleRow
          title={tx('New submission notifications', 'إشعارات التسليمات الجديدة')}
          description={tx('Alerts when students submit homework or exams.', 'تنبيهات عند قيام الطلاب بتسليم الواجبات أو الامتحانات.')}
          checked={getVal('teacherNewSubmissions')}
          disabled={saving}
          onChange={(next) => void toggle('teacherNewSubmissions', next)}
        />
        <SettingsToggleRow
          title={tx('Upcoming assignment deadlines', 'المواعيد النهائية القادمة')}
          description={tx('Reminders as classroom deadlines approach.', 'تذكيرات عند اقتراب مواعيد تسليم الواجبات.')}
          checked={getVal('teacherDeadlines')}
          disabled={saving}
          onChange={(next) => void toggle('teacherDeadlines', next)}
        />
        <SettingsToggleRow
          title={tx('Assignment activity updates', 'تحديثات نشاط الواجبات')}
          description={tx('Summary alerts for grading and publication progress.', 'تنبيهات ملخصة حول تقدم التصحيح ونشر النتائج.')}
          checked={getVal('teacherAssignmentActivity')}
          disabled={saving}
          onChange={(next) => void toggle('teacherAssignmentActivity', next)}
        />
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// TEACHER: PATH SmartMark Preferences
// =========================================================================
export function TeacherSmartMarkSettingsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('SmartMark preferences saved.', 'تم حفظ تفضيلات SmartMark.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}
      <SettingsCard
        title={
          <span>
            <span className="font-brand-latin">PATH SmartMark</span>
          </span>
        }
        description={tx(
          'Manage automatic marking alerts without affecting audit records.',
          'إدارة تنبيهات التصحيح التلقائي دون التأثير على سجلات المراجعة.',
        )}
      >
        <SettingsToggleRow
          title={tx('Marking completion notifications', 'اكتمال التصحيح')}
          description={tx('Alerts when automatic marking finishes a submission batch.', 'تنبيهات عند انتهاء التصحيح التلقائي للدفعة.')}
          checked={getVal('smartmarkCompleted')}
          disabled={saving}
          onChange={(next) => void toggle('smartmarkCompleted', next)}
        />
        <SettingsToggleRow
          title={tx('Questions requiring manual review', 'الأسئلة التي تتطلب مراجعة يدوية')}
          description={tx('Alerts when flagged answers need teacher verification.', 'تنبيهات عند وجود إجابات تحتاج مراجعة المعلم.')}
          checked={getVal('smartmarkManualReview')}
          disabled={saving}
          onChange={(next) => void toggle('smartmarkManualReview', next)}
        />
        <SettingsToggleRow
          title={tx('Marking & result correction updates', 'تحديثات التصحيح وتعديل النتائج')}
          description={tx('Alerts when official SmartMark grades are updated.', 'تنبيهات عند تحديث درجات SmartMark الرسمية.')}
          checked={getVal('smartmarkCorrectionUpdates')}
          disabled={saving}
          onChange={(next) => void toggle('smartmarkCorrectionUpdates', next)}
        />
        <div className="px-4 py-3.5 flex items-center justify-between gap-4 bg-[#14130C]/60">
          <div className="flex items-start gap-2.5 min-w-0">
            <Shield className="w-4 h-4 text-[#FFD600] mt-0.5 shrink-0" strokeWidth={2.2} />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-white">
                {tx('Essential marking records & security', 'سجلات التصحيح الأساسية والأمان')}
              </p>
              <p className="text-[12px] text-[#8F8F8F]">
                {tx(
                  'Audit logs and security notifications cannot be disabled.',
                  'لا يمكن تعطيل سجلات التدقيق أو تنبيهات الأمان.',
                )}
              </p>
            </div>
          </div>
          <span className="shrink-0 text-[11.5px] font-semibold text-[#FFD600]">
            {tx('Always on', 'مفعّل دائماً')}
          </span>
        </div>
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// TEACHER: Classrooms & Classroom Summit Preferences
// =========================================================================
export function TeacherClassroomsSummitPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Classroom & Summit preferences saved.', 'تم حفظ تفضيلات الفصول وقمة الفصل.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}
      <SettingsCard
        title={tx('Classrooms', 'الفصول الدراسية')}
        description={tx(
          'Control student activity and announcement alerts in your classrooms.',
          'تحكم في تنبيهات نشاط الطلاب والإعلانات داخل فصولك.',
        )}
      >
        <SettingsToggleRow
          title={tx('New student requests & activity', 'طلبات الطلاب الجديدة ونشاط الفصل')}
          description={tx('Alerts when students join your classrooms.', 'تنبيهات عند انضمام طلاب جدد إلى فصولك.')}
          checked={getVal('teacherClassroomRequests')}
          disabled={saving}
          onChange={(next) => void toggle('teacherClassroomRequests', next)}
        />
        <SettingsToggleRow
          title={tx('Classroom announcements', 'إعلانات الفصول')}
          description={tx('Activity updates for classroom announcement posts.', 'تحديثات حول منشورات وإعلانات الفصول.')}
          checked={getVal('teacherAnnouncements')}
          disabled={saving}
          onChange={(next) => void toggle('teacherAnnouncements', next)}
        />
        <SettingsToggleRow
          title={tx('Student submission updates', 'تحديثات تسليمات الطلاب')}
          description={tx('Alerts when students submit or revise classroom work.', 'تنبيهات عند تسليم الطلاب أو تحديث أعمالهم.')}
          checked={getVal('teacherStudentSubmissions')}
          disabled={saving}
          onChange={(next) => void toggle('teacherStudentSubmissions', next)}
        />
      </SettingsCard>

      <SettingsCard
        title={tx('Classroom Summit', 'قمة الفصل')}
        description={tx(
          'Follow major leaderboard movements and achievements in your classes.',
          'تابع أبرز تغيّرات الترتيب وإنجازات طلابك في قمة الفصل.',
        )}
      >
        <SettingsToggleRow
          title={tx('Leaderboard update notifications', 'تحديثات لوحة المتصدرين')}
          description={tx('Alerts when classroom rankings change after grading.', 'تنبيهات عند تغيّر الترتيب بعد التصحيح.')}
          checked={getVal('teacherSummitLeaderboard')}
          disabled={saving}
          onChange={(next) => void toggle('teacherSummitLeaderboard', next)}
        />
        <SettingsToggleRow
          title={tx('Important classroom achievements', 'إنجازات الفصل المهمة')}
          description={tx('Alerts when students reach top classroom milestones.', 'تنبيهات عند تحقيق الطلاب إنجازات مميزة.')}
          checked={getVal('teacherSummitAchievements')}
          disabled={saving}
          onChange={(next) => void toggle('teacherSummitAchievements', next)}
        />
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// PARENT: Academic Alerts & Achievements
// =========================================================================
export function ParentAlertsAchievementsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Alert preferences saved.', 'تم حفظ تفضيلات التنبيهات.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}
      <SettingsCard
        title={tx('Academic alerts', 'التنبيهات الأكاديمية')}
        description={tx(
          'Low-mark alerts only trigger for official graded results — never ungraded or provisional marks.',
          'تُرسل تنبيهات الدرجات المنخفضة للنتائج الرسمية المعتمدة فقط، وليس للدرجات المؤقتة أو غير المصححة.',
        )}
      >
        <SettingsToggleRow
          title={tx('Below 50% on graded assignment', 'أقل من 50% في واجب مصحّح')}
          description={tx(
            'Notify you when a connected child scores below 50% on an officially graded assignment.',
            'إشعارك عند حصول أحد أبنائك على أقل من 50% في واجب تم تصحيحه رسمياً.',
          )}
          checked={getVal('parentLowMarkAlerts')}
          disabled={saving}
          onChange={(next) => void toggle('parentLowMarkAlerts', next)}
        />
        <SettingsToggleRow
          title={tx('Important academic updates', 'التحديثات الأكاديمية المهمة')}
          description={tx(
            'Receive teacher announcements and major academic status updates.',
            'استقبال إعلانات المعلم والتحديثات الدراسية المهمة.',
          )}
          checked={getVal('parentAcademicUpdates')}
          disabled={saving}
          onChange={(next) => void toggle('parentAcademicUpdates', next)}
        />
      </SettingsCard>

      <SettingsCard
        title={tx('Achievements', 'الإنجازات')}
        description={tx(
          'Celebrate standout leaderboard moments for your connected children.',
          'احتفل بإنجازات أبنائك في لوحات المتصدرين.',
        )}
      >
        <SettingsToggleRow
          title={tx('Top three leaderboard milestones', 'دخول المراكز الثلاثة الأولى')}
          description={tx(
            'Notify you when a connected child enters the top 3 in a relevant leaderboard.',
            'إشعارك عندما يدخل ابنك المراكز الثلاثة الأولى في لوحة متصدرين.',
          )}
          checked={getVal('parentTopThreeAchievements')}
          disabled={saving}
          onChange={(next) => void toggle('parentTopThreeAchievements', next)}
        />
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// PARENT: Assignments & Examinations Notifications
// =========================================================================
export function ParentAssignmentsExamsPanel({
  settings,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const { saving, notice, toggle, getVal } = useRoleNotifPatch(
    settings,
    onSettingsUpdated,
    tx('Assignment & exam preferences saved.', 'تم حفظ تفضيلات الواجبات والامتحانات.'),
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}
      <SettingsCard
        title={tx('Assignments', 'الواجبات')}
        description={tx(
          'Choose updates for your connected children’s assignments.',
          'اختر التحديثات التي تريدها لواجبات أبنائك المرتبطين.',
        )}
      >
        <SettingsToggleRow
          title={tx('New assignments', 'الواجبات الجديدة')}
          checked={getVal('parentNewAssignments')}
          disabled={saving}
          onChange={(next) => void toggle('parentNewAssignments', next)}
        />
        <SettingsToggleRow
          title={tx('Upcoming deadlines', 'المواعيد النهائية القادمة')}
          checked={getVal('parentAssignmentDeadlines')}
          disabled={saving}
          onChange={(next) => void toggle('parentAssignmentDeadlines', next)}
        />
        <SettingsToggleRow
          title={tx('Submission updates', 'تحديثات التسليم')}
          checked={getVal('parentSubmissionUpdates')}
          disabled={saving}
          onChange={(next) => void toggle('parentSubmissionUpdates', next)}
        />
        <SettingsToggleRow
          title={tx('Released results', 'النتائج الصادرة')}
          checked={getVal('parentReleasedResults')}
          disabled={saving}
          onChange={(next) => void toggle('parentReleasedResults', next)}
        />
      </SettingsCard>

      <SettingsCard
        title={tx('Examinations', 'الامتحانات')}
        description={tx(
          'Stay updated on scheduled exams and released official results.',
          'تابع مواعيد الامتحانات ونتائجها الرسمية المعتمدة.',
        )}
      >
        <SettingsToggleRow
          title={tx('Examination reminders', 'تذكيرات الامتحانات')}
          checked={getVal('parentExamReminders')}
          disabled={saving}
          onChange={(next) => void toggle('parentExamReminders', next)}
        />
        <SettingsToggleRow
          title={tx('Released examination results', 'نتائج الامتحانات الصادرة')}
          checked={getVal('parentExamResults')}
          disabled={saving}
          onChange={(next) => void toggle('parentExamResults', next)}
        />
        <SettingsToggleRow
          title={tx('Teacher corrections', 'تصحيحات المعلم')}
          checked={getVal('parentExamCorrections')}
          disabled={saving}
          onChange={(next) => void toggle('parentExamCorrections', next)}
        />
      </SettingsCard>
    </div>
  );
}

// =========================================================================
// PARENT: Children & Connections + QR Connections Management
// =========================================================================
export function ParentConnectionsSettingsPanel({
  mode,
}: {
  mode: 'children' | 'qr';
}) {
  const { language, tx } = useLanguage();
  const [data, setData] = useState<ParentConnectionsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(
    null,
  );

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetchParentConnections();
    setLoading(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setData(res.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevoke = async (linkId: string, isPending: boolean) => {
    setBusyId(linkId);
    setNotice(null);
    const res = await cancelParentLink(linkId);
    setBusyId(null);
    setConfirmRevokeId(null);
    if (!res.ok) {
      setNotice({
        tone: 'error',
        message: res.error ?? tx('Could not update connection.', 'تعذّر تحديث الارتباط.'),
      });
      return;
    }
    setNotice({
      tone: 'success',
      message: isPending
        ? tx('Pending invitation request revoked.', 'تم إلغاء طلب الدعوة المعلّق.')
        : tx('Child connection revoked.', 'تم فصل الارتباط بحساب الطالب.'),
    });
    void load();
  };

  const pendingQrOrCode = (data?.pendingRequests ?? []).filter(
    (r) => r.initiatedBy === 'qr' || r.initiatedBy === 'code',
  );

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Student approval required', 'موافقة الطالب مطلوبة')}
        description={tx(
          'Parents never gain access by scanning or generating a QR code alone. The student must explicitly approve every connection.',
          'لا يحصل ولي الأمر على أي وصول بمجرد مسح رمز QR أو إدخال رابط الدعوة. يجب أن يوافق الطالب صراحةً على كل ارتباط.',
        )}
      >
        <div className="px-4 py-3 flex items-center gap-2.5 text-[12.5px] text-[#CFCFCF]">
          <ShieldCheck className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2.2} />
          <span>
            {tx(
              'Verified privacy protection · Read-only academic monitoring',
              'حماية خصوصية موثّقة · متابعة أكاديمية للقراءة فقط',
            )}
          </span>
        </div>
      </SettingsCard>

      {mode === 'children' ? (
        <>
          <SettingsCard
            title={tx('Connected children', 'الأبناء المرتبطون')}
            description={tx(
              'View connection status and revoke access at any time.',
              'عرض حالة الارتباط وإلغاء الوصول في أي وقت.',
            )}
          >
            {loading ? (
              <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
                {tx('Loading connected children…', 'جارٍ تحميل الأبناء المرتبطين…')}
              </p>
            ) : !data || data.approvedChildren.length === 0 ? (
              <div className="px-4 py-5 space-y-3 text-center">
                <p className="text-[13.5px] text-[#8F8F8F]">
                  {tx('No connected children yet.', 'لا يوجد أبناء مرتبطون بعد.')}
                </p>
                <button
                  type="button"
                  onClick={() => setShowConnectModal(true)}
                  className="min-h-[42px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] cursor-pointer"
                >
                  {tx('Connect a child', 'ربط حساب ابن')}
                </button>
              </div>
            ) : (
              data.approvedChildren.map((child) => (
                <div key={child.linkId} className="px-4 py-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatarCircle
                        name={child.displayName}
                        avatarUrl={child.avatarUrl}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="text-[14.5px] font-semibold text-white truncate" dir="auto">
                          {child.displayName}
                        </p>
                        <p className="text-[12px] text-[#8F8F8F] truncate">
                          <span className="path-ltr">@{child.username}</span> ·{' '}
                          <span className="text-[#FFD600] font-medium">
                            {tx('Connected', 'مرتبط')}
                          </span>
                        </p>
                        <p className="text-[11.5px] text-[#8F8F8F]">
                          {tx('Since', 'منذ')} {formatDateTime(child.connectedAt, language)} ·{' '}
                          {child.initiatedBy === 'qr'
                            ? tx('via QR', 'عبر QR')
                            : child.initiatedBy === 'code'
                              ? tx('via code', 'عبر الرمز')
                              : tx('via username', 'عبر اسم المستخدم')}
                        </p>
                      </div>
                    </div>
                    {confirmRevokeId !== child.linkId ? (
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeId(child.linkId)}
                        className="min-h-[36px] px-3 rounded-lg bg-[#1A1A1A] hover:bg-[#242424] border border-[#2F2F2F] text-[12px] font-semibold text-[#FF9A9A] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                        <span>{tx('Revoke', 'إلغاء')}</span>
                      </button>
                    ) : null}
                  </div>
                  {confirmRevokeId === child.linkId && (
                    <div className="rounded-xl bg-[#221212] border border-[#4D2424] p-3 flex items-center justify-between gap-2 flex-wrap">
                      <p className="text-[12px] text-[#FFAAAA]">
                        {tx('Revoke connection to this child?', 'إلغاء الارتباط بهذا الطالب؟')}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === child.linkId}
                          onClick={() => void handleRevoke(child.linkId, false)}
                          className="min-h-[32px] px-3 rounded-lg bg-[#C62828] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {tx('Confirm', 'تأكيد')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeId(null)}
                          className="min-h-[32px] px-3 rounded-lg bg-[#1A1A1A] border border-[#2D2D2D] text-white text-[12px] cursor-pointer"
                        >
                          {tx('Cancel', 'إلغاء')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </SettingsCard>

          {data && data.pendingRequests.length > 0 && (
            <SettingsCard
              title={tx('Pending approval requests', 'الطلبات بانتظار موافقة الطالب')}
            >
              {data.pendingRequests.map((req) => (
                <div key={req.linkId} className="px-4 py-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-white truncate" dir="auto">
                      {req.displayName}
                    </p>
                    <p className="text-[12px] text-[#8F8F8F] truncate">
                      <span className="path-ltr">@{req.username}</span> ·{' '}
                      {tx('Waiting for student approval', 'بانتظار موافقة الطالب')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === req.linkId}
                    onClick={() => void handleRevoke(req.linkId, true)}
                    className="min-h-[34px] px-3 rounded-lg bg-[#1A1A1A] border border-[#2F2F2F] text-[12px] font-semibold text-[#FF9A9A] cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {tx('Cancel', 'إلغاء')}
                  </button>
                </div>
              ))}
            </SettingsCard>
          )}
        </>
      ) : (
        <>
          <SettingsCard
            title={tx('QR & invitation management', 'إدارة رموز QR وروابط الدعوة')}
            description={tx(
              'Track invitation validity, revoke pending requests, or scan a refreshed QR code provided by your child.',
              'تابع صلاحية الدعوات أو ألغِ الطلبات المعلّقة أو امسح رمز QR جديد يقدمه ابنك.',
            )}
          >
            <div className="p-4 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => setShowConnectModal(true)}
                className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14px] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <QrCode className="w-4 h-4" strokeWidth={2.3} />
                {tx('Scan or refresh QR / link', 'مسح أو تحديث QR أو رابط دعوة')}
              </button>
              <button
                type="button"
                onClick={() => void load()}
                className="min-h-[46px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#232323] border border-[#2D2D2D] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                {tx('Refresh', 'تحديث')}
              </button>
            </div>
          </SettingsCard>

          <SettingsCard
            title={tx('Active QR & link requests', 'طلبات QR والروابط النشطة')}
            description={tx(
              'Student-issued invitations expire after 24 hours and can be revoked anytime.',
              'تنتهي صلاحية الدعوات الصادرة عن الطالب بعد 24 ساعة ويمكن إلغاؤها في أي وقت.',
            )}
          >
            {loading ? (
              <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
                {tx('Loading invitation status…', 'جارٍ تحميل حالة الدعوات…')}
              </p>
            ) : pendingQrOrCode.length === 0 ? (
              <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
                {tx(
                  'No active QR or invitation-link requests right now.',
                  'لا توجد طلبات QR أو روابط دعوة نشطة حالياً.',
                )}
              </p>
            ) : (
              pendingQrOrCode.map((req) => {
                const isExpiredOrRevoked = req.invitationValid === false;
                return (
                  <div key={req.linkId} className="px-4 py-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Link2 className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                          <p className="text-[14px] font-semibold text-white truncate" dir="auto">
                            {req.displayName}
                          </p>
                          <span
                            className={`text-[11px] font-semibold ${
                              isExpiredOrRevoked ? 'text-[#FF9A9A]' : 'text-[#FFD600]'
                            }`}
                          >
                            {isExpiredOrRevoked
                              ? tx('Expired / Revoked', 'منتهية / ملغاة')
                              : tx('Valid · Pending approval', 'صالحة · بانتظار الموافقة')}
                          </span>
                        </div>
                        <p className="text-[12px] text-[#8F8F8F]">
                          <span className="path-ltr">@{req.username}</span> ·{' '}
                          {req.initiatedBy === 'qr'
                            ? tx('QR invitation', 'دعوة QR')
                            : tx('Invite link / code', 'رابط / رمز دعوة')}
                        </p>
                        {req.invitationExpiresAt && (
                          <p className="text-[11.5px] text-[#8F8F8F] inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {tx('Validity until', 'صالحة حتى')}{' '}
                            {formatDateTime(req.invitationExpiresAt, language)}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={busyId === req.linkId}
                        onClick={() => void handleRevoke(req.linkId, true)}
                        className="min-h-[34px] px-3 rounded-lg bg-[#1A1A1A] border border-[#2F2F2F] text-[12px] font-semibold text-[#FF9A9A] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{tx('Revoke', 'إلغاء')}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </SettingsCard>

          {data && data.history.length > 0 && (
            <SettingsCard title={tx('Recent connection history', 'سجل الارتباطات الأخيرة')}>
              {data.history.slice(0, 6).map((item) => (
                <div
                  key={`${item.linkId}-${item.updatedAt}`}
                  className="px-4 py-3 flex items-center justify-between gap-3 text-[13px]"
                >
                  <div className="min-w-0">
                    <p className="text-white font-medium truncate" dir="auto">
                      {item.displayName} <span className="text-[#8F8F8F] path-ltr">@{item.username}</span>
                    </p>
                    <p className="text-[11.5px] text-[#8F8F8F]">
                      {item.status === 'rejected'
                        ? tx('Declined by student', 'مرفوض من الطالب')
                        : tx('Revoked', 'تم الإلغاء')}
                    </p>
                  </div>
                  <span className="text-[11.5px] text-[#8F8F8F] shrink-0 tabular-nums">
                    {formatDateTime(item.updatedAt, language)}
                  </span>
                </div>
              ))}
            </SettingsCard>
          )}
        </>
      )}

      {showConnectModal && (
        <ConnectChildModal
          initialTab={mode === 'qr' ? 'qr' : 'code'}
          onClose={() => setShowConnectModal(false)}
          onRequestSent={() => {
            setShowConnectModal(false);
            setNotice({
              tone: 'success',
              message: tx(
                'Connection request sent. Access will activate only after student approval.',
                'تم إرسال طلب الربط. لن يُفعّل الوصول إلا بعد موافقة الطالب.',
              ),
            });
            void load();
          }}
        />
      )}
    </div>
  );
}

// =========================================================================
// SHARED: Dedicated AI Volt Preferences Panel (10 Actions/day; Chat & Tutorials unlimited)
// =========================================================================
export function VoltSettingsPanel() {
  const { language, tx } = useLanguage();
  const [quota, setQuota] = useState<VoltActionQuota | null>(null);
  const [messageCount, setMessageCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const loadVolt = useCallback(async () => {
    setLoading(true);
    const res = await fetchVoltState();
    setLoading(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setQuota(res.data.actionQuota);
    setMessageCount(res.data.messages.length);
  }, []);

  useEffect(() => {
    void loadVolt();
  }, [loadVolt]);

  const handleClear = async () => {
    setClearing(true);
    setNotice(null);
    const res = await clearVoltHistory();
    setClearing(false);
    setConfirmClear(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setQuota(res.actionQuota);
    setMessageCount(0);
    setNotice({
      tone: 'success',
      message: tx(
        'AI Volt conversation history cleared. Your daily action count remains accurate.',
        'تم مسح سجل محادثات AI Volt. يبقى عداد إجراءاتك اليومية دقيقاً.',
        'Historique des conversations AI Volt effacé. Votre compteur quotidien d’actions reste exact.',
      ),
    });
  };

  const resetLabel = quota?.resetAt
    ? formatNextAvailableTime(quota.resetAt, Date.now(), language)
    : tx('Resets at local midnight', 'يُعاد الضبط منتصف الليل بالتوقيت المحلي', 'Réinitialisation à minuit (heure locale)');

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={
          <span className="inline-flex items-center gap-2">
            <Zap className="w-4 h-4 text-[#FFD600] fill-[#FFD600]" />
            <span className="font-brand-latin">AI Volt</span>
            <span>{tx('daily usage', 'الاستخدام اليومي', 'utilisation quotidienne')}</span>
          </span>
        }
        description={tx(
          'Questions, explanations, and tutorials are unlimited in one chat. Actions that update PATH data allow up to 10 successful actions per day and reset at local midnight.',
          'الأسئلة والشروحات والإرشادات غير محدودة في محادثة واحدة. تتيح الإجراءات التي تعدّل بيانات PATH حتى 10 إجراءات ناجحة يومياً وتُعاد عند منتصف الليل المحلي.',
          'Les questions, explications et tutoriels sont illimités dans un seul chat. Les actions modifiant PATH autorisent jusqu’à 10 actions réussies par jour et se réinitialisent à minuit.',
        )}
      >
        {loading || !quota ? (
          <p className="px-4 py-4 text-[13.5px] text-[#8F8F8F]">
            {tx('Loading AI Volt usage…', 'جارٍ تحميل استخدام AI Volt…', 'Chargement de l’utilisation AI Volt…')}
          </p>
        ) : (
          <dl className="divide-y divide-[#1C1C1C] text-[14px]">
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8F8F8F]">{tx('Questions & guides', 'الأسئلة والشروحات', 'Questions et guides')}</dt>
              <dd className="text-[#7BE0A8] font-semibold">
                {tx('Unlimited', 'غير محدود', 'Illimité')}
              </dd>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8F8F8F]">{tx('Actions used today', 'الإجراءات المستخدمة اليوم', 'Actions utilisées aujourd’hui')}</dt>
              <dd className="text-white font-semibold tabular-nums path-ltr">
                {quota.used} / {quota.limit}
              </dd>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8F8F8F]">{tx('Remaining daily actions', 'الإجراءات المتبقية اليوم', 'Actions restantes aujourd’hui')}</dt>
              <dd className="text-[#FFD600] font-semibold tabular-nums">{quota.remaining}</dd>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8F8F8F]">{tx('Next reset time', 'وقت إعادة الضبط التالي', 'Prochaine réinitialisation')}</dt>
              <dd className="text-[#E5E5E5] text-end">{resetLabel}</dd>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <dt className="text-[#8F8F8F]">{tx('Saved messages in history', 'الرسائل المحفوظة في السجل', 'Messages enregistrés dans l’historique')}</dt>
              <dd className="text-[#E5E5E5] tabular-nums">{messageCount}</dd>
            </div>
          </dl>
        )}
      </SettingsCard>

      <SettingsCard
        title={tx('Conversation history', 'سجل المحادثات')}
        description={tx(
          'Clearing history removes saved messages from your chat window. It does not reset your daily action count.',
          'يمسح هذا الإجراء الرسائل المحفوظة فقط ولا يعيد تعيين عداد إجراءاتك اليومية.',
          'Effacer l’historique supprime uniquement les messages enregistrés et ne réinitialise pas votre quota quotidien d’actions.',
        )}
      >
        <div className="p-4 space-y-3">
          {!confirmClear ? (
            <button
              type="button"
              disabled={loading || messageCount === 0}
              onClick={() => setConfirmClear(true)}
              className="w-full min-h-[46px] px-4 rounded-xl bg-[#1D1111] hover:bg-[#291515] border border-[#4D2424] text-[#FF8C8C] font-semibold text-[14px] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              {tx('Clear VOLT conversation history', 'مسح سجل محادثات VOLT')}
            </button>
          ) : (
            <div className="rounded-xl bg-[#221212] border border-[#4D2424] p-3.5 space-y-3">
              <p className="text-[13px] text-[#FFAAAA]">
                {tx(
                  'Permanently delete your VOLT conversation history?',
                  'هل تريد حذف سجل محادثات VOLT نهائياً؟',
                )}
              </p>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClear()}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#C62828] hover:bg-[#B71C1C] text-white font-semibold text-[13.5px] cursor-pointer disabled:opacity-50"
                >
                  {clearing
                    ? tx('Clearing…', 'جارٍ المسح…')
                    : tx('Confirm clear', 'تأكيد المسح')}
                </button>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setConfirmClear(false)}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2D2D2D] text-white text-[13.5px] font-medium cursor-pointer"
                >
                  {tx('Cancel', 'إلغاء')}
                </button>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2 text-[12px] text-[#8F8F8F]">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
            <span>
              {tx(
                'Limit is enforced server-side across all connected devices.',
                'يُطبّق الحد اليومي على الخادم عبر جميع الأجهزة المرتبطة بالحساب.',
              )}
            </span>
          </div>
        </div>
      </SettingsCard>
    </div>
  );
}
