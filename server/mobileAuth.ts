import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  db,
  findUserById,
  findUserByUsernameLower,
  findUsersByRecoveryEmailLower,
  toPublicUser,
} from './db.ts';
import type { UserRecord } from './db.ts';
import {
  burnDummyPasswordCheck,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  isRateLimited,
  validateOptionalEmail,
  validatePassword,
  validateUsername,
  verifyPassword,
} from './auth.ts';
import { clearSessionTouch, markUserOffline, shouldTouchSession, touchUserPresence } from './presence.ts';

export const MOBILE_ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const MOBILE_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days rolling
export const MOBILE_FAMILY_MAX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000; // 90 days absolute

export const INVALID_MOBILE_SESSION_ERROR = 'Invalid or expired session.';

const BEARER_HEADER_RE = /^Bearer ([A-Za-z0-9_-]{32,128})$/;
const OPAQUE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/g;

export interface MobileTokenPair {
  tokenType: 'Bearer';
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
  familyExpiresAt: string;
}

export interface MobileAuthContext {
  user: UserRecord;
  sessionId: string;
  familyId: string;
  accessTokenHash: string;
}

export interface MobileSessionListItem {
  sessionId: string;
  isCurrent: boolean;
  clientType: 'android';
  deviceLabel: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

interface MobileSessionRow {
  id: string;
  family_id: string;
  user_id: string;
  access_token_hash: string;
  refresh_token_hash: string;
  access_expires_at: string;
  refresh_expires_at: string;
  family_expires_at: string;
  replaced_by_id: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  device_label: string | null;
  user_agent: string | null;
  created_at: string;
  last_active_at: string;
}

function sanitizeDeviceLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return cleaned || null;
}

function sanitizeUserAgent(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').trim().slice(0, 240);
  return cleaned || null;
}

export function deriveMobileSafeSessionId(familyId: string): string {
  const digest = crypto.createHash('sha256').update(`path-mobile-sid:${familyId}`).digest('hex');
  return `mob_${digest.slice(0, 16)}`;
}

/**
 * Strictly parses an Authorization header for a Bearer token.
 * When `present` is true and `token` is null, callers must fail closed (401)
 * and must never fall back to cookie authentication.
 */
export function extractBearerToken(req: Request): { present: boolean; token: string | null } {
  const header = req.get('authorization');
  if (header === undefined) {
    return { present: false, token: null };
  }
  const match = BEARER_HEADER_RE.exec(header);
  if (!match) {
    return { present: true, token: null };
  }
  return { present: true, token: match[1] };
}

function clearTouchForAccessHashes(hashes: string[]): void {
  for (const h of hashes) {
    clearSessionTouch(h);
  }
}

export function revokeMobileFamilyInTx(
  familyId: string,
  reason: string,
  nowIso: string = new Date().toISOString(),
): { revokedCount: number; clearedAccessHashes: string[] } {
  const activeRows = db
    .prepare(
      `SELECT access_token_hash FROM mobile_auth_sessions
       WHERE family_id = ? AND revoked_at IS NULL`,
    )
    .all(familyId) as Array<{ access_token_hash: string }>;

  const result = db
    .prepare(
      `UPDATE mobile_auth_sessions
       SET revoked_at = COALESCE(revoked_at, ?),
           revoke_reason = COALESCE(revoke_reason, ?)
       WHERE family_id = ? AND revoked_at IS NULL`,
    )
    .run(nowIso, reason, familyId);

  return {
    revokedCount: Number(result.changes ?? 0),
    clearedAccessHashes: activeRows.map((r) => r.access_token_hash),
  };
}

