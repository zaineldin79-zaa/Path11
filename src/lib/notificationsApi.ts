import { apiFetch } from './apiClient';

export type NotificationCategory =
  | 'academic'
  | 'classrooms'
  | 'friends'
  | 'challenges'
  | 'planner'
  | 'path_lock'
  | 'security';

export interface NotificationTarget {
  screen: string | null;
  section: string | null;
  subtab: string | null;
  itemId: string | null;
  classroomId: string | null;
}

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  refType: string | null;
  refId: string | null;
  classroomId: string | null;
  target: NotificationTarget;
  createdAt: string;
}

export interface NotificationPreferences {
  academic: boolean;
  classrooms: boolean;
  friends: boolean;
  challenges: boolean;
  planner: boolean;
  pathLock: boolean;
  security: boolean;
  pushEnabled: boolean;
  inAppEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  updatedAt: string;
}

export type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

const GET_HEADERS: Record<string, string> = {
  'X-Requested-With': 'PATH-Web',
};

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function getLocalDateAndHour(): { localDate: string; localHour: number } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { localDate: `${y}-${m}-${d}`, localHour: now.getHours() };
}

export async function fetchNotifications(category?: NotificationCategory): Promise<
  | {
      ok: true;
      notifications: NotificationItem[];
      unreadCount: number;
      preferences: NotificationPreferences;
    }
  | { ok: false; error: string }
> {
  try {
    const { localDate, localHour } = getLocalDateAndHour();
    const qs = new URLSearchParams({ localDate, localHour: String(localHour) });
    if (category) qs.set('category', category);
    const res = await apiFetch(`/api/notifications?${qs.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<{
      notifications?: NotificationItem[];
      unreadCount?: number;
      preferences?: NotificationPreferences;
      error?: string;
    }>(res);
    if (!res.ok || !data?.notifications || !data.preferences) {
      return { ok: false, error: data?.error ?? 'Could not load notifications.' };
    }
    return {
      ok: true,
      notifications: data.notifications,
      unreadCount: Number(data.unreadCount ?? 0),
      preferences: data.preferences,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchUnreadNotificationCount(): Promise<number | null> {
  try {
    const res = await apiFetch('/api/notifications/unread-count', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    if (!res.ok) return null;
    const data = await readJsonSafe<{ unreadCount?: number }>(res);
    return typeof data?.unreadCount === 'number' ? data.unreadCount : null;
  } catch {
    return null;
  }
}

export async function markNotificationRead(id: string): Promise<
  { ok: true; unreadCount: number } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; unreadCount?: number; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not mark notification as read.' };
    }
    return { ok: true, unreadCount: Number(data.unreadCount ?? 0) };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function markAllNotificationsRead(): Promise<
  { ok: true; unreadCount: number } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/notifications/read-all', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; unreadCount?: number; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not mark all notifications as read.' };
    }
    return { ok: true, unreadCount: 0 };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function deleteNotification(id: string): Promise<
  { ok: true; unreadCount: number } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(`/api/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; unreadCount?: number; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not clear notification.' };
    }
    return { ok: true, unreadCount: Number(data.unreadCount ?? 0) };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function clearAllNotifications(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/notifications', {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not clear notifications.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchNotificationPreferences(): Promise<
  { ok: true; preferences: NotificationPreferences } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/notifications/preferences', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<{
      preferences?: NotificationPreferences;
      error?: string;
    }>(res);
    if (!res.ok || !data?.preferences) {
      return { ok: false, error: data?.error ?? 'Could not load notification preferences.' };
    }
    return { ok: true, preferences: data.preferences };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updateNotificationPreferences(
  patch: Partial<Omit<NotificationPreferences, 'security' | 'updatedAt'>>,
): Promise<{ ok: true; preferences: NotificationPreferences } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/notifications/preferences', {
      method: 'PATCH',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(patch),
    });
    const data = await readJsonSafe<{
      preferences?: NotificationPreferences;
      error?: string;
    }>(res);
    if (!res.ok || !data?.preferences) {
      return { ok: false, error: data?.error ?? 'Could not save notification preferences.' };
    }
    return { ok: true, preferences: data.preferences };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function recordPathLockNotification(
  event:
    | 'activated'
    | 'deactivated'
    | 'freedom_unlocked'
    | 'permission_issue'
    | 'restriction_failure',
): Promise<void> {
  try {
    await apiFetch('/api/notifications/path-lock-event', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify({ event }),
    });
  } catch {
    // Non-blocking notification telemetry for genuine PATH LOCK state changes
  }
}

