import crypto from "node:crypto";
import http from "node:http";
import { URL } from "node:url";
import {
  burnDummyPasswordCheck,
  generateOpaqueToken,
  hashPassword,
  hashRecoveryEmail,
  hashToken,
  RESET_TOKEN_DURATION_MS,
  validateFullName,
  validateOptionalEmail,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "./crypto.ts";
import { SlidingWindowRateLimiter } from "./rateLimit.ts";
import { generateUid, type AuthBrokerStore } from "./types.ts";

export interface DiagnosticConfig {
  token: string;
  databaseId: string;
  firebaseAdminInitialized: boolean;
  probeFirestore: () => Promise<void>;
}

export interface BrokerDependencies {
  store: AuthBrokerStore;
  createCustomToken: (uid: string) => Promise<string>;
  verifyIdToken: (idToken: string) => Promise<{ uid: string; email?: string; signInProvider?: string }>;
  sendResetEmail?: (params: { to: string; username: string; resetUrl: string }) => Promise<boolean>;
  allowedOrigins?: string[];
  resetUrlBase?: string;
  diagnostic?: DiagnosticConfig;
}

const EXPECTED_DATABASE_ID = "ai-studio-android-path10-c9ce8a4e-c7d5-4125-9e19-4d1eff160499";
const MIN_DIAGNOSTIC_TOKEN_LENGTH = 24;

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function sanitizeErrorCode(err: unknown): string {
  if (err && typeof err === "object") {
    const rec = err as { code?: unknown; name?: unknown };
    if (typeof rec.code === "string" || typeof rec.code === "number") {
      return String(rec.code).replace(/[^a-zA-Z0-9_/-]/g, "").slice(0, 64) || "UNKNOWN";
    }
    if (typeof rec.name === "string") {
      return rec.name.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "UNKNOWN";
    }
  }
  return "UNKNOWN";
}

const MAX_BODY_BYTES = 16 * 1024;

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new Error("INVALID_JSON"));
        }
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function getClientKey(req: http.IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) {
    return fwd.split(",")[0].trim().slice(0, 64);
  }
  return (req.socket.remoteAddress ?? "unknown").slice(0, 64);
}