export function revokeAllMobileSessionsForUserInTx(
  userId: string,
  options?: { exceptFamilyId?: string | null; reason?: string; nowIso?: string },
): { revokedCount: number; clearedAccessHashes: string[] } {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const reason = options?.reason ?? 'user_revoked';
  const exceptFamilyId = options?.exceptFamilyId ?? null;

  const activeRows = exceptFamilyId
    ? (db
        .prepare(
          `SELECT access_token_hash FROM mobile_auth_sessions
           WHERE user_id = ? AND family_id != ? AND revoked_at IS NULL`,
        )
        .all(userId, exceptFamilyId) as Array<{ access_token_hash: string }>)
    : (db
        .prepare(
          `SELECT access_token_hash FROM mobile_auth_sessions
           WHERE user_id = ? AND revoked_at IS NULL`,
        )
        .all(userId) as Array<{ access_token_hash: string }>);

  const result = exceptFamilyId
    ? db
        .prepare(
          `UPDATE mobile_auth_sessions
           SET revoked_at = COALESCE(revoked_at, ?),
               revoke_reason = COALESCE(revoke_reason, ?)
           WHERE user_id = ? AND family_id != ? AND revoked_at IS NULL`,
        )
        .run(nowIso, reason, userId, exceptFamilyId)
    : db
        .prepare(
          `UPDATE mobile_auth_sessions
           SET revoked_at = COALESCE(revoked_at, ?),
               revoke_reason = COALESCE(revoke_reason, ?)
           WHERE user_id = ? AND revoked_at IS NULL`,
        )
        .run(nowIso, reason, userId);

  return {
    revokedCount: Number(result.changes ?? 0),
    clearedAccessHashes: activeRows.map((r) => r.access_token_hash),
  };
}

export function clearTouchCacheForUserMobileSessions(userId: string): void {
  const rows = db
    .prepare('SELECT access_token_hash FROM mobile_auth_sessions WHERE user_id = ?')
    .all(userId) as Array<{ access_token_hash: string }>;
  clearTouchForAccessHashes(rows.map((r) => r.access_token_hash));
}

export function createMobileSession(params: {
  userId: string;
  userAgent?: string;
  deviceLabel?: unknown;
  nowMs?: number;
}): MobileTokenPair {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const familyId = crypto.randomUUID();
  const rowId = crypto.randomUUID();
  const accessToken = generateOpaqueToken();
  const refreshToken = generateOpaqueToken();
  const accessTokenHash = hashToken(accessToken);
  const refreshTokenHash = hashToken(refreshToken);

  const familyExpiresMs = nowMs + MOBILE_FAMILY_MAX_LIFETIME_MS;
  const accessExpiresAt = new Date(Math.min(nowMs + MOBILE_ACCESS_TOKEN_TTL_MS, familyExpiresMs)).toISOString();
  const refreshExpiresAt = new Date(Math.min(nowMs + MOBILE_REFRESH_TOKEN_TTL_MS, familyExpiresMs)).toISOString();
  const familyExpiresAt = new Date(familyExpiresMs).toISOString();

  db.prepare(
    `INSERT INTO mobile_auth_sessions (
       id, family_id, user_id, access_token_hash, refresh_token_hash,
       access_expires_at, refresh_expires_at, family_expires_at,
       replaced_by_id, revoked_at, revoke_reason,
       device_label, user_agent, created_at, last_active_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
  ).run(
    rowId,
    familyId,
    params.userId,
    accessTokenHash,
    refreshTokenHash,
    accessExpiresAt,
    refreshExpiresAt,
    familyExpiresAt,
    sanitizeDeviceLabel(params.deviceLabel),
    sanitizeUserAgent(params.userAgent),
    nowIso,
    nowIso,
  );

  return {
    tokenType: 'Bearer',
    accessToken,
    accessExpiresAt,
    refreshToken,
    refreshExpiresAt,
    familyExpiresAt,
  };
}

export function authenticateMobileAccessToken(
  rawToken: string,
  nowMs: number = Date.now(),
): MobileAuthContext | null {
  if (!OPAQUE_TOKEN_RE.test(rawToken)) {
    return null;
  }

  const accessTokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT id, family_id, user_id, access_token_hash, access_expires_at,
              refresh_expires_at, family_expires_at, replaced_by_id, revoked_at
       FROM mobile_auth_sessions
       WHERE access_token_hash = ?`,
    )
    .get(accessTokenHash) as
    | Pick<
        MobileSessionRow,
        | 'id'
        | 'family_id'
        | 'user_id'
        | 'access_token_hash'
        | 'access_expires_at'
        | 'refresh_expires_at'
        | 'family_expires_at'
        | 'replaced_by_id'
        | 'revoked_at'
      >
    | undefined;

  if (!row) return null;
  if (row.revoked_at !== null || row.replaced_by_id !== null) return null;
  if (
    Date.parse(row.access_expires_at) <= nowMs ||
    Date.parse(row.refresh_expires_at) <= nowMs ||
    Date.parse(row.family_expires_at) <= nowMs
  ) {
    return null;
  }

  if (shouldTouchSession(accessTokenHash, nowMs)) {
    db.prepare('UPDATE mobile_auth_sessions SET last_active_at = ? WHERE id = ?').run(
      new Date(nowMs).toISOString(),
      row.id,
    );
  }

  const user = findUserById(row.user_id);
  if (!user) return null;

  if (user.user_type === 'student') {
    touchUserPresence(user.id);
  }

  return {
    user,
    sessionId: row.id,
    familyId: row.family_id,
    accessTokenHash,
  };
}

