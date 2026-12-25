import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  db,
  findUserById,
  findUserByUsernameLower,
  findUsersByRecoveryEmailLower,
  toPublicUser,
} from './server/db.ts';
import type { UserRecord } from './server/db.ts';
import {
  RESET_TOKEN_DURATION_MS,
  SESSION_DURATION_MS,
  burnDummyPasswordCheck,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  isEmailDeliveryConfigured,
  isRateLimited,
  sendPasswordResetEmail,
  validateOptionalEmail,
  validatePassword,
  validateUsername,
  verifyPassword,
} from './server/auth.ts';
import {
  advanceStep,
  parseStoredStep,
  validateDiscoverySource,
  validateEstimatedMinutes,
  validatePersonalGoals,
  validateScreenTimeResult,
} from './server/personalization.ts';
import { registerSocialRoutes } from './server/socialRoutes.ts';
import { registerClassroomRoutes } from './server/classroomRoutes.ts';
import { registerChallengeRoutes } from './server/challengeRoutes.ts';
import { registerPlannerRoutes } from './server/plannerRoutes.ts';
import { registerNotificationRoutes } from './server/notificationRoutes.ts';
import { registerSettingsRoutes } from './server/settingsRoutes.ts';
import { registerTeacherRoutes } from './server/teacherRoutes.ts';
import { registerSmartMarkRoutes } from './server/smartmarkRoutes.ts';
import { registerStudyPlanRoutes } from './server/studyPlanRoutes.ts';
import { registerParentRoutes } from './server/parentRoutes.ts';
import { registerVoltRoutes } from './server/voltRoutes.ts';
import { cleanupExpiredVoltUploads } from './server/voltActions.ts';
import { registerStudentExpansionRoutes } from './server/studentExpansionRoutes.ts';
import { registerTeacherExpansionRoutes } from './server/teacherExpansionRoutes.ts';
import { registerParentReportRoutes } from './server/parentReportRoutes.ts';
import { registerPlatformExpansionRoutes } from './server/platformExpansionRoutes.ts';
import { getStudentTotalPoints } from './server/autoPoints.ts';
import {
  HEARTBEAT_WRITE_MIN_MS,
  clearSessionTouch,
  markUserOffline,
  shouldTouchSession,
  touchUserPresence,
} from './server/presence.ts';
import { createApiOriginMiddleware, isHttpsRequest } from './server/originPolicy.ts';
import {
  authenticateMobileAccessToken,
  extractBearerToken,
  pruneExpiredMobileSessions,
  registerMobileAuthRoutes,
  revokeAllMobileSessionsForUserInTx,
} from './server/mobileAuth.ts';
import {
  extractBearerCredential,
  resolveOrCreateFirebaseUser,
  verifyFirebaseIdToken,
} from './server/firebaseIdAuth.ts';

const PORT = Number(process.env.PORT) || 3000;
const SESSION_COOKIE_NAME = 'path_session';

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const secure = isHttpsRequest(req);
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    path: '/',
    maxAge: SESSION_DURATION_MS,
    sameSite: secure ? 'none' : 'lax',
    secure,
  });
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    path: '/',
    sameSite: secure ? 'none' : 'lax',
    secure,
  });
}

function getCookieSessionTokenHash(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token || token.length < 16) return null;
  return hashToken(token);
}

function getCurrentSessionTokenHash(req: Request): string | null {
  // Never mix Authorization Bearer requests with web session cookies.
  if (extractBearerToken(req).present) return null;
  return getCookieSessionTokenHash(req);
}

function getCurrentMobileFamilyId(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (!bearer.present || !bearer.token) return null;
  return authenticateMobileAccessToken(bearer.token)?.familyId ?? null;
}

