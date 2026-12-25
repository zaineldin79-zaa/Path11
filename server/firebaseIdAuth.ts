import crypto from 'node:crypto';
import type { Request } from 'express';
import type { UserRecord } from './db.ts';

export const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0916526986';
export const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const OPAQUE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const JWT_TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const FIREBASE_UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const KID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/g;

const MAX_JWT_LENGTH = 4096;
const CLOCK_SKEW_SECONDS = 30;
const MIN_CERT_CACHE_TTL_MS = 60_000;
const MAX_CERT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_CERT_CACHE_TTL_MS = 60 * 60 * 1000;
const CERT_FETCH_TIMEOUT_MS = 8_000;
const MIN_REFETCH_COOLDOWN_MS = 60_000;

export type BearerCredentialKind = 'none' | 'opaque' | 'jwt' | 'invalid';

export interface BearerCredential {
  present: boolean;
  kind: BearerCredentialKind;
  token: string | null;
}

export interface VerifiedFirebaseIdentity {
  ok: true;
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  projectId: string;
}

export interface FirebaseVerificationFailure {
  ok: false;
  reason: string;
}

export type FirebaseVerificationResult =
  | VerifiedFirebaseIdentity
  | FirebaseVerificationFailure;

export interface FirebaseCertBundle {
  certs: Record<string, string>;
  maxAgeMs: number;
}

export interface VerifyFirebaseIdTokenOptions {
  projectId?: string;
  nowSec?: number;
  certFetcher?: () => Promise<FirebaseCertBundle>;
}

export interface SqliteLikeStatement {
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => unknown;
}

export interface SqliteLikeDb {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteLikeStatement;
}

export interface FirebaseUserResolverDeps {
  db: SqliteLikeDb;
  findUserById: (id: string) => UserRecord | null;
  touchUserPresence?: (userId: string) => void;
  nowIso?: () => string;
}

let cachedCerts: { certs: Record<string, string>; fetchedAtMs: number; expiresAtMs: number } | null =
  null;
const initializedDbs = new WeakSet<object>();

export function extractBearerCredential(req: Pick<Request, 'headers'>): BearerCredential {
  const rawHeader = req.headers.authorization;
  if (rawHeader === undefined) {
    return { present: false, kind: 'none', token: null };
  }
  if (typeof rawHeader !== 'string') {
    return { present: true, kind: 'invalid', token: null };
  }
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return { present: true, kind: 'invalid', token: null };
  }
  const match = /^Bearer ([^\s]+)$/.exec(trimmed);
  if (!match) {
    return { present: true, kind: 'invalid', token: null };
  }
  const candidate = match[1];
  if (OPAQUE_TOKEN_RE.test(candidate)) {
    return { present: true, kind: 'opaque', token: candidate };
  }
  if (candidate.length <= MAX_JWT_LENGTH && JWT_TOKEN_RE.test(candidate)) {
    return { present: true, kind: 'jwt', token: candidate };
  }
  return { present: true, kind: 'invalid', token: null };
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseCacheControlMaxAgeMs(header: string | null): number {
  if (!header) return DEFAULT_CERT_CACHE_TTL_MS;
  const match = /max-age=(\d+)/i.exec(header);
  if (!match) return DEFAULT_CERT_CACHE_TTL_MS;
  const sec = Number(match[1]);
  if (!Number.isFinite(sec) || sec <= 0) return MIN_CERT_CACHE_TTL_MS;
  return Math.min(MAX_CERT_CACHE_TTL_MS, Math.max(MIN_CERT_CACHE_TTL_MS, sec * 1000));
}