// ---------------- DEVICE / PHONE PUSH NOTIFICATIONS ----------------

const PUSHED_IDS_KEY_PREFIX = 'path_pushed_notif_ids_';
const PUSH_DECLINED_KEY_PREFIX = 'path_push_declined_';

export interface RegisteredPushDevice {
  id: string;
  platform: 'web' | 'android' | 'ios';
  provider: 'webpush' | 'fcm' | 'apns';
  deviceLabel: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface PushStatusResponse {
  configured: boolean;
  providers: {
    webpush: { configured: boolean; missing: string[]; publicKey: string | null };
    fcm: { configured: boolean; missing: string[] };
    apns: { configured: boolean; missing: string[] };
  };
  nativeFilesMissing: string[];
  devices: RegisteredPushDevice[];
}

export function hasDeclinedPushPrompt(userId?: string): boolean {
  try {
    const key = userId ? `${PUSH_DECLINED_KEY_PREFIX}${userId}` : `${PUSH_DECLINED_KEY_PREFIX}anon`;
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function rememberPushPromptDeclined(userId?: string): void {
  try {
    const key = userId ? `${PUSH_DECLINED_KEY_PREFIX}${userId}` : `${PUSH_DECLINED_KEY_PREFIX}anon`;
    window.localStorage.setItem(key, '1');
  } catch {
    // Ignore storage errors
  }
}

export async function fetchPushStatus(): Promise<
  { ok: true; status: PushStatusResponse } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/notifications/push-status', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<PushStatusResponse & { error?: string }>(res);
    if (!res.ok || !data || !data.providers) {
      return { ok: false, error: data?.error ?? 'Could not check push notification status.' };
    }
    return {
      ok: true,
      status: {
        configured: Boolean(data.configured),
        providers: data.providers,
        nativeFilesMissing: Array.isArray(data.nativeFilesMissing) ? data.nativeFilesMissing : [],
        devices: Array.isArray(data.devices) ? data.devices : [],
      },
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function registerPushDeviceToken(input: {
  platform: 'web' | 'android' | 'ios';
  provider: 'webpush' | 'fcm' | 'apns';
  token: string;
  endpoint?: string;
  p256dh?: string;
  authSecret?: string;
  deviceLabel?: string;
}): Promise<{ ok: true; device: RegisteredPushDevice; providerConfigured: boolean } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/notifications/tokens', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      device?: RegisteredPushDevice;
      providerConfigured?: boolean;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data.device) {
      return { ok: false, error: data?.error ?? 'Could not register device token.' };
    }
    return {
      ok: true,
      device: data.device,
      providerConfigured: Boolean(data.providerConfigured),
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function removePushDeviceToken(id: string): Promise<{ ok: boolean }> {
  try {
    const res = await apiFetch(`/api/notifications/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Attempts genuine Web Push subscription ONLY when the server reports a real VAPID public key.
 * Never fabricates subscriptions or tokens.
 */
export async function subscribeWebPushIfConfigured(
  vapidPublicKey: string | null | undefined,
): Promise<{ subscribed: boolean; reason?: string }> {
  if (!vapidPublicKey) {
    return { subscribed: false, reason: 'vapid_not_configured' };
  }
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return { subscribed: false, reason: 'unsupported' };
  }
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ??
      (await registerNotificationServiceWorker());
    if (!reg) return { subscribed: false, reason: 'sw_unavailable' };
    const existing = await reg.pushManager.getSubscription();
    const sub =
      existing ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as unknown as BufferSource,
      }));
    const json = sub.toJSON();
    const endpoint = json.endpoint ?? '';
    const p256dh = json.keys?.p256dh ?? undefined;
    const authSecret = json.keys?.auth ?? undefined;
    if (!endpoint) return { subscribed: false, reason: 'invalid_subscription' };
    const saved = await registerPushDeviceToken({
      platform: 'web',
      provider: 'webpush',
      token: endpoint,
      endpoint,
      p256dh,
      authSecret,
      deviceLabel: 'Web Browser',
    });
    return { subscribed: saved.ok };
  } catch {
    return { subscribed: false, reason: 'subscribe_failed' };
  }
}

export function getPushPermissionState(): PushPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  const p = window.Notification.permission;
  if (p === 'granted' || p === 'denied' || p === 'default') return p;
  return 'unsupported';
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch {
    return null;
  }
}

export async function requestPushPermission(userId?: string): Promise<PushPermissionState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await window.Notification.requestPermission();
    if (result === 'granted') {
      await registerNotificationServiceWorker();
      return 'granted';
    }
    if (result === 'denied') {
      rememberPushPromptDeclined(userId);
      return 'denied';
    }
    rememberPushPromptDeclined(userId);
    return 'default';
  } catch {
    return 'unsupported';
  }
}

function isCategoryAllowedForPush(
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

function readPushedIds(userId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`${PUSHED_IDS_KEY_PREFIX}${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function savePushedIds(userId: string, ids: string[]): void {
  try {
    // Keep only the most recent 150 IDs (never stores auth tokens or sensitive text)
    window.localStorage.setItem(
      `${PUSHED_IDS_KEY_PREFIX}${userId}`,
      JSON.stringify(ids.slice(-150)),
    );
  } catch {
    // Ignore storage errors
  }
}

export function isInQuietHoursNow(
  prefs: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>,
  nowDate: Date = new Date(),
): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const re = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (!re.test(prefs.quietHoursStart) || !re.test(prefs.quietHoursEnd)) return false;
  const [sh, sm] = prefs.quietHoursStart.split(':').map(Number);
  const [eh, em] = prefs.quietHoursEnd.split(':').map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start === end) return false;
  const cur = nowDate.getHours() * 60 + nowDate.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

export async function dispatchUnreadPushNotifications(
  userId: string,
  items: NotificationItem[],
  prefs: NotificationPreferences,
): Promise<void> {
  if (!prefs.pushEnabled) return;
  if (getPushPermissionState() !== 'granted') return;

  const quietNow = isInQuietHoursNow(prefs);
  const pushedSet = new Set(readPushedIds(userId));
  let updated = false;
  let swReg: ServiceWorkerRegistration | null = null;

  for (const item of items) {
    if (item.isRead) continue;
    if (pushedSet.has(item.id)) continue;
    if (!isCategoryAllowedForPush(prefs, item.category)) continue;
    // Respect quiet hours for non-security alerts while keeping security alerts active
    if (quietNow && item.category !== 'security') continue;

    try {
      if (!swReg && 'serviceWorker' in navigator) {
        swReg = (await navigator.serviceWorker.getRegistration('/')) ?? null;
      }
      if (swReg && 'showNotification' in swReg) {
        await swReg.showNotification(item.title, {
          body: item.message,
          tag: `path-${item.id}`,
          icon: '/path-icon.svg',
          badge: '/path-icon.svg',
          data: { notificationId: item.id, target: item.target },
        });
      } else {
        const notif = new window.Notification(item.title, {
          body: item.message,
          tag: `path-${item.id}`,
          icon: '/path-icon.svg',
        });
        notif.onclick = () => {
          window.focus();
          window.dispatchEvent(
            new CustomEvent('path:notification-click', {
              detail: { notificationId: item.id, target: item.target },
            }),
          );
          notif.close();
        };
      }
      pushedSet.add(item.id);
      updated = true;
    } catch {
      // OS or sandboxed iframe blocked displaying a device notification
    }
  }

  if (updated) {
    savePushedIds(userId, Array.from(pushedSet));
  }
}

export function formatNotificationTime(iso: string): string {
  const docLang =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr'
        : 'en';
  const locale =
    docLang === 'fr' ? 'fr-FR' : docLang === 'ar' ? 'ar-EG-u-nu-latn' : undefined;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const diffMin = Math.floor((Date.now() - ms) / 60000);
  if (diffMin < 1) {
    return docLang === 'fr' ? 'À l’instant' : docLang === 'ar' ? 'الآن' : 'Just now';
  }
  if (diffMin < 60) {
    return docLang === 'fr'
      ? `Il y a ${diffMin} min`
      : docLang === 'ar'
        ? `منذ ${diffMin} د`
        : `${diffMin}m ago`;
  }
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) {
    return docLang === 'fr'
      ? `Il y a ${diffHrs} h`
      : docLang === 'ar'
        ? `منذ ${diffHrs} س`
        : `${diffHrs}h ago`;
  }
  return new Date(ms).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}
