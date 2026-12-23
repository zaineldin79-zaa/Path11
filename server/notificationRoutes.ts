import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import {
  createNotification,
  getNotificationPreferences,
  isValidNotificationCategory,
  isValidTimeHHMM,
} from './notifications.ts';
import { getPushProviderStatus } from './pushService.ts';
import type { PushPlatform, PushProviderId } from './pushService.ts';
import { syncParentUpcomingDeadlines } from './parentHelpers.ts';

interface NotificationRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

interface NotificationRow {
  id: string;
  user_id: string;
  category: string;
  title: string;
  message: string;
  is_read: number;
  read_at: string | null;
  ref_type: string | null;
  ref_id: string | null;
  classroom_id: string | null;
  target_screen: string | null;
  target_section: string | null;
  target_subtab: string | null;
  target_item_id: string | null;
  created_at: string;
}

function formatNotificationRow(row: NotificationRow) {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    message: row.message,
    isRead: row.is_read === 1,
    readAt: row.read_at,
    refType: row.ref_type,
    refId: row.ref_id,
    classroomId: row.classroom_id,
    target: {
      screen: row.target_screen,
      section: row.target_section,
      subtab: row.target_subtab,
      itemId: row.target_item_id,
      classroomId: row.classroom_id,
    },
    createdAt: row.created_at,
  };
}

/**
 * Generates real, deduplicated reminder notifications strictly from actual upcoming
 * deadlines, scheduled exams, and unfinished required planner tasks for this user.
 * Never creates fabricated or demo notifications.
 */
