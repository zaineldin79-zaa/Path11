import { apiFetch } from './apiClient';
import { mobileAuthManager } from './mobileAuthManager';
import type {
  DiscoverySourceId,
  PersonalGoalId,
  PersonalizationStep,
  ScreenTimePermissionStatus,
} from './personalization';

export type UserType = 'student' | 'teacher' | 'parent';

export function formatUserRole(userType: UserType | null | undefined): string {
  if (userType === 'teacher') return 'Teacher';
  if (userType === 'parent') return 'Parent';
  return 'Student';
}

export interface PublicUser {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string | null;
  hasRecoveryEmail: boolean;
  userType: UserType | null;
  personalGoals: PersonalGoalId[];
  discoverySource: DiscoverySourceId | null;
  estimatedScreenTimeMinutes: number | null;
  actualScreenTimeMinutes: number | null;
  screenTimePeriod: string | null;
  screenTimePermissionStatus: ScreenTimePermissionStatus;
  personalizationStep: PersonalizationStep;
  searchVisible?: boolean;
  globalLeaderboardVisible?: boolean;
  profileVisibility?: 'everyone' | 'friends' | 'private';
  friendRequestPrivacy?: 'everyone' | 'nobody';
  score?: number | null;
  language?: 'en' | 'ar' | 'fr' | null;
  createdAt: string;
}

export interface UsernameCheckResponse {
  valid: boolean;
  available: boolean;
  message: string;
}

export interface AuthErrorResponse {
  error: string;
  field?: string;
}

export interface ForgotPasswordResponse {
  ok: boolean;
  emailDeliveryConfigured: boolean;
  message: string;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

async function parseJsonSafe<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchCurrentUser(): Promise<PublicUser | null> {
  if (mobileAuthManager.isActive()) {
    return mobileAuthManager.restoreSession();
  }
  const retryDelaysMs = [0, 350, 750];

  for (let attempt = 0; attempt < retryDelaysMs.length; attempt += 1) {
    const delay = retryDelaysMs[attempt];
    if (delay > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    }

    try {
      const response = await apiFetch('/api/auth/me', {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'PATH-Web' },
      });

      if (response.status >= 500 && attempt < retryDelaysMs.length - 1) {
        continue;
      }
      if (!response.ok) return null;
      const data = await parseJsonSafe<{ user: PublicUser | null }>(response);
      return data?.user ?? null;
    } catch {
      if (attempt < retryDelaysMs.length - 1) {
        continue;
      }
      return null;
    }
  }

  return null;
}

export async function checkUsernameAvailability(
  username: string,
): Promise<UsernameCheckResponse> {
  const response = await apiFetch(
    `/api/auth/check-username?username=${encodeURIComponent(username)}`,
    {
      method: 'GET',
      credentials: 'include',
      headers: { 'X-Requested-With': 'PATH-Web' },
    },
  );
  const data = await parseJsonSafe<UsernameCheckResponse>(response);
  if (!response.ok || !data) {
    return {
      valid: false,
      available: false,
      message: 'Could not check username right now.',
    };
  }
  return data;
}

