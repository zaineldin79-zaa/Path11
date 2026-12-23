import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@capgo/capacitor-secure-storage';
import {
  apiUrl,
  normalizeApiBaseUrl,
  readConfiguredApiBaseUrl,
  setMobileAuthBridge,
} from './apiClient';
import type { PublicUser } from './authApi';

/**
 * Centralized authentication manager for PATH Capacitor Android builds.
 *
 * Security invariants:
 * - Refresh tokens are persisted ONLY in native Android Keystore-backed storage
 *   (`@capgo/capacitor-secure-storage`, AES-256-GCM, zero web fallback usage).
 * - Access tokens live strictly in JavaScript memory (never localStorage,
 *   sessionStorage, IndexedDB, or plain Capacitor Preferences).
 * - Authorization: Bearer headers are attached ONLY to approved HTTPS `/api/...`
 *   URLs matching the configured `VITE_API_BASE_URL` origin.
 * - Simultaneous/staggered HTTP 401 responses share a single in-flight refresh.
 * - No tokens or credentials are ever logged or embedded in error messages.
 */

const SECURE_STORAGE_PREFIX = 'path_auth_';
const REFRESH_TOKEN_KEY = 'refresh_token';
const OPAQUE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const ACCESS_EXPIRY_SKEW_MS = 5_000;

export interface SecureTokenStore {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clearRefreshToken(): Promise<void>;
}

export interface MobileAuthEnvironment {
  isNativeAndroid: () => boolean;
  secureStore: SecureTokenStore;
  fetchImpl?: typeof fetch;
  baseUrlOverride?: string;
  now?: () => number;
}

export type RefreshResult =
  | { ok: true; accessToken: string; user: PublicUser | null }
  | { ok: false; reason: 'missing' | 'unauthorized' | 'network' | 'insecure_url' };

type AuthClearedListener = () => void;

function defaultIsNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

const nativeKeystoreStore: SecureTokenStore = {
  async getRefreshToken(): Promise<string | null> {
    // Hard gate: never allow plugin web localStorage fallback to run in browsers.
    if (!defaultIsNativeAndroid()) return null;
    try {
      const { value } = await SecureStorage.get({
        key: REFRESH_TOKEN_KEY,
        prefix: SECURE_STORAGE_PREFIX,
        sync: false,
      });
      if (!value || !OPAQUE_TOKEN_RE.test(value)) {
        if (value) {
          await SecureStorage.remove({
            key: REFRESH_TOKEN_KEY,
            prefix: SECURE_STORAGE_PREFIX,
            sync: false,
          }).catch(() => {});
        }
        return null;
      }
      return value;
    } catch {
      return null;
    }
  },

  async setRefreshToken(token: string): Promise<void> {
    if (!defaultIsNativeAndroid()) {
      throw new Error('Secure native token storage is only available on Android.');
    }
    if (!OPAQUE_TOKEN_RE.test(token)) {
      throw new Error('Invalid credential format.');
    }
    await SecureStorage.set({
      key: REFRESH_TOKEN_KEY,
      value: token,
      prefix: SECURE_STORAGE_PREFIX,
      sync: false,
      accessibility: 'afterFirstUnlockThisDeviceOnly',
    });
  },

  async clearRefreshToken(): Promise<void> {
    if (!defaultIsNativeAndroid()) return;
    try {
      await SecureStorage.remove({
        key: REFRESH_TOKEN_KEY,
        prefix: SECURE_STORAGE_PREFIX,
        sync: false,
      });
    } catch {
      // Best-effort clear; memory is always cleared separately.
    }
  },
};

