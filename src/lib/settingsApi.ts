import { apiFetch } from './apiClient';
import type { PublicUser } from './authApi';
import type { NotificationPreferences } from './notificationsApi';
import { cacheSoundPreferences, initPathAudioUnlock } from './pathAudio';

export type PlannerWeekStart = 'monday' | 'sunday';
export type AppearanceContrast = 'default' | 'high_contrast';
export type AppearanceDensity = 'comfortable' | 'compact';
export type AppearanceMotion = 'system' | 'normal' | 'reduce';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AppLanguage = 'en' | 'ar' | 'fr';
export type ProfileVisibility = 'everyone' | 'friends' | 'private';
export type FriendRequestPrivacy = 'everyone' | 'nobody';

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

export interface SettingsAccountData extends PublicUser {
  recoveryEmail: string | null;
}

export interface SettingsBundle {
  account: SettingsAccountData;
  settings: UserSettingsData;
  notificationPreferences: NotificationPreferences;
  emailDeliveryConfigured: boolean;
  appVersion: string;
}

export interface ActiveSessionItem {
  sessionId: string;
  isCurrent: boolean;
  deviceLabel: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

const GET_HEADERS: Record<string, string> = {
  'X-Requested-With': 'PATH-Web',
};

const UI_PREFS_CACHE_KEY = 'path_ui_prefs_v1';
const FOCUS_PREFS_CACHE_KEY = 'path_focus_prefs_v1';

let systemThemeListenerBound = false;
let currentThemeMode: ThemeMode = 'dark';

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function resolveEffectiveTheme(themeMode: ThemeMode): 'dark' | 'light' {
  if (themeMode === 'light') return 'light';
  if (themeMode === 'dark') return 'dark';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

function applyResolvedThemeAttribute(themeMode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const resolved = resolveEffectiveTheme(themeMode);
  const root = document.documentElement;
  root.dataset.pathThemeMode = themeMode;
  root.dataset.pathTheme = resolved;
  root.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'light' ? '#F3F4F6' : '#080808');
  }
}

function ensureSystemThemeListener(): void {
  if (systemThemeListenerBound || typeof window === 'undefined' || !window.matchMedia) return;
  systemThemeListenerBound = true;
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (currentThemeMode === 'system') {
      applyResolvedThemeAttribute('system');
    }
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
  }
}

export function applyAppearanceSettings(
  settings: Pick<
    UserSettingsData,
    'appearanceContrast' | 'appearanceDensity' | 'appearanceMotion'
  > & { themeMode?: ThemeMode },
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const nextTheme: ThemeMode =
    settings.themeMode === 'light' || settings.themeMode === 'system'
      ? settings.themeMode
      : 'dark';
  currentThemeMode = nextTheme;
  ensureSystemThemeListener();
  applyResolvedThemeAttribute(nextTheme);
  root.dataset.pathContrast = settings.appearanceContrast;
  root.dataset.pathDensity = settings.appearanceDensity;
  root.dataset.pathMotion = settings.appearanceMotion;
}

export function applyLanguageSettings(language: AppLanguage): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = language === 'ar' ? 'ar' : language === 'fr' ? 'fr' : 'en';
  root.dir = language === 'ar' ? 'rtl' : 'ltr';
}

export interface FocusAlertPrefs {
  soundEnabled: boolean;
  breakRemindersEnabled: boolean;
  vibrationEnabled: boolean;
}