export async function registerAccount(payload: {
  username: string;
  password: string;
  confirmPassword: string;
  recoveryEmail?: string;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string; field?: string }> {
  if (mobileAuthManager.isActive()) {
    return mobileAuthManager.register(payload);
  }
  try {
    const response = await apiFetch('/api/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe<{ user?: PublicUser } & AuthErrorResponse>(response);
    if (!response.ok || !data?.user) {
      return {
        ok: false,
        error: data?.error ?? 'Could not create your account right now.',
        field: data?.field,
      };
    }
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function loginAccount(payload: {
  username: string;
  password: string;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string; field?: string }> {
  if (mobileAuthManager.isActive()) {
    return mobileAuthManager.login(payload);
  }
  try {
    const response = await apiFetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe<{ user?: PublicUser } & AuthErrorResponse>(response);
    if (!response.ok || !data?.user) {
      return {
        ok: false,
        error: data?.error ?? 'Could not sign in right now.',
        field: data?.field,
      };
    }
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function logoutAccount(): Promise<void> {
  if (mobileAuthManager.isActive()) {
    await mobileAuthManager.logout();
    return;
  }
  try {
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
    });
  } catch {
    // Allow client state to clear even on transient network errors
  }
}

export async function requestPasswordReset(
  identifier: string,
): Promise<
  | { ok: true; message: string; emailDeliveryConfigured: boolean }
  | { ok: false; error: string; field?: string }
> {
  try {
    const response = await apiFetch('/api/auth/forgot-password', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ identifier }),
    });
    const data = await parseJsonSafe<ForgotPasswordResponse & AuthErrorResponse>(response);
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error ?? 'Could not process your request right now.',
        field: data?.field,
      };
    }
    return {
      ok: true,
      message: data.message,
      emailDeliveryConfigured: Boolean(data.emailDeliveryConfigured),
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function submitPasswordReset(payload: {
  token: string;
  password: string;
  confirmPassword: string;
}): Promise<{ ok: true; message: string } | { ok: false; error: string; field?: string }> {
  try {
    const response = await apiFetch('/api/auth/reset-password', {
      method: 'POST',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe<{ ok?: boolean; message?: string } & AuthErrorResponse>(
      response,
    );
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error ?? 'Could not update your password right now.',
        field: data?.field,
      };
    }
    return {
      ok: true,
      message: data.message ?? 'Your password has been updated.',
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

async function patchAccount(
  endpoint: string,
  body: Record<string, unknown>,
  fallbackError: string,
): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string }> {
  try {
    const response = await apiFetch(endpoint, {
      method: 'PATCH',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify(body),
    });
    const data = await parseJsonSafe<{ user?: PublicUser } & AuthErrorResponse>(response);
    if (!response.ok || !data?.user) {
      return {
        ok: false,
        error: data?.error ?? fallbackError,
      };
    }
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export function saveUserType(userType: UserType) {
  return patchAccount(
    '/api/account/user-type',
    { userType },
    'Could not save your selection right now.',
  );
}

export function savePersonalGoals(goals: PersonalGoalId[]) {
  return patchAccount(
    '/api/account/personalization/goals',
    { goals },
    'Could not save your goals right now.',
  );
}

export function saveDiscoverySource(discoverySource: DiscoverySourceId) {
  return patchAccount(
    '/api/account/personalization/discovery-source',
    { discoverySource },
    'Could not save your answer right now.',
  );
}

export function saveEstimatedScreenTime(estimatedScreenTimeMinutes: number) {
  return patchAccount(
    '/api/account/personalization/estimate',
    { estimatedScreenTimeMinutes },
    'Could not save your estimate right now.',
  );
}

export function saveScreenTimeResult(payload: {
  permissionStatus: Exclude<ScreenTimePermissionStatus, 'not_requested'>;
  actualScreenTimeMinutes?: number | null;
  period?: string | null;
  complete: boolean;
}) {
  return patchAccount(
    '/api/account/personalization/screen-time',
    payload,
    'Could not save your screen-time status right now.',
  );
}

export async function saveOnboardingLanguage(
  language: 'en' | 'ar' | 'fr',
): Promise<{ ok: true; user: PublicUser; language: 'en' | 'ar' | 'fr' } | { ok: false; error: string }> {
  try {
    const response = await apiFetch('/api/account/personalization/language', {
      method: 'PATCH',
      credentials: 'include',
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ language }),
    });
    const data = await parseJsonSafe<{
      user?: PublicUser;
      language?: 'en' | 'ar' | 'fr';
      error?: string;
    }>(response);
    if (!response.ok || !data?.user) {
      return { ok: false, error: data?.error ?? 'Could not save your language preference.' };
    }
    return { ok: true, user: data.user, language: data.language ?? language };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}