export type RotateRefreshResult =
  | { ok: true; user: UserRecord; tokens: MobileTokenPair }
  | { ok: false; error: string; replayDetected?: boolean };

/**
 * Atomically rotates a mobile refresh token inside a SQLite write transaction.
 * If an already-rotated token is presented again, the entire token family is
 * immediately revoked and committed before returning a generic failure.
 */
export function rotateMobileRefreshToken(params: {
  refreshToken: unknown;
  userAgent?: string;
  deviceLabel?: unknown;
  nowMs?: number;
}): RotateRefreshResult {
  if (typeof params.refreshToken !== 'string' || !OPAQUE_TOKEN_RE.test(params.refreshToken)) {
    return { ok: false, error: INVALID_MOBILE_SESSION_ERROR };
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const refreshHash = hashToken(params.refreshToken);
  const hashesToClear: string[] = [];

  let outcome: RotateRefreshResult = { ok: false, error: INVALID_MOBILE_SESSION_ERROR };

  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare(
        `SELECT id, family_id, user_id, access_token_hash, refresh_token_hash,
                access_expires_at, refresh_expires_at, family_expires_at,
                replaced_by_id, revoked_at, revoke_reason, device_label, user_agent, created_at, last_active_at
         FROM mobile_auth_sessions
         WHERE refresh_token_hash = ?`,
      )
      .get(refreshHash) as MobileSessionRow | undefined;

    if (!row) {
      db.exec('COMMIT');
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR };
    }

    // Confirmed replay of an already-rotated refresh token: revoke the entire family
    if (row.replaced_by_id !== null) {
      const revoked = revokeMobileFamilyInTx(row.family_id, 'replay_detected', nowIso);
      hashesToClear.push(...revoked.clearedAccessHashes, row.access_token_hash);
      db.exec('COMMIT');
      clearTouchForAccessHashes(hashesToClear);
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR, replayDetected: true };
    }

    if (row.revoked_at !== null) {
      db.exec('COMMIT');
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR };
    }

    const familyExpiresMs = Date.parse(row.family_expires_at);
    const refreshExpiresMs = Date.parse(row.refresh_expires_at);
    if (
      !Number.isFinite(familyExpiresMs) ||
      !Number.isFinite(refreshExpiresMs) ||
      refreshExpiresMs <= nowMs ||
      familyExpiresMs <= nowMs
    ) {
      db.prepare(
        `UPDATE mobile_auth_sessions
         SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, 'expired')
         WHERE id = ?`,
      ).run(nowIso, row.id);
      hashesToClear.push(row.access_token_hash);
      db.exec('COMMIT');
      clearTouchForAccessHashes(hashesToClear);
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR };
    }

    const user = findUserById(row.user_id);
    if (!user) {
      const revoked = revokeMobileFamilyInTx(row.family_id, 'user_missing', nowIso);
      hashesToClear.push(...revoked.clearedAccessHashes);
      db.exec('COMMIT');
      clearTouchForAccessHashes(hashesToClear);
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR };
    }

    const newRowId = crypto.randomUUID();
    const newAccessToken = generateOpaqueToken();
    const newRefreshToken = generateOpaqueToken();
    const newAccessHash = hashToken(newAccessToken);
    const newRefreshHash = hashToken(newRefreshToken);

    const newAccessExpiresAt = new Date(
      Math.min(nowMs + MOBILE_ACCESS_TOKEN_TTL_MS, familyExpiresMs),
    ).toISOString();
    const newRefreshExpiresAt = new Date(
      Math.min(nowMs + MOBILE_REFRESH_TOKEN_TTL_MS, familyExpiresMs),
    ).toISOString();

    const claim = db
      .prepare(
        `UPDATE mobile_auth_sessions
         SET replaced_by_id = ?, revoked_at = ?, revoke_reason = 'rotated'
         WHERE id = ? AND replaced_by_id IS NULL AND revoked_at IS NULL`,
      )
      .run(newRowId, nowIso, row.id);

    if (Number(claim.changes ?? 0) !== 1) {
      const revoked = revokeMobileFamilyInTx(row.family_id, 'replay_detected', nowIso);
      hashesToClear.push(...revoked.clearedAccessHashes);
      db.exec('COMMIT');
      clearTouchForAccessHashes(hashesToClear);
      return { ok: false, error: INVALID_MOBILE_SESSION_ERROR, replayDetected: true };
    }

    db.prepare(
      `INSERT INTO mobile_auth_sessions (
         id, family_id, user_id, access_token_hash, refresh_token_hash,
         access_expires_at, refresh_expires_at, family_expires_at,
         replaced_by_id, revoked_at, revoke_reason,
         device_label, user_agent, created_at, last_active_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
    ).run(
      newRowId,
      row.family_id,
      row.user_id,
      newAccessHash,
      newRefreshHash,
      newAccessExpiresAt,
      newRefreshExpiresAt,
      row.family_expires_at,
      sanitizeDeviceLabel(params.deviceLabel) ?? row.device_label,
      sanitizeUserAgent(params.userAgent) ?? row.user_agent,
      nowIso,
      nowIso,
    );

    hashesToClear.push(row.access_token_hash);
    outcome = {
      ok: true,
      user,
      tokens: {
        tokenType: 'Bearer',
        accessToken: newAccessToken,
        accessExpiresAt: newAccessExpiresAt,
        refreshToken: newRefreshToken,
        refreshExpiresAt: newRefreshExpiresAt,
        familyExpiresAt: row.family_expires_at,
      },
    };
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  clearTouchForAccessHashes(hashesToClear);
  return outcome;
}

export function revokeMobileSessionByRefreshToken(rawToken: unknown): string | null {
  if (typeof rawToken !== 'string' || !OPAQUE_TOKEN_RE.test(rawToken)) {
    return null;
  }
  const refreshHash = hashToken(rawToken);
  const hashesToClear: string[] = [];
  let userId: string | null = null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare('SELECT family_id, user_id FROM mobile_auth_sessions WHERE refresh_token_hash = ?')
      .get(refreshHash) as { family_id: string; user_id: string } | undefined;
    if (row) {
      userId = row.user_id;
      const revoked = revokeMobileFamilyInTx(row.family_id, 'logout');
      hashesToClear.push(...revoked.clearedAccessHashes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  clearTouchForAccessHashes(hashesToClear);
  return userId;
}

export function revokeMobileSessionFamily(familyId: string, reason: string): number {
  let cleared: string[] = [];
  let count = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const revoked = revokeMobileFamilyInTx(familyId, reason);
    count = revoked.revokedCount;
    cleared = revoked.clearedAccessHashes;
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  clearTouchForAccessHashes(cleared);
  return count;
}

export function revokeAllMobileSessionsForUser(
  userId: string,
  options?: { exceptFamilyId?: string | null; reason?: string },
): number {
  let cleared: string[] = [];
  let count = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const revoked = revokeAllMobileSessionsForUserInTx(userId, options);
    count = revoked.revokedCount;
    cleared = revoked.clearedAccessHashes;
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  clearTouchForAccessHashes(cleared);
  return count;
}

export function listActiveMobileSessionsForUser(
  userId: string,
  currentFamilyId: string | null,
  nowMs: number = Date.now(),
): MobileSessionListItem[] {
  const nowIso = new Date(nowMs).toISOString();
  const rows = db
    .prepare(
      `SELECT family_id, device_label, user_agent, created_at, last_active_at, refresh_expires_at
       FROM mobile_auth_sessions
       WHERE user_id = ?
         AND revoked_at IS NULL
         AND replaced_by_id IS NULL
         AND refresh_expires_at > ?
         AND family_expires_at > ?
       ORDER BY COALESCE(last_active_at, created_at) DESC`,
    )
    .all(userId, nowIso, nowIso) as Array<{
    family_id: string;
    device_label: string | null;
    user_agent: string | null;
    created_at: string;
    last_active_at: string;
    refresh_expires_at: string;
  }>;

  return rows.map((row) => ({
    sessionId: deriveMobileSafeSessionId(row.family_id),
    isCurrent: Boolean(currentFamilyId && row.family_id === currentFamilyId),
    clientType: 'android',
    deviceLabel: row.device_label?.trim() || row.user_agent?.trim() || 'Android app',
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at || row.created_at,
    expiresAt: row.refresh_expires_at,
  }));
}

export function revokeMobileSessionBySafeId(
  userId: string,
  safeSessionId: string,
  currentFamilyId: string | null,
): 'revoked' | 'not_found' | 'is_current' {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT family_id
       FROM mobile_auth_sessions
       WHERE user_id = ?
         AND revoked_at IS NULL
         AND replaced_by_id IS NULL
         AND refresh_expires_at > ?
         AND family_expires_at > ?`,
    )
    .all(userId, nowIso, nowIso) as Array<{ family_id: string }>;

  const matched = rows.find((r) => deriveMobileSafeSessionId(r.family_id) === safeSessionId);
  if (!matched) return 'not_found';
  if (currentFamilyId && matched.family_id === currentFamilyId) return 'is_current';

  revokeMobileSessionFamily(matched.family_id, 'user_revoked');
  return 'revoked';
}

