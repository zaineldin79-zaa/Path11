import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import {
  db,
  findUserById,
  parseFriendRequestPrivacy,
  parseProfileVisibility,
  toPublicUser,
} from './db.ts';
import type { UserRecord } from './db.ts';
import {
  hashPassword,
  isEmailDeliveryConfigured,
  isRateLimited,
  validateOptionalEmail,
  validatePassword,
  verifyPassword,
} from './auth.ts';
import { validateDisplayName, validateSafeAvatarDataUrl } from './social.ts';
import {
  clearTouchCacheForUserMobileSessions,
  listActiveMobileSessionsForUser,
  revokeAllMobileSessionsForUser,
  revokeAllMobileSessionsForUserInTx,
  revokeMobileSessionBySafeId,
} from './mobileAuth.ts';
import { clearSessionTouch } from './presence.ts';
import {
  ROLE_NOTIF_KEYS,
  createNotification,
  getNotificationPreferences,
  getRoleNotifPrefsForRole,
  parseRoleNotifPrefsJson,
} from './notifications.ts';
import type { UserRoleKey } from './notifications.ts';

export type PlannerWeekStart = 'monday' | 'sunday';
export type AppearanceContrast = 'default' | 'high_contrast';
export type AppearanceDensity = 'comfortable' | 'compact';
export type AppearanceMotion = 'system' | 'normal' | 'reduce';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AppLanguage = 'en' | 'ar' | 'fr';

export interface UserSettingsData {
  plannerWeekStart: PlannerWeekStart;
  plannerRemindersEnabled: boolean;
  plannerUpcomingTaskRemindersEnabled: boolean;
  plannerDailyNotificationEnabled: boolean;
  plannerReminderHour: number;
  plannerShowCompleted: boolean;
  plannerCompactView: boolean;
  focusSoundEnabled: boolean;
  focusBreakRemindersEnabled: boolean;
  focusVibrationEnabled: boolean;
  soundEnabled: boolean;
  soundUiEnabled: boolean;
  soundSummitEnabled: boolean;
  soundVoltEnabled: boolean;
  soundNotificationsEnabled: boolean;
  soundVolume: number;
  pathLockAutoActivate: boolean;
  themeMode: ThemeMode;
  appearanceContrast: AppearanceContrast;
  appearanceDensity: AppearanceDensity;
  appearanceMotion: AppearanceMotion;
  language: AppLanguage;
  roleNotifPrefs: Record<string, boolean>;
  updatedAt: string;
}

interface SettingsRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
  getCurrentSessionTokenHash: (req: Request) => string | null;
  getCurrentMobileFamilyId?: (req: Request) => string | null;
  clearSessionCookie: (req: Request, res: Response) => void;
}

function readAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const APP_VERSION = readAppVersion();

export function deriveSafeSessionId(tokenHash: string): string {
  return crypto.createHash('sha256').update(`path-sid:${tokenHash}`).digest('hex').slice(0, 16);
}

export function summarizeUserAgent(rawUa: string | undefined): string {
  if (!rawUa || typeof rawUa !== 'string') return 'Unknown device';
  const ua = rawUa.slice(0, 300);

  let os = 'Browser';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  return browser ? `${browser} on ${os}` : os;
}