export function cacheFocusAlertPreferences(prefs: FocusAlertPrefs): void {
  try {
    window.localStorage.setItem(FOCUS_PREFS_CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // Non-critical cache
  }
}

export function readCachedFocusAlertPreferences(): FocusAlertPrefs {
  try {
    const raw = window.localStorage.getItem(FOCUS_PREFS_CACHE_KEY);
    if (!raw) {
      return { soundEnabled: true, breakRemindersEnabled: true, vibrationEnabled: true };
    }
    const parsed = JSON.parse(raw) as Partial<FocusAlertPrefs>;
    return {
      soundEnabled: parsed.soundEnabled !== false,
      breakRemindersEnabled: parsed.breakRemindersEnabled !== false,
      vibrationEnabled: parsed.vibrationEnabled !== false,
    };
  } catch {
    return { soundEnabled: true, breakRemindersEnabled: true, vibrationEnabled: true };
  }
}

export function cacheUiPreferences(
  settings: Pick<
    UserSettingsData,
    'appearanceContrast' | 'appearanceDensity' | 'appearanceMotion' | 'language'
  > & { themeMode?: ThemeMode },
): void {
  try {
    window.localStorage.setItem(UI_PREFS_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // Non-critical UI preference cache
  }
}

export function restoreCachedUiPreferences(): void {
  initPathAudioUnlock();
  try {
    const raw = window.localStorage.getItem(UI_PREFS_CACHE_KEY);
    if (!raw) {
      applyResolvedThemeAttribute('dark');
      return;
    }
    const parsed = JSON.parse(raw) as Partial<UserSettingsData>;
    applyAppearanceSettings({
      themeMode:
        parsed.themeMode === 'light' || parsed.themeMode === 'system'
          ? parsed.themeMode
          : 'dark',
      appearanceContrast: parsed.appearanceContrast === 'high_contrast' ? 'high_contrast' : 'default',
      appearanceDensity: parsed.appearanceDensity === 'compact' ? 'compact' : 'comfortable',
      appearanceMotion:
        parsed.appearanceMotion === 'reduce' || parsed.appearanceMotion === 'normal'
          ? parsed.appearanceMotion
          : 'system',
    });
    applyLanguageSettings(
      parsed.language === 'ar' ? 'ar' : parsed.language === 'fr' ? 'fr' : 'en',
    );
  } catch {
    applyResolvedThemeAttribute('dark');
  }
}

export function applyAllUserSettings(settings: UserSettingsData): void {
  initPathAudioUnlock();
  applyAppearanceSettings(settings);
  applyLanguageSettings(settings.language);
  cacheUiPreferences({
    themeMode: settings.themeMode,
    appearanceContrast: settings.appearanceContrast,
    appearanceDensity: settings.appearanceDensity,
    appearanceMotion: settings.appearanceMotion,
    language: settings.language,
  });
  cacheFocusAlertPreferences({
    soundEnabled: settings.focusSoundEnabled !== false,
    breakRemindersEnabled: settings.focusBreakRemindersEnabled !== false,
    vibrationEnabled: settings.focusVibrationEnabled !== false,
  });
  cacheSoundPreferences({
    soundEnabled: settings.soundEnabled !== false,
    soundUiEnabled: settings.soundUiEnabled !== false,
    soundFocusEnabled: settings.focusSoundEnabled !== false,
    soundSummitEnabled: settings.soundSummitEnabled !== false,
    soundVoltEnabled: settings.soundVoltEnabled !== false,
    soundNotificationsEnabled: settings.soundNotificationsEnabled !== false,
    soundVolume: typeof settings.soundVolume === 'number' ? settings.soundVolume : 75,
    vibrationEnabled: settings.focusVibrationEnabled !== false,
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<AppLanguage>('path:language-change', { detail: settings.language }));
  }
}

export async function fetchSettingsBundle(): Promise<
  { ok: true; data: SettingsBundle } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/settings', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<SettingsBundle & { error?: string }>(res);
    if (!res.ok || !data?.account || !data?.settings) {
      return { ok: false, error: data?.error ?? 'Could not load settings.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updateProfileSettings(payload: {
  displayName?: string;
  avatarUrl?: string | null;
}): Promise<
  | { ok: true; user: PublicUser; recoveryEmail: string | null }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/settings/profile', {
      method: 'PATCH',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{
      user?: PublicUser;
      recoveryEmail?: string | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.user) {
      return { ok: false, error: data?.error ?? 'Could not update profile.' };
    }
    return { ok: true, user: data.user, recoveryEmail: data.recoveryEmail ?? null };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updateRecoveryEmail(payload: {
  recoveryEmail: string;
  currentPassword: string;
}): Promise<
  | { ok: true; user: PublicUser; recoveryEmail: string | null }
  | { ok: false; error: string; field?: string }
> {
  try {
    const res = await apiFetch('/api/settings/recovery-email', {
      method: 'PATCH',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{
      user?: PublicUser;
      recoveryEmail?: string | null;
      error?: string;
      field?: string;
    }>(res);
    if (!res.ok || !data?.user) {
      return {
        ok: false,
        error: data?.error ?? 'Could not update recovery email.',
        field: data?.field,
      };
    }
    return { ok: true, user: data.user, recoveryEmail: data.recoveryEmail ?? null };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function changeAccountPassword(payload: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<
  | { ok: true; message: string; revokedOtherSessions: number }
  | { ok: false; error: string; field?: string }
> {
  try {
    const res = await apiFetch('/api/settings/password', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      message?: string;
      revokedOtherSessions?: number;
      error?: string;
      field?: string;
    }>(res);
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error ?? 'Could not update password.',
        field: data?.field,
      };
    }
    return {
      ok: true,
      message: data.message ?? 'Password updated.',
      revokedOtherSessions: Number(data.revokedOtherSessions ?? 0),
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updatePrivacySettings(payload: {
  profileVisibility?: ProfileVisibility;
  friendRequestPrivacy?: FriendRequestPrivacy;
  searchVisible?: boolean;
  globalLeaderboardVisible?: boolean;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/settings/privacy', {
      method: 'PATCH',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{ user?: PublicUser; error?: string }>(res);
    if (!res.ok || !data?.user) {
      return { ok: false, error: data?.error ?? 'Could not save privacy settings.' };
    }
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function updateUserPreferences(
  patch: Partial<Omit<UserSettingsData, 'updatedAt'>>,
): Promise<{ ok: true; settings: UserSettingsData } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/settings/preferences', {
      method: 'PATCH',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(patch),
    });
    const data = await readJsonSafe<{ settings?: UserSettingsData; error?: string }>(res);
    if (!res.ok || !data?.settings) {
      return { ok: false, error: data?.error ?? 'Could not save preferences.' };
    }
    applyAllUserSettings(data.settings);
    return { ok: true, settings: data.settings };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchActiveSessions(): Promise<
  { ok: true; sessions: ActiveSessionItem[] } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/settings/sessions', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJsonSafe<{ sessions?: ActiveSessionItem[]; error?: string }>(res);
    if (!res.ok || !data?.sessions) {
      return { ok: false, error: data?.error ?? 'Could not load active sessions.' };
    }
    return { ok: true, sessions: data.sessions };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function revokeSessionById(sessionId: string): Promise<
  { ok: true } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(`/api/settings/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not sign out that session.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function revokeOtherSessions(): Promise<
  { ok: true; revokedCount: number } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/settings/sessions/revoke-others', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const data = await readJsonSafe<{ ok?: boolean; revokedCount?: number; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not sign out other sessions.' };
    }
    return { ok: true, revokedCount: Number(data.revokedCount ?? 0) };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function deleteAccountPermanently(payload: {
  currentPassword: string;
  confirmation: string;
}): Promise<
  { ok: true; message: string } | { ok: false; error: string; field?: string }
> {
  try {
    const res = await apiFetch('/api/settings/account', {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJsonSafe<{
      ok?: boolean;
      message?: string;
      error?: string;
      field?: string;
    }>(res);
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error ?? 'Could not delete your account.',
        field: data?.field,
      };
    }
    return { ok: true, message: data.message ?? 'Account deleted.' };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}