/**
 * Removes expired token families and non-rotated revoked rows older than 7 days.
 * Keeps rotated rows until the owning family expires or is fully revoked so replay
 * detection remains effective throughout the entire session-family lifetime.
 */
export function pruneExpiredMobileSessions(nowMs: number = Date.now()): void {
  const nowIso = new Date(nowMs).toISOString();
  const staleRevokedIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare('DELETE FROM mobile_auth_sessions WHERE family_expires_at <= ?').run(nowIso);
  db.prepare(
    `DELETE FROM mobile_auth_sessions
     WHERE revoked_at IS NOT NULL
       AND revoke_reason != 'rotated'
       AND revoked_at <= ?
       AND family_id NOT IN (
         SELECT family_id FROM mobile_auth_sessions WHERE revoked_at IS NULL
       )`,
  ).run(staleRevokedIso);
}

interface MobileAuthRouteDeps {
  getClientKey: (req: Request, scope: string) => string;
}

export function registerMobileAuthRoutes(app: Express, deps: MobileAuthRouteDeps): void {
  const { getClientKey } = deps;

  app.post('/api/auth/mobile/register', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isRateLimited(getClientKey(req, 'register'), 20, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many signup attempts. Please wait a moment and try again.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const usernameCheck = validateUsername(body.username);
    if (!usernameCheck.ok || !usernameCheck.value) {
      res.status(400).json({ error: usernameCheck.error, field: 'username' });
      return;
    }

    const passwordCheck = validatePassword(body.password);
    if (!passwordCheck.ok || !passwordCheck.value) {
      res.status(400).json({ error: passwordCheck.error, field: 'password' });
      return;
    }

    if (body.confirmPassword !== passwordCheck.value) {
      res.status(400).json({ error: 'Passwords do not match.', field: 'confirmPassword' });
      return;
    }

    const emailCheck = validateOptionalEmail(body.recoveryEmail);
    if (!emailCheck.ok || !emailCheck.value) {
      res.status(400).json({ error: emailCheck.error, field: 'recoveryEmail' });
      return;
    }

    if (findUserByUsernameLower(usernameCheck.value.lower)) {
      res.status(409).json({ error: 'That username is already taken.', field: 'username' });
      return;
    }

    if (emailCheck.value.lower && findUsersByRecoveryEmailLower(emailCheck.value.lower).length > 0) {
      res.status(409).json({
        error: 'An account already uses that recovery email.',
        field: 'recoveryEmail',
      });
      return;
    }

    const { hash, salt } = await hashPassword(passwordCheck.value);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO users (
         id, username, username_lower, display_name, password_hash, password_salt,
         recovery_email, recovery_email_lower, personalization_step, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'language', ?)`,
    ).run(
      id,
      usernameCheck.value.username,
      usernameCheck.value.lower,
      usernameCheck.value.username,
      hash,
      salt,
      emailCheck.value.email,
      emailCheck.value.lower,
      now,
    );

    const user = findUserById(id)!;
    const tokens = createMobileSession({
      userId: id,
      userAgent: req.get('user-agent'),
      deviceLabel: body.deviceLabel,
    });
    res.status(201).json({ user: toPublicUser(user), ...tokens });
  });

  app.post('/api/auth/mobile/login', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isRateLimited(getClientKey(req, 'login'), 25, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please try again later.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body.password === 'string' ? body.password : '';

    if (!rawUsername || !rawPassword) {
      res.status(400).json({ error: 'Please enter your username and password.' });
      return;
    }

    const user = findUserByUsernameLower(rawUsername.toLowerCase());
    if (!user) {
      await burnDummyPasswordCheck(rawPassword);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const valid = await verifyPassword(rawPassword, user.password_salt, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const tokens = createMobileSession({
      userId: user.id,
      userAgent: req.get('user-agent'),
      deviceLabel: body.deviceLabel,
    });
    if (user.user_type === 'student') {
      touchUserPresence(user.id, { force: true });
    }
    res.json({ user: toPublicUser(user), ...tokens });
  });

  app.post('/api/auth/mobile/refresh', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isRateLimited(getClientKey(req, 'mobile-refresh'), 60, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many session refresh attempts. Please try again later.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rotated = rotateMobileRefreshToken({
      refreshToken: body.refreshToken,
      userAgent: req.get('user-agent'),
      deviceLabel: body.deviceLabel,
    });

    if (!rotated.ok) {
      res.status(401).json({ error: INVALID_MOBILE_SESSION_ERROR });
      return;
    }

    res.json({ user: toPublicUser(rotated.user), ...rotated.tokens });
  });

  app.post('/api/auth/mobile/logout', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body ?? {}) as Record<string, unknown>;
    let affectedUserId: string | null = null;

    const bearer = extractBearerToken(req);
    if (bearer.present && bearer.token) {
      const auth = authenticateMobileAccessToken(bearer.token);
      if (auth) {
        affectedUserId = auth.user.id;
        revokeMobileSessionFamily(auth.familyId, 'logout');
      }
    }

    const refreshUserId = revokeMobileSessionByRefreshToken(body.refreshToken);
    if (refreshUserId) {
      affectedUserId = refreshUserId;
    }

    if (affectedUserId) {
      markUserOffline(affectedUserId);
    }

    res.json({ ok: true });
  });
}