function parseIsoMs(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function shouldAttachBearerToUrl(
  targetUrl: string,
  baseUrlOverride?: string,
  isNativeAndroidFn: () => boolean = defaultIsNativeAndroid,
): boolean {
  if (!isNativeAndroidFn()) return false;

  let normalizedBase: string;
  try {
    normalizedBase = normalizeApiBaseUrl(
      baseUrlOverride !== undefined ? baseUrlOverride : readConfiguredApiBaseUrl(),
    );
  } catch {
    return false;
  }
  if (!normalizedBase) return false;

  let baseParsed: URL;
  let targetParsed: URL;
  try {
    baseParsed = new URL(normalizedBase);
    targetParsed = new URL(targetUrl);
  } catch {
    return false;
  }

  // Strictly require HTTPS for Bearer credentials in native Android mode.
  if (baseParsed.protocol !== 'https:' || targetParsed.protocol !== 'https:') return false;
  if (targetParsed.origin !== baseParsed.origin) return false;
  if (targetParsed.username || targetParsed.password) return false;

  const basePath = baseParsed.pathname.replace(/\/+$/, '');
  const expectedApiPrefix = `${basePath}/api`;
  return (
    targetParsed.pathname === expectedApiPrefix ||
    targetParsed.pathname.startsWith(`${expectedApiPrefix}/`)
  );
}

export function createMobileAuthManager(env: MobileAuthEnvironment) {
  let accessToken: string | null = null;
  let accessExpiresAtMs: number | null = null;
  let inFlightRefresh: Promise<RefreshResult> | null = null;
  const clearedListeners = new Set<AuthClearedListener>();

  const getNow = () => (env.now ? env.now() : Date.now());
  const getFetch = () => env.fetchImpl ?? fetch;

  function resolveApprovedHttpsUrl(path: string, override?: string): string | null {
    if (!env.isNativeAndroid()) return null;
    const effectiveBase = override !== undefined ? override : env.baseUrlOverride;
    try {
      const url = apiUrl(path, effectiveBase);
      return shouldAttachBearerToUrl(url, effectiveBase, env.isNativeAndroid) ? url : null;
    } catch {
      return null;
    }
  }

  function getAccessToken(): string | null {
    if (!env.isNativeAndroid() || !accessToken) return null;
    if (accessExpiresAtMs !== null && getNow() + ACCESS_EXPIRY_SKEW_MS >= accessExpiresAtMs) {
      accessToken = null;
      accessExpiresAtMs = null;
      return null;
    }
    return accessToken;
  }

  function setAccessToken(token: string | null, expiresAtIso?: string | null): void {
    if (!token || !OPAQUE_TOKEN_RE.test(token)) {
      accessToken = null;
      accessExpiresAtMs = null;
      return;
    }
    accessToken = token;
    accessExpiresAtMs = parseIsoMs(expiresAtIso);
  }

  function notifyCleared(): void {
    for (const listener of clearedListeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors during auth cleanup.
      }
    }
  }

  async function clearCredentials(notify: boolean): Promise<void> {
    accessToken = null;
    accessExpiresAtMs = null;
    await env.secureStore.clearRefreshToken();
    if (notify) {
      notifyCleared();
    }
  }

  async function runSingleFlightRefresh(override?: string): Promise<RefreshResult> {
    if (inFlightRefresh) {
      return inFlightRefresh;
    }

    const promise = (async (): Promise<RefreshResult> => {
      if (!env.isNativeAndroid()) {
        return { ok: false, reason: 'missing' };
      }

      const refreshUrl = resolveApprovedHttpsUrl('/api/auth/mobile/refresh', override);
      if (!refreshUrl) {
        return { ok: false, reason: 'insecure_url' };
      }

      const storedRefresh = await env.secureStore.getRefreshToken();
      if (!storedRefresh || !OPAQUE_TOKEN_RE.test(storedRefresh)) {
        await clearCredentials(false);
        return { ok: false, reason: 'missing' };
      }

      let response: Response;
      try {
        response = await getFetch()(refreshUrl, {
          method: 'POST',
          credentials: 'omit',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'PATH-Android',
          },
          body: JSON.stringify({ refreshToken: storedRefresh }),
        });
      } catch {
        return { ok: false, reason: 'network' };
      }

      if (response.status === 401 || response.status === 403) {
        await clearCredentials(true);
        return { ok: false, reason: 'unauthorized' };
      }

      if (!response.ok) {
        return { ok: false, reason: 'network' };
      }

      let data: Record<string, unknown> | null = null;
      try {
        data = (await response.json()) as Record<string, unknown>;
      } catch {
        return { ok: false, reason: 'network' };
      }

      const nextAccess = typeof data?.accessToken === 'string' ? data.accessToken : '';
      const nextRefresh = typeof data?.refreshToken === 'string' ? data.refreshToken : '';
      const nextAccessExp =
        typeof data?.accessExpiresAt === 'string' ? data.accessExpiresAt : null;
      const nextUser = (data?.user as PublicUser | null | undefined) ?? null;

      if (!OPAQUE_TOKEN_RE.test(nextAccess) || !OPAQUE_TOKEN_RE.test(nextRefresh)) {
        await clearCredentials(true);
        return { ok: false, reason: 'unauthorized' };
      }

      // Persist rotated refresh token securely before exposing the new access token.
      await env.secureStore.setRefreshToken(nextRefresh);
      setAccessToken(nextAccess, nextAccessExp);

      return { ok: true, accessToken: nextAccess, user: nextUser };
    })();

    inFlightRefresh = promise;
    try {
      return await promise;
    } finally {
      inFlightRefresh = null;
    }
  }

  async function ensureAccessToken(
    failedToken?: string | null,
    override?: string,
  ): Promise<string | null> {
    if (!env.isNativeAndroid()) return null;

    const current = getAccessToken();
    // Deduplicate staggered 401s: if another call already rotated the token, reuse it.
    if (current && (!failedToken || current !== failedToken)) {
      return current;
    }

    const result = await runSingleFlightRefresh(override);
    return result.ok ? result.accessToken : null;
  }

  async function authenticate(
    endpoint: '/api/auth/mobile/login' | '/api/auth/mobile/register',
    payload: Record<string, unknown>,
    fallbackError: string,
  ): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string; field?: string }> {
    const url = resolveApprovedHttpsUrl(endpoint);
    if (!url) {
      return { ok: false, error: 'Secure HTTPS API connection is required on Android.' };
    }

    try {
      const response = await getFetch()(url, {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'PATH-Android',
        },
        body: JSON.stringify({
          ...payload,
          deviceLabel: 'PATH Android',
        }),
      });

      const data = (await response.json().catch(() => null)) as
        | (Record<string, unknown> & { error?: string; field?: string; user?: PublicUser })
        | null;

      if (!response.ok || !data?.user) {
        return {
          ok: false,
          error: typeof data?.error === 'string' ? data.error : fallbackError,
          field: typeof data?.field === 'string' ? data.field : undefined,
        };
      }

      const nextAccess = typeof data.accessToken === 'string' ? data.accessToken : '';
      const nextRefresh = typeof data.refreshToken === 'string' ? data.refreshToken : '';
      const nextAccessExp =
        typeof data.accessExpiresAt === 'string' ? data.accessExpiresAt : null;

      if (!OPAQUE_TOKEN_RE.test(nextAccess) || !OPAQUE_TOKEN_RE.test(nextRefresh)) {
        return { ok: false, error: fallbackError };
      }

      await env.secureStore.setRefreshToken(nextRefresh);
      setAccessToken(nextAccess, nextAccessExp);
      return { ok: true, user: data.user };
    } catch {
      return { ok: false, error: 'Network error. Please try again.' };
    }
  }

  async function login(payload: { username: string; password: string }) {
    return authenticate('/api/auth/mobile/login', payload, 'Could not sign in right now.');
  }

  async function register(payload: {
    username: string;
    password: string;
    confirmPassword: string;
    recoveryEmail?: string;
  }) {
    return authenticate(
      '/api/auth/mobile/register',
      payload,
      'Could not create your account right now.',
    );
  }

  async function logout(): Promise<void> {
    const tokenToSend = getAccessToken();
    const refreshToSend = await env.secureStore.getRefreshToken();
    const logoutUrl = resolveApprovedHttpsUrl('/api/auth/mobile/logout');

    try {
      if (logoutUrl && (tokenToSend || refreshToSend)) {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Requested-With': 'PATH-Android',
        };
        if (tokenToSend) {
          headers.Authorization = `Bearer ${tokenToSend}`;
        }
        await getFetch()(logoutUrl, {
          method: 'POST',
          credentials: 'omit',
          headers,
          body: JSON.stringify(refreshToSend ? { refreshToken: refreshToSend } : {}),
        });
      }
    } catch {
      // Always clear local credentials even if offline or server unreachable.
    } finally {
      await clearCredentials(false);
    }
  }

  async function restoreSession(): Promise<PublicUser | null> {
    if (!env.isNativeAndroid()) return null;

    // On cold start, accessToken is absent from memory; refresh from Keystore storage.
    const existingAccess = getAccessToken();
    if (!existingAccess) {
      const refreshed = await runSingleFlightRefresh();
      return refreshed.ok ? refreshed.user : null;
    }

    const meUrl = resolveApprovedHttpsUrl('/api/auth/me');
    if (!meUrl) return null;

    try {
      const response = await getFetch()(meUrl, {
        method: 'GET',
        credentials: 'omit',
        headers: {
          Authorization: `Bearer ${existingAccess}`,
          'X-Requested-With': 'PATH-Android',
        },
      });
      if (response.status === 401) {
        const refreshed = await runSingleFlightRefresh();
        return refreshed.ok ? refreshed.user : null;
      }
      if (!response.ok) return null;
      const data = (await response.json().catch(() => null)) as { user?: PublicUser | null } | null;
      return data?.user ?? null;
    } catch {
      return null;
    }
  }

  function onAuthCleared(listener: AuthClearedListener): () => void {
    clearedListeners.add(listener);
    return () => {
      clearedListeners.delete(listener);
    };
  }

  const bridge = {
    isActive: () => env.isNativeAndroid(),
    shouldAttachBearer: (url: string, override?: string) =>
      shouldAttachBearerToUrl(
        url,
        override !== undefined ? override : env.baseUrlOverride,
        env.isNativeAndroid,
      ),
    getAccessToken,
    ensureAccessToken,
  };

  return {
    bridge,
    isActive: bridge.isActive,
    getAccessToken,
    login,
    register,
    logout,
    restoreSession,
    refreshSession: runSingleFlightRefresh,
    clearCredentials: () => clearCredentials(false),
    onAuthCleared,
  };
}

export const mobileAuthManager = createMobileAuthManager({
  isNativeAndroid: defaultIsNativeAndroid,
  secureStore: nativeKeystoreStore,
});

// Register native mobile auth bridge with apiClient automatically.
setMobileAuthBridge(mobileAuthManager.bridge);
