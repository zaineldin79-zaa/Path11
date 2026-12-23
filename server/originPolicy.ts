import type { NextFunction, Request, Response } from 'express';

/**
 * Approved Capacitor Android WebView origin(s) for cross-origin API access.
 *
 * Capacitor Android uses `https://localhost` by default (`androidScheme: 'https'`).
 * `capacitor://localhost` is NOT enabled by default because this repository does
 * not currently configure a `capacitor://` Android scheme; if a future Capacitor
 * configuration explicitly requires it, add it via the server-side
 * `CORS_ALLOWED_ORIGINS` environment variable.
 */
export const APPROVED_ANDROID_ORIGINS: readonly string[] = Object.freeze(['https://localhost']);

export const CORS_ALLOWED_METHODS: readonly string[] = Object.freeze([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

export const CORS_ALLOWED_HEADERS: readonly string[] = Object.freeze([
  'Content-Type',
  'X-Requested-With',
  'Authorization',
  'Accept',
  'Accept-Language',
]);

export const CORS_EXPOSED_HEADERS: readonly string[] = Object.freeze(['Retry-After']);

export const CORS_MAX_AGE_SECONDS = 600;

const ALLOWED_METHODS_SET = new Set<string>(CORS_ALLOWED_METHODS);
const ALLOWED_HEADERS_LOWER_SET = new Set<string>(CORS_ALLOWED_HEADERS.map((h) => h.toLowerCase()));
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export type OriginEvaluation =
  | { status: 'missing' }
  | { status: 'same-origin'; origin: string }
  | { status: 'approved-cross-origin'; origin: string }
  | { status: 'rejected' };

export function isHttpsRequest(req: Request): boolean {
  const proto = req.get('x-forwarded-proto');
  if (proto) {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return Boolean(req.secure);
}

/**
 * Strictly parses and normalizes an Origin header or allowlist entry.
 * Rejects wildcards, `'null'`, credentials, paths, query strings, fragments,
 * control characters, backslashes, and unapproved schemes.
 */
export function normalizeOrigin(rawOrigin: string): string | null {
  if (typeof rawOrigin !== 'string') return null;
  if (CONTROL_CHAR_RE.test(rawOrigin)) return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') return null;
  if (trimmed.includes('\\') || /\s/.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'http:' || protocol === 'https:') {
    if (!parsed.host) return null;
    return parsed.origin.toLowerCase();
  }

  // Node's URL.origin returns "null" for non-special schemes like capacitor:.
  // Only allow the exact Capacitor origin with no port or extra components.
  if (protocol === 'capacitor:') {
    if (parsed.hostname.toLowerCase() === 'localhost' && parsed.port === '') {
      return 'capacitor://localhost';
    }
    return null;
  }

  return null;
}

export function getConfiguredCrossOrigins(rawEnv?: string): Set<string> {
  const allowed = new Set<string>(APPROVED_ANDROID_ORIGINS);
  const envValue = rawEnv !== undefined ? rawEnv : process.env.CORS_ALLOWED_ORIGINS;
  if (!envValue) return allowed;

  for (const entry of envValue.split(',')) {
    const normalized = normalizeOrigin(entry);
    if (normalized) {
      allowed.add(normalized);
    }
  }
  return allowed;
}

export function getSameOrigins(req: Request): Set<string> {
  const origins = new Set<string>();
  const proto = isHttpsRequest(req) ? 'https' : 'http';

  const forwardedHost = req.get('x-forwarded-host')?.split(',')[0].trim();
  if (forwardedHost) {
    const normalized = normalizeOrigin(`${proto}://${forwardedHost}`);
    if (normalized) origins.add(normalized);
  }

  const host = req.get('host')?.trim();
  if (host) {
    const normalized = normalizeOrigin(`${proto}://${host}`);
    if (normalized) origins.add(normalized);
  }

  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl) {
    const normalized = normalizeOrigin(configuredAppUrl);
    if (normalized) origins.add(normalized);
  }

  return origins;
}

export function evaluateOrigin(req: Request, rawEnv?: string): OriginEvaluation {
  const originHeader = req.get('origin');
  if (originHeader === undefined || originHeader === '') {
    return { status: 'missing' };
  }

  const normalized = normalizeOrigin(originHeader);
  if (!normalized) {
    return { status: 'rejected' };
  }

  if (getSameOrigins(req).has(normalized)) {
    return { status: 'same-origin', origin: normalized };
  }

  if (getConfiguredCrossOrigins(rawEnv).has(normalized)) {
    return { status: 'approved-cross-origin', origin: normalized };
  }

  return { status: 'rejected' };
}

/**
 * Allows requests with no Origin header (non-browser / server-to-server / same-origin GET),
 * exact same-origin requests, and explicitly approved Capacitor Android origins.
 * Rejects malformed, `'null'`, wildcard, and unapproved cross-origin requests.
 */
export function hasValidSameOrigin(req: Request, rawEnv?: string): boolean {
  return evaluateOrigin(req, rawEnv).status !== 'rejected';
}

function applyApprovedCorsHeaders(res: Response, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Expose-Headers', CORS_EXPOSED_HEADERS.join(', '));
}

function areRequestedHeadersAllowed(rawHeaderList: string | undefined): boolean {
  if (!rawHeaderList || !rawHeaderList.trim()) return true;
  for (const part of rawHeaderList.split(',')) {
    const headerName = part.trim().toLowerCase();
    if (!headerName) continue;
    if (!ALLOWED_HEADERS_LOWER_SET.has(headerName)) {
      return false;
    }
  }
  return true;
}

export function createApiOriginMiddleware(rawEnv?: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.vary('Origin');

    const evaluation = evaluateOrigin(req, rawEnv);
    if (evaluation.status === 'rejected') {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }

    const method = req.method.toUpperCase();
    if (method === 'OPTIONS') {
      if (evaluation.status === 'approved-cross-origin') {
        res.vary('Access-Control-Request-Method');
        res.vary('Access-Control-Request-Headers');

        const requestedMethod = req.get('access-control-request-method')?.trim().toUpperCase();
        if (requestedMethod && !ALLOWED_METHODS_SET.has(requestedMethod)) {
          res.status(403).json({ error: 'Cross-origin method not allowed.' });
          return;
        }

        const requestedHeaders = req.get('access-control-request-headers');
        if (!areRequestedHeadersAllowed(requestedHeaders)) {
          res.status(403).json({ error: 'Cross-origin header not allowed.' });
          return;
        }

        applyApprovedCorsHeaders(res, evaluation.origin);
        res.setHeader('Access-Control-Allow-Methods', CORS_ALLOWED_METHODS.join(', '));
        res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS.join(', '));
        res.setHeader('Access-Control-Max-Age', String(CORS_MAX_AGE_SECONDS));
        res.status(204).end();
        return;
      }

      res.setHeader('Allow', CORS_ALLOWED_METHODS.join(', '));
      res.status(204).end();
      return;
    }

    if (evaluation.status === 'approved-cross-origin') {
      applyApprovedCorsHeaders(res, evaluation.origin);
    }

    next();
  };
}
