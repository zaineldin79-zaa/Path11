import crypto from 'node:crypto';
import { db } from './db.ts';
import { sendPushToUserDevices } from './pushService.ts';

export type NotificationCategory =
  | 'academic'
  | 'classrooms'
  | 'friends'
  | 'challenges'
  | 'planner'
  | 'path_lock'
  | 'security';

export const NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  'academic',
  'classrooms',
  'friends',
  'challenges',
  'planner',
  'path_lock',
  'security',
];

const CATEGORY_SET = new Set<string>(NOTIFICATION_CATEGORIES);

export interface NotificationPreferences {
  academic: boolean;
  classrooms: boolean;
  friends: boolean;
  challenges: boolean;
  planner: boolean;
  pathLock: boolean;
  security: true;
  pushEnabled: boolean;
  inAppEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  updatedAt: string;
}

export type UserRoleKey = 'student' | 'teacher' | 'parent';

export const ROLE_NOTIF_KEYS: Record<UserRoleKey, readonly string[]> = {
  student: [
    'challengeInvitations',
    'challengeAcceptance',
    'challengeCompletion',
    'challengeFinalResults',
    'summitRankChanges',
    'summitOvertaking',
    'summitAchievements',
    'assignmentNew',
    'assignmentDeadlines',
    'assignmentReleasedMarks',
    'assignmentTeacherFeedback',
    'assignmentCorrectedResults',
  ],
  teacher: [
    'teacherNewSubmissions',
    'teacherDeadlines',
    'teacherAssignmentActivity',
    'smartmarkCompleted',
    'smartmarkManualReview',
    'smartmarkCorrectionUpdates',
    'teacherClassroomRequests',
    'teacherAnnouncements',
    'teacherStudentSubmissions',
    'teacherSummitLeaderboard',
    'teacherSummitAchievements',
  ],
  parent: [
    'parentLowMarkAlerts',
    'parentAcademicUpdates',
    'parentTopThreeAchievements',
    'parentNewAssignments',
    'parentAssignmentDeadlines',
    'parentSubmissionUpdates',
    'parentReleasedResults',
    'parentExamReminders',
    'parentExamResults',
    'parentExamCorrections',
  ],
};

export const ALL_ROLE_NOTIF_KEYS = new Set<string>([
  ...ROLE_NOTIF_KEYS.student,
  ...ROLE_NOTIF_KEYS.teacher,
  ...ROLE_NOTIF_KEYS.parent,
]);

export function parseRoleNotifPrefsJson(raw: unknown): Record<string, boolean> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (ALL_ROLE_NOTIF_KEYS.has(key) && typeof val === 'boolean') {
        out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getRoleNotifPrefsForRole(
  rawJson: unknown,
  role: string | null | undefined,
): Record<string, boolean> {
  const safeRole: UserRoleKey | null =
    role === 'student' || role === 'teacher' || role === 'parent' ? role : null;
  if (!safeRole) return {};
  const stored = parseRoleNotifPrefsJson(rawJson);
  const out: Record<string, boolean> = {};
  for (const key of ROLE_NOTIF_KEYS[safeRole]) {
    out[key] = stored[key] !== false;
  }
  return out;
}

export function isUserSubPrefEnabled(userId: string, preferenceKey: string | string[]): boolean {
  const keys = Array.isArray(preferenceKey) ? preferenceKey : [preferenceKey];
  if (keys.length === 0) return true;
  try {
    const row = db
      .prepare('SELECT role_notif_prefs_json FROM user_settings WHERE user_id = ?')
      .get(userId) as { role_notif_prefs_json: string | null } | undefined;
    if (!row?.role_notif_prefs_json) return true;
    const stored = parseRoleNotifPrefsJson(row.role_notif_prefs_json);
    // All referenced sub-keys must be enabled unless any explicitly turned off
    return keys.every((k) => stored[k] !== false);
  } catch {
    return true;
  }
}

export interface CreateNotificationInput {
  userId: string;
  category: NotificationCategory;
  preferenceKey?: string | string[];
  title: string;
  message: string;
  dedupeKey?: string | null;
  refType?: string | null;
  refId?: string | null;
  classroomId?: string | null;
  targetScreen?: string | null;
  targetSection?: string | null;
  targetSubtab?: string | null;
  targetItemId?: string | null;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeHHMM(value: unknown): value is string {
  return typeof value === 'string' && HHMM_RE.test(value.trim());
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function isTimeInQuietHours(
  prefs: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>,
  nowDate: Date = new Date(),
): boolean {
  if (!prefs.quietHoursEnabled) return false;
  if (!isValidTimeHHMM(prefs.quietHoursStart) || !isValidTimeHHMM(prefs.quietHoursEnd)) {
    return false;
  }
  const start = parseMinutes(prefs.quietHoursStart);
  const end = parseMinutes(prefs.quietHoursEnd);
  if (start === end) return false;
  const current = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight quiet hours (e.g. 22:00 -> 07:00)
  return current >= start || current < end;
}

export function isValidNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value);
}

export function getNotificationPreferences(userId: string): NotificationPreferences {
  const row = db
    .prepare(
      `SELECT academic_enabled, classrooms_enabled, friends_enabled, challenges_enabled,
              planner_enabled, path_lock_enabled, security_enabled, push_enabled,
              in_app_enabled, quiet_hours_enabled, quiet_hours_start, quiet_hours_end,
              updated_at
       FROM notification_preferences
       WHERE user_id = ?`,
    )
    .get(userId) as
    | {
        academic_enabled: number;
        classrooms_enabled: number;
        friends_enabled: number;
        challenges_enabled: number;
        planner_enabled: number;
        path_lock_enabled: number;
        security_enabled: number;
        push_enabled: number;
        in_app_enabled: number | null;
        quiet_hours_enabled: number | null;
        quiet_hours_start: string | null;
        quiet_hours_end: string | null;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      academic: true,
      classrooms: true,
      friends: true,
      challenges: true,
      planner: true,
      pathLock: true,
      security: true,
      pushEnabled: false,
      inAppEnabled: true,
      quietHoursEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      updatedAt: new Date(0).toISOString(),
    };
  }

  return {
    academic: row.academic_enabled !== 0,
    classrooms: row.classrooms_enabled !== 0,
    friends: row.friends_enabled !== 0,
    challenges: row.challenges_enabled !== 0,
    planner: row.planner_enabled !== 0,
    pathLock: row.path_lock_enabled !== 0,
    // Account & Security alerts remain protected and enabled
    security: true,
    pushEnabled: row.push_enabled === 1,
    inAppEnabled: row.in_app_enabled !== 0,
    quietHoursEnabled: row.quiet_hours_enabled === 1,
    quietHoursStart: isValidTimeHHMM(row.quiet_hours_start) ? row.quiet_hours_start : '22:00',
    quietHoursEnd: isValidTimeHHMM(row.quiet_hours_end) ? row.quiet_hours_end : '07:00',
    updatedAt: row.updated_at,
  };
}