export function getUserSettings(
  userId: string,
  userRole?: string | null,
): UserSettingsData {
  const effectiveRole =
    userRole !== undefined
      ? userRole
      : ((db.prepare('SELECT user_type FROM users WHERE id = ?').get(userId) as
          | { user_type: string | null }
          | undefined)?.user_type ?? null);

  const row = db
    .prepare(
      `SELECT planner_week_start, planner_reminders_enabled, planner_upcoming_task_reminders_enabled,
              planner_daily_notification_enabled, planner_reminder_hour, planner_show_completed,
              planner_compact_view, focus_sound_enabled, focus_break_reminders_enabled,
              focus_vibration_enabled, sound_enabled, sound_ui_enabled, sound_summit_enabled,
              sound_volt_enabled, sound_notifications_enabled, sound_volume,
              path_lock_auto_activate, theme_mode,
              appearance_contrast, appearance_density, appearance_motion,
              role_notif_prefs_json, language, updated_at
       FROM user_settings
       WHERE user_id = ?`,
    )
    .get(userId) as
    | {
        planner_week_start: string;
        planner_reminders_enabled: number;
        planner_upcoming_task_reminders_enabled: number | null;
        planner_daily_notification_enabled: number;
        planner_reminder_hour: number;
        planner_show_completed: number;
        planner_compact_view: number;
        focus_sound_enabled: number | null;
        focus_break_reminders_enabled: number | null;
        focus_vibration_enabled: number | null;
        sound_enabled: number | null;
        sound_ui_enabled: number | null;
        sound_summit_enabled: number | null;
        sound_volt_enabled: number | null;
        sound_notifications_enabled: number | null;
        sound_volume: number | null;
        path_lock_auto_activate: number;
        theme_mode: string | null;
        appearance_contrast: string;
        appearance_density: string;
        appearance_motion: string;
        role_notif_prefs_json: string | null;
        language: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      plannerWeekStart: 'monday',
      plannerRemindersEnabled: true,
      plannerUpcomingTaskRemindersEnabled: true,
      plannerDailyNotificationEnabled: true,
      plannerReminderHour: 9,
      plannerShowCompleted: true,
      plannerCompactView: false,
      focusSoundEnabled: true,
      focusBreakRemindersEnabled: true,
      focusVibrationEnabled: true,
      soundEnabled: true,
      soundUiEnabled: true,
      soundSummitEnabled: true,
      soundVoltEnabled: true,
      soundNotificationsEnabled: true,
      soundVolume: 75,
      pathLockAutoActivate: false,
      themeMode: 'dark',
      appearanceContrast: 'default',
      appearanceDensity: 'comfortable',
      appearanceMotion: 'system',
      language: 'en',
      roleNotifPrefs: getRoleNotifPrefsForRole(null, effectiveRole),
      updatedAt: new Date(0).toISOString(),
    };
  }

  const themeMode: ThemeMode =
    row.theme_mode === 'light' || row.theme_mode === 'system' ? row.theme_mode : 'dark';

  const soundVolume =
    typeof row.sound_volume === 'number' &&
    Number.isFinite(row.sound_volume) &&
    row.sound_volume >= 0 &&
    row.sound_volume <= 100
      ? Math.round(row.sound_volume)
      : 75;

  return {
    plannerWeekStart: row.planner_week_start === 'sunday' ? 'sunday' : 'monday',
    plannerRemindersEnabled: row.planner_reminders_enabled !== 0,
    plannerUpcomingTaskRemindersEnabled: row.planner_upcoming_task_reminders_enabled !== 0,
    plannerDailyNotificationEnabled: row.planner_daily_notification_enabled !== 0,
    plannerReminderHour:
      typeof row.planner_reminder_hour === 'number' &&
      row.planner_reminder_hour >= 0 &&
      row.planner_reminder_hour <= 23
        ? row.planner_reminder_hour
        : 9,
    plannerShowCompleted: row.planner_show_completed !== 0,
    plannerCompactView: row.planner_compact_view === 1,
    focusSoundEnabled: row.focus_sound_enabled !== 0,
    focusBreakRemindersEnabled: row.focus_break_reminders_enabled !== 0,
    focusVibrationEnabled: row.focus_vibration_enabled !== 0,
    soundEnabled: row.sound_enabled !== 0,
    soundUiEnabled: row.sound_ui_enabled !== 0,
    soundSummitEnabled: row.sound_summit_enabled !== 0,
    soundVoltEnabled: row.sound_volt_enabled !== 0,
    soundNotificationsEnabled: row.sound_notifications_enabled !== 0,
    soundVolume,
    pathLockAutoActivate: row.path_lock_auto_activate === 1,
    themeMode,
    appearanceContrast: row.appearance_contrast === 'high_contrast' ? 'high_contrast' : 'default',
    appearanceDensity: row.appearance_density === 'compact' ? 'compact' : 'comfortable',
    appearanceMotion:
      row.appearance_motion === 'reduce' || row.appearance_motion === 'normal'
        ? row.appearance_motion
        : 'system',
    language: row.language === 'ar' ? 'ar' : row.language === 'fr' ? 'fr' : 'en',
    roleNotifPrefs: getRoleNotifPrefsForRole(row.role_notif_prefs_json, effectiveRole),
    updatedAt: row.updated_at,
  };
}