async function fetchGoogleSecureTokenCerts(): Promise<FirebaseCertBundle> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CERT_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) {
      throw new Error(`Certificate fetch failed with HTTP ${resp.status}.`);
    }
    const raw: unknown = await resp.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Invalid certificate bundle payload.');
    }
    const certs: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.includes('-----BEGIN ')) {
        certs[k] = v;
      }
    }
    if (Object.keys(certs).length === 0) {
      throw new Error('No valid public certificates returned.');
    }
    return {
      certs,
      maxAgeMs: parseCacheControlMaxAgeMs(resp.headers.get('cache-control')),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function getCertForKid(
  kid: string,
  certFetcher: () => Promise<FirebaseCertBundle>,
  useGlobalCache: boolean,
): Promise<string | null> {
  if (!useGlobalCache) {
    const bundle = await certFetcher();
    return bundle.certs[kid] ?? null;
  }

  const nowMs = Date.now();
  if (cachedCerts && nowMs < cachedCerts.expiresAtMs) {
    const existing = cachedCerts.certs[kid];
    if (existing) return existing;
    if (nowMs - cachedCerts.fetchedAtMs < MIN_REFETCH_COOLDOWN_MS) {
      return null;
    }
  }

  const bundle = await certFetcher();
  const ttlMs = Math.min(MAX_CERT_CACHE_TTL_MS, Math.max(MIN_CERT_CACHE_TTL_MS, bundle.maxAgeMs));
  cachedCerts = {
    certs: bundle.certs,
    fetchedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };
  return bundle.certs[kid] ?? null;
}

export function clearFirebaseCertCacheForTests(): void {
  cachedCerts = null;
}

export function resolveFirebaseProjectId(override?: string): string {
  const raw = override?.trim() || process.env.FIREBASE_PROJECT_ID?.trim() || DEFAULT_FIREBASE_PROJECT_ID;
  return raw;
}

function sanitizeDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return cleaned || null;
}

export async function verifyFirebaseIdToken(
  token: string,
  options: VerifyFirebaseIdTokenOptions = {},
): Promise<FirebaseVerificationResult> {
  if (!token || token.length > MAX_JWT_LENGTH || !JWT_TOKEN_RE.test(token)) {
    return { ok: false, reason: 'malformed_jwt' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'malformed_jwt' };
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  if (!header) return { ok: false, reason: 'invalid_header' };

  if (header.alg !== 'RS256') {
    return { ok: false, reason: 'unsupported_alg' };
  }
  const kid = typeof header.kid === 'string' ? header.kid : '';
  if (!kid || !KID_RE.test(kid)) {
    return { ok: false, reason: 'missing_kid' };
  }

  const payload = decodeBase64UrlJson(payloadB64);
  if (!payload) return { ok: false, reason: 'invalid_payload' };

  const projectId = resolveFirebaseProjectId(options.projectId);
  const nowSec = typeof options.nowSec === 'number' ? options.nowSec : Math.floor(Date.now() / 1000);

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer) {
    return { ok: false, reason: 'invalid_issuer' };
  }
  if (payload.aud !== projectId) {
    return { ok: false, reason: 'invalid_audience' };
  }

  const uid = typeof payload.sub === 'string' ? payload.sub : '';
  if (!uid || !FIREBASE_UID_RE.test(uid)) {
    return { ok: false, reason: 'invalid_subject' };
  }

  const exp = typeof payload.exp === 'number' ? payload.exp : NaN;
  const iat = typeof payload.iat === 'number' ? payload.iat : NaN;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : NaN;

  if (!Number.isFinite(exp) || exp <= nowSec) {
    return { ok: false, reason: 'token_expired' };
  }
  if (!Number.isFinite(iat) || iat > nowSec + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: 'invalid_iat' };
  }
  if (!Number.isFinite(authTime) || authTime > nowSec + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: 'invalid_auth_time' };
  }

  let certPem: string | null;
  try {
    const fetcher = options.certFetcher ?? fetchGoogleSecureTokenCerts;
    certPem = await getCertForKid(kid, fetcher, !options.certFetcher);
  } catch {
    return { ok: false, reason: 'cert_fetch_failed' };
  }
  if (!certPem) {
    return { ok: false, reason: 'unknown_kid' };
  }

  let signatureOk = false;
  try {
    const signature = Buffer.from(signatureB64, 'base64url');
    if (signature.length === 0) return { ok: false, reason: 'invalid_signature' };
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`, 'utf8');
    verifier.end();
    signatureOk = verifier.verify(certPem, signature);
  } catch {
    return { ok: false, reason: 'invalid_signature' };
  }

  if (!signatureOk) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const emailVerified = payload.email_verified === true;
  const rawEmail = emailVerified && typeof payload.email === 'string' ? payload.email.trim().slice(0, 254) : '';
  const email = rawEmail && rawEmail.includes('@') ? rawEmail : null;

  return {
    ok: true,
    uid,
    email,
    emailVerified,
    name: sanitizeDisplayName(payload.name),
    projectId,
  };
}

function ensureFirebaseLinksTable(db: SqliteLikeDb): void {
  if (initializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS firebase_user_links (
      firebase_uid TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
  `);
  initializedDbs.add(db);
}