export function isCategoryEnabled(
  prefs: NotificationPreferences,
  category: NotificationCategory,
): boolean {
  switch (category) {
    case 'academic':
      return prefs.academic;
    case 'classrooms':
      return prefs.classrooms;
    case 'friends':
      return prefs.friends;
    case 'challenges':
      return prefs.challenges;
    case 'planner':
      return prefs.planner;
    case 'path_lock':
      return prefs.pathLock;
    case 'security':
      return true;
  }
}

export function createNotification(input: CreateNotificationInput): string | null {
  try {
    const prefs = getNotificationPreferences(input.userId);
    if (input.category !== 'security') {
      if (!isCategoryEnabled(prefs, input.category)) {
        return null;
      }
      if (input.preferenceKey && !isUserSubPrefEnabled(input.userId, input.preferenceKey)) {
        return null;
      }
      // If user disabled both in-app and push delivery, skip storing non-security alerts
      if (!prefs.inAppEnabled && !prefs.pushEnabled) {
        return null;
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const title = input.title.trim().slice(0, 120);
    const message = input.message.trim().slice(0, 320);
    if (!title || !message) return null;

    const result = db
      .prepare(
        `INSERT OR IGNORE INTO notifications (
           id, user_id, category, title, message, is_read, read_at,
           dedupe_key, ref_type, ref_id, classroom_id,
           target_screen, target_section, target_subtab, target_item_id, created_at
         ) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.category,
        title,
        message,
        input.dedupeKey ?? null,
        input.refType ?? null,
        input.refId ?? null,
        input.classroomId ?? null,
        input.targetScreen ?? null,
        input.targetSection ?? null,
        input.targetSubtab ?? null,
        input.targetItemId ?? null,
        nowIso,
      );

    if (result.changes > 0) {
      const canPush =
        prefs.pushEnabled &&
        (input.category === 'security' ||
          (isCategoryEnabled(prefs, input.category) && !isTimeInQuietHours(prefs)));
      if (canPush) {
        void sendPushToUserDevices(input.userId, {
          notificationId: id,
          category: input.category,
          title,
          body: message,
          tag: `path-${id}`,
          target: {
            screen: input.targetScreen ?? null,
            section: input.targetSection ?? null,
            subtab: input.targetSubtab ?? null,
            classroomId: input.classroomId ?? null,
            itemId: input.targetItemId ?? null,
          },
        }).catch(() => {
          // Push delivery errors never block in-app notification persistence
        });
      }
      return id;
    }
    return null;
  } catch {
    return null;
  }
}

export function getChallengeFormatLabel(participantCount: number): string {
  if (participantCount === 2) return '1v1';
  if (participantCount === 3) return '1v1v1';
  if (participantCount === 4) return '1v1v1v1';
  return `${participantCount} players`;
}

export function getClassroomStudentIds(classroomId: string): string[] {
  const rows = db
    .prepare(
      `SELECT user_id FROM classroom_members
       WHERE classroom_id = ? AND role = 'student'`,
    )
    .all(classroomId) as Array<{ user_id: string }>;
  return rows.map((r) => r.user_id);
}

export function getClassroomOtherMemberIds(classroomId: string, excludeUserId: string): string[] {
  const rows = db
    .prepare(
      `SELECT user_id FROM classroom_members
       WHERE classroom_id = ? AND user_id != ?`,
    )
    .all(classroomId, excludeUserId) as Array<{ user_id: string }>;
  return rows.map((r) => r.user_id);
}

export function getClassroomName(classroomId: string): string {
  const row = db
    .prepare('SELECT name FROM classrooms WHERE id = ?')
    .get(classroomId) as { name: string } | undefined;
  return row?.name ?? 'Classroom';
}
