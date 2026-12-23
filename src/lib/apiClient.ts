/**
 * Central API client for PATH web and Capacitor Android builds.
 *
 * When `VITE_API_BASE_URL` is unset (default web deployment), all requests
 * remain relative (`/api/...`) and use standard HttpOnly cookie auth unchanged.
 * In native Android mode (via the registered MobileAuthBridge), `apiFetch()`
 * omits cookies and attaches an in-memory `Authorization: Bearer` token ONLY
 * to approved HTTPS `/api/...` requests matching the configured API origin,
 * with single-flight refresh retry on HTTP 401.
 */

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export interface MobileAuthBridge {
  isActive(): boolean;
  shouldAttachBearer(url: string, baseUrlOverride?: string): boolean;
  getAccessToken(): string | null;
  ensureAccessToken(failedToken?: string | null, baseUrlOverride?: string): Promise<string | null>;
}

let activeMobileAuthBridge: MobileAuthBridge | null = null;

export function setMobileAuthBridge(bridge: MobileAuthBridge | null): void {
  activeMobileAuthBridge = bridge;
}

export function isNativeMobileAuthActive(): boolean {
  return Boolean(activeMobileAuthBridge?.isActive());
}

export function readConfiguredApiBaseUrl(): string | undefined {
  try {
    const metaEnv = (import.meta as { env?: Record<string, unknown> }).env;
    const raw = metaEnv?.VITE_API_BASE_URL;
    return typeof raw === 'string' ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeApiBaseUrl(rawBaseUrl?: string): string {
  const trimmed = (rawBaseUrl ?? '').trim();
  if (!trimmed) return '';
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error('Invalid VITE_API_BASE_URL: control characters are not allowed.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid VITE_API_BASE_URL: must be an absolute http(s) URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid VITE_API_BASE_URL: only http and https protocols are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid VITE_API_BASE_URL: embedded credentials are not allowed.');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Invalid VITE_API_BASE_URL: query strings and fragments are not allowed.');
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

export function apiUrl(path: string, baseUrlOverride?: string): string {
  if (typeof path !== 'string') {
    throw new Error('Invalid API path: expected a string.');
  }
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error('Invalid API path: path cannot be empty.');
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error('Invalid API path: control characters are not allowed.');
  }
  if (trimmed.includes('\\')) {
    throw new Error('Invalid API path: backslashes are not allowed.');
  }
  if (trimmed.startsWith('//')) {
    throw new Error('Invalid API path: protocol-relative URLs are not allowed.');
  }
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    throw new Error('Invalid API path: absolute URLs or custom schemes are not allowed.');
  }

  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const pathWithoutQuery = normalizedPath.split(/[?#]/, 1)[0];
  const segments = pathWithoutQuery.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new Error('Invalid API path: path traversal segments are not allowed.');
  }
  if (pathWithoutQuery !== '/api' && !pathWithoutQuery.startsWith('/api/')) {
    throw new Error('Invalid API path: path must target /api.');
  }

  const rawBase = baseUrlOverride !== undefined ? baseUrlOverride : readConfiguredApiBaseUrl();
  const base = normalizeApiBaseUrl(rawBase);
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

function isMobileAuthLifecyclePath(path: string): boolean {
  const clean = (path.startsWith('/') ? path : `/${path}`).split(/[?#]/, 1)[0];
  return (
    clean === '/api/auth/mobile/login' ||
    clean === '/api/auth/mobile/register' ||
    clean === '/api/auth/mobile/refresh' ||
    clean === '/api/auth/mobile/logout'
  );
}

export async function apiFetch(
  path: string,
  init: RequestInit = {},
  baseUrlOverride?: string,
): Promise<Response> {
  const url = apiUrl(path, baseUrlOverride);
  const bridge = activeMobileAuthBridge;

  // Web mode: preserve existing cookie-based behavior identically.
  if (!bridge || !bridge.isActive()) {
    return fetch(url, {
      ...init,
      credentials: init.credentials ?? 'include',
    });
  }

  // Native Android mode: omit cookies and attach Bearer token only on approved HTTPS API requests.
  const canAttach =
    !isMobileAuthLifecyclePath(path) && bridge.shouldAttachBearer(url, baseUrlOverride);
  const headers = new Headers(init.headers);
  const callerProvidedAuth = headers.has('Authorization');

  let sentToken: string | null = null;
  if (canAttach && !callerProvidedAuth) {
    sentToken = bridge.getAccessToken();
    if (!sentToken) {
      sentToken = await bridge.ensureAccessToken(null, baseUrlOverride);
    }
    if (sentToken) {
      headers.set('Authorization', `Bearer ${sentToken}`);
    }
  } else if (!canAttach && !callerProvidedAuth) {
    headers.delete('Authorization');
  }

  const firstResponse = await fetch(url, {
    ...init,
    headers,
    credentials: 'omit',
  });

  if (
    firstResponse.status !== 401 ||
    !canAttach ||
    callerProvidedAuth ||
    !sentToken ||
    init.signal?.aborted
  ) {
    return firstResponse;
  }

  // Single-flight refresh (deduplicated against staggered/concurrent 401s).
  const refreshedToken = await bridge.ensureAccessToken(sentToken, baseUrlOverride);
  if (!refreshedToken || init.signal?.aborted) {
    return firstResponse;
  }

  const retryHeaders = new Headers(init.headers);
  retryHeaders.set('Authorization', `Bearer ${refreshedToken}`);
  return fetch(url, {
    ...init,
    headers: retryHeaders,
    credentials: 'omit',
  });
}