export function saveUserSettings(
  userId: string,
  userRole: string | null | undefined,
  next: Omit<UserSettingsData, 'updatedAt' | 'roleNotifPrefs'> & {
    rawRoleNotifPrefs: Record<string, boolean>;
  },
): UserSettingsData {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_settings (
       user_id, planner_week_start, planner_reminders_enabled,
       planner_upcoming_task_reminders_enabled, planner_daily_notification_enabled,
       planner_reminder_hour, planner_show_completed, planner_compact_view,
       focus_sound_enabled, focus_break_reminders_enabled, focus_vibration_enabled,
       sound_enabled, sound_ui_enabled, sound_summit_enabled, sound_volt_enabled,
       sound_notifications_enabled, sound_volume,
       path_lock_auto_activate, theme_mode, appearance_contrast, appearance_density,
       appearance_motion, role_notif_prefs_json, language, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       planner_week_start = excluded.planner_week_start,
       planner_reminders_enabled = excluded.planner_reminders_enabled,
       planner_upcoming_task_reminders_enabled = excluded.planner_upcoming_task_reminders_enabled,
       planner_daily_notification_enabled = excluded.planner_daily_notification_enabled,
       planner_reminder_hour = excluded.planner_reminder_hour,
       planner_show_completed = excluded.planner_show_completed,
       planner_compact_view = excluded.planner_compact_view,
       focus_sound_enabled = excluded.focus_sound_enabled,
       focus_break_reminders_enabled = excluded.focus_break_reminders_enabled,
       focus_vibration_enabled = excluded.focus_vibration_enabled,
       sound_enabled = excluded.sound_enabled,
       sound_ui_enabled = excluded.sound_ui_enabled,
       sound_summit_enabled = excluded.sound_summit_enabled,
       sound_volt_enabled = excluded.sound_volt_enabled,
       sound_notifications_enabled = excluded.sound_notifications_enabled,
       sound_volume = excluded.sound_volume,
       path_lock_auto_activate = excluded.path_lock_auto_activate,
       theme_mode = excluded.theme_mode,
       appearance_contrast = excluded.appearance_contrast,
       appearance_density = excluded.appearance_density,
       appearance_motion = excluded.appearance_motion,
       role_notif_prefs_json = excluded.role_notif_prefs_json,
       language = excluded.language,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    next.plannerWeekStart,
    next.plannerRemindersEnabled ? 1 : 0,
    next.plannerUpcomingTaskRemindersEnabled ? 1 : 0,
    next.plannerDailyNotificationEnabled ? 1 : 0,
    next.plannerReminderHour,
    next.plannerShowCompleted ? 1 : 0,
    next.plannerCompactView ? 1 : 0,
    next.focusSoundEnabled ? 1 : 0,
    next.focusBreakRemindersEnabled ? 1 : 0,
    next.focusVibrationEnabled ? 1 : 0,
    next.soundEnabled ? 1 : 0,
    next.soundUiEnabled ? 1 : 0,
    next.soundSummitEnabled ? 1 : 0,
    next.soundVoltEnabled ? 1 : 0,
    next.soundNotificationsEnabled ? 1 : 0,
    next.soundVolume,
    next.pathLockAutoActivate ? 1 : 0,
    next.themeMode,
    next.appearanceContrast,
    next.appearanceDensity,
    next.appearanceMotion,
    JSON.stringify(next.rawRoleNotifPrefs),
    next.language,
    nowIso,
  );
  return getUserSettings(userId, userRole);
}

