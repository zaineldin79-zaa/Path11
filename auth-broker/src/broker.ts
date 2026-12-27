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
import { generateUid, utcDateString, VOLT_DAILY_ACTION_LIMIT, type AuthBrokerStore, type UserVoltProfile } from "./types.ts";
import { parseVoltChatRequestBody, type VoltChatHandler } from "./volt.ts";
import {
  canonicalizeActionType,
  doesActionConsumeQuota,
  getActionDefinition,
  isActionAllowedForRole,
} from "./voltActions.ts";
import { isValidActionId, isValidVoltSyncStatus } from "./voltLedger.ts";

export interface BrokerDependencies {
  store: AuthBrokerStore;
  createCustomToken: (uid: string) => Promise<string>;
  verifyIdToken: (idToken: string) => Promise<{ uid: string; email?: string; signInProvider?: string }>;
  sendResetEmail?: (params: { to: string; username: string; resetUrl: string }) => Promise<boolean>;
  handleVoltChat?: VoltChatHandler;
  allowedOrigins?: string[];
  resetUrlBase?: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const VOLT_CHAT_MAX_BODY_BYTES = 128 * 1024;

function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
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
  const voltInFlight = new Set<string>();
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

      // Read-only UTC quota check for AI VOLT so clients can verify headroom BEFORE executing an action.
      if (req.method === "GET" && path === "/api/volt/quota") {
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
        if (!deps.store.getUserVoltProfile) {
          sendJson(res, 503, { error: "Account role verification is unavailable.", errorCode: "ROLE_REQUIRED" }, corsHeaders);
          return;
        }
        const profile: UserVoltProfile = await deps.store.getUserVoltProfile(verified.uid);
        if (profile.role !== "student" && profile.role !== "teacher" && profile.role !== "parent") {
          const roleCode = profile.roleStatus === "invalid" ? "ROLE_INVALID" : "ROLE_REQUIRED";
          sendJson(
            res,
            403,
            {
              ok: false,
              errorCode: roleCode,
              error:
                profile.language === "ar"
                  ? "نوع حسابك غير محدد أو غير صالح."
                  : profile.language === "fr"
                    ? "Votre rôle de compte est manquant ou invalide."
                    : "Your account role is missing or invalid.",
            },
            corsHeaders,
          );
          return;
        }
        const used = Math.max(0, Math.min(VOLT_DAILY_ACTION_LIMIT, profile.actionsUsedToday));
        const remaining = Math.max(0, VOLT_DAILY_ACTION_LIMIT - used);
        sendJson(
          res,
          200,
          {
            ok: true,
            date: profile.actionDate || utcDateString(),
            countUsed: used,
            limit: VOLT_DAILY_ACTION_LIMIT,
            remaining,
            limitReached: used >= VOLT_DAILY_ACTION_LIMIT,
          },
          corsHeaders,
        );
        return;
      }