function syncRealReminderNotifications(
  user: UserRecord,
  localDateParam: string | null,
  localHourParam: number | null,
): void {
  const nowMs = Date.now();
  const soonIso = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  if (user.user_type === 'student') {
    // Upcoming homework deadlines within next 24h (unsubmitted only)
    const dueHomework = db
      .prepare(
        `SELECT a.id, a.classroom_id, a.title, a.due_at, c.name AS classroom_name
         FROM homework_assignments a
         INNER JOIN classroom_members m
           ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = a.classroom_id
         LEFT JOIN homework_submissions s
           ON s.assignment_id = a.id AND s.student_id = ?
         WHERE a.due_at IS NOT NULL
           AND a.due_at >= ?
           AND a.due_at <= ?
           AND (s.status IS NULL OR s.status = 'in_progress')`,
      )
      .all(user.id, user.id, nowIso, soonIso) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      due_at: string;
      classroom_name: string;
    }>;

    for (const hw of dueHomework) {
      const dueDay = hw.due_at.slice(0, 10);
      createNotification({
        userId: user.id,
        category: 'academic',
        preferenceKey: 'assignmentDeadlines',
        title: 'Homework deadline soon',
        message: `${hw.title} (${hw.classroom_name}) is due within 24 hours.`,
        dedupeKey: `hw_due:${hw.id}:${dueDay}`,
        refType: 'homework',
        refId: hw.id,
        classroomId: hw.classroom_id,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'homework',
        targetItemId: hw.id,
      });
    }

    // Upcoming exams starting within next 24h (unsubmitted only)
    const upcomingExams = db
      .prepare(
        `SELECT e.id, e.classroom_id, e.title, e.starts_at, c.name AS classroom_name
         FROM exams e
         INNER JOIN classroom_members m
           ON m.classroom_id = e.classroom_id AND m.user_id = ? AND m.role = 'student'
         INNER JOIN classrooms c ON c.id = e.classroom_id
         LEFT JOIN exam_submissions s
           ON s.exam_id = e.id AND s.student_id = ?
         WHERE e.starts_at IS NOT NULL
           AND e.starts_at >= ?
           AND e.starts_at <= ?
           AND s.id IS NULL`,
      )
      .all(user.id, user.id, nowIso, soonIso) as Array<{
      id: string;
      classroom_id: string;
      title: string;
      starts_at: string;
      classroom_name: string;
    }>;

    for (const exam of upcomingExams) {
      const examDay = exam.starts_at.slice(0, 10);
      createNotification({
        userId: user.id,
        category: 'academic',
        preferenceKey: 'assignmentDeadlines',
        title: 'Exam reminder',
        message: `${exam.title} (${exam.classroom_name}) starts within 24 hours.`,
        dedupeKey: `exam_due:${exam.id}:${examDay}`,
        refType: 'exam',
        refId: exam.id,
        classroomId: exam.classroom_id,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'exams',
        targetItemId: exam.id,
      });
    }

    // Unfinished required tasks in today's planner (respects user's saved planner reminder settings)
    if (localDateParam && /^\d{4}-\d{2}-\d{2}$/.test(localDateParam)) {
      const plannerSettings = db
        .prepare(
          `SELECT planner_reminders_enabled, planner_upcoming_task_reminders_enabled,
                  planner_daily_notification_enabled, planner_reminder_hour
           FROM user_settings WHERE user_id = ?`,
        )
        .get(user.id) as
        | {
            planner_reminders_enabled: number;
            planner_upcoming_task_reminders_enabled: number | null;
            planner_daily_notification_enabled: number;
            planner_reminder_hour: number;
          }
        | undefined;
      const remindersEnabled =
        !plannerSettings ||
        (plannerSettings.planner_reminders_enabled !== 0 &&
          plannerSettings.planner_upcoming_task_reminders_enabled !== 0 &&
          plannerSettings.planner_daily_notification_enabled !== 0);
      const reminderHour =
        typeof plannerSettings?.planner_reminder_hour === 'number'
          ? plannerSettings.planner_reminder_hour
          : 14;
      const shouldRemind =
        remindersEnabled && (localHourParam === null || localHourParam >= reminderHour);
      if (shouldRemind) {
        const pendingRow = db
          .prepare(
            `SELECT COUNT(*) AS count
             FROM planner_tasks
             WHERE user_id = ? AND task_date = ? AND is_required = 1 AND is_completed = 0`,
          )
          .get(user.id, localDateParam) as { count: number } | undefined;
        const count = Number(pendingRow?.count ?? 0);
        if (count > 0) {
          createNotification({
            userId: user.id,
            category: 'planner',
            title: 'Required tasks remaining',
            message: `You have ${count} required ${count === 1 ? 'task' : 'tasks'} left in today's Daily Plan.`,
            dedupeKey: `planner_unfinished:${localDateParam}`,
            refType: 'planner',
            refId: localDateParam,
            targetScreen: 'planner',
            targetSection: null,
            targetSubtab: null,
            targetItemId: localDateParam,
          });
        }
      }
    }
  } else if (user.user_type === 'parent') {
    syncParentUpcomingDeadlines(user.id);
  }
}