function getAuthenticatedUser(req: Request): UserRecord | null {
  const bearer = extractBearerToken(req);
  if (bearer.present) {
    // Fail closed: never fall back to cookies if an Authorization header is present.
    if (!bearer.token) return null;
    const mobileAuth = authenticateMobileAccessToken(bearer.token);
    return mobileAuth ? mobileAuth.user : null;
  }

  const tokenHash = getCookieSessionTokenHash(req);
  if (!tokenHash) return null;

  const session = db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { user_id: string; expires_at: string } | undefined;

  if (!session) return null;
  if (Date.parse(session.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  if (shouldTouchSession(tokenHash)) {
    db.prepare('UPDATE sessions SET last_active_at = ? WHERE token_hash = ?').run(
      new Date().toISOString(),
      tokenHash,
    );
  }

  const user = findUserById(session.user_id);
  if (user && user.user_type === 'student') {
    touchUserPresence(user.id);
  }
  return user;
}

async function getAuthenticatedUserAsync(req: Request): Promise<UserRecord | null> {
  const credential = extractBearerCredential(req);
  if (credential.present) {
    // Fail closed: never fall back to cookies if an Authorization header is present.
    if (credential.kind === 'opaque' && credential.token) {
      const mobileAuth = authenticateMobileAccessToken(credential.token);
      return mobileAuth ? mobileAuth.user : null;
    }
    if (credential.kind === 'jwt' && credential.token) {
      const verified = await verifyFirebaseIdToken(credential.token);
      if (!verified.ok) return null;
      return resolveOrCreateFirebaseUser(
        { db, findUserById, touchUserPresence },
        verified,
      );
    }
    return null;
  }

  return getAuthenticatedUser(req);
}

function createSession(req: Request, res: Response, userId: string): void {
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  const userAgent = (req.get('user-agent') || '').slice(0, 240);

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, last_active_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(tokenHash, userId, now, expiresAt, userAgent, now);

  setSessionCookie(req, res, rawToken);
}

function getBaseAppUrl(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host = req.get('x-forwarded-host') || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function getClientKey(req: Request, scope: string): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `${scope}:${ip}`;
}

function pruneExpiredAuthTokens(): void {
  const nowIso = new Date().toISOString();
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    pruneExpiredMobileSessions();
    db.prepare('DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL').run(
      nowIso,
    );
  } catch {
    // Non-fatal startup maintenance
  }
  try {
    cleanupExpiredVoltUploads();
  } catch {
    // Non-fatal startup maintenance
  }
}

async function startServer(): Promise<void> {
  pruneExpiredAuthTokens();
  const voltCleanupInterval = setInterval(() => {
    try {
      cleanupExpiredVoltUploads();
    } catch {
      // Non-fatal periodic cleanup
    }
  }, 15 * 60 * 1000);
  voltCleanupInterval.unref();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers (no X-Frame-Options so embedded preview iframes continue to work)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    next();
  });

  // Never cache API responses, enforce strict Origin/CORS allowlist, and handle OPTIONS preflight
  app.use('/api', createApiOriginMiddleware());

  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Auth routes
  app.get('/api/auth/me', (req, res) => {
    const user = getAuthenticatedUser(req);
    res.json({ user: user ? toPublicUser(user) : null });
  });

  // Presence routes for student activity status
  app.post('/api/presence/heartbeat', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.json({ ok: true, tracked: false });
      return;
    }
    if (isRateLimited(getClientKey(req, `hb:${user.id}`), 30, 5 * 60 * 1000)) {
      res.json({ ok: true, tracked: true, throttled: true });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const force = body.reason === 'resume' || body.reason === 'mount';
    const lastActiveAt = touchUserPresence(user.id, {
      force,
      minIntervalMs: HEARTBEAT_WRITE_MIN_MS,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      tracked: true,
      status: 'active',
      lastActiveAt: lastActiveAt ?? user.last_active_at ?? null,
    });
  });

  app.post('/api/presence/offline', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type === 'student') {
      markUserOffline(user.id);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/auth/check-username', (req, res) => {
    if (isRateLimited(getClientKey(req, 'check-username'), 60, 15 * 60 * 1000)) {
      res.status(429).json({
        valid: false,
        available: false,
        message: 'Too many username checks. Please wait a moment and try again.',
      });
      return;
    }
    const raw = typeof req.query.username === 'string' ? req.query.username : '';
    const check = validateUsername(raw);
    if (!check.ok || !check.value) {
      res.json({ valid: false, available: false, message: check.error || 'Invalid username.' });
      return;
    }
    const existing = findUserByUsernameLower(check.value.lower);
    if (existing) {
      res.json({ valid: true, available: false, message: 'That username is already taken.' });
      return;
    }
    res.json({ valid: true, available: true, message: 'Username is available.' });
  });

  app.post('/api/auth/register', async (req, res) => {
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
    createSession(req, res, id);
    res.status(201).json({ user: toPublicUser(user) });
  });

  app.post('/api/auth/login', async (req, res) => {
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

    createSession(req, res, user.id);
    if (user.user_type === 'student') {
      touchUserPresence(user.id, { force: true });
    }
    res.json({ user: toPublicUser(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const tokenHash = getCurrentSessionTokenHash(req);
    if (tokenHash) {
      const session = db
        .prepare('SELECT user_id FROM sessions WHERE token_hash = ?')
        .get(tokenHash) as { user_id: string } | undefined;
      if (session?.user_id) {
        markUserOffline(session.user_id);
      }
      clearSessionTouch(tokenHash);
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    if (isRateLimited(getClientKey(req, 'forgot-password'), 10, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many reset requests. Please try again later.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    if (!identifier) {
      res.status(400).json({ error: 'Please enter your username or recovery email.', field: 'identifier' });
      return;
    }

    const emailDeliveryConfigured = isEmailDeliveryConfigured();
    const lower = identifier.toLowerCase();
    const matched = identifier.includes('@')
      ? findUsersByRecoveryEmailLower(lower)
      : (() => {
          const u = findUserByUsernameLower(lower);
          return u ? [u] : [];
        })();

    const user = matched[0];
    if (user && user.recovery_email && emailDeliveryConfigured) {
      const rawToken = generateOpaqueToken();
      const tokenHash = hashToken(rawToken);
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + RESET_TOKEN_DURATION_MS).toISOString();
      db.prepare(
        `INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at)
         VALUES (?, ?, ?, ?, NULL)`,
      ).run(tokenHash, user.id, now, expiresAt);

      const resetUrl = `${getBaseAppUrl(req)}/?reset=${encodeURIComponent(rawToken)}`;
      await sendPasswordResetEmail({
        to: user.recovery_email,
        username: user.username,
        resetUrl,
      });
    }

    res.json({
      ok: true,
      emailDeliveryConfigured,
      message: emailDeliveryConfigured
        ? 'If an account with a recovery email matches, we sent a password reset link.'
        : 'Password reset email delivery is not configured on this server yet.',
    });
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    if (isRateLimited(getClientKey(req, 'reset-password'), 15, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many attempts. Please try again later.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (rawToken.length < 20) {
      res.status(400).json({ error: 'Invalid or expired reset link.' });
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

    const tokenHash = hashToken(rawToken);
    const resetRow = db
      .prepare('SELECT user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?')
      .get(tokenHash) as { user_id: string; expires_at: string; used_at: string | null } | undefined;

    if (!resetRow || resetRow.used_at || Date.parse(resetRow.expires_at) <= Date.now()) {
      res.status(400).json({ error: 'This reset link has expired or was already used.' });
      return;
    }

    const { hash, salt } = await hashPassword(passwordCheck.value);
    const now = new Date().toISOString();
    let consumed = false;
    let clearedMobileHashes: string[] = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      const claimResult = db
        .prepare(
          'UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
        )
        .run(now, tokenHash, now);
      if (Number(claimResult.changes ?? 0) === 1) {
        db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(
          hash,
          salt,
          resetRow.user_id,
        );
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(resetRow.user_id);
        const mobileRevoked = revokeAllMobileSessionsForUserInTx(resetRow.user_id, {
          reason: 'password_reset',
          nowIso: now,
        });
        clearedMobileHashes = mobileRevoked.clearedAccessHashes;
        consumed = true;
      }
      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }

    for (const h of clearedMobileHashes) {
      clearSessionTouch(h);
    }

    if (!consumed) {
      res.status(400).json({ error: 'This reset link has expired or was already used.' });
      return;
    }

    res.json({ ok: true, message: 'Your password has been updated. Please sign in.' });
  });

  // Personalization routes
  app.patch('/api/account/user-type', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (parseStoredStep(user) === 'complete') {
      res.status(403).json({
        error: 'Account role cannot be changed after setup is complete.',
      });
      return;
    }
    const userType = (req.body as Record<string, unknown> | undefined)?.userType;
    if (userType !== 'student' && userType !== 'teacher' && userType !== 'parent') {
      res.status(400).json({ error: 'Please choose Student, Teacher, or Parent.' });
      return;
    }
    const nextStep = advanceStep(parseStoredStep(user), 'q3');
    db.prepare('UPDATE users SET user_type = ?, personalization_step = ? WHERE id = ?').run(
      userType,
      nextStep,
      user.id,
    );
    res.json({ user: toPublicUser(findUserById(user.id)!) });
  });

  app.patch('/api/account/personalization/language', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const language = (req.body as Record<string, unknown> | undefined)?.language;
    if (language !== 'en' && language !== 'ar' && language !== 'fr') {
      res.status(400).json({ error: 'Please choose English, Arabic, or French.' });
      return;
    }
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_settings (user_id, language, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         language = excluded.language,
         updated_at = excluded.updated_at`,
    ).run(user.id, language, nowIso);
    const targetStep = user.user_type ? 'q3' : 'q1';
    const nextStep = advanceStep(parseStoredStep(user), targetStep);
    db.prepare('UPDATE users SET personalization_step = ? WHERE id = ?').run(nextStep, user.id);
    res.json({ user: toPublicUser(findUserById(user.id)!), language });
  });

  app.patch('/api/account/personalization/goals', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const check = validatePersonalGoals((req.body as Record<string, unknown> | undefined)?.goals);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    const nextStep = advanceStep(parseStoredStep(user), 'q3');
    db.prepare(
      'UPDATE users SET personal_goals_json = ?, personalization_step = ? WHERE id = ?',
    ).run(JSON.stringify(check.value), nextStep, user.id);
    res.json({ user: toPublicUser(findUserById(user.id)!) });
  });

  app.patch('/api/account/personalization/discovery-source', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const check = validateDiscoverySource(
      (req.body as Record<string, unknown> | undefined)?.discoverySource,
    );
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    const targetStep = user.user_type === 'student' ? 'q4' : 'complete';
    const nextStep = advanceStep(parseStoredStep(user), targetStep);
    db.prepare('UPDATE users SET discovery_source = ?, personalization_step = ? WHERE id = ?').run(
      check.value,
      nextStep,
      user.id,
    );
    res.json({ user: toPublicUser(findUserById(user.id)!) });
  });

  app.patch('/api/account/personalization/estimate', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const check = validateEstimatedMinutes(
      (req.body as Record<string, unknown> | undefined)?.estimatedScreenTimeMinutes,
    );
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    const nextStep = advanceStep(parseStoredStep(user), 'screen_time_intro');
    db.prepare(
      'UPDATE users SET estimated_screen_time_minutes = ?, personalization_step = ? WHERE id = ?',
    ).run(check.value, nextStep, user.id);
    res.json({ user: toPublicUser(findUserById(user.id)!) });
  });

  app.patch('/api/account/personalization/screen-time', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const check = validateScreenTimeResult(req.body as Record<string, unknown> | undefined);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    const nextStep = check.value.complete ? 'complete' : parseStoredStep(user);
    db.prepare(
      `UPDATE users
       SET screen_time_permission_status = ?,
           actual_screen_time_minutes = COALESCE(?, actual_screen_time_minutes),
           screen_time_period = COALESCE(?, screen_time_period),
           personalization_step = ?
       WHERE id = ?`,
    ).run(
      check.value.permissionStatus,
      check.value.actualScreenTimeMinutes,
      check.value.period,
      nextStep,
      user.id,
    );
    res.json({ user: toPublicUser(findUserById(user.id)!) });
  });

  // Read-only combined PATH points endpoint (academic + bonus combined; never exposes bonus breakdown)
  app.get('/api/account/path-points', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'PATH points are available for Student accounts only.' });
      return;
    }
    const totalPoints = getStudentTotalPoints(user.id);
    res.json({ totalPoints });
  });

  // Dedicated opaque Bearer authentication endpoints for Android Capacitor clients
  registerMobileAuthRoutes(app, { getClientKey });

  // Register domain route modules
  registerSocialRoutes(app, { getAuthenticatedUser, getBaseAppUrl });
  registerClassroomRoutes(app, { getAuthenticatedUser, getBaseAppUrl });
  registerChallengeRoutes(app, { getAuthenticatedUser });
  registerPlannerRoutes(app, { getAuthenticatedUser });
  registerNotificationRoutes(app, { getAuthenticatedUser });
  registerSettingsRoutes(app, {
    getAuthenticatedUser,
    getCurrentSessionTokenHash,
    getCurrentMobileFamilyId,
    clearSessionCookie,
  });
  registerTeacherRoutes(app, { getAuthenticatedUser });
  registerSmartMarkRoutes(app, { getAuthenticatedUser });
  registerStudyPlanRoutes(app, { getAuthenticatedUser });
  registerParentRoutes(app, { getAuthenticatedUser, getBaseAppUrl });
  registerVoltRoutes(app, { getAuthenticatedUser, getAuthenticatedUserAsync });
  registerStudentExpansionRoutes(app, { getAuthenticatedUser });
  registerTeacherExpansionRoutes(app, { getAuthenticatedUser });
  registerParentReportRoutes(app, { getAuthenticatedUser });
  registerPlatformExpansionRoutes(app, { getAuthenticatedUser });

  // Return JSON 404 for unknown API routes in both dev and production
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Serve Vite in development or built static files in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'Not found.' });
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PATH server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start PATH server:', err);
  process.exit(1);
});