      // Server-enforced VOLT daily action limit (15/day on server UTC date) with role & action validation.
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
        if (!deps.store.getUserVoltProfile) {
          sendJson(res, 503, { ok: false, allowed: false, errorCode: "ROLE_REQUIRED", error: "Account role verification is unavailable." }, corsHeaders);
          return;
        }
        const profile: UserVoltProfile = await deps.store.getUserVoltProfile(verified.uid);
        const tx = (en: string, ar: string, fr: string) =>
          profile.language === "ar" ? ar : profile.language === "fr" ? fr : en;
        if (profile.role !== "student" && profile.role !== "teacher" && profile.role !== "parent") {
          const roleCode = profile.roleStatus === "invalid" ? "ROLE_INVALID" : "ROLE_REQUIRED";
          sendJson(
            res,
            403,
            {
              ok: false,
              allowed: false,
              errorCode: roleCode,
              error: tx(
                roleCode === "ROLE_INVALID"
                  ? "Your account role is invalid."
                  : "Your account role is missing.",
                roleCode === "ROLE_INVALID"
                  ? "نوع حسابك غير صالح."
                  : "نوع حسابك غير محدد.",
                roleCode === "ROLE_INVALID"
                  ? "Votre rôle de compte est invalide."
                  : "Votre rôle de compte est manquant.",
              ),
            },
            corsHeaders,
          );
          return;
        }
        const body = await readJsonBody(req);
        const rawActionType =
          typeof body.actionType === "string" && body.actionType.trim().length > 0
            ? body.actionType.trim().slice(0, 64)
            : "create_task";
        const canonicalAction = canonicalizeActionType(rawActionType);
        const def = getActionDefinition(canonicalAction);
        if (!def) {
          sendJson(
            res,
            400,
            {
              ok: false,
              allowed: false,
              error: tx(
                "Unknown VOLT action type.",
                "نوع إجراء VOLT غير معروف.",
                "Type d'action VOLT inconnu.",
              ),
            },
            corsHeaders,
          );
          return;
        }
        if (!isActionAllowedForRole(profile.role, canonicalAction)) {
          sendJson(
            res,
            403,
            {
              ok: false,
              allowed: false,
              error: tx(
                "You do not have permission to perform this action with your account role.",
                "ليس لديك صلاحية لتنفيذ هذا الإجراء بنوع حسابك الحالي.",
                "Vous n'avez pas l'autorisation d'exécuter cette action avec votre rôle.",
              ),
            },
            corsHeaders,
          );
          return;
        }
        if (!doesActionConsumeQuota(canonicalAction)) {
          const used = Math.max(0, Math.min(VOLT_DAILY_ACTION_LIMIT, profile.actionsUsedToday));
          sendJson(
            res,
            200,
            {
              ok: true,
              allowed: true,
              consumed: false,
              date: profile.actionDate || utcDateString(),
              countUsed: used,
              limit: VOLT_DAILY_ACTION_LIMIT,
              eventId: null,
            },
            corsHeaders,
          );
          return;
        }
        const result = await deps.store.consumeVoltAction(verified.uid, canonicalAction);
        if (!result.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              allowed: false,
              error: tx(
                `Daily VOLT action limit (${result.limit}/day) reached.`,
                `تم الوصول إلى الحد اليومي لإجراءات VOLT (${result.limit} يوميًا).`,
                `Limite quotidienne d'actions VOLT (${result.limit}/jour) atteinte.`,
              ),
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
            consumed: true,
            date: result.date,
            countUsed: result.countUsed,
            limit: result.limit,
            eventId: result.eventId ?? null,
          },
          corsHeaders,
        );
        return;
      }

      // Server-side AI VOLT chat (reuses existing Firebase ID-token verification & read-only Firestore role/quota).
      // Never deducts daily actions here; quota is enforced strictly once on POST /api/volt/consume-action.
      if (req.method === "POST" && path === "/api/volt/chat") {
        const rl = limiter.check("volt-chat", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        const bearerMatch =
          typeof authHeader === "string" ? /^Bearer ([^\s]+)$/.exec(authHeader.trim()) : null;
        if (!bearerMatch) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(bearerMatch[1]);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        if (voltInFlight.has(verified.uid)) {
          sendJson(
            res,
            429,
            {
              error: "AI VOLT is still working on your previous request. Please wait a moment.",
              errorCode: "REQUEST_IN_FLIGHT",
            },
            { ...corsHeaders, "Retry-After": "3" },
          );
          return;
        }
        if (!deps.handleVoltChat) {
          sendJson(
            res,
            503,
            {
              error: "AI VOLT is temporarily unavailable because the server AI service is not configured yet.",
              errorCode: "MISSING_API_KEY",
            },
            corsHeaders,
          );
          return;
        }

        const body = await readJsonBody(req, VOLT_CHAT_MAX_BODY_BYTES);
        voltInFlight.add(verified.uid);
        try {
          if (!deps.store.getUserVoltProfile) {
            sendJson(res, 503, { error: "Account role verification is unavailable.", errorCode: "ROLE_REQUIRED" }, corsHeaders);
            return;
          }
          const profile: UserVoltProfile = await deps.store.getUserVoltProfile(verified.uid);
          if (profile.role !== "student" && profile.role !== "teacher" && profile.role !== "parent") {
            const roleCode = profile.roleStatus === "invalid" ? "ROLE_INVALID" : "ROLE_REQUIRED";
            sendJson(
              res,
              403,
              {
                errorCode: roleCode,
                error:
                  profile.language === "ar"
                    ? roleCode === "ROLE_INVALID"
                      ? "نوع حسابك غير صالح. يرجى تحديث بيانات الحساب."
                      : "نوع حسابك غير محدد. يرجى إكمال إعداد حسابك."
                    : profile.language === "fr"
                      ? roleCode === "ROLE_INVALID"
                        ? "Votre rôle de compte est invalide."
                        : "Votre rôle de compte est manquant."
                      : roleCode === "ROLE_INVALID"
                        ? "Your account role is invalid. Please update your account profile."
                        : "Your account role is missing. Please complete your account setup.",
              },
              corsHeaders,
            );
            return;
          }
          const parsed = parseVoltChatRequestBody(body, profile.language);
          if (!parsed.ok) {
            sendJson(res, 400, { error: parsed.error, errorCode: "VALIDATION_ERROR" }, corsHeaders);
            return;
          }
          const outcome = await deps.handleVoltChat({
            uid: verified.uid,
            profile,
            request: parsed.value,
          });
          if (!outcome.ok) {
            const extraHeaders: Record<string, string> = { ...corsHeaders };
            if (outcome.status === 429 && outcome.retryAfterSeconds && outcome.retryAfterSeconds > 0) {
              extraHeaders["Retry-After"] = String(Math.ceil(outcome.retryAfterSeconds));
            }
            sendJson(
              res,
              outcome.status,
              {
                error: outcome.error,
                ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
                ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
                ...(outcome.retryAfterSeconds ? { retryAfterSeconds: outcome.retryAfterSeconds } : {}),
              },
              extraHeaders,
            );
            return;
          }
          const proposed = outcome.body.assistantMessage.action;
          if (proposed && deps.store.createVoltPendingAction) {
            try {
              const ledgerRec = await deps.store.createVoltPendingAction({
                uid: verified.uid,
                role: profile.role!,
                actionType: proposed.actionType,
                title: proposed.title,
                summary: proposed.summary,
                paramsJson: proposed.paramsJson,
                consumesQuota: Boolean(proposed.consumesQuota),
                sensitive: Boolean(proposed.sensitive),
              });
              outcome.body.assistantMessage.action = {
                id: ledgerRec.actionId,
                actionType: ledgerRec.actionType,
                title: ledgerRec.title,
                summary: ledgerRec.summary,
                paramsJson: ledgerRec.paramsJson,
                sensitive: ledgerRec.sensitive,
                consumesQuota: ledgerRec.consumesQuota,
                payloadHash: ledgerRec.payloadHash,
                expiresAtMs: ledgerRec.expiresAtMs,
                status: ledgerRec.status,
              };
            } catch {
              sendJson(
                res,
                503,
                {
                  error:
                    profile.language === "ar"
                      ? "تعذر حفظ الإجراء على الخادم للتحقق الآمن. يرجى المحاولة مجدداً."
                      : profile.language === "fr"
                        ? "Impossible d'enregistrer l'action sur le serveur pour vérification. Réessayez."
                        : "Could not persist the pending action on the server for verification. Please try again.",
                  errorCode: "LEDGER_UNAVAILABLE",
                },
                corsHeaders,
              );
              return;
            }
          }
          sendJson(res, outcome.status, { ...outcome.body }, corsHeaders);
          return;
        } finally {
          voltInFlight.delete(verified.uid);
        }
      }

      // Stage 2B: Atomically claim a server-issued pending action (pending -> executing).
      // Ignores any client-supplied uid or role; verifies ownership, role, expiry, hash, params, and quota.
      if (req.method === "POST" && path === "/api/volt/actions/confirm") {
        const rl = limiter.check("volt-action", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        const bearerMatch =
          typeof authHeader === "string" ? /^Bearer ([^\s]+)$/.exec(authHeader.trim()) : null;
        if (!bearerMatch) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(bearerMatch[1]);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        if (!deps.store.confirmVoltPendingAction) {
          sendJson(res, 503, { error: "Pending-action ledger is not configured." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const actionId = body.actionId;
        if (!isValidActionId(actionId)) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_ACTION_ID", error: "Invalid action ID." },
            corsHeaders,
          );
          return;
        }
        const payloadHash =
          typeof body.payloadHash === "string" && body.payloadHash.trim().length > 0
            ? body.payloadHash.trim().toLowerCase()
            : undefined;
        const paramsJson =
          typeof body.paramsJson === "string" ? body.paramsJson : undefined;

        const outcome = await deps.store.confirmVoltPendingAction({
          uid: verified.uid,
          actionId,
          payloadHash,
          paramsJson,
        });
        if (!outcome.ok) {
          sendJson(
            res,
            outcome.status,
            {
              ok: false,
              errorCode: outcome.errorCode,
              ...(outcome.actionStatus ? { actionStatus: outcome.actionStatus } : {}),
              ...(outcome.date ? { date: outcome.date } : {}),
              ...(outcome.countUsed !== undefined ? { countUsed: outcome.countUsed } : {}),
              ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}),
              error: outcome.error,
            },
            corsHeaders,
          );
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
        return;
      }

      // Stage 2B: Finalize an executing pending action (succeeded | failed | reconciliation_required).
      // Debits quota atomically strictly once inside Firestore transaction on succeeded + consumesQuota.
      if (req.method === "POST" && path === "/api/volt/actions/complete") {
        const rl = limiter.check("volt-action", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        const bearerMatch =
          typeof authHeader === "string" ? /^Bearer ([^\s]+)$/.exec(authHeader.trim()) : null;
        if (!bearerMatch) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(bearerMatch[1]);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        if (!deps.store.completeVoltPendingAction) {
          sendJson(res, 503, { error: "Pending-action ledger is not configured." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const actionId = body.actionId;
        const executionToken = typeof body.executionToken === "string" ? body.executionToken.trim() : "";
        const rawOutcome = body.outcome;
        if (
          !isValidActionId(actionId) ||
          !executionToken ||
          (rawOutcome !== "succeeded" &&
            rawOutcome !== "failed" &&
            rawOutcome !== "reconciliation_required")
        ) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_REQUEST", error: "Invalid completion payload." },
            corsHeaders,
          );
          return;
        }
        const failureReason =
          typeof body.failureReason === "string" ? body.failureReason.trim().slice(0, 240) : undefined;
        const rawSyncStatus = body.syncStatus;
        if (rawSyncStatus !== undefined && !isValidVoltSyncStatus(rawSyncStatus)) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_REQUEST", error: "Invalid syncStatus value." },
            corsHeaders,
          );
          return;
        }
        const rawLocalVerified = body.localVerified;
        const rawCloudVerified = body.cloudVerified;
        if (
          (rawLocalVerified !== undefined && typeof rawLocalVerified !== "boolean") ||
          (rawCloudVerified !== undefined && typeof rawCloudVerified !== "boolean")
        ) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_REQUEST", error: "Verification flags must be booleans." },
            corsHeaders,
          );
          return;
        }
        if (
          rawOutcome === "succeeded" &&
          (rawLocalVerified !== true || rawSyncStatus === "reconciliation_required")
        ) {
          sendJson(
            res,
            400,
            {
              ok: false,
              errorCode: "INVALID_REQUEST",
              error:
                rawLocalVerified === undefined
                  ? "Explicit boolean localVerified=true is required to finalize an action as succeeded."
                  : "Cannot mark an unverified or uncertain action as succeeded.",
            },
            corsHeaders,
          );
          return;
        }
        const outcome = await deps.store.completeVoltPendingAction({
          uid: verified.uid,
          actionId,
          executionToken,
          outcome: rawOutcome,
          failureReason,
          ...(rawSyncStatus !== undefined ? { syncStatus: rawSyncStatus } : {}),
          ...(rawLocalVerified !== undefined ? { localVerified: rawLocalVerified } : {}),
          ...(rawCloudVerified !== undefined
            ? { cloudVerified: rawOutcome === "succeeded" && rawSyncStatus === "synced" ? rawCloudVerified : false }
            : {}),
        });
        if (!outcome.ok) {
          sendJson(
            res,
            outcome.status,
            {
              ok: false,
              errorCode: outcome.errorCode,
              ...(outcome.actionStatus ? { actionStatus: outcome.actionStatus } : {}),
              ...(outcome.date ? { date: outcome.date } : {}),
              ...(outcome.countUsed !== undefined ? { countUsed: outcome.countUsed } : {}),
              ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}),
              error: outcome.error,
            },
            corsHeaders,
          );
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
        return;
      }

      // Stage 2B: Cancel a pending action atomically (pending -> cancelled, 0 quota).
      if (req.method === "POST" && path === "/api/volt/actions/cancel") {
        const rl = limiter.check("volt-action", clientKey);
        if (!rl.allowed) {
          sendJson(res, 429, { error: "Too many requests. Try again later." }, {
            ...corsHeaders,
            "Retry-After": String(rl.retryAfterSeconds),
          });
          return;
        }
        const authHeader = req.headers.authorization;
        const bearerMatch =
          typeof authHeader === "string" ? /^Bearer ([^\s]+)$/.exec(authHeader.trim()) : null;
        if (!bearerMatch) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(bearerMatch[1]);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        if (!deps.store.cancelVoltPendingAction) {
          sendJson(res, 503, { error: "Pending-action ledger is not configured." }, corsHeaders);
          return;
        }
        const body = await readJsonBody(req);
        const actionId = body.actionId;
        if (!isValidActionId(actionId)) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_ACTION_ID", error: "Invalid action ID." },
            corsHeaders,
          );
          return;
        }
        const outcome = await deps.store.cancelVoltPendingAction({
          uid: verified.uid,
          actionId,
        });
        if (!outcome.ok) {
          sendJson(
            res,
            outcome.status,
            {
              ok: false,
              errorCode: outcome.errorCode,
              ...(outcome.actionStatus ? { actionStatus: outcome.actionStatus } : {}),
              error: outcome.error,
            },
            corsHeaders,
          );
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
        return;
      }

      // Stage 2B: Read authoritative status of a server-issued pending action for recovery/reconciliation.
      if (req.method === "GET" && path.startsWith("/api/volt/actions/")) {
        const authHeader = req.headers.authorization;
        const bearerMatch =
          typeof authHeader === "string" ? /^Bearer ([^\s]+)$/.exec(authHeader.trim()) : null;
        if (!bearerMatch) {
          sendJson(res, 401, { error: "Sign in required." }, corsHeaders);
          return;
        }
        let verified: { uid: string; email?: string; signInProvider?: string };
        try {
          verified = await deps.verifyIdToken(bearerMatch[1]);
        } catch {
          sendJson(res, 401, { error: "Invalid or expired authentication token." }, corsHeaders);
          return;
        }
        if (!deps.store.getVoltPendingAction) {
          sendJson(res, 503, { error: "Pending-action ledger is not configured." }, corsHeaders);
          return;
        }
        const actionId = decodeURIComponent(path.slice("/api/volt/actions/".length)).trim();
        if (!isValidActionId(actionId)) {
          sendJson(
            res,
            400,
            { ok: false, errorCode: "INVALID_ACTION_ID", error: "Invalid action ID." },
            corsHeaders,
          );
          return;
        }
        const outcome = await deps.store.getVoltPendingAction({
          uid: verified.uid,
          actionId,
        });
        if (!outcome.ok) {
          sendJson(
            res,
            outcome.status,
            { ok: false, errorCode: outcome.errorCode, error: outcome.error },
            corsHeaders,
          );
          return;
        }
        sendJson(res, 200, { ...outcome }, corsHeaders);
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