export function registerNotificationRoutes(
  app: Express,
  deps: NotificationRouteDeps,
): void {
  const { getAuthenticatedUser } = deps;

  app.get('/api/notifications/unread-count', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { count: number } | undefined;

    res.status(200).json({ unreadCount: Number(row?.count ?? 0) });
  });

  app.get('/api/notifications', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view notifications.' });
      return;
    }

    const localDate =
      typeof req.query.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.localDate)
        ? req.query.localDate
        : null;
    const rawHour = typeof req.query.localHour === 'string' ? Number(req.query.localHour) : NaN;
    const localHour =
      Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : null;

    syncRealReminderNotifications(user, localDate, localHour);

    const categoryParam = req.query.category;
    let rows: NotificationRow[];
    if (categoryParam && isValidNotificationCategory(categoryParam)) {
      rows = db
        .prepare(
          `SELECT id, user_id, category, title, message, is_read, read_at,
                  ref_type, ref_id, classroom_id, target_screen, target_section,
                  target_subtab, target_item_id, created_at
           FROM notifications
           WHERE user_id = ? AND category = ?
           ORDER BY created_at DESC
           LIMIT 150`,
        )
        .all(user.id, categoryParam) as unknown as NotificationRow[];
    } else {
      rows = db
        .prepare(
          `SELECT id, user_id, category, title, message, is_read, read_at,
                  ref_type, ref_id, classroom_id, target_screen, target_section,
                  target_subtab, target_item_id, created_at
           FROM notifications
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT 150`,
        )
        .all(user.id) as unknown as NotificationRow[];
    }

    const unreadRow = db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { count: number } | undefined;

    res.status(200).json({
      notifications: rows.map(formatNotificationRow),
      unreadCount: Number(unreadRow?.count ?? 0),
      preferences: getNotificationPreferences(user.id),
      serverTime: new Date().toISOString(),
    });
  });

  app.post('/api/notifications/read-all', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE notifications
         SET is_read = 1, read_at = ?
         WHERE user_id = ? AND is_read = 0`,
      )
      .run(nowIso, user.id);

    res.status(200).json({ ok: true, updated: Number(result.changes ?? 0), unreadCount: 0 });
  });

  app.post('/api/notifications/:id/read', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE notifications
         SET is_read = 1, read_at = COALESCE(read_at, ?)
         WHERE id = ? AND user_id = ?`,
      )
      .run(nowIso, req.params.id, user.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }

    const unreadRow = db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { count: number } | undefined;

    res.status(200).json({ ok: true, unreadCount: Number(unreadRow?.count ?? 0) });
  });

  app.delete('/api/notifications/:id', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const result = db
      .prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?')
      .run(req.params.id, user.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }

    const unreadRow = db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { count: number } | undefined;

    res.status(200).json({ ok: true, unreadCount: Number(unreadRow?.count ?? 0) });
  });

  app.delete('/api/notifications', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const result = db
      .prepare('DELETE FROM notifications WHERE user_id = ?')
      .run(user.id);

    res.status(200).json({ ok: true, deleted: Number(result.changes ?? 0), unreadCount: 0 });
  });

  app.get('/api/notifications/preferences', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    res.status(200).json({ preferences: getNotificationPreferences(user.id) });
  });

  app.patch('/api/notifications/preferences', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const current = getNotificationPreferences(user.id);
    const body = req.body as Record<string, unknown> | undefined;

    const nextStart =
      body && 'quietHoursStart' in body
        ? isValidTimeHHMM(body.quietHoursStart)
          ? (body.quietHoursStart as string).trim()
          : null
        : current.quietHoursStart;
    if (nextStart === null) {
      res.status(400).json({ error: 'Quiet hours start time must be in HH:MM format.' });
      return;
    }

    const nextEnd =
      body && 'quietHoursEnd' in body
        ? isValidTimeHHMM(body.quietHoursEnd)
          ? (body.quietHoursEnd as string).trim()
          : null
        : current.quietHoursEnd;
    if (nextEnd === null) {
      res.status(400).json({ error: 'Quiet hours end time must be in HH:MM format.' });
      return;
    }

    const next = {
      academic: typeof body?.academic === 'boolean' ? body.academic : current.academic,
      classrooms: typeof body?.classrooms === 'boolean' ? body.classrooms : current.classrooms,
      friends: typeof body?.friends === 'boolean' ? body.friends : current.friends,
      challenges: typeof body?.challenges === 'boolean' ? body.challenges : current.challenges,
      planner: typeof body?.planner === 'boolean' ? body.planner : current.planner,
      pathLock: typeof body?.pathLock === 'boolean' ? body.pathLock : current.pathLock,
      // Account & Security alerts are always protected and stay enabled
      security: true as const,
      pushEnabled: typeof body?.pushEnabled === 'boolean' ? body.pushEnabled : current.pushEnabled,
      inAppEnabled:
        typeof body?.inAppEnabled === 'boolean' ? body.inAppEnabled : current.inAppEnabled,
      quietHoursEnabled:
        typeof body?.quietHoursEnabled === 'boolean'
          ? body.quietHoursEnabled
          : current.quietHoursEnabled,
      quietHoursStart: nextStart,
      quietHoursEnd: nextEnd,
    };

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO notification_preferences (
         user_id, academic_enabled, classrooms_enabled, friends_enabled, challenges_enabled,
         planner_enabled, path_lock_enabled, security_enabled, push_enabled,
         in_app_enabled, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         academic_enabled = excluded.academic_enabled,
         classrooms_enabled = excluded.classrooms_enabled,
         friends_enabled = excluded.friends_enabled,
         challenges_enabled = excluded.challenges_enabled,
         planner_enabled = excluded.planner_enabled,
         path_lock_enabled = excluded.path_lock_enabled,
         security_enabled = 1,
         push_enabled = excluded.push_enabled,
         in_app_enabled = excluded.in_app_enabled,
         quiet_hours_enabled = excluded.quiet_hours_enabled,
         quiet_hours_start = excluded.quiet_hours_start,
         quiet_hours_end = excluded.quiet_hours_end,
         updated_at = excluded.updated_at`,
    ).run(
      user.id,
      next.academic ? 1 : 0,
      next.classrooms ? 1 : 0,
      next.friends ? 1 : 0,
      next.challenges ? 1 : 0,
      next.planner ? 1 : 0,
      next.pathLock ? 1 : 0,
      next.pushEnabled ? 1 : 0,
      next.inAppEnabled ? 1 : 0,
      next.quietHoursEnabled ? 1 : 0,
      next.quietHoursStart,
      next.quietHoursEnd,
      nowIso,
    );

    res.status(200).json({ preferences: getNotificationPreferences(user.id) });
  });

  // Allowlisted real PATH LOCK client events (never accepts arbitrary client text or target user ID)
  app.post('/api/notifications/path-lock-event', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const eventType = typeof body?.event === 'string' ? body.event.trim() : '';
    const minuteBucket = Math.floor(Date.now() / 60000);
    const todayKey = new Date().toISOString().slice(0, 10);

    const EVENT_MAP: Record<string, { title: string; message: string; dedupeKey: string }> = {
      activated: {
        title: 'PATH LOCK activated',
        message: 'Focus restrictions are now active according to your saved settings.',
        dedupeKey: `lock_activated:${minuteBucket}`,
      },
      deactivated: {
        title: 'PATH LOCK deactivated',
        message: 'Your manual deactivation is complete and restrictions are paused.',
        dedupeKey: `lock_deactivated:${minuteBucket}`,
      },
      freedom_unlocked: {
        title: 'Freedom Mode unlocked',
        message: "You completed 100% of today's required tasks. Enjoy your freedom until midnight!",
        dedupeKey: `lock_freedom:${todayKey}`,
      },
      permission_issue: {
        title: 'PATH LOCK permission needed',
        message: 'Operating-system permissions are required to automatically enforce app restrictions.',
        dedupeKey: `lock_perm_issue:${todayKey}`,
      },
      restriction_failure: {
        title: 'Restriction update unavailable',
        message: 'This device or browser cannot automatically unlock restricted apps right now.',
        dedupeKey: `lock_restriction_fail:${todayKey}`,
      },
    };

    const spec = EVENT_MAP[eventType];
    if (!spec) {
      res.status(400).json({ error: 'Unsupported PATH LOCK event.' });
      return;
    }

    const createdId = createNotification({
      userId: user.id,
      category: 'path_lock',
      title: spec.title,
      message: spec.message,
      dedupeKey: spec.dedupeKey,
      refType: 'path_lock',
      refId: eventType,
      targetScreen: 'lock',
      targetSection: null,
      targetSubtab: null,
      targetItemId: eventType,
    });

    res.status(200).json({ ok: true, id: createdId });
  });

  // Honest push provider configuration status + caller's registered devices (never exposes raw tokens)
  app.get('/api/notifications/push-status', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const status = getPushProviderStatus();
    const devices = db
      .prepare(
        `SELECT id, platform, provider, device_label, created_at, last_used_at
         FROM push_device_tokens
         WHERE user_id = ?
         ORDER BY last_used_at DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      platform: string;
      provider: string;
      device_label: string | null;
      created_at: string;
      last_used_at: string;
    }>;

    res.status(200).json({
      ...status,
      devices: devices.map((d) => ({
        id: d.id,
        platform: d.platform,
        provider: d.provider,
        deviceLabel: d.device_label ?? `${d.platform} device`,
        createdAt: d.created_at,
        lastUsedAt: d.last_used_at,
      })),
    });
  });

  // Register or refresh an authenticated user's device push token (supports multiple devices)
  app.post('/api/notifications/tokens', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const platform = body?.platform;
    const provider = body?.provider;
    const rawToken = typeof body?.token === 'string' ? body.token.trim() : '';

    if (platform !== 'web' && platform !== 'android' && platform !== 'ios') {
      res.status(400).json({ error: 'Platform must be web, android, or ios.' });
      return;
    }
    if (provider !== 'webpush' && provider !== 'fcm' && provider !== 'apns') {
      res.status(400).json({ error: 'Provider must be webpush, fcm, or apns.' });
      return;
    }
    if (!rawToken || rawToken.length < 16 || rawToken.length > 4096) {
      res.status(400).json({ error: 'A valid device push token is required.' });
      return;
    }

    let endpoint: string | null = null;
    if (typeof body?.endpoint === 'string' && body.endpoint.trim()) {
      try {
        const parsed = new URL(body.endpoint.trim());
        if (parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'Push endpoint must use HTTPS.' });
          return;
        }
        endpoint = parsed.toString().slice(0, 1024);
      } catch {
        res.status(400).json({ error: 'Push endpoint URL is invalid.' });
        return;
      }
    }

    const p256dh =
      typeof body?.p256dh === 'string' && body.p256dh.trim()
        ? body.p256dh.trim().slice(0, 512)
        : null;
    const authSecret =
      typeof body?.authSecret === 'string' && body.authSecret.trim()
        ? body.authSecret.trim().slice(0, 512)
        : null;
    const deviceLabel =
      typeof body?.deviceLabel === 'string' && body.deviceLabel.trim()
        ? body.deviceLabel.trim().slice(0, 80)
        : `${platform.toUpperCase()} device`;

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO push_device_tokens (
         id, user_id, platform, provider, token, endpoint, p256dh, auth_secret, device_label, created_at, last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, token) DO UPDATE SET
         platform = excluded.platform,
         provider = excluded.provider,
         endpoint = excluded.endpoint,
         p256dh = excluded.p256dh,
         auth_secret = excluded.auth_secret,
         device_label = excluded.device_label,
         last_used_at = excluded.last_used_at`,
    ).run(
      id,
      user.id,
      platform as PushPlatform,
      provider as PushProviderId,
      rawToken,
      endpoint,
      p256dh,
      authSecret,
      deviceLabel,
      nowIso,
      nowIso,
    );

    const saved = db
      .prepare(
        `SELECT id, platform, provider, device_label, created_at, last_used_at
         FROM push_device_tokens
         WHERE user_id = ? AND token = ?`,
      )
      .get(user.id, rawToken) as {
      id: string;
      platform: string;
      provider: string;
      device_label: string | null;
      created_at: string;
      last_used_at: string;
    };

    res.status(201).json({
      ok: true,
      device: {
        id: saved.id,
        platform: saved.platform,
        provider: saved.provider,
        deviceLabel: saved.device_label ?? deviceLabel,
        createdAt: saved.created_at,
        lastUsedAt: saved.last_used_at,
      },
      providerConfigured: getPushProviderStatus().providers[provider as PushProviderId].configured,
    });
  });

  // Remove one of the caller's own registered device push tokens
  app.delete('/api/notifications/tokens/:id', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const result = db
      .prepare('DELETE FROM push_device_tokens WHERE id = ? AND user_id = ?')
      .run(req.params.id, user.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Device token not found.' });
      return;
    }

    res.status(200).json({ ok: true });
  });
}