export function createBrokerServer(deps: BrokerDependencies): http.Server {
  const limiter = new SlidingWindowRateLimiter();
  const allowedOrigins = new Set(deps.allowedOrigins ?? []);

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const corsHeaders: Record<string, string> = {};
    if (typeof origin === "string" && allowedOrigins.has(origin)) {
      corsHeaders["Access-Control-Allow-Origin"] = origin;
      corsHeaders["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
      corsHeaders["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      corsHeaders["Vary"] = "Origin";
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const clientKey = getClientKey(req);

    try {
      if (req.method === "GET" && path === "/health") {
        sendJson(res, 200, { ok: true, service: "path-auth-broker" }, corsHeaders);
        return;
      }

      // Temporary, fail-closed diagnostic endpoint. Disabled (404) unless DIAGNOSTIC_TOKEN (>=24 chars) is set.
      // Strictly read-only: performs zero writes, reads no user data, and returns no secrets or tokens.
      if (req.method === "GET" && path === "/diag/firebase") {
        const diag = deps.diagnostic;
        if (!diag || diag.token.length < MIN_DIAGNOSTIC_TOKEN_LENGTH) {
          sendJson(res, 404, { error: "Not found" }, corsHeaders);
          return;
        }
        const rl = limiter.check("diagnostic", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Please try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        const provided =
          typeof authHeader === "string" && authHeader.startsWith("Bearer ")
            ? authHeader.slice(7).trim()
            : "";
        if (!provided || !constantTimeTokenMatch(provided, diag.token)) {
          sendJson(res, 401, { error: "Unauthorized" }, corsHeaders);
          return;
        }

        const startMs = Date.now();
        let customTokenSigningOk = false;
        let authErrorCode: string | null = null;
        try {
          const probeToken = await deps.createCustomToken("diag_probe_only");
          customTokenSigningOk = typeof probeToken === "string" && probeToken.length > 0;
        } catch (err) {
          authErrorCode = sanitizeErrorCode(err);
        }

        let firestoreConnected = false;
        let firestoreErrorCode: string | null = null;
        try {
          await diag.probeFirestore();
          firestoreConnected = true;
        } catch (err) {
          firestoreErrorCode = sanitizeErrorCode(err);
        }

        const ok = diag.firebaseAdminInitialized && customTokenSigningOk && firestoreConnected;
        sendJson(
          res,
          ok ? 200 : 503,
          {
            ok,
            firebaseAdminInitialized: diag.firebaseAdminInitialized,
            customTokenSigningOk,
            firestoreConnected,
            databaseId: diag.databaseId,
            databaseMatchesExpected: diag.databaseId === EXPECTED_DATABASE_ID,
            readOnlyProbe: "no_writes_no_user_data",
            latencyMs: Date.now() - startMs,
            ...(authErrorCode ? { authErrorCode } : {}),
            ...(firestoreErrorCode ? { firestoreErrorCode } : {}),
          },
          corsHeaders,
        );
        return;
      }

      if (req.method === "GET" && path === "/auth/check-username") {
        const rl = limiter.check("check-username", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Please try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const v = validateUsername(url.searchParams.get("username"));
        if (!v.ok || !v.value) {
          sendJson(res, 400, { available: false, error: v.error }, corsHeaders);
          return;
        }
        const available = await deps.store.isUsernameAvailable(v.value.lower);
        sendJson(res, 200, { available, username: v.value.username }, corsHeaders);
        return;
      }

      if (req.method === "POST" && path === "/auth/register") {
        const rl = limiter.check("register", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many registration attempts. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const body = await readJsonBody(req);
        const uCheck = validateUsername(body.username);
        if (!uCheck.ok || !uCheck.value) {
          sendJson(res, 400, { error: uCheck.error }, corsHeaders);
          return;
        }
        const pCheck = validatePassword(body.password);
        if (!pCheck.ok || !pCheck.value) {
          sendJson(res, 400, { error: pCheck.error }, corsHeaders);
          return;
        }
        const eCheck = validateOptionalEmail(body.recoveryEmail);
        if (!eCheck.ok || !eCheck.value) {
          sendJson(res, 400, { error: eCheck.error }, corsHeaders);
          return;
        }
        const fullName = validateFullName(body.fullName, uCheck.value.username);
        const { hash, salt } = await hashPassword(pCheck.value);
        const uid = generateUid();
        const emailHash = eCheck.value.lower ? hashRecoveryEmail(eCheck.value.lower) : null;

        const outcome = await deps.store.registerAtomic({
          uid,
          username: uCheck.value.username,
          usernameLower: uCheck.value.lower,
          fullName,
          passwordHash: hash,
          passwordSalt: salt,
          recoveryEmail: eCheck.value.email,
          recoveryEmailHash: emailHash,
        });

        if (!outcome.ok) {
          const msg =
            outcome.code === "USERNAME_TAKEN"
              ? "That username is already taken. Try another one."
              : "That recovery email is already linked to another PATH account.";
          sendJson(res, 409, { error: msg, code: outcome.code }, corsHeaders);
          return;
        }

        const customToken = await deps.createCustomToken(uid);
        sendJson(
          res,
          201,
          {
            customToken,
            user: {
              id: uid,
              username: uCheck.value.username,
              fullName,
              recoveryEmail: eCheck.value.email ?? "",
              authProviders: ["password"],
              hasPassword: true,
            },
          },
          corsHeaders,
        );
        return;
      }

      if (req.method === "POST" && path === "/auth/login") {
        const rl = limiter.check("login", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many login attempts. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const body = await readJsonBody(req);
        const uCheck = validateUsername(body.username);
        const password = typeof body.password === "string" ? body.password : "";
        if (!uCheck.ok || !uCheck.value || password.length === 0 || password.length > 128) {
          await burnDummyPasswordCheck(password || "invalid");
          sendJson(res, 401, { error: "Invalid username or password." }, corsHeaders);
          return;
        }

        const cred = await deps.store.getCredentialByUsername(uCheck.value.lower);
        if (!cred) {
          await burnDummyPasswordCheck(password);
          sendJson(res, 401, { error: "Invalid username or password." }, corsHeaders);
          return;
        }

        const ok = await verifyPassword(password, cred.passwordSalt, cred.passwordHash);
        if (!ok) {
          sendJson(res, 401, { error: "Invalid username or password." }, corsHeaders);
          return;
        }

        const customToken = await deps.createCustomToken(cred.uid);
        sendJson(
          res,
          200,
          {
            customToken,
            user: {
              id: cred.uid,
              username: cred.username,
              recoveryEmail: cred.recoveryEmail ?? "",
              authProviders: cred.providers,
              hasPassword: true,
            },
          },
          corsHeaders,
        );
        return;
      }

      // Allows an already-signed-in Google user to add username + password login securely.
      if (req.method === "POST" && path === "/auth/set-password") {
        const rl = limiter.check("set-password", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many attempts. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
          sendJson(res, 401, { error: "Sign in required to link a password." }, corsHeaders);
          return;
        }
        const idToken = authHeader.slice(7).trim();
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(idToken);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }

        const body = await readJsonBody(req);
        const uCheck = validateUsername(body.username);
        if (!uCheck.ok || !uCheck.value) {
          sendJson(res, 400, { error: uCheck.error }, corsHeaders);
          return;
        }
        const pCheck = validatePassword(body.password);
        if (!pCheck.ok || !pCheck.value) {
          sendJson(res, 400, { error: pCheck.error }, corsHeaders);
          return;
        }
        const eCheck = validateOptionalEmail(body.recoveryEmail ?? verified.email ?? null);
        if (!eCheck.ok || !eCheck.value) {
          sendJson(res, 400, { error: eCheck.error }, corsHeaders);
          return;
        }

        const { hash, salt } = await hashPassword(pCheck.value);
        const emailHash = eCheck.value.lower ? hashRecoveryEmail(eCheck.value.lower) : null;
        const providers = verified.signInProvider === "google.com" ? ["google.com", "password"] : ["password"];

        const outcome = await deps.store.setPasswordAtomic({
          uid: verified.uid,
          username: uCheck.value.username,
          usernameLower: uCheck.value.lower,
          passwordHash: hash,
          passwordSalt: salt,
          recoveryEmail: eCheck.value.email,
          recoveryEmailHash: emailHash,
          providers,
        });

        if (!outcome.ok) {
          const msg =
            outcome.code === "USERNAME_TAKEN"
              ? "That username is already taken by another account."
              : "That recovery email is already linked to another account.";
          sendJson(res, 409, { error: msg, code: outcome.code }, corsHeaders);
          return;
        }

        sendJson(
          res,
          200,
          {
            ok: true,
            username: uCheck.value.username,
            authProviders: outcome.record.providers,
            hasPassword: true,
          },
          corsHeaders,
        );
        return;
      }

      if (req.method === "POST" && path === "/auth/forgot-password") {
        const rl = limiter.check("forgot-password", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many reset requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const body = await readJsonBody(req);
        const identifier = typeof body.emailOrUsername === "string" ? body.emailOrUsername.trim() : "";
        const genericMsg =
          "If that account has a recovery email configured, password reset instructions have been sent.";

        if (!identifier) {
          sendJson(res, 400, { error: "Enter your username or recovery email." }, corsHeaders);
          return;
        }

        const cred = identifier.includes("@")
          ? await deps.store.getCredentialByRecoveryEmailHash(hashRecoveryEmail(identifier.toLowerCase()))
          : await deps.store.getCredentialByUsername(identifier.toLowerCase());

        if (cred && cred.recoveryEmail && deps.sendResetEmail) {
          const rawToken = generateOpaqueToken();
          const tokenHash = hashToken(rawToken);
          await deps.store.createResetToken({
            tokenHash,
            uid: cred.uid,
            expiresAtMs: Date.now() + RESET_TOKEN_DURATION_MS,
            used: false,
          });
          const base = deps.resetUrlBase || "https://path.app/reset-password";
          await deps.sendResetEmail({
            to: cred.recoveryEmail,
            username: cred.username,
            resetUrl: `${base}?token=${encodeURIComponent(rawToken)}`,
          });
        }

        // Always return 200 to prevent account/email enumeration
        sendJson(res, 200, { ok: true, message: genericMsg }, corsHeaders);
        return;
      }

      if (req.method === "POST" && path === "/auth/reset-password") {
        const rl = limiter.check("reset-password", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const body = await readJsonBody(req);
        const rawToken = typeof body.token === "string" ? body.token.trim() : "";
        const pCheck = validatePassword(body.newPassword);
        if (!rawToken || rawToken.length < 16) {
          sendJson(res, 400, { error: "Reset link is invalid or has expired." }, corsHeaders);
          return;
        }
        if (!pCheck.ok || !pCheck.value) {
          sendJson(res, 400, { error: pCheck.error }, corsHeaders);
          return;
        }

        const { hash, salt } = await hashPassword(pCheck.value);
        const outcome = await deps.store.consumeResetTokenAndUpdatePassword(
          hashToken(rawToken),
          hash,
          salt,
          Date.now(),
        );
        if (!outcome.ok) {
          sendJson(res, 400, { error: outcome.error }, corsHeaders);
          return;
        }
        sendJson(res, 200, { ok: true, message: "Password updated. You can now sign in." }, corsHeaders);
        return;
      }

      // Server-enforced VOLT daily action limit (10/day on server UTC date).
      if (req.method === "POST" && path === "/api/volt/consume-action") {
        const rl = limiter.check("volt-action", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(authHeader.slice(7).trim());
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const actionType =
          typeof body.actionType === "string" && body.actionType.trim().length > 0
            ? body.actionType.trim().slice(0, 64)
            : "planner_action";
        const result = await deps.store.consumeVoltAction(verified.uid, actionType);
        if (!result.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              allowed: false,
              error: `Daily VOLT action limit (${result.limit}/day) reached.`,
              date: result.date,
              countUsed: result.countUsed,
              limit: result.limit,
            },
            corsHeaders,
          );
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            allowed: true,
            date: result.date,
            countUsed: result.countUsed,
            limit: result.limit,
            eventId: result.eventId ?? null,
          },
          corsHeaders,
        );
        return;
      }

      // Trusted server-side scoring, first-submission bonus, leaderboard & parent alerts.
      if (req.method === "POST" && path === "/api/scoring/award") {
        const rl = limiter.check("scoring-award", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(authHeader.slice(7).trim());
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const sourceType = body.sourceType;
        const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
        const classroomId = typeof body.classroomId === "string" ? body.classroomId.trim() : "";
        const studentId = typeof body.studentId === "string" ? body.studentId.trim() : undefined;
        const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : undefined;
        const validId = /^[a-zA-Z0-9_-]{1,128}$/;

        if (
          (sourceType !== "homework" && sourceType !== "exam" && sourceType !== "smartmark") ||
          !validId.test(sourceId) ||
          !validId.test(classroomId) ||
          (studentId !== undefined && studentId.length > 0 && !validId.test(studentId))
        ) {
          sendJson(res, 400, { error: "Invalid scoring request parameters." }, corsHeaders);
          return;
        }

        const outcome = await deps.store.awardVerifiedPoints({
          callerUid: verified.uid,
          sourceType,
          sourceId,
          classroomId,
          studentId: studentId || undefined,
          title,
        });
        if (!outcome.ok) {
          sendJson(res, outcome.status, { error: outcome.error }, corsHeaders);
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
        return;
      }

      // Trusted server-side weekly parent report aggregation (student or active linked parent only).
      if (req.method === "POST" && path === "/api/parent/weekly-report") {
        const rl = limiter.check("parent-weekly-report", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(authHeader.slice(7).trim());
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const studentId =
          typeof body.studentId === "string" && body.studentId.trim().length > 0
            ? body.studentId.trim()
            : verified.uid;
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(studentId)) {
          sendJson(res, 400, { error: "Invalid studentId." }, corsHeaders);
          return;
        }
        const outcome = await deps.store.generateWeeklyParentReport(verified.uid, studentId);
        if (!outcome.ok) {
          sendJson(res, outcome.status, { error: outcome.error }, corsHeaders);
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
        return;
      }

      sendJson(res, 404, { error: "Not found" }, corsHeaders);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "BODY_TOO_LARGE") {
        sendJson(res, 413, { error: "Request body too large." }, corsHeaders);
        return;
      }
      if (code === "INVALID_JSON") {
        sendJson(res, 400, { error: "Invalid JSON payload." }, corsHeaders);
        return;
      }
      console.error("Auth broker error:", err instanceof Error ? err.name : "UnknownError");
      sendJson(res, 500, { error: "Authentication service error. Please try again." }, corsHeaders);
    }
  });
}