function buildShadowUsername(uid: string): string {
  const safePrefix = uid.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'user';
  const suffix = crypto.randomBytes(6).toString('hex');
  return `fb_${safePrefix}_${suffix}`.slice(0, 32);
}

/**
 * Resolves a verified Firebase identity to a server-side PATH user record.
 * Never merges with existing password accounts by email, never trusts client-supplied
 * userId/role, and preserves the stored user_type on subsequent lookups.
 */
export function resolveOrCreateFirebaseUser(
  deps: FirebaseUserResolverDeps,
  identity: VerifiedFirebaseIdentity,
): UserRecord | null {
  const { db, findUserById, touchUserPresence } = deps;
  ensureFirebaseLinksTable(db);

  const existingLink = db
    .prepare('SELECT user_id FROM firebase_user_links WHERE firebase_uid = ?')
    .get(identity.uid) as { user_id: string } | undefined;

  if (existingLink) {
    const existingUser = findUserById(existingLink.user_id);
    if (existingUser) {
      if (existingUser.user_type === 'student' && touchUserPresence) {
        touchUserPresence(existingUser.id);
      }
      return existingUser;
    }
  }

  const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();
  const userId = `fb_${crypto.randomUUID()}`;
  const username = buildShadowUsername(identity.uid);
  const usernameLower = username.toLowerCase();
  const displayName = identity.name || 'PATH User';
  const unusableSalt = crypto.randomBytes(32).toString('hex');
  const unusableHash = crypto.scryptSync(crypto.randomBytes(32), unusableSalt, 64).toString('hex');
  const recoveryEmail = identity.emailVerified && identity.email ? identity.email : null;
  const recoveryEmailLower = recoveryEmail ? recoveryEmail.toLowerCase() : null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const raced = db
      .prepare('SELECT user_id FROM firebase_user_links WHERE firebase_uid = ?')
      .get(identity.uid) as { user_id: string } | undefined;

    if (raced) {
      const racedUser = findUserById(raced.user_id);
      if (racedUser) {
        db.exec('COMMIT');
        if (racedUser.user_type === 'student' && touchUserPresence) {
          touchUserPresence(racedUser.id);
        }
        return racedUser;
      }
      // Clean up dangling link before recreating the shadow user.
      db.prepare('DELETE FROM firebase_user_links WHERE firebase_uid = ?').run(identity.uid);
    }

    db.prepare(
      `INSERT INTO users (
         id, username, username_lower, display_name, password_hash, password_salt,
         recovery_email, recovery_email_lower, user_type, personalization_step,
         search_visible, global_leaderboard_visible, profile_visibility,
         friend_request_privacy, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'student', 'language', 0, 0, 'private', 'nobody', ?)`,
    ).run(
      userId,
      username,
      usernameLower,
      displayName,
      unusableHash,
      unusableSalt,
      recoveryEmail,
      recoveryEmailLower,
      nowIso,
    );

    db.prepare(
      `INSERT INTO firebase_user_links (firebase_uid, user_id, created_at)
       VALUES (?, ?, ?)`,
    ).run(identity.uid, userId, nowIso);

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already closed.
    }
    throw err;
  }

  const created = findUserById(userId);
  if (created && created.user_type === 'student' && touchUserPresence) {
    touchUserPresence(created.id);
  }
  return created;
}
