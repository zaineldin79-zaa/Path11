import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_FIREBASE_PROJECT_ID,
  extractBearerCredential,
  resolveOrCreateFirebaseUser,
  verifyFirebaseIdToken,
} from './firebaseIdAuth.ts';

function generateRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function base64UrlJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function signJwt({ header, payload, privateKey }) {
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput, 'utf8');
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

function makeValidPayload(overrides = {}) {
  const nowSec = 1_750_000_000;
  return {
    iss: `https://securetoken.google.com/${DEFAULT_FIREBASE_PROJECT_ID}`,
    aud: DEFAULT_FIREBASE_PROJECT_ID,
    sub: 'firebase_uid_abc123',
    iat: nowSec - 60,
    auth_time: nowSec - 60,
    exp: nowSec + 3600,
    email: 'student@example.com',
    email_verified: true,
    name: 'Test Student',
    ...overrides,
  };
}

function makeUsersDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      display_name TEXT,
      avatar_url TEXT,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      recovery_email TEXT,
      recovery_email_lower TEXT,
      user_type TEXT CHECK (user_type IN ('student', 'teacher', 'parent')),
      personal_goals_json TEXT,
      discovery_source TEXT,
      estimated_screen_time_minutes INTEGER,
      actual_screen_time_minutes INTEGER,
      screen_time_period TEXT,
      screen_time_permission_status TEXT DEFAULT 'not_requested',
      personalization_step TEXT DEFAULT 'language',
      search_visible INTEGER NOT NULL DEFAULT 1,
      global_leaderboard_visible INTEGER NOT NULL DEFAULT 0,
      score INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL,
      profile_visibility TEXT NOT NULL DEFAULT 'everyone',
      friend_request_privacy TEXT NOT NULL DEFAULT 'everyone'
    );
  `);
  const findUserById = (id) => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return row ?? null;
  };
  return { db, findUserById };
}

test('extractBearerCredential classifies opaque tokens, JWTs, missing, and malformed headers', () => {
  assert.deepEqual(extractBearerCredential({ headers: {} }), {
    present: false,
    kind: 'none',
    token: null,
  });

  const opaque = 'a'.repeat(40);
  assert.deepEqual(extractBearerCredential({ headers: { authorization: `Bearer ${opaque}` } }), {
    present: true,
    kind: 'opaque',
    token: opaque,
  });

  const jwt = 'header_seg.payload_seg.sig_seg';
  assert.deepEqual(extractBearerCredential({ headers: { authorization: `Bearer ${jwt}` } }), {
    present: true,
    kind: 'jwt',
    token: jwt,
  });

  assert.equal(extractBearerCredential({ headers: { authorization: 'Basic abc123' } }).kind, 'invalid');
  assert.equal(extractBearerCredential({ headers: { authorization: 'Bearer short' } }).kind, 'invalid');
  assert.equal(extractBearerCredential({ headers: { authorization: 'Bearer   ' } }).kind, 'invalid');
  assert.equal(extractBearerCredential({ headers: { authorization: `Bearer ${'x'.repeat(5000)}.y.z` } }).kind, 'invalid');
  assert.equal(extractBearerCredential({ headers: { authorization: ['Bearer abc'] } }).kind, 'invalid');
});

test('verifyFirebaseIdToken accepts valid RS256 token and rejects tampered or invalid tokens', async () => {
  const { publicKey, privateKey } = generateRsaKeyPair();
  const otherPair = generateRsaKeyPair();
  const nowSec = 1_750_000_000;
  const certFetcher = async () => ({
    certs: { 'kid-1': publicKey },
    maxAgeMs: 300_000,
  });

  const validToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload(),
    privateKey,
  });

  const okResult = await verifyFirebaseIdToken(validToken, { nowSec, certFetcher });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.uid, 'firebase_uid_abc123');
  assert.equal(okResult.email, 'student@example.com');
  assert.equal(okResult.emailVerified, true);
  assert.equal(okResult.name, 'Test Student');
  assert.equal(okResult.projectId, DEFAULT_FIREBASE_PROJECT_ID);

  // Unverified email is not trusted
  const unverifiedEmailToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload({ email_verified: false }),
    privateKey,
  });
  const unverifiedRes = await verifyFirebaseIdToken(unverifiedEmailToken, { nowSec, certFetcher });
  assert.equal(unverifiedRes.ok, true);
  assert.equal(unverifiedRes.email, null);
  assert.equal(unverifiedRes.emailVerified, false);

  // Expired token
  const expiredToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload({ exp: nowSec - 1 }),
    privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(expiredToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'token_expired',
  });

  // Wrong audience
  const wrongAudToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload({ aud: 'some-other-project' }),
    privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(wrongAudToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'invalid_audience',
  });

  // Wrong issuer
  const wrongIssToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload({ iss: 'https://evil.example.com/project' }),
    privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(wrongIssToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'invalid_issuer',
  });

  // Unsupported alg: none
  const noneAlgToken = `${base64UrlJson({ alg: 'none', kid: 'kid-1' })}.${base64UrlJson(makeValidPayload())}.sig`;
  assert.deepEqual(await verifyFirebaseIdToken(noneAlgToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'unsupported_alg',
  });

  // Wrong signature key
  const wrongSigToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload(),
    privateKey: otherPair.privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(wrongSigToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'invalid_signature',
  });

  // Unknown kid
  const unknownKidToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'unknown-kid' },
    payload: makeValidPayload(),
    privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(unknownKidToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'unknown_kid',
  });

  // Tampered payload
  const [h, , s] = validToken.split('.');
  const tampered = `${h}.${base64UrlJson(makeValidPayload({ sub: 'admin_override' }))}.${s}`;
  assert.deepEqual(await verifyFirebaseIdToken(tampered, { nowSec, certFetcher }), {
    ok: false,
    reason: 'invalid_signature',
  });

  // Future iat beyond clock skew
  const futureIatToken = signJwt({
    header: { alg: 'RS256', typ: 'JWT', kid: 'kid-1' },
    payload: makeValidPayload({ iat: nowSec + 120 }),
    privateKey,
  });
  assert.deepEqual(await verifyFirebaseIdToken(futureIatToken, { nowSec, certFetcher }), {
    ok: false,
    reason: 'invalid_iat',
  });
});

test('resolveOrCreateFirebaseUser provisions least-privilege user, never merges by email, and preserves stored role', () => {
  const { db, findUserById } = makeUsersDb();

  // Seed an existing password account with the SAME email to prove we never auto-merge by email
  db.prepare(
    `INSERT INTO users (
       id, username, username_lower, display_name, password_hash, password_salt,
       recovery_email, recovery_email_lower, user_type, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'legacy_user_1',
    'legacyuser',
    'legacyuser',
    'Legacy Teacher',
    'hash',
    'salt',
    'shared@example.com',
    'shared@example.com',
    'teacher',
    '2026-01-01T00:00:00.000Z',
  );

  const identity = {
    ok: true,
    uid: 'fb_uid_999',
    email: 'shared@example.com',
    emailVerified: true,
    name: 'Firebase Student',
    projectId: DEFAULT_FIREBASE_PROJECT_ID,
  };

  const touched = [];
  const deps = {
    db,
    findUserById,
    touchUserPresence: (id) => touched.push(id),
    nowIso: () => '2026-12-24T12:00:00.000Z',
  };

  const first = resolveOrCreateFirebaseUser(deps, identity);
  assert.ok(first);
  assert.notEqual(first.id, 'legacy_user_1');
  assert.equal(first.user_type, 'student');
  assert.equal(first.search_visible, 0);
  assert.equal(first.profile_visibility, 'private');
  assert.equal(first.friend_request_privacy, 'nobody');
  assert.equal(first.recovery_email, 'shared@example.com');
  assert.ok(first.password_hash.length >= 64);
  assert.ok(first.password_salt.length >= 64);
  assert.equal(touched.length, 1);

  // Simulate server-side role update and ensure subsequent lookup preserves it and reuses same user ID
  db.prepare("UPDATE users SET user_type = 'teacher' WHERE id = ?").run(first.id);
  const second = resolveOrCreateFirebaseUser(deps, {
    ...identity,
    name: 'Changed Display Name',
  });
  assert.ok(second);
  assert.equal(second.id, first.id);
  assert.equal(second.user_type, 'teacher');
  // Teacher should not trigger student presence touch
  assert.equal(touched.length, 1);

  db.close();
});