export function registerSettingsRoutes(app: Express, deps: SettingsRouteDeps): void {
  const {
    getAuthenticatedUser,
    getCurrentSessionTokenHash,
    getCurrentMobileFamilyId,
    clearSessionCookie,
  } = deps;

  // Full settings bundle strictly scoped to the signed-in owner
  app.get('/api/settings', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to access settings.' });
      return;
    }

    res.status(200).json({
      account: {
        ...toPublicUser(user),
        recoveryEmail: user.recovery_email ?? null,
      },
      settings: getUserSettings(user.id, user.user_type),
      notificationPreferences: getNotificationPreferences(user.id),
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      appVersion: APP_VERSION,
    });
  });

  // Update display name and/or avatar URL
  app.patch('/api/settings/profile', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to update your profile.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    let nextDisplayName = user.display_name;
    let nextAvatarUrl = user.avatar_url;

    if (body && 'displayName' in body) {
      const check = validateDisplayName(body.displayName);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      nextDisplayName = check.value;
    }

    if (body && 'avatarUrl' in body) {
      if (body.avatarUrl === null || body.avatarUrl === '') {
        nextAvatarUrl = null;
      } else {
        const avatarCheck = validateSafeAvatarDataUrl(body.avatarUrl);
        if (!avatarCheck.ok) {
          res.status(400).json({ error: avatarCheck.error });
          return;
        }
        nextAvatarUrl = avatarCheck.value;
      }
    }

    db.prepare('UPDATE users SET display_name = ?, avatar_url = ? WHERE id = ?').run(
      nextDisplayName,
      nextAvatarUrl,
      user.id,
    );

    const updated = findUserById(user.id);
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    res.status(200).json({
      user: toPublicUser(updated),
      recoveryEmail: updated.recovery_email ?? null,
    });
  });

  // Update or clear optional recovery email (requires current password)
  app.patch('/api/settings/recovery-email', async (req, res) => {
    try {
      const user = getAuthenticatedUser(req);
      if (!user) {
        res.status(401).json({ error: 'Please sign in to update your recovery email.' });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      if (!currentPassword) {
        res.status(400).json({
          error: 'Please enter your current password to confirm this change.',
          field: 'currentPassword',
        });
        return;
      }

      const validPassword = await verifyPassword(
        currentPassword,
        user.password_salt,
        user.password_hash,
      );
      if (!validPassword) {
        res.status(401).json({ error: 'Incorrect current password.', field: 'currentPassword' });
        return;
      }

      const emailCheck = validateOptionalEmail(body?.recoveryEmail);
      if (!emailCheck.ok || !emailCheck.value) {
        res.status(400).json({ error: emailCheck.error, field: 'recoveryEmail' });
        return;
      }

      db.prepare(
        'UPDATE users SET recovery_email = ?, recovery_email_lower = ? WHERE id = ?',
      ).run(emailCheck.value.email, emailCheck.value.lower, user.id);

      createNotification({
        userId: user.id,
        category: 'security',
        title: emailCheck.value.email ? 'Recovery email updated' : 'Recovery email removed',
        message: emailCheck.value.email
          ? 'Your optional recovery email address was updated.'
          : 'Your optional recovery email address was removed from your account.',
        dedupeKey: `recovery_email:${user.id}:${Math.floor(Date.now() / 60000)}`,
        refType: 'security',
        refId: user.id,
        targetScreen: 'settings',
      });

      const updated = findUserById(user.id);
      if (!updated) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      res.status(200).json({
        user: toPublicUser(updated),
        recoveryEmail: updated.recovery_email ?? null,
      });
    } catch {
      res.status(500).json({ error: 'Could not update your recovery email right now.' });
    }
  });

  // Change password (verifies current password, invalidates all other sessions)
  app.post('/api/settings/password', async (req, res) => {
    try {
      const user = getAuthenticatedUser(req);
      if (!user) {
        res.status(401).json({ error: 'Please sign in to change your password.' });
        return;
      }

      if (isRateLimited(`pw-change:${user.id}`, 10, 15 * 60 * 1000)) {
        res.status(429).json({ error: 'Too many password attempts. Please try again later.' });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      if (!currentPassword) {
        res.status(400).json({ error: 'Please enter your current password.', field: 'currentPassword' });
        return;
      }

      const validCurrent = await verifyPassword(
        currentPassword,
        user.password_salt,
        user.password_hash,
      );
      if (!validCurrent) {
        res.status(401).json({ error: 'Incorrect current password.', field: 'currentPassword' });
        return;
      }

      const passwordCheck = validatePassword(body?.newPassword);
      if (!passwordCheck.ok || !passwordCheck.value) {
        res.status(400).json({ error: passwordCheck.error, field: 'newPassword' });
        return;
      }

      if (passwordCheck.value === currentPassword) {
        res.status(400).json({
          error: 'Please choose a new password that differs from your current password.',
          field: 'newPassword',
        });
        return;
      }

      if (
        typeof body?.confirmPassword !== 'string' ||
        body.confirmPassword !== passwordCheck.value
      ) {
        res.status(400).json({ error: 'New passwords do not match.', field: 'confirmPassword' });
        return;
      }

      const { hash, salt } = await hashPassword(passwordCheck.value);
      const currentTokenHash = getCurrentSessionTokenHash(req);
      const currentMobileFamilyId = getCurrentMobileFamilyId?.(req) ?? null;
      let revokedCount = 0;
      let clearedMobileHashes: string[] = [];

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(
          hash,
          salt,
          user.id,
        );
        if (currentTokenHash) {
          const result = db
            .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
            .run(user.id, currentTokenHash);
          revokedCount += Number(result.changes ?? 0);
        } else {
          const result = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
          revokedCount += Number(result.changes ?? 0);
        }
        const mobileRevoked = revokeAllMobileSessionsForUserInTx(user.id, {
          exceptFamilyId: currentMobileFamilyId,
          reason: 'password_changed',
        });
        revokedCount += mobileRevoked.revokedCount;
        clearedMobileHashes = mobileRevoked.clearedAccessHashes;
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }

      for (const h of clearedMobileHashes) {
        clearSessionTouch(h);
      }

      createNotification({
        userId: user.id,
        category: 'security',
        title: 'Password changed',
        message:
          revokedCount > 0
            ? `Your PATH password was updated and ${revokedCount} other ${revokedCount === 1 ? 'session was' : 'sessions were'} signed out.`
            : 'Your PATH password was updated securely.',
        dedupeKey: `pw_change:${user.id}:${Math.floor(Date.now() / 60000)}`,
        refType: 'security',
        refId: user.id,
        targetScreen: 'settings',
      });

      res.status(200).json({
        ok: true,
        revokedOtherSessions: revokedCount,
        message: 'Your password has been updated.',
      });
    } catch {
      res.status(500).json({ error: 'Could not change your password right now.' });
    }
  });

  // Privacy & Security settings
  app.patch('/api/settings/privacy', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to update privacy settings.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;

    let nextProfileVisibility = parseProfileVisibility(user.profile_visibility);
    if (body && 'profileVisibility' in body) {
      if (
        body.profileVisibility !== 'everyone' &&
        body.profileVisibility !== 'friends' &&
        body.profileVisibility !== 'private'
      ) {
        res.status(400).json({ error: 'Invalid profile visibility option.' });
        return;
      }
      nextProfileVisibility = body.profileVisibility;
    }

    let nextFriendRequestPrivacy = parseFriendRequestPrivacy(user.friend_request_privacy);
    if (body && 'friendRequestPrivacy' in body) {
      if (body.friendRequestPrivacy !== 'everyone' && body.friendRequestPrivacy !== 'nobody') {
        res.status(400).json({ error: 'Invalid friend request privacy option.' });
        return;
      }
      nextFriendRequestPrivacy = body.friendRequestPrivacy;
    }

    const nextSearchVisible =
      typeof body?.searchVisible === 'boolean'
        ? body.searchVisible
          ? 1
          : 0
        : user.search_visible !== 0
          ? 1
          : 0;
    const nextGlobalVisible =
      typeof body?.globalLeaderboardVisible === 'boolean'
        ? body.globalLeaderboardVisible
          ? 1
          : 0
        : user.global_leaderboard_visible === 1
          ? 1
          : 0;

    db.prepare(
      `UPDATE users
       SET profile_visibility = ?,
           friend_request_privacy = ?,
           search_visible = ?,
           global_leaderboard_visible = ?
       WHERE id = ?`,
    ).run(
      nextProfileVisibility,
      nextFriendRequestPrivacy,
      nextSearchVisible,
      nextGlobalVisible,
      user.id,
    );

    const updated = findUserById(user.id);
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    res.status(200).json({ user: toPublicUser(updated) });
  });

  // Role-isolated Planner, Focus Timer, PATH LOCK, Appearance, Language & Role Notification settings
  app.patch('/api/settings/preferences', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to save preferences.' });
      return;
    }

    const userRole: UserRoleKey | null =
      user.user_type === 'student' || user.user_type === 'teacher' || user.user_type === 'parent'
        ? user.user_type
        : null;

    const current = getUserSettings(user.id, userRole);
    const body = req.body as Record<string, unknown> | undefined;

    // Enforce strict role isolation on student-only planner / focus / PATH LOCK fields
    const STUDENT_ONLY_FIELDS = [
      'plannerWeekStart',
      'plannerRemindersEnabled',
      'plannerUpcomingTaskRemindersEnabled',
      'plannerDailyNotificationEnabled',
      'plannerReminderHour',
      'plannerShowCompleted',
      'plannerCompactView',
      'focusSoundEnabled',
      'focusBreakRemindersEnabled',
      'focusVibrationEnabled',
      'pathLockAutoActivate',
    ];
    if (body && userRole !== 'student') {
      for (const field of STUDENT_ONLY_FIELDS) {
        if (field in body) {
          res.status(403).json({
            error: 'These preferences are only available for Student accounts.',
          });
          return;
        }
      }
    }

    let plannerWeekStart: PlannerWeekStart = current.plannerWeekStart;
    if (body && 'plannerWeekStart' in body) {
      if (body.plannerWeekStart !== 'monday' && body.plannerWeekStart !== 'sunday') {
        res.status(400).json({ error: 'Week start must be Monday or Sunday.' });
        return;
      }
      plannerWeekStart = body.plannerWeekStart;
    }

    let plannerReminderHour = current.plannerReminderHour;
    if (body && 'plannerReminderHour' in body) {
      const h = body.plannerReminderHour;
      if (typeof h !== 'number' || !Number.isInteger(h) || h < 0 || h > 23) {
        res.status(400).json({ error: 'Reminder hour must be between 0 and 23.' });
        return;
      }
      plannerReminderHour = h;
    }

    let themeMode: ThemeMode = current.themeMode;
    if (body && 'themeMode' in body) {
      if (body.themeMode !== 'dark' && body.themeMode !== 'light' && body.themeMode !== 'system') {
        res.status(400).json({ error: 'Theme mode must be dark, light, or system.' });
        return;
      }
      themeMode = body.themeMode;
    }

    let appearanceContrast: AppearanceContrast = current.appearanceContrast;
    if (body && 'appearanceContrast' in body) {
      if (body.appearanceContrast !== 'default' && body.appearanceContrast !== 'high_contrast') {
        res.status(400).json({ error: 'Invalid contrast preference.' });
        return;
      }
      appearanceContrast = body.appearanceContrast;
    }

    let appearanceDensity: AppearanceDensity = current.appearanceDensity;
    if (body && 'appearanceDensity' in body) {
      if (body.appearanceDensity !== 'comfortable' && body.appearanceDensity !== 'compact') {
        res.status(400).json({ error: 'Invalid density preference.' });
        return;
      }
      appearanceDensity = body.appearanceDensity;
    }

    let appearanceMotion: AppearanceMotion = current.appearanceMotion;
    if (body && 'appearanceMotion' in body) {
      if (
        body.appearanceMotion !== 'system' &&
        body.appearanceMotion !== 'normal' &&
        body.appearanceMotion !== 'reduce'
      ) {
        res.status(400).json({ error: 'Invalid motion preference.' });
        return;
      }
      appearanceMotion = body.appearanceMotion;
    }

    let language: AppLanguage = current.language;
    if (body && 'language' in body) {
      if (body.language !== 'en' && body.language !== 'ar' && body.language !== 'fr') {
        res.status(400).json({ error: 'Unsupported language selection.' });
        return;
      }
      language = body.language;
    }

    // Load existing raw JSON so updating current role never drops unrelated data
    const existingJsonRow = db
      .prepare('SELECT role_notif_prefs_json FROM user_settings WHERE user_id = ?')
      .get(user.id) as { role_notif_prefs_json: string | null } | undefined;
    const rawRoleNotifPrefs = parseRoleNotifPrefsJson(existingJsonRow?.role_notif_prefs_json);

    if (body && 'roleNotifPrefs' in body) {
      if (
        !body.roleNotifPrefs ||
        typeof body.roleNotifPrefs !== 'object' ||
        Array.isArray(body.roleNotifPrefs)
      ) {
        res.status(400).json({ error: 'Invalid notification preferences payload.' });
        return;
      }
      if (!userRole) {
        res.status(403).json({ error: 'Please complete account role selection first.' });
        return;
      }
      const allowedSet = new Set<string>(ROLE_NOTIF_KEYS[userRole]);
      for (const [key, val] of Object.entries(body.roleNotifPrefs as Record<string, unknown>)) {
        if (!allowedSet.has(key)) {
          res.status(403).json({
            error: 'Notification preference does not belong to your account role.',
          });
          return;
        }
        if (typeof val !== 'boolean') {
          res.status(400).json({ error: 'Notification preference values must be boolean.' });
          return;
        }
        rawRoleNotifPrefs[key] = val;
      }
    }

    let soundVolume = current.soundVolume;
    if (body && 'soundVolume' in body) {
      const vol = body.soundVolume;
      if (typeof vol !== 'number' || !Number.isInteger(vol) || vol < 0 || vol > 100) {
        res.status(400).json({ error: 'Sound volume must be an integer between 0 and 100.' });
        return;
      }
      soundVolume = vol;
    }

    const updated = saveUserSettings(user.id, userRole, {
      plannerWeekStart,
      plannerRemindersEnabled:
        typeof body?.plannerRemindersEnabled === 'boolean'
          ? body.plannerRemindersEnabled
          : current.plannerRemindersEnabled,
      plannerUpcomingTaskRemindersEnabled:
        typeof body?.plannerUpcomingTaskRemindersEnabled === 'boolean'
          ? body.plannerUpcomingTaskRemindersEnabled
          : current.plannerUpcomingTaskRemindersEnabled,
      plannerDailyNotificationEnabled:
        typeof body?.plannerDailyNotificationEnabled === 'boolean'
          ? body.plannerDailyNotificationEnabled
          : current.plannerDailyNotificationEnabled,
      plannerReminderHour,
      plannerShowCompleted:
        typeof body?.plannerShowCompleted === 'boolean'
          ? body.plannerShowCompleted
          : current.plannerShowCompleted,
      plannerCompactView:
        typeof body?.plannerCompactView === 'boolean'
          ? body.plannerCompactView
          : current.plannerCompactView,
      focusSoundEnabled:
        typeof body?.focusSoundEnabled === 'boolean'
          ? body.focusSoundEnabled
          : current.focusSoundEnabled,
      focusBreakRemindersEnabled:
        typeof body?.focusBreakRemindersEnabled === 'boolean'
          ? body.focusBreakRemindersEnabled
          : current.focusBreakRemindersEnabled,
      focusVibrationEnabled:
        typeof body?.focusVibrationEnabled === 'boolean'
          ? body.focusVibrationEnabled
          : current.focusVibrationEnabled,
      soundEnabled:
        typeof body?.soundEnabled === 'boolean'
          ? body.soundEnabled
          : current.soundEnabled,
      soundUiEnabled:
        typeof body?.soundUiEnabled === 'boolean'
          ? body.soundUiEnabled
          : current.soundUiEnabled,
      soundSummitEnabled:
        typeof body?.soundSummitEnabled === 'boolean'
          ? body.soundSummitEnabled
          : current.soundSummitEnabled,
      soundVoltEnabled:
        typeof body?.soundVoltEnabled === 'boolean'
          ? body.soundVoltEnabled
          : current.soundVoltEnabled,
      soundNotificationsEnabled:
        typeof body?.soundNotificationsEnabled === 'boolean'
          ? body.soundNotificationsEnabled
          : current.soundNotificationsEnabled,
      soundVolume,
      pathLockAutoActivate:
        typeof body?.pathLockAutoActivate === 'boolean'
          ? body.pathLockAutoActivate
          : current.pathLockAutoActivate,
      themeMode,
      appearanceContrast,
      appearanceDensity,
      appearanceMotion,
      rawRoleNotifPrefs,
      language,
    });

    res.status(200).json({ settings: updated });
  });

  // Active session management (never exposes raw tokens or token_hash)
  app.get('/api/settings/sessions', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view active sessions.' });
      return;
    }

    const currentTokenHash = getCurrentSessionTokenHash(req);
    const currentMobileFamilyId = getCurrentMobileFamilyId?.(req) ?? null;
    const nowIso = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT token_hash, created_at, expires_at, user_agent, last_active_at
         FROM sessions
         WHERE user_id = ? AND expires_at > ?
         ORDER BY COALESCE(last_active_at, created_at) DESC`,
      )
      .all(user.id, nowIso) as Array<{
      token_hash: string;
      created_at: string;
      expires_at: string;
      user_agent: string | null;
      last_active_at: string | null;
    }>;

    const webSessions = rows.map((row) => ({
      sessionId: deriveSafeSessionId(row.token_hash),
      isCurrent: Boolean(currentTokenHash && row.token_hash === currentTokenHash),
      clientType: 'web' as const,
      deviceLabel: row.user_agent?.trim() || 'Active session',
      createdAt: row.created_at,
      lastActiveAt: row.last_active_at || row.created_at,
      expiresAt: row.expires_at,
    }));

    const mobileSessions = listActiveMobileSessionsForUser(user.id, currentMobileFamilyId);
    const combined = [...webSessions, ...mobileSessions].sort(
      (a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt),
    );

    res.status(200).json({ sessions: combined });
  });

  app.delete('/api/settings/sessions/:sessionId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to manage sessions.' });
      return;
    }

    const targetId = String(req.params.sessionId || '');
    const currentTokenHash = getCurrentSessionTokenHash(req);
    const currentMobileFamilyId = getCurrentMobileFamilyId?.(req) ?? null;

    if (targetId.startsWith('mob_')) {
      const outcome = revokeMobileSessionBySafeId(user.id, targetId, currentMobileFamilyId);
      if (outcome === 'not_found') {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      if (outcome === 'is_current') {
        res.status(400).json({ error: 'Use Log Out to end your current session.' });
        return;
      }
      res.status(200).json({ ok: true });
      return;
    }

    const rows = db
      .prepare('SELECT token_hash FROM sessions WHERE user_id = ?')
      .all(user.id) as Array<{ token_hash: string }>;

    const matched = rows.find((r) => deriveSafeSessionId(r.token_hash) === targetId);
    if (!matched) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (currentTokenHash && matched.token_hash === currentTokenHash) {
      res.status(400).json({ error: 'Use Log Out to end your current session.' });
      return;
    }

    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash = ?').run(
      user.id,
      matched.token_hash,
    );

    res.status(200).json({ ok: true });
  });

  app.post('/api/settings/sessions/revoke-others', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to manage sessions.' });
      return;
    }

    const currentTokenHash = getCurrentSessionTokenHash(req);
    const currentMobileFamilyId = getCurrentMobileFamilyId?.(req) ?? null;

    const webResult = currentTokenHash
      ? db
          .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
          .run(user.id, currentTokenHash)
      : db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);

    const mobileRevokedCount = revokeAllMobileSessionsForUser(user.id, {
      exceptFamilyId: currentMobileFamilyId,
      reason: 'revoke_others',
    });

    res
      .status(200)
      .json({ ok: true, revokedCount: Number(webResult.changes ?? 0) + mobileRevokedCount });
  });

  // Secure account deletion (requires current password + exact typed confirmation phrase 'DELETE')
  app.delete('/api/settings/account', async (req, res) => {
    try {
      const user = getAuthenticatedUser(req);
      if (!user) {
        res.status(401).json({ error: 'Please sign in to delete your account.' });
        return;
      }

      if (isRateLimited(`acct-delete:${user.id}`, 5, 15 * 60 * 1000)) {
        res.status(429).json({ error: 'Too many attempts. Please wait before trying again.' });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      const confirmation = typeof body?.confirmation === 'string' ? body.confirmation.trim() : '';

      if (confirmation !== 'DELETE') {
        res.status(400).json({
          error: 'Please type DELETE exactly to confirm permanent account deletion.',
          field: 'confirmation',
        });
        return;
      }

      if (!currentPassword) {
        res.status(400).json({
          error: 'Please enter your current password to delete your account.',
          field: 'currentPassword',
        });
        return;
      }

      const validPassword = await verifyPassword(
        currentPassword,
        user.password_salt,
        user.password_hash,
      );
      if (!validPassword) {
        res.status(401).json({
          error: 'Incorrect password. Account deletion was cancelled.',
          field: 'currentPassword',
        });
        return;
      }

      clearTouchCacheForUserMobileSessions(user.id);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }

      clearSessionCookie(req, res);
      res.status(200).json({
        ok: true,
        message: 'Your account and associated data have been permanently deleted.',
      });
    } catch {
      res.status(500).json({ error: 'Could not delete your account right now.' });
    }
  });
}
