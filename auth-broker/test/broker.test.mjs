import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrokerServer } from "../src/broker.ts";
import { createGeminiVoltHandler, DEFAULT_VOLT_GEMINI_MODEL } from "../src/volt.ts";
import { parseStrictVoltRole } from "../src/types.ts";
import {
  VOLT_ACTION_CATALOG,
  buildValidatedPendingActionWithReason,
  isActionAllowedForRole,
  localizedActionSummary,
} from "../src/voltActions.ts";
import {
  VOLT_EXECUTION_LEASE_MS,
  VOLT_PENDING_ACTION_TTL_MS,
  canonicalizeParamsJson,
  computeVoltActionPayloadHash,
  constantTimeHashEquals,
  constantTimeTokenEquals,
  generateExecutionToken,
  generateServerActionId,
} from "../src/voltLedger.ts";

function createMemoryStore() {
  const usernames = new Map(); // lower -> uid
  const creds = new Map(); // uid -> record
  const emailHashes = new Map(); // hash -> uid
  const resets = new Map(); // tokenHash -> record
  const voltUsage = new Map(); // `${uid}:${date}` -> countUsed
  const awardedKeys = new Set(); // `${sourceType}:${sourceId}:${studentId}`
  const bonusAwarded = new Set(); // `${sourceType}:${sourceId}`
  const parentLinks = new Map(); // `plink_${parentId}_${studentId}` -> "active"|"revoked"
  const voltProfiles = new Map(); // uid -> { role, language, actionDate, actionsUsedToday }
  const voltPendingActions = new Map(); // `${uid}:${actionId}` -> record
  const voltUsageEvents = new Map(); // `${uid}:${actionId}` -> event

  return {
    usernames,
    creds,
    resets,
    voltUsage,
    parentLinks,
    voltProfiles,
    voltPendingActions,
    voltUsageEvents,
    async isUsernameAvailable(lower) {
      return !usernames.has(lower);
    },
    async getCredentialByUid(uid) {
      return creds.get(uid) ?? null;
    },
    async getCredentialByUsername(lower) {
      const uid = usernames.get(lower);
      return uid ? creds.get(uid) ?? null : null;
    },
    async getCredentialByRecoveryEmailHash(hash) {
      const uid = emailHashes.get(hash);
      return uid ? creds.get(uid) ?? null : null;
    },
    async registerAtomic(input) {
      if (usernames.has(input.usernameLower)) return { ok: false, code: "USERNAME_TAKEN" };
      if (input.recoveryEmailHash && emailHashes.has(input.recoveryEmailHash)) {
        return { ok: false, code: "EMAIL_TAKEN" };
      }
      const record = {
        uid: input.uid,
        username: input.username,
        usernameLower: input.usernameLower,
        passwordHash: input.passwordHash,
        passwordSalt: input.passwordSalt,
        recoveryEmail: input.recoveryEmail,
        recoveryEmailHash: input.recoveryEmailHash,
        providers: ["password"],
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
      usernames.set(input.usernameLower, input.uid);
      creds.set(input.uid, record);
      if (input.recoveryEmailHash) emailHashes.set(input.recoveryEmailHash, input.uid);
      return { ok: true, record };
    },
    async setPasswordAtomic(input) {
      const takenUid = usernames.get(input.usernameLower);
      if (takenUid && takenUid !== input.uid) return { ok: false, code: "USERNAME_TAKEN" };
      if (input.recoveryEmailHash) {
        const owner = emailHashes.get(input.recoveryEmailHash);
        if (owner && owner !== input.uid) return { ok: false, code: "EMAIL_TAKEN" };
      }
      const prev = creds.get(input.uid);
      const providers = Array.from(new Set([...(prev?.providers ?? []), ...input.providers, "password"]));
      const record = {
        uid: input.uid,
        username: input.username,
        usernameLower: input.usernameLower,
        passwordHash: input.passwordHash,
        passwordSalt: input.passwordSalt,
        recoveryEmail: input.recoveryEmail,
        recoveryEmailHash: input.recoveryEmailHash,
        providers,
        createdAtMs: prev?.createdAtMs ?? Date.now(),
        updatedAtMs: Date.now(),
      };
      usernames.set(input.usernameLower, input.uid);
      creds.set(input.uid, record);
      if (input.recoveryEmailHash) emailHashes.set(input.recoveryEmailHash, input.uid);
      return { ok: true, record };
    },
    async createResetToken(record) {
      resets.set(record.tokenHash, { ...record });
    },
    async consumeResetTokenAndUpdatePassword(tokenHash, passwordHash, passwordSalt, nowMs) {
      const rec = resets.get(tokenHash);
      if (!rec || rec.used || rec.expiresAtMs < nowMs) {
        return { ok: false, error: "Reset link is invalid or has expired." };
      }
      const cred = creds.get(rec.uid);
      if (!cred) return { ok: false, error: "Reset link is invalid or has expired." };
      rec.used = true;
      cred.passwordHash = passwordHash;
      cred.passwordSalt = passwordSalt;
      cred.updatedAtMs = nowMs;
      return { ok: true, uid: rec.uid };
    },
    async consumeVoltAction(uid, _actionType, now = new Date()) {
      const date = now.toISOString().slice(0, 10);
      const key = `${uid}:${date}`;
      const cur = voltUsage.get(key) ?? 0;
      if (cur >= 10) return { allowed: false, date, countUsed: cur, limit: 10 };
      const next = cur + 1;
      voltUsage.set(key, next);
      return { allowed: true, date, countUsed: next, limit: 10, eventId: `vue_${next}` };
    },
    async getUserVoltProfile(uid, now = new Date()) {
      const date = now.toISOString().slice(0, 10);
      const override = voltProfiles.get(uid);
      const used = voltUsage.get(`${uid}:${date}`) ?? override?.actionsUsedToday ?? 0;
      return {
        role: override?.role ?? "student",
        language: override?.language ?? "en",
        actionDate: date,
        actionsUsedToday: used,
      };
    },
    async awardVerifiedPoints(input) {
      const targetStudentId = input.studentId || input.callerUid;
      if (input.sourceType === "homework" && input.callerUid !== "usr_teacher_1") {
        return { ok: false, status: 403, error: "Homework points are awarded after teacher grading." };
      }
      if (input.sourceType === "smartmark" && input.callerUid !== "usr_teacher_1") {
        return { ok: false, status: 403, error: "Only the teacher may award SmartMark points." };
      }
      const ledgerKey = `${input.sourceType}:${input.sourceId}:${targetStudentId}`;
      if (awardedKeys.has(ledgerKey)) {
        return {
          ok: true,
          alreadyAwarded: true,
          studentId: targetStudentId,
          basePoints: 80,
          bonusPoints: 10,
          finalPoints: 90,
          newTotal: 90,
          rank: 1,
          lowMarkAlertCreated: false,
          topThreeCreated: false,
          ledgerId: `pts_${ledgerKey}`,
        };
      }
      awardedKeys.add(ledgerKey);
      const bonusKey = `${input.sourceType}:${input.sourceId}`;
      const isFirst = !bonusAwarded.has(bonusKey);
      if (isFirst) bonusAwarded.add(bonusKey);
      const bonusPoints = isFirst ? 10 : 0;
      return {
        ok: true,
        alreadyAwarded: false,
        studentId: targetStudentId,
        basePoints: 80,
        bonusPoints,
        finalPoints: 80 + bonusPoints,
        newTotal: 80 + bonusPoints,
        rank: 1,
        lowMarkAlertCreated: false,
        topThreeCreated: true,
        ledgerId: `pts_${ledgerKey}`,
      };
    },
    async generateWeeklyParentReport(callerUid, targetStudentId, now = new Date()) {
      const studentId = targetStudentId || callerUid;
      if (callerUid !== studentId && parentLinks.get(`plink_${callerUid}_${studentId}`) !== "active") {
        return { ok: false, status: 403, error: "Active approved parent link required." };
      }
      const weekEndDate = now.toISOString().slice(0, 10);
      return {
        ok: true,
        report: {
          id: `pwr_${studentId}_${weekEndDate}`,
          studentId,
          parentUids: ["usr_parent_1"],
          weekStartDate: weekEndDate,
          weekEndDate,
          totalFocusMinutes: 90,
          requiredCompletionPercent: 85,
          averageMarkPercent: 82,
          lowMarkCount: 0,
          summaryText: "Weekly summary: 90 focus min · 85% task completion · 82% avg mark.",
        },
      };
    },
    async createVoltPendingAction(input) {
      const nowMs = input.nowMs ?? Date.now();
      const canonicalParams = canonicalizeParamsJson(input.paramsJson) ?? "{}";
      const actionId = generateServerActionId();
      const payloadHash = computeVoltActionPayloadHash({
        uid: input.uid,
        role: input.role,
        actionType: input.actionType,
        paramsJson: canonicalParams,
        consumesQuota: Boolean(input.consumesQuota),
        sensitive: Boolean(input.sensitive),
      });
      const record = {
        actionId,
        uid: input.uid,
        role: input.role,
        actionType: input.actionType,
        title: input.title,
        summary: input.summary,
        paramsJson: canonicalParams,
        payloadHash,
        consumesQuota: Boolean(input.consumesQuota),
        sensitive: Boolean(input.sensitive),
        status: "pending",
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + VOLT_PENDING_ACTION_TTL_MS,
      };
      voltPendingActions.set(`${input.uid}:${actionId}`, record);
      return record;
    },
    async confirmVoltPendingAction(input) {
      const nowMs = input.nowMs ?? Date.now();
      const serverDate = new Date(nowMs).toISOString().slice(0, 10);
      const data = voltPendingActions.get(`${input.uid}:${input.actionId}`);
      if (!data) {
        return { ok: false, status: 404, errorCode: "ACTION_NOT_FOUND", error: "Pending action not found." };
      }
      if (data.uid !== input.uid) {
        return { ok: false, status: 403, errorCode: "OWNER_MISMATCH", error: "You do not own this pending action." };
      }
      const authoritativeRole = voltProfiles.get(input.uid)?.role ?? "student";
      if (data.role !== authoritativeRole) {
        return { ok: false, status: 403, errorCode: "ROLE_MISMATCH", error: "Account role no longer matches this pending action." };
      }
      if (!isActionAllowedForRole(authoritativeRole, data.actionType)) {
        return { ok: false, status: 403, errorCode: "ROLE_FORBIDDEN", error: "Role forbidden." };
      }
      const storedCanonical = canonicalizeParamsJson(data.paramsJson);
      if (storedCanonical === null) {
        return { ok: false, status: 409, errorCode: "PAYLOAD_MISMATCH", actionStatus: data.status, error: "Invalid stored params." };
      }
      const recomputed = computeVoltActionPayloadHash({
        uid: data.uid,
        role: data.role,
        actionType: data.actionType,
        paramsJson: storedCanonical,
        consumesQuota: Boolean(data.consumesQuota),
        sensitive: Boolean(data.sensitive),
      });
      if (!constantTimeHashEquals(recomputed, data.payloadHash)) {
        return { ok: false, status: 409, errorCode: "PAYLOAD_MISMATCH", actionStatus: data.status, error: "Integrity mismatch." };
      }
      if (input.payloadHash !== undefined && !constantTimeHashEquals(input.payloadHash, data.payloadHash)) {
        return { ok: false, status: 409, errorCode: "PAYLOAD_MISMATCH", actionStatus: data.status, error: "Hash mismatch." };
      }
      if (input.paramsJson !== undefined) {
        const clientCanonical = canonicalizeParamsJson(input.paramsJson);
        if (clientCanonical === null || clientCanonical !== storedCanonical) {
          return { ok: false, status: 409, errorCode: "PAYLOAD_MISMATCH", actionStatus: data.status, error: "Params mismatch." };
        }
      }
      if (data.status === "expired") {
        return { ok: false, status: 410, errorCode: "ACTION_EXPIRED", actionStatus: "expired", error: "Expired." };
      }
      if (data.status === "cancelled") {
        return { ok: false, status: 409, errorCode: "ACTION_CANCELLED", actionStatus: "cancelled", error: "Cancelled." };
      }
      if (data.status === "succeeded" || data.status === "failed") {
        return { ok: false, status: 409, errorCode: "ACTION_ALREADY_USED", actionStatus: data.status, error: "Already used." };
      }
      if (data.status === "reconciliation_required") {
        return { ok: false, status: 409, errorCode: "RECONCILIATION_REQUIRED", actionStatus: "reconciliation_required", error: "Needs reconciliation." };
      }
      if (data.status === "executing") {
        if (typeof data.executionLeaseExpiresAtMs === "number" && nowMs >= data.executionLeaseExpiresAtMs) {
          data.status = "reconciliation_required";
          data.failureReason = "execution_lease_expired";
          data.updatedAtMs = nowMs;
          return { ok: false, status: 409, errorCode: "RECONCILIATION_REQUIRED", actionStatus: "reconciliation_required", error: "Lease expired." };
        }
        return { ok: false, status: 409, errorCode: "ACTION_IN_PROGRESS", actionStatus: "executing", error: "Already executing." };
      }
      if (nowMs >= data.expiresAtMs) {
        data.status = "expired";
        data.updatedAtMs = nowMs;
        return { ok: false, status: 410, errorCode: "ACTION_EXPIRED", actionStatus: "expired", error: "Expired." };
      }
      const currentUsed = voltUsage.get(`${input.uid}:${serverDate}`) ?? 0;
      if (data.consumesQuota) {
        let activeRes = 0;
        for (const rec of voltPendingActions.values()) {
          if (
            rec.uid === input.uid &&
            rec.actionId !== input.actionId &&
            rec.status === "executing" &&
            rec.consumesQuota === true &&
            rec.quotaDate === serverDate &&
            typeof rec.executionLeaseExpiresAtMs === "number" &&
            rec.executionLeaseExpiresAtMs > nowMs
          ) {
            activeRes += 1;
          }
        }
        if (currentUsed + activeRes >= 10) {
          return {
            ok: false,
            status: 429,
            errorCode: "QUOTA_EXHAUSTED",
            actionStatus: "pending",
            date: serverDate,
            countUsed: currentUsed,
            limit: 10,
            error: "Daily VOLT action limit (10/day) reached.",
          };
        }
      }
      const executionToken = generateExecutionToken();
      const executionLeaseExpiresAtMs = nowMs + VOLT_EXECUTION_LEASE_MS;
      data.status = "executing";
      data.executionToken = executionToken;
      data.quotaDate = serverDate;
      data.claimedAtMs = nowMs;
      data.executionLeaseExpiresAtMs = executionLeaseExpiresAtMs;
      data.updatedAtMs = nowMs;
      return {
        ok: true,
        actionId: data.actionId,
        actionType: data.actionType,
        paramsJson: storedCanonical,
        payloadHash: data.payloadHash,
        consumesQuota: Boolean(data.consumesQuota),
        sensitive: Boolean(data.sensitive),
        status: "executing",
        executionToken,
        quotaDate: serverDate,
        executionLeaseExpiresAtMs,
        expiresAtMs: data.expiresAtMs,
      };
    },
    async completeVoltPendingAction(input) {
      const nowMs = input.nowMs ?? Date.now();
      const data = voltPendingActions.get(`${input.uid}:${input.actionId}`);
      if (!data) return { ok: false, status: 404, errorCode: "ACTION_NOT_FOUND", error: "Not found." };
      if (data.uid !== input.uid) return { ok: false, status: 403, errorCode: "OWNER_MISMATCH", error: "Owner mismatch." };
      if (!constantTimeTokenEquals(data.executionToken, input.executionToken)) {
        return { ok: false, status: 409, errorCode: "INVALID_EXECUTION_TOKEN", actionStatus: data.status, error: "Bad token." };
      }
      const quotaDate = data.quotaDate || new Date(nowMs).toISOString().slice(0, 10);
      const usageKey = `${input.uid}:${quotaDate}`;
      const currentUsed = voltUsage.get(usageKey) ?? 0;
      if (
        (data.status === "succeeded" || data.status === "failed" || data.status === "reconciliation_required") &&
        data.status === input.outcome
      ) {
        return {
          ok: true,
          alreadyCompleted: true,
          actionId: data.actionId,
          status: data.status,
          quotaConsumed: Boolean(data.quotaConsumed),
          date: quotaDate,
          countUsed: typeof data.countUsedAfter === "number" ? data.countUsedAfter : currentUsed,
          limit: 10,
          quotaEventId: data.quotaEventId ?? null,
          ...(data.syncStatus ? { syncStatus: data.syncStatus } : {}),
          ...(typeof data.localVerified === "boolean" ? { localVerified: data.localVerified } : {}),
          ...(typeof data.cloudVerified === "boolean" ? { cloudVerified: data.cloudVerified } : {}),
        };
      }
      if (data.status !== "executing") {
        return { ok: false, status: 409, errorCode: data.status === "reconciliation_required" ? "RECONCILIATION_REQUIRED" : "INVALID_STATE", actionStatus: data.status, date: quotaDate, countUsed: currentUsed, limit: 10, error: "Not executing." };
      }
      const normSync = input.outcome === "reconciliation_required" ? "reconciliation_required" : input.syncStatus;
      const normLocal = typeof input.localVerified === "boolean" ? input.localVerified : input.outcome === "failed" ? false : undefined;
      const normCloud = input.outcome === "succeeded" && normSync === "synced" ? input.cloudVerified === true : (input.outcome === "failed" || input.outcome === "reconciliation_required" || normSync !== undefined) ? false : undefined;
      const vPatch = {
        ...(normSync ? { syncStatus: normSync } : {}),
        ...(normLocal !== undefined ? { localVerified: normLocal } : {}),
        ...(normCloud !== undefined ? { cloudVerified: normCloud } : {}),
      };
      if (input.outcome === "failed" || input.outcome === "reconciliation_required") {
        data.status = input.outcome;
        data.quotaConsumed = false;
        data.countUsedAfter = currentUsed;
        if (input.failureReason) data.failureReason = input.failureReason.slice(0, 240);
        Object.assign(data, vPatch);
        data.updatedAtMs = nowMs;
        return { ok: true, alreadyCompleted: false, actionId: data.actionId, status: input.outcome, quotaConsumed: false, date: quotaDate, countUsed: currentUsed, limit: 10, quotaEventId: null, ...vPatch };
      }
      if (input.localVerified !== true || normSync === "reconciliation_required") {
        data.status = "reconciliation_required";
        data.quotaConsumed = false;
        data.countUsedAfter = currentUsed;
        data.failureReason = input.localVerified === undefined ? "missing_local_verification" : "unverified_outcome";
        data.syncStatus = "reconciliation_required";
        data.localVerified = false;
        data.cloudVerified = false;
        data.updatedAtMs = nowMs;
        return { ok: false, status: 409, errorCode: "RECONCILIATION_REQUIRED", actionStatus: "reconciliation_required", date: quotaDate, countUsed: currentUsed, limit: 10, error: "Unverified outcome." };
      }
      if (!data.consumesQuota) {
        data.status = "succeeded";
        data.quotaConsumed = false;
        data.countUsedAfter = currentUsed;
        Object.assign(data, vPatch);
        data.updatedAtMs = nowMs;
        return { ok: true, alreadyCompleted: false, actionId: data.actionId, status: "succeeded", quotaConsumed: false, date: quotaDate, countUsed: currentUsed, limit: 10, quotaEventId: null, ...vPatch };
      }
      const evKey = `${input.uid}:${input.actionId}`;
      if (voltUsageEvents.has(evKey)) {
        data.status = "succeeded";
        data.quotaConsumed = true;
        data.quotaEventId = input.actionId;
        data.countUsedAfter = currentUsed;
        Object.assign(data, vPatch);
        data.updatedAtMs = nowMs;
        return { ok: true, alreadyCompleted: true, actionId: data.actionId, status: "succeeded", quotaConsumed: true, date: quotaDate, countUsed: currentUsed, limit: 10, quotaEventId: input.actionId, ...vPatch };
      }
      if (currentUsed >= 10) {
        data.status = "reconciliation_required";
        data.quotaConsumed = false;
        data.failureReason = "quota_exhausted_at_commit";
        data.updatedAtMs = nowMs;
        return { ok: false, status: 409, errorCode: "QUOTA_EXHAUSTED", actionStatus: "reconciliation_required", date: quotaDate, countUsed: currentUsed, limit: 10, error: "Quota exhausted." };
      }
      const nextCount = currentUsed + 1;
      voltUsage.set(usageKey, nextCount);
      voltUsageEvents.set(evKey, { userId: input.uid, date: quotaDate, actionId: data.actionId, countAfter: nextCount });
      data.status = "succeeded";
      data.quotaConsumed = true;
      data.quotaEventId = data.actionId;
      data.countUsedAfter = nextCount;
      Object.assign(data, vPatch);
      data.updatedAtMs = nowMs;
      return { ok: true, alreadyCompleted: false, actionId: data.actionId, status: "succeeded", quotaConsumed: true, date: quotaDate, countUsed: nextCount, limit: 10, quotaEventId: data.actionId, ...vPatch };
    },
    async cancelVoltPendingAction(input) {
      const nowMs = input.nowMs ?? Date.now();
      const data = voltPendingActions.get(`${input.uid}:${input.actionId}`);
      if (!data) return { ok: false, status: 404, errorCode: "ACTION_NOT_FOUND", error: "Not found." };
      if (data.status === "cancelled") {
        return { ok: true, alreadyCancelled: true, actionId: data.actionId, status: "cancelled", quotaConsumed: false };
      }
      if (data.status === "expired" || (data.status === "pending" && nowMs >= data.expiresAtMs)) {
        data.status = "expired";
        data.updatedAtMs = nowMs;
        return { ok: false, status: 410, errorCode: "ACTION_EXPIRED", actionStatus: "expired", error: "Expired." };
      }
      if (data.status === "executing") {
        return { ok: false, status: 409, errorCode: "ACTION_IN_PROGRESS", actionStatus: "executing", error: "Executing." };
      }
      if (data.status === "reconciliation_required") {
        return { ok: false, status: 409, errorCode: "RECONCILIATION_REQUIRED", actionStatus: "reconciliation_required", error: "Uncertain." };
      }
      if (data.status !== "pending") {
        return { ok: false, status: 409, errorCode: "ACTION_ALREADY_USED", actionStatus: data.status, error: "Already used." };
      }
      data.status = "cancelled";
      data.quotaConsumed = false;
      data.updatedAtMs = nowMs;
      return { ok: true, alreadyCancelled: false, actionId: data.actionId, status: "cancelled", quotaConsumed: false };
    },
    async getVoltPendingAction(input) {
      const nowMs = input.nowMs ?? Date.now();
      const data = voltPendingActions.get(`${input.uid}:${input.actionId}`);
      if (!data) return { ok: false, status: 404, errorCode: "ACTION_NOT_FOUND", error: "Not found." };
      if (data.status === "pending" && nowMs >= data.expiresAtMs) {
        data.status = "expired";
        data.updatedAtMs = nowMs;
      } else if (
        data.status === "executing" &&
        typeof data.executionLeaseExpiresAtMs === "number" &&
        nowMs >= data.executionLeaseExpiresAtMs
      ) {
        data.status = "reconciliation_required";
        data.failureReason = data.failureReason ?? "execution_lease_expired";
        data.updatedAtMs = nowMs;
      }
      return {
        ok: true,
        action: {
          actionId: data.actionId,
          actionType: data.actionType,
          status: data.status,
          payloadHash: data.payloadHash,
          consumesQuota: Boolean(data.consumesQuota),
          sensitive: Boolean(data.sensitive),
          expiresAtMs: data.expiresAtMs,
          createdAtMs: data.createdAtMs,
          updatedAtMs: data.updatedAtMs,
          quotaConsumed: Boolean(data.quotaConsumed),
          quotaDate: data.quotaDate ?? null,
          countUsedAfter: typeof data.countUsedAfter === "number" ? data.countUsedAfter : null,
          failureReason: data.failureReason ?? null,
          ...(data.syncStatus ? { syncStatus: data.syncStatus } : {}),
          ...(typeof data.localVerified === "boolean" ? { localVerified: data.localVerified } : {}),
          ...(typeof data.cloudVerified === "boolean" ? { cloudVerified: data.cloudVerified } : {}),
        },
      };
    },
  };
}

async function withServer(options, fn) {
  const store = createMemoryStore();
  const sentEmails = [];
  const server = createBrokerServer({
    store,
    createCustomToken: async (uid) => `custom_tok_${uid}`,
    verifyIdToken: async (token) => {
      if (token === "google_ok") {
        return { uid: "usr_google_1", email: "guser@example.com", signInProvider: "google.com" };
      }
      if (token === "teacher_ok") {
        return { uid: "usr_teacher_1", email: "t@example.com", signInProvider: "google.com" };
      }
      if (token === "parent_ok") {
        return { uid: "usr_parent_1", email: "p@example.com", signInProvider: "google.com" };
      }
      throw new Error("bad token");
    },
    sendResetEmail: async (params) => {
      sentEmails.push(params);
      return true;
    },
    handleVoltChat: options?.handleVoltChat,
    allowedOrigins: options?.allowedOrigins ?? ["https://allowed.path.app"],
    resetUrlBase: "https://path.app/reset",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ baseUrl, store, sentEmails });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Register without email succeeds with zero fake emails, scrypt hash stored, and duplicates return 409", async () => {
  await withServer({}, async ({ baseUrl, store }) => {
    const res1 = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "NoEmailUser",
        fullName: "No Email",
        password: "Password123!",
      }),
    });
    assert.equal(res1.status, 201);
    const body1 = await res1.json();
    assert.ok(body1.customToken.startsWith("custom_tok_"));
    assert.equal(body1.user.recoveryEmail, "");
    const saved = store.creds.get(body1.user.id);
    assert.equal(saved.recoveryEmail, null);
    assert.notEqual(saved.passwordHash, "Password123!");
    assert.equal(saved.passwordHash.length, 128); // 64 bytes hex

    // Check username endpoint reports taken
    const avail = await fetch(`${baseUrl}/auth/check-username?username=noemailuser`).then((r) => r.json());
    assert.equal(avail.available, false);

    // Duplicate username (case-insensitive) -> 409
    const resDup = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "noemailuser", password: "OtherPassword123!" }),
    });
    assert.equal(resDup.status, 409);

    // Login succeeds
    const loginOk = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "noemailuser", password: "Password123!" }),
    });
    assert.equal(loginOk.status, 200);

    // Wrong password & unknown user both return generic 401
    const loginBad = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "noemailuser", password: "WrongPassword!" }),
    });
    const loginMissing = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "nobody999", password: "WrongPassword!" }),
    });
    assert.equal(loginBad.status, 401);
    assert.equal(loginMissing.status, 401);
    assert.deepEqual(await loginBad.json(), await loginMissing.json());
  });
});

test("Duplicate recovery email returns 409; password reset token is single-use and anti-enumeration", async () => {
  await withServer({}, async ({ baseUrl, sentEmails }) => {
    const r1 = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "Alice99",
        recoveryEmail: "alice@school.edu",
        password: "OldPassword123!",
      }),
    });
    assert.equal(r1.status, 201);

    const rDupEmail = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "AliceTwo",
        recoveryEmail: "ALICE@school.edu",
        password: "OldPassword123!",
      }),
    });
    assert.equal(rDupEmail.status, 409);

    // Unknown account still returns generic 200 with zero email sent
    const forgotUnknown = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emailOrUsername: "doesnotexist" }),
    });
    assert.equal(forgotUnknown.status, 200);
    assert.equal(sentEmails.length, 0);

    // Known account sends reset link
    const forgotKnown = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emailOrUsername: "Alice99" }),
    });
    assert.equal(forgotKnown.status, 200);
    assert.equal(sentEmails.length, 1);
    const token = new URL(sentEmails[0].resetUrl).searchParams.get("token");
    assert.ok(token);

    // Reset works once
    const resetOk = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, newPassword: "NewPassword456!" }),
    });
    assert.equal(resetOk.status, 200);

    // Replaying same token fails
    const resetReplay = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, newPassword: "AnotherPassword789!" }),
    });
    assert.equal(resetReplay.status, 400);

    // New password logs in; old fails
    assert.equal(
      (
        await fetch(`${baseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "Alice99", password: "NewPassword456!" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "Alice99", password: "OldPassword123!" }),
        })
      ).status,
      401,
    );
  });
});

test("Google user links password via verified Bearer token; unauthenticated & conflicts rejected", async () => {
  await withServer({}, async ({ baseUrl }) => {
    // Missing auth header -> 401
    const unauth = await fetch(`${baseUrl}/auth/set-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "GoogleStu", password: "Password123!" }),
    });
    assert.equal(unauth.status, 401);

    // Valid Google ID token links password
    const linked = await fetch(`${baseUrl}/auth/set-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer google_ok",
      },
      body: JSON.stringify({ username: "GoogleStu", password: "Password123!" }),
    });
    assert.equal(linked.status, 200);
    const body = await linked.json();
    assert.ok(body.authProviders.includes("google.com"));
    assert.ok(body.authProviders.includes("password"));

    // Can now log in via username + password too
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "googlestu", password: "Password123!" }),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).user.id, "usr_google_1");
  });
});

test("Rate limiting returns 429 and CORS blocks disallowed origins", async () => {
  await withServer({ allowedOrigins: ["https://allowed.path.app"] }, async ({ baseUrl }) => {
    const evilCors = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilCors.headers.get("access-control-allow-origin"), null);

    const goodCors = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://allowed.path.app" },
    });
    assert.equal(goodCors.headers.get("access-control-allow-origin"), "https://allowed.path.app");

    // Exhaust login rate limit (25 / 15m)
    let got429 = false;
    for (let i = 0; i < 27; i++) {
      const r = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "nobody", password: "Password123!" }),
      });
      if (r.status === 429) {
        got429 = true;
        assert.ok(Number(r.headers.get("retry-after")) >= 1);
        break;
      }
    }
    assert.equal(got429, true);
  });
});

test("Server-enforced VOLT daily quota caps at 10/day and returns 429 on 11th request", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const unauth = await fetch(`${baseUrl}/api/volt/consume-action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionType: "add_task" }),
    });
    assert.equal(unauth.status, 401);

    for (let i = 1; i <= 10; i++) {
      const r = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({ actionType: "add_task" }),
      });
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.countUsed, i);
      assert.equal(body.limit, 10);
    }

    const blocked = await fetch(`${baseUrl}/api/volt/consume-action`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer google_ok",
      },
      body: JSON.stringify({ actionType: "add_task" }),
    });
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).allowed, false);
  });
});

test("Trusted scoring awards reject unauthorized student homework/SmartMark self-awards and grant first bonus once", async () => {
  await withServer({}, async ({ baseUrl }) => {
    const stuHw = await fetch(`${baseUrl}/api/scoring/award`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer google_ok",
      },
      body: JSON.stringify({ sourceType: "homework", sourceId: "hw_1", classroomId: "cls_1" }),
    });
    assert.equal(stuHw.status, 403);

    const first = await fetch(`${baseUrl}/api/scoring/award`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer teacher_ok",
      },
      body: JSON.stringify({ sourceType: "homework", sourceId: "hw_1", classroomId: "cls_1", studentId: "usr_google_1" }),
    });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).bonusPoints, 10);

    const secondStudent = await fetch(`${baseUrl}/api/scoring/award`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer teacher_ok",
      },
      body: JSON.stringify({ sourceType: "homework", sourceId: "hw_1", classroomId: "cls_1", studentId: "usr_stu_2" }),
    });
    assert.equal(secondStudent.status, 200);
    assert.equal((await secondStudent.json()).bonusPoints, 0);

    const dupSameStudent = await fetch(`${baseUrl}/api/scoring/award`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer teacher_ok",
      },
      body: JSON.stringify({ sourceType: "homework", sourceId: "hw_1", classroomId: "cls_1", studentId: "usr_google_1" }),
    });
    assert.equal(dupSameStudent.status, 200);
    assert.equal((await dupSameStudent.json()).alreadyAwarded, true);
  });
});

test("Weekly parent report enforces active approved parent link", async () => {
  await withServer({}, async ({ baseUrl, store }) => {
    const denied = await fetch(`${baseUrl}/api/parent/weekly-report`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer parent_ok",
      },
      body: JSON.stringify({ studentId: "usr_google_1" }),
    });
    assert.equal(denied.status, 403);

    store.parentLinks.set("plink_usr_parent_1_usr_google_1", "active");
    const allowed = await fetch(`${baseUrl}/api/parent/weekly-report`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer parent_ok",
      },
      body: JSON.stringify({ studentId: "usr_google_1" }),
    });
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).report.studentId, "usr_google_1");
  });
});

test("VOLT /api/volt/chat verifies Firebase token, returns 503 when API key missing, enforces parent 403, and uses gemini-3.5-flash-lite without double-counting quota", async () => {
  // 1) Missing GEMINI_API_KEY -> 503 without breaking server or auth
  await withServer(
    { handleVoltChat: createGeminiVoltHandler({ apiKey: "" }) },
    async ({ baseUrl }) => {
      const unauth = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Hello" }),
      });
      assert.equal(unauth.status, 401);

      const missingKey = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({ message: "Hello" }),
      });
      assert.equal(missingKey.status, 503);

      // Existing /health still 200
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);
    },
  );

  // 2) Full mocked Gemini REST fetch verifying endpoint, headers, payload, role enforcement & non-double-counting
  let seenUrl = "";
  let seenHeaders = null;
  let seenPayload = null;
  let mockStatus = 200;
  let mockResponseJson = {
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify({
                reply: "Prepared your Math task for confirmation.",
                mode: "action",
                mood: "excited",
                hasProposedAction: true,
                actionType: "create_task",
                actionSummary: "Add Math Review to today's planner",
                actionTaskTitle: "Math Review",
              }),
            },
          ],
        },
      },
    ],
  };

  const fakeFetch = async (url, init) => {
    seenUrl = String(url);
    seenHeaders = init?.headers ?? {};
    seenPayload = JSON.parse(String(init?.body ?? "{}"));
    return new Response(
      mockStatus === 200 ? JSON.stringify(mockResponseJson) : JSON.stringify({ error: "rate limited" }),
      {
        status: mockStatus,
        headers: {
          "Content-Type": "application/json",
          ...(mockStatus === 429 ? { "Retry-After": "9" } : {}),
        },
      },
    );
  };

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({
        apiKey: "test-server-only-key",
        fetchFn: fakeFetch,
        now: () => new Date("2026-12-25T10:00:00.000Z"),
      }),
    },
    async ({ baseUrl, store }) => {
      store.voltProfiles.set("usr_google_1", { role: "student", language: "en", actionsUsedToday: 0 });
      store.voltProfiles.set("usr_parent_1", { role: "parent", language: "en", actionsUsedToday: 0 });

      // Parent attachment rejected with 403 even if client tries to spoof role: "student"
      const parentAtt = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer parent_ok",
        },
        body: JSON.stringify({
          message: "Read this",
          role: "student",
          attachmentName: "exam.txt",
          attachmentText: "Secret notes",
        }),
      });
      assert.equal(parentAtt.status, 403);

      // Parent cannot receive create_task action even if model tries to propose one
      const parentChat = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer parent_ok",
        },
        body: JSON.stringify({ message: "Add a task", role: "student" }),
      });
      assert.equal(parentChat.status, 200);
      const parentBody = await parentChat.json();
      assert.equal(parentBody.assistantMessage.action, null);

      // Student receives proposed create_task using gemini-3.5-flash-lite with x-goog-api-key header (never in URL)
      const stuChat = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({
          message: "Add Math Review",
          language: "en",
          history: [{ role: "user", content: "Hi" }],
          attachmentName: "notes.txt",
          attachmentText: "Quadratic equations review",
        }),
      });
      assert.equal(stuChat.status, 200);
      const stuBody = await stuChat.json();
      assert.equal(stuBody.model, DEFAULT_VOLT_GEMINI_MODEL);
      assert.equal(DEFAULT_VOLT_GEMINI_MODEL, "gemini-3.5-flash-lite");
      assert.equal(seenUrl, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
      assert.equal(seenHeaders["x-goog-api-key"], "test-server-only-key");
      assert.equal(seenUrl.includes("test-server-only-key"), false);
      assert.equal(seenPayload.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
      assert.equal("temperature" in seenPayload.generationConfig, false);
      assert.equal("topK" in seenPayload.generationConfig, false);
      assert.equal("topP" in seenPayload.generationConfig, false);
      assert.equal(seenPayload.contents[seenPayload.contents.length - 1].role, "user");
      assert.equal(stuBody.assistantMessage.action.actionType, "create_task");
      assert.deepEqual(JSON.parse(stuBody.assistantMessage.action.paramsJson), { title: "Math Review" });
      // Chat itself MUST NOT increment daily action usage (no double-counting!)
      assert.equal(stuBody.actionQuota.used, 0);
      assert.equal(store.voltUsage.size, 0);

      // Confirming via /api/volt/consume-action consumes exactly 1 slot
      const consume1 = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({ actionType: "create_task" }),
      });
      assert.equal(consume1.status, 200);
      assert.equal((await consume1.json()).countUsed, 1);

      // When quota hits 10/10, chat still answers 200 but drops proposed action
      const todayKey = `usr_google_1:${new Date().toISOString().slice(0, 10)}`;
      store.voltUsage.set(todayKey, 10);
      const stuExhausted = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({ message: "Add another task" }),
      });
      assert.equal(stuExhausted.status, 200);
      const exhaustedBody = await stuExhausted.json();
      assert.equal(exhaustedBody.assistantMessage.action, null);
      assert.equal(exhaustedBody.actionQuota.limitReached, true);

      // Gemini 429 propagates cleanly with Retry-After header and safe message
      mockStatus = 429;
      const limited = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer google_ok",
        },
        body: JSON.stringify({ message: "Hi" }),
      });
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("retry-after"), "9");
    },
  );
});

test("Full VOLT action catalog enforces role permissions, validates structured params, exposes read-only /api/volt/quota, and keeps free actions uncharged", async () => {
  let nextGeminiObj = null;
  let seenContextInPrompt = "";
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    seenContextInPrompt = String(body.contents?.[0]?.parts?.[0]?.text ?? "");
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(nextGeminiObj) }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({
        apiKey: "test-server-only-key",
        fetchFn: fakeFetch,
      }),
    },
    async ({ baseUrl, store }) => {
      store.voltProfiles.set("usr_google_1", { role: "student", language: "en", actionsUsedToday: 0 });
      store.voltProfiles.set("usr_teacher_1", { role: "teacher", language: "en", actionsUsedToday: 0 });
      store.voltProfiles.set("usr_parent_1", { role: "parent", language: "en", actionsUsedToday: 0 });

      // 1) Read-only GET /api/volt/quota verifies token and never increments usage
      assert.equal((await fetch(`${baseUrl}/api/volt/quota`)).status, 401);
      const qInit = await fetch(`${baseUrl}/api/volt/quota`, {
        headers: { Authorization: "Bearer google_ok" },
      }).then((r) => r.json());
      assert.equal(qInit.countUsed, 0);
      assert.equal(qInit.limit, 10);
      assert.equal(store.voltUsage.size, 0);

      // 2) Student requests theme change -> structured set_theme LIGHT + context passed to Gemini
      nextGeminiObj = {
        reply: "Ready to switch to Light theme.",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "set_theme",
        actionParamsJson: JSON.stringify({ themeMode: "white" }),
      };
      const themeResp = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Change theme from black to white", context: { settings: { themeMode: "DARK" } } }),
      }).then((r) => r.json());
      assert.equal(themeResp.assistantMessage.action.actionType, "set_theme");
      assert.deepEqual(JSON.parse(themeResp.assistantMessage.action.paramsJson), { themeMode: "LIGHT" });
      assert.equal(themeResp.assistantMessage.action.consumesQuota, true);
      assert.ok(seenContextInPrompt.includes("\"themeMode\":\"DARK\""));

      // 3) Student asking to deactivate PATH LOCK is forced to free guard-rail navigation action
      nextGeminiObj = {
        reply: "I can open the deactivation challenge for you.",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "deactivate_path_lock",
        actionParamsJson: "{}",
      };
      const lockResp = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Turn off PATH LOCK" }),
      }).then((r) => r.json());
      assert.equal(lockResp.assistantMessage.action.actionType, "open_path_lock_deactivate");
      assert.equal(lockResp.assistantMessage.action.consumesQuota, false);

      // 4) Teacher can propose sensitive release_smartmark_submission
      nextGeminiObj = {
        reply: "Prepared to release Sara's SmartMark result.",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "release_smartmark_submission",
        actionParamsJson: JSON.stringify({ assignmentId: "sma_1", submissionId: "sub_1" }),
      };
      const tResp = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer teacher_ok" },
        body: JSON.stringify({ message: "Release Sara's grade" }),
      }).then((r) => r.json());
      assert.equal(tResp.assistantMessage.action.actionType, "release_smartmark_submission");
      assert.equal(tResp.assistantMessage.action.sensitive, true);

      // 5) Parent can propose set_theme & generate_weekly_parent_report, NEVER student academic mutations
      nextGeminiObj = {
        reply: "Prepared weekly report.",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "generate_weekly_parent_report",
        actionParamsJson: JSON.stringify({ studentId: "usr_google_1" }),
      };
      const pRep = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer parent_ok" },
        body: JSON.stringify({ message: "Generate weekly report" }),
      }).then((r) => r.json());
      assert.equal(pRep.assistantMessage.action.actionType, "generate_weekly_parent_report");

      nextGeminiObj = {
        reply: "Blocked",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "submit_homework",
        actionParamsJson: JSON.stringify({ homeworkId: "hw_1" }),
      };
      const pBlocked = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer parent_ok" },
        body: JSON.stringify({ message: "Submit homework for my child" }),
      }).then((r) => r.json());
      assert.equal(pBlocked.assistantMessage.action, null);

      // 6) POST /api/volt/consume-action enforces unknown=400, role=403, free=consumed:false
      const unknownAct = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "hack_points" }),
      });
      assert.equal(unknownAct.status, 400);

      const stuTeacherOnly = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "release_smartmark_submission" }),
      });
      assert.equal(stuTeacherOnly.status, 403);

      const parentTask = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer parent_ok" },
        body: JSON.stringify({ actionType: "create_task" }),
      });
      assert.equal(parentTask.status, 403);

      const teacherTask = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer teacher_ok" },
        body: JSON.stringify({ actionType: "create_task" }),
      });
      assert.equal(teacherTask.status, 403);

      const freeAct = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "open_path_lock_deactivate" }),
      }).then((r) => r.json());
      assert.equal(freeAct.consumed, false);
      assert.equal(freeAct.countUsed, 0);
      assert.equal(store.voltUsage.size, 0);
    },
  );
});

test("Arabic & mixed-language VOLT audit: all 71 action summaries, theme/language normalization, Arabic errors, and Arabic attachment filename preservation", async () => {
  assert.equal(VOLT_ACTION_CATALOG.length, 71);
  for (const def of VOLT_ACTION_CATALOG) {
    const ar = localizedActionSummary(def.actionType, {}, "ar");
    const fr = localizedActionSummary(def.actionType, {}, "fr");
    const en = localizedActionSummary(def.actionType, {}, "en");
    assert.match(ar, /[\u0600-\u06FF]/, `Missing Arabic summary for ${def.actionType}: ${ar}`);
    assert.equal(ar.includes("_"), false, `Raw snake_case leaked in Arabic summary for ${def.actionType}: ${ar}`);
    assert.ok(fr.length > 0 && !fr.includes("_"), `Bad French summary for ${def.actionType}: ${fr}`);
    assert.ok(en.length > 0 && !en.includes("_"), `Bad English summary for ${def.actionType}: ${en}`);
  }

  let seenPromptText = "";
  let seenSystemText = "";
  let geminiReply = null;
  const fakeFetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}"));
    seenSystemText = String(payload.systemInstruction?.parts?.[0]?.text ?? "");
    seenPromptText = String(payload.contents?.[0]?.parts?.[0]?.text ?? "");
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(geminiReply) }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({ apiKey: "k_test", fetchFn: fakeFetch }),
    },
    async ({ baseUrl, store }) => {
      store.voltProfiles.set("usr_google_1", {
        role: "student",
        language: "ar",
        actionDate: new Date().toISOString().slice(0, 10),
        actionsUsedToday: 0,
      });

      // Arabic/mixed theme command normalizes "أبيض" -> LIGHT and keeps Arabic summary
      geminiReply = {
        reply: "تم تجهيز تغيير المظهر إلى الفاتح.",
        mode: "action",
        mood: "excited",
        hasProposedAction: true,
        actionType: "set_theme",
        actionParamsJson: JSON.stringify({ themeMode: "أبيض" }),
      };
      const arTheme = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({
          message: "change الثيم to أبيض",
          language: "ar",
          attachmentName: "../../ملخص_الفيزياء.txt",
          attachmentText: "قوانين نيوتن للحركة",
        }),
      }).then((r) => r.json());
      assert.equal(arTheme.assistantMessage.action.actionType, "set_theme");
      assert.deepEqual(JSON.parse(arTheme.assistantMessage.action.paramsJson), { themeMode: "LIGHT" });
      assert.match(arTheme.assistantMessage.action.summary, /الفاتح/);
      assert.match(arTheme.assistantMessage.action.title, /الفاتح/);
      assert.match(seenSystemText, /Arabic/);
      assert.match(seenPromptText, /ملخص_الفيزياء\.txt/);
      assert.equal(seenPromptText.includes(".."), false);

      // Arabic language normalization ("عربي" -> AR)
      geminiReply = {
        reply: "سأغيّر اللغة إلى العربية.",
        mode: "action",
        mood: "excited",
        hasProposedAction: true,
        actionType: "update_appearance",
        actionParamsJson: JSON.stringify({ language: "عربي" }),
      };
      const arLang = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "حول اللغة للعربي", language: "ar" }),
      }).then((r) => r.json());
      assert.deepEqual(JSON.parse(arLang.assistantMessage.action.paramsJson), { language: "AR" });

      // Localized Arabic errors on /api/volt/consume-action (400 unknown, 403 forbidden, 429 quota)
      const arUnknown = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "invalid_action" }),
      });
      assert.equal(arUnknown.status, 400);
      assert.match((await arUnknown.json()).error, /[\u0600-\u06FF]/);

      const arForbidden = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "create_classroom" }),
      });
      assert.equal(arForbidden.status, 403);
      assert.match((await arForbidden.json()).error, /[\u0600-\u06FF]/);

      const todayKey = `usr_google_1:${new Date().toISOString().slice(0, 10)}`;
      store.voltUsage.set(todayKey, 10);
      const arLimit = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionType: "set_theme" }),
      });
      assert.equal(arLimit.status, 429);
      assert.match((await arLimit.json()).error, /[\u0600-\u06FF]/);
    },
  );
});

test("Normal Gemini VOLT experience: EN/AR/FR & off-topic chat, real multi-turn contents, quota-safe replies, JSON recovery, safety block, and transparent timeouts", async () => {
  let lastPayload = null;
  let lastUrl = "";
  let mode = "json";
  let nextCandidate = null;
  let nextRawText = null;
  let nextStatus = 200;

  const fakeFetch = async (url, init) => {
    lastUrl = String(url);
    lastPayload = JSON.parse(String(init?.body ?? "{}"));
    if (mode === "timeout") {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (mode === "http500") {
      return new Response(JSON.stringify({ error: "upstream failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (mode === "safety") {
      return new Response(
        JSON.stringify({ promptFeedback: { blockReason: "SAFETY" }, candidates: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (mode === "rawText") {
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: nextRawText }] } }] }),
        { status: nextStatus, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(nextCandidate) }] } }],
      }),
      { status: nextStatus, headers: { "Content-Type": "application/json" } },
    );
  };

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({ apiKey: "k_test", fetchFn: fakeFetch }),
    },
    async ({ baseUrl, store }) => {
      store.voltProfiles.set("usr_google_1", {
        role: "student",
        language: "en",
        actionDate: new Date().toISOString().slice(0, 10),
        actionsUsedToday: 0,
      });

      // 1) Normal off-topic English conversation reaches gemini-3.5-flash-lite with no action card & higher output cap
      nextCandidate = {
        reply: "Photosynthesis converts sunlight, water, and CO2 into glucose and oxygen inside chloroplasts.",
        mode: "chat",
        mood: "responding",
        hasProposedAction: false,
      };
      const enChat = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Explain photosynthesis.", language: "en" }),
      }).then((r) => r.json());
      assert.match(lastUrl, /gemini-3\.5-flash-lite:generateContent/);
      assert.equal(lastPayload.generationConfig.maxOutputTokens, 4096);
      assert.equal("temperature" in lastPayload.generationConfig, false);
      assert.equal(enChat.model, DEFAULT_VOLT_GEMINI_MODEL);
      assert.equal(enChat.assistantMessage.action, null);
      assert.equal(enChat.assistantMessage.mode, "chat");
      assert.equal(store.voltUsage.size, 0);

      // 2) Real multi-turn Gemini contents (user / model / user) for follow-up context
      nextCandidate = {
        reply: "It happens in the chloroplasts — specifically the thylakoids and stroma.",
        mode: "chat",
        mood: "responding",
        hasProposedAction: false,
      };
      await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({
          message: "Where inside the plant cell does that happen?",
          language: "en",
          history: [
            { role: "user", content: "Explain photosynthesis." },
            { role: "assistant", content: "It converts sunlight into glucose." },
            { role: "assistant", content: "The light reactions occur in thylakoids." },
          ],
        }),
      });
      assert.equal(lastPayload.contents.length, 3);
      assert.equal(lastPayload.contents[0].role, "user");
      assert.equal(lastPayload.contents[1].role, "model");
      assert.equal(lastPayload.contents[1].parts.length, 2);
      assert.equal(lastPayload.contents[2].role, "user");

      // 3) Arabic & French normal off-topic conversations return clean replies with no action cards
      nextCandidate = {
        reply: "عملية البناء الضوئي تحوّل ضوء الشمس إلى طاقة كيميائية داخل البلاستيدات الخضراء.",
        mode: "chat",
        mood: "responding",
        hasProposedAction: false,
      };
      const arNormal = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "اشرح لي البناء الضوئي ببساطة", language: "ar" }),
      }).then((r) => r.json());
      assert.equal(arNormal.assistantMessage.action, null);
      assert.match(arNormal.assistantMessage.content, /البناء الضوئي/);

      nextCandidate = {
        reply: "La photosynthèse transforme l'énergie lumineuse en glucose dans les chloroplastes.",
        mode: "chat",
        mood: "responding",
        hasProposedAction: false,
      };
      const frNormal = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Explique la photosynthèse.", language: "fr" }),
      }).then((r) => r.json());
      assert.equal(frNormal.assistantMessage.action, null);
      assert.match(frNormal.assistantMessage.content, /photosynthèse/);

      // 4) When 10/10 daily actions are used, normal chat is NEVER overwritten (even if mode="action")
      const todayKey = `usr_google_1:${new Date().toISOString().slice(0, 10)}`;
      store.voltUsage.set(todayKey, 10);
      nextCandidate = {
        reply: "Here is a 3-step revision plan for biology.",
        mode: "action",
        mood: "responding",
        hasProposedAction: false,
      };
      const quotaSafe = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "I'm struggling to organise my revision.", language: "en" }),
      }).then((r) => r.json());
      assert.equal(quotaSafe.assistantMessage.content, "Here is a 3-step revision plan for biology.");
      assert.equal(quotaSafe.assistantMessage.action, null);

      // 5) When 10/10 used AND Gemini proposes an authorized paid action, keep reply & append quota notice
      nextCandidate = {
        reply: "I can help with your theme.",
        mode: "action",
        mood: "responding",
        hasProposedAction: true,
        actionType: "set_theme",
        actionParamsJson: JSON.stringify({ themeMode: "LIGHT" }),
      };
      const quotaBlocked = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Change theme to white", language: "en" }),
      }).then((r) => r.json());
      assert.equal(quotaBlocked.assistantMessage.action, null);
      assert.match(quotaBlocked.assistantMessage.content, /already used all 10 actions/i);

      // 6) Role-forbidden action at 10/10 quota must NOT show a misleading quota message
      nextCandidate = {
        reply: "Only teachers can create classrooms.",
        mode: "chat",
        mood: "responding",
        hasProposedAction: true,
        actionType: "create_classroom",
        actionParamsJson: JSON.stringify({ name: "Math" }),
      };
      const forbiddenNoQuotaMsg = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Create a classroom", language: "en" }),
      }).then((r) => r.json());
      assert.equal(forbiddenNoQuotaMsg.assistantMessage.content, "Only teachers can create classrooms.");
      assert.equal(forbiddenNoQuotaMsg.assistantMessage.action, null);

      // 7) Truncated JSON recovers reply cleanly without leaking raw {"reply":... wrapper
      mode = "rawText";
      nextRawText = `{"reply":"Here is the explanation\\nLine 2","mode":"chat`;
      const recovered = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Long answer please", language: "en" }),
      }).then((r) => r.json());
      assert.equal(recovered.assistantMessage.content, "Here is the explanation\nLine 2");

      // 8) Malformed JSON with no reply returns transparent 503 error (never raw JSON)
      nextRawText = `{"broken_incomplete":`;
      const badJson = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Hi", language: "en" }),
      });
      assert.equal(badJson.status, 503);
      assert.match((await badJson.json()).error, /incomplete response/i);

      // 9) Timeout, upstream HTTP 500, and safety block return transparent localized errors
      mode = "timeout";
      const timedOut = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Hi", language: "en" }),
      });
      assert.equal(timedOut.status, 503);
      assert.match((await timedOut.json()).error, /timed out/i);

      mode = "http500";
      const err500 = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Hi", language: "en" }),
      });
      assert.equal(err500.status, 503);

      mode = "safety";
      const safety = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Blocked prompt", language: "en" }),
      });
      assert.equal(safety.status, 400);
      assert.match((await safety.json()).error, /SAFETY/);
    },
  );
});

test("Stage 1 intelligence architecture: casual EN/AR/FR/Franco-Arabic greetings, token-saving context scoping, distinct error codes, redacted logging, and anti-fake-confirmation invariant", async () => {
  const loggedEvents = [];
  let seenSystem = "";
  let seenUserText = "";
  let nextStatus = 200;
  let nextBody = {};
  const secretKey = "AIzaTestFakeSecretKeyShouldNeverLeak123456";

  const fakeFetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}"));
    seenSystem = String(payload.systemInstruction?.parts?.[0]?.text ?? "");
    const lastTurn = payload.contents?.[payload.contents.length - 1];
    seenUserText = String(lastTurn?.parts?.map((p) => p.text).join("\n") ?? "");
    if (nextStatus !== 200) {
      return new Response(JSON.stringify(nextBody), {
        status: nextStatus,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(nextBody) }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({
        apiKey: secretKey,
        fetchFn: fakeFetch,
        logger: (_level, evt) => loggedEvents.push(evt),
      }),
    },
    async ({ baseUrl, store }) => {
      store.voltProfiles.set("usr_google_1", { role: "student", language: "en", actionsUsedToday: 0 });
      const heavyContext = {
        todayUtc: "2026-12-26",
        settings: { themeMode: "DARK", language: "EN" },
        profile: { pathPoints: 120, streakDays: 5 },
        tasks: Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, title: `Long task item ${i}` })),
      };

      // 1) Casual greetings across slang, Egyptian Arabic, Franco-Arabic, and French reach Gemini and skip heavy context/catalog
      const casualCases = [
        ["wassap", "en", "Hey! What's going on?"],
        ["ezaic", "en", "Ana kwayes el7amdulillah, ente عامل ايه؟"],
        ["ازيك", "ar", "أهلاً! أنا تمام الحمد لله، إزاي أقدر أساعدك؟"],
        ["salut", "fr", "Salut ! Comment puis-je t'aider aujourd'hui ?"],
      ];
      for (const [msg, lang, reply] of casualCases) {
        nextStatus = 200;
        nextBody = { reply, mode: "chat", mood: "greeting", hasProposedAction: false };
        const res = await fetch(`${baseUrl}/api/volt/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ message: msg, language: lang, context: heavyContext }),
        });
        assert.equal(res.status, 200, `Expected 200 for casual message: ${msg}`);
        const body = await res.json();
        assert.equal(body.assistantMessage.content, reply);
        assert.equal(body.assistantMessage.action, null);
        assert.equal(seenUserText.includes("Long task item"), false, `Heavy tasks should be omitted for casual message: ${msg}`);
        assert.equal(seenSystem.includes("create_task:"), false, `Action catalog should be omitted for casual message: ${msg}`);
      }

      // 2) Short-term history bounded to 12 recent turns
      const manyTurns = Array.from({ length: 18 }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i + 1}`,
      }));
      let capturedHistoryCount = 0;
      nextStatus = 200;
      nextBody = { reply: "Following up cleanly.", mode: "chat", mood: "responding", hasProposedAction: false };
      await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "Can you expand on that?", language: "en", history: manyTurns }),
      });
      capturedHistoryCount = loggedEvents[loggedEvents.length - 1].historyCount;
      assert.equal(capturedHistoryCount, 12);

      // 3) Invalid / unknown / missing-param action proposals NEVER tell user to confirm with action: null
      const invalidCases = [
        {
          label: "unknown action with fake confirm prose",
          modelObj: {
            reply: "I've prepared this action. Confirm.",
            mode: "action",
            mood: "excited",
            hasProposedAction: true,
            actionType: "nonexistent_magic_action",
            actionParamsJson: "{}",
          },
          expectedValidation: "unknown_action",
        },
        {
          label: "missing required params with fake confirm prose",
          modelObj: {
            reply: "I've prepared this action. Ready to confirm below.",
            mode: "action",
            mood: "excited",
            hasProposedAction: true,
            actionType: "delete_task",
            actionParamsJson: "{}",
          },
          expectedValidation: "invalid_params",
        },
        {
          label: "hasProposedAction=false hallucinating confirm prose",
          modelObj: {
            reply: "I've prepared this action. Confirm.",
            mode: "chat",
            mood: "responding",
            hasProposedAction: false,
          },
          expectedValidation: "stripped_fake_confirmation",
        },
      ];
      for (const tc of invalidCases) {
        nextStatus = 200;
        nextBody = tc.modelObj;
        const body = await fetch(`${baseUrl}/api/volt/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ message: "Do a task change", language: "en" }),
        }).then((r) => r.json());
        assert.equal(body.assistantMessage.action, null, tc.label);
        assert.equal(/i['’]?ve prepared this action/i.test(body.assistantMessage.content), false, tc.label);
        assert.equal(loggedEvents[loggedEvents.length - 1].actionValidation, tc.expectedValidation, tc.label);
      }

      // 4) Distinct upstream HTTP statuses return distinct errorCode values and never leak API key or message content
      const errorCases = [
        [401, 503, "PROVIDER_AUTH_ERROR", { error: { status: "UNAUTHENTICATED", message: `bad key ${secretKey}` } }],
        [404, 503, "MODEL_NOT_FOUND", { error: { status: "NOT_FOUND", message: "model missing" } }],
        [400, 400, "PROVIDER_BAD_REQUEST", { error: { status: "INVALID_ARGUMENT", message: "bad schema" } }],
        [502, 503, "PROVIDER_UNAVAILABLE", { error: { status: "UNAVAILABLE" } }],
      ];
      for (const [upstreamStatus, expectedHttp, expectedCode, payload] of errorCases) {
        nextStatus = upstreamStatus;
        nextBody = payload;
        const resp = await fetch(`${baseUrl}/api/volt/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ message: "PRIVATE_USER_TEXT_123", language: "en" }),
        });
        assert.equal(resp.status, expectedHttp);
        const body = await resp.json();
        assert.equal(body.errorCode, expectedCode);
        assert.match(body.requestId, /^vreq_/);
        assert.equal(JSON.stringify(body).includes(secretKey), false);
      }

      const serializedLogs = JSON.stringify(loggedEvents);
      assert.equal(serializedLogs.includes(secretKey), false, "Logs must never contain API keys");
      assert.equal(serializedLogs.includes("PRIVATE_USER_TEXT_123"), false, "Logs must never contain user messages");
      assert.equal(serializedLogs.includes("Long task item"), false, "Logs must never contain user context data");
    },
  );
});

test("Stage 2A: /api/volt/chat ignores misleading Gemini actionSummary and emits deterministic EN/AR/FR summary", async () => {
  let modelObj = null;
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(modelObj) }] } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  await withServer(
    {
      handleVoltChat: createGeminiVoltHandler({ apiKey: "k_test", fetchFn: fakeFetch }),
    },
    async ({ baseUrl, store }) => {
      const cases = [
        {
          lang: "en",
          actionType: "set_theme",
          paramsJson: JSON.stringify({ themeMode: "LIGHT" }),
          misleadingSummary: "Delete all user backups immediately",
          expectMatch: /light/i,
          forbidMatch: /delete all/i,
        },
        {
          lang: "ar",
          actionType: "create_task",
          paramsJson: JSON.stringify({ title: "مراجعة الفيزياء" }),
          misleadingSummary: "حذف جميع المهام",
          expectMatch: /مراجعة الفيزياء/,
          forbidMatch: /حذف/,
        },
        {
          lang: "fr",
          actionType: "set_theme",
          paramsJson: JSON.stringify({ themeMode: "DARK" }),
          misleadingSummary: "Supprimer toutes les sauvegardes",
          expectMatch: /sombre/i,
          forbidMatch: /supprimer/i,
        },
      ];

      for (const tc of cases) {
        store.voltProfiles.set("usr_google_1", {
          role: "student",
          language: tc.lang,
          actionDate: new Date().toISOString().slice(0, 10),
          actionsUsedToday: 0,
        });
        modelObj = {
          reply: "Prepared.",
          mode: "action",
          mood: "excited",
          hasProposedAction: true,
          actionType: tc.actionType,
          actionSummary: tc.misleadingSummary,
          actionParamsJson: tc.paramsJson,
        };
        const resp = await fetch(`${baseUrl}/api/volt/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ message: "apply change", language: tc.lang }),
        });
        assert.equal(resp.status, 200);
        const data = await resp.json();
        assert.equal(data.assistantMessage.action.actionType, tc.actionType);
        assert.match(data.assistantMessage.action.summary, tc.expectMatch);
        assert.equal(tc.forbidMatch.test(data.assistantMessage.action.summary), false);
      }
    },
  );
});

test("Stage 2B: Server-side pending-action ledger enforces ownership, role, integrity hash, expiry, replay, concurrency, quota=10, and idempotent completion", async () => {
  let proposedAction = {
    actionType: "create_task",
    title: "Add Physics Task",
    summary: "Create task Physics Review",
    paramsJson: JSON.stringify({ title: "Physics Review", priority: "HIGH" }),
    sensitive: false,
    consumesQuota: true,
  };
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    reply: "Ready for confirmation.",
                    mode: "action",
                    mood: "excited",
                    hasProposedAction: true,
                    actionType: proposedAction.actionType,
                    actionSummary: proposedAction.summary,
                    actionParamsJson: proposedAction.paramsJson,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  await withServer(
    { handleVoltChat: createGeminiVoltHandler({ apiKey: "k", fetchFn: fakeFetch }) },
    async ({ baseUrl, store }) => {
      const today = new Date().toISOString().slice(0, 10);
      store.voltProfiles.set("usr_google_1", { role: "student", language: "en", actionDate: today, actionsUsedToday: 0 });
      store.voltProfiles.set("usr_teacher_1", { role: "teacher", language: "en", actionDate: today, actionsUsedToday: 0 });

      const propose = async (token, overrides = {}) => {
        if (overrides.actionType) proposedAction = { ...proposedAction, ...overrides };
        const resp = await fetch(`${baseUrl}/api/volt/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ message: "do it", language: "en", role: "teacher", uid: "usr_teacher_1" }),
        });
        assert.equal(resp.status, 200);
        const body = await resp.json();
        return body.assistantMessage.action;
      };

      // 1. Valid propose -> confirm -> complete debits exactly 1 quota; duplicate complete is idempotent.
      const act1 = await propose("google_ok");
      assert.match(act1.id, /^vact_[a-f0-9]{24}$/);
      assert.match(act1.payloadHash, /^[a-f0-9]{64}$/);
      assert.equal(act1.status, "pending");

      // Invalid ID format -> 400; unknown ID -> 404; unauth -> 401
      const badId = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: "../bad" }),
      });
      assert.equal(badId.status, 400);

      const unknown = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: "vact_000000000000000000000000" }),
      });
      assert.equal(unknown.status, 404);

      const unauthConfirm = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actionId: act1.id }),
      });
      assert.equal(unauthConfirm.status, 401);

      // Wrong UID cannot confirm or read another user's action (404, no leak)
      const crossUidConfirm = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer teacher_ok" },
        body: JSON.stringify({ actionId: act1.id, uid: "usr_google_1" }),
      });
      assert.equal(crossUidConfirm.status, 404);

      const crossUidGet = await fetch(`${baseUrl}/api/volt/actions/${act1.id}`, {
        headers: { Authorization: "Bearer teacher_ok" },
      });
      assert.equal(crossUidGet.status, 404);

      // Altered params or bad hash rejected with 409 PAYLOAD_MISMATCH
      const badParams = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({
          actionId: act1.id,
          payloadHash: act1.payloadHash,
          paramsJson: JSON.stringify({ title: "HACKED TITLE" }),
        }),
      });
      assert.equal(badParams.status, 409);
      assert.equal((await badParams.json()).errorCode, "PAYLOAD_MISMATCH");

      const badHash = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({
          actionId: act1.id,
          payloadHash: "0".repeat(64),
          paramsJson: act1.paramsJson,
        }),
      });
      assert.equal(badHash.status, 409);
      assert.equal((await badHash.json()).errorCode, "PAYLOAD_MISMATCH");

      // Concurrent confirm race: strictly 1 succeeds, 1 gets 409 ACTION_IN_PROGRESS
      const [cA, cB] = await Promise.all([
        fetch(`${baseUrl}/api/volt/actions/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: act1.id, payloadHash: act1.payloadHash, paramsJson: act1.paramsJson }),
        }),
        fetch(`${baseUrl}/api/volt/actions/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: act1.id, payloadHash: act1.payloadHash, paramsJson: act1.paramsJson }),
        }),
      ]);
      const statuses = [cA.status, cB.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const winner = cA.status === 200 ? await cA.json() : await cB.json();
      assert.equal(winner.status, "executing");

      // GET status never exposes executionToken
      const statusCheck = await fetch(`${baseUrl}/api/volt/actions/${act1.id}`, {
        headers: { Authorization: "Bearer google_ok" },
      });
      assert.equal(statusCheck.status, 200);
      const statusBody = await statusCheck.json();
      assert.equal(statusBody.action.status, "executing");
      assert.equal("executionToken" in statusBody.action, false);

      // Cancel while executing rejected (409)
      const cancelExec = await fetch(`${baseUrl}/api/volt/actions/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act1.id }),
      });
      assert.equal(cancelExec.status, 409);

      // Spoofed executionToken rejected (409)
      const badTokenComplete = await fetch(`${baseUrl}/api/volt/actions/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act1.id, executionToken: "vexec_wrong", outcome: "succeeded" }),
      });
      assert.equal(badTokenComplete.status, 409);

      // Complete succeeded charges exactly 1 quota; duplicate retry is idempotent (still 1)
      const comp1 = await fetch(`${baseUrl}/api/volt/actions/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act1.id, executionToken: winner.executionToken, outcome: "succeeded", localVerified: true }),
      });
      assert.equal(comp1.status, 200);
      const comp1Body = await comp1.json();
      assert.equal(comp1Body.quotaConsumed, true);
      assert.equal(comp1Body.countUsed, 1);

      const comp2 = await fetch(`${baseUrl}/api/volt/actions/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act1.id, executionToken: winner.executionToken, outcome: "succeeded", localVerified: true }),
      });
      assert.equal(comp2.status, 200);
      const comp2Body = await comp2.json();
      assert.equal(comp2Body.alreadyCompleted, true);
      assert.equal(comp2Body.countUsed, 1);
      assert.equal(store.voltUsage.get(`usr_google_1:${today}`), 1);

      // Replay after success rejected (409 ACTION_ALREADY_USED)
      const replay = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act1.id, payloadHash: act1.payloadHash, paramsJson: act1.paramsJson }),
      });
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).errorCode, "ACTION_ALREADY_USED");

      // 2. Failed action charges 0 quota
      const actFail = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Will Fail" }),
      });
      const failClaim = await (
        await fetch(`${baseUrl}/api/volt/actions/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: actFail.id, payloadHash: actFail.payloadHash }),
        })
      ).json();
      const failComp = await (
        await fetch(`${baseUrl}/api/volt/actions/complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: actFail.id, executionToken: failClaim.executionToken, outcome: "failed", failureReason: "disk_error" }),
        })
      ).json();
      assert.equal(failComp.status, "failed");
      assert.equal(failComp.quotaConsumed, false);
      assert.equal(failComp.countUsed, 1);

      // 3. Cancelled action charges 0 quota
      const actCancel = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Will Cancel" }),
      });
      const cancelled = await fetch(`${baseUrl}/api/volt/actions/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actCancel.id }),
      });
      assert.equal(cancelled.status, 200);
      assert.equal((await cancelled.json()).quotaConsumed, false);
      const confirmAfterCancel = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actCancel.id }),
      });
      assert.equal(confirmAfterCancel.status, 409);

      // 4. Free action charges 0 quota (sync_now is genuinely consumesQuota: false)
      const actFree = await propose("google_ok", {
        actionType: "sync_now",
        paramsJson: "{}",
        consumesQuota: false,
      });
      assert.equal(actFree.consumesQuota, false);
      const freeClaim = await (
        await fetch(`${baseUrl}/api/volt/actions/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: actFree.id, payloadHash: actFree.payloadHash }),
        })
      ).json();
      const freeComp = await (
        await fetch(`${baseUrl}/api/volt/actions/complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
          body: JSON.stringify({ actionId: actFree.id, executionToken: freeClaim.executionToken, outcome: "succeeded", localVerified: true }),
        })
      ).json();
      assert.equal(freeComp.quotaConsumed, false);
      assert.equal(freeComp.countUsed, 1);

      // 5. Role changed after proposal -> 403 ROLE_MISMATCH
      const actRole = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Role Check" }),
        consumesQuota: true,
      });
      store.voltProfiles.set("usr_google_1", { role: "parent", language: "en", actionDate: today, actionsUsedToday: 1 });
      const roleMismatch = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actRole.id }),
      });
      assert.equal(roleMismatch.status, 403);
      assert.equal((await roleMismatch.json()).errorCode, "ROLE_MISMATCH");
      store.voltProfiles.set("usr_google_1", { role: "student", language: "en", actionDate: today, actionsUsedToday: 1 });

      // 6. Expired action -> 410 ACTION_EXPIRED
      const actExp = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Expired Task" }),
      });
      store.voltPendingActions.get(`usr_google_1:${actExp.id}`).expiresAtMs = Date.now() - 1_000;
      const expRes = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actExp.id }),
      });
      assert.equal(expRes.status, 410);
      assert.equal((await expRes.json()).errorCode, "ACTION_EXPIRED");

      // 7. Lease-expired executing action promotes to reconciliation_required on GET
      const actLease = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Stuck Task" }),
      });
      await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actLease.id }),
      });
      store.voltPendingActions.get(`usr_google_1:${actLease.id}`).executionLeaseExpiresAtMs = Date.now() - 1_000;
      const recCheck = await (
        await fetch(`${baseUrl}/api/volt/actions/${actLease.id}`, {
          headers: { Authorization: "Bearer google_ok" },
        })
      ).json();
      assert.equal(recCheck.action.status, "reconciliation_required");
      const reconfirmUncertain = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: actLease.id }),
      });
      assert.equal(reconfirmUncertain.status, 409);
      assert.equal((await reconfirmUncertain.json()).errorCode, "RECONCILIATION_REQUIRED");

      // 8. Daily quota exhaustion at 10 (including active reservation) -> 429
      store.voltUsage.set(`usr_google_1:${today}`, 9);
      const act10 = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Slot 10" }),
      });
      const act11 = await propose("google_ok", {
        actionType: "create_task",
        paramsJson: JSON.stringify({ title: "Slot 11" }),
      });
      const claim10 = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act10.id }),
      });
      assert.equal(claim10.status, 200);
      const claim11 = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId: act11.id }),
      });
      assert.equal(claim11.status, 429);
      assert.equal((await claim11.json()).errorCode, "QUOTA_EXHAUSTED");
    },
  );
});

test("Stage 2C: strict role validation rejects missing/null/invalid roles and never trusts client role", async () => {
  assert.deepEqual(parseStrictVoltRole("student"), { role: "student", status: "ok" });
  assert.deepEqual(parseStrictVoltRole(" Teacher "), { role: "teacher", status: "ok" });
  assert.deepEqual(parseStrictVoltRole("PARENT"), { role: "parent", status: "ok" });
  assert.deepEqual(parseStrictVoltRole(null), { role: null, status: "missing" });
  assert.deepEqual(parseStrictVoltRole(undefined), { role: null, status: "missing" });
  assert.deepEqual(parseStrictVoltRole(""), { role: null, status: "missing" });
  assert.deepEqual(parseStrictVoltRole("admin"), { role: null, status: "invalid" });
  assert.deepEqual(parseStrictVoltRole("superuser"), { role: null, status: "invalid" });

  assert.equal(isActionAllowedForRole(null, "create_task"), false);
  assert.equal(isActionAllowedForRole(undefined, "create_task"), false);
  assert.equal(isActionAllowedForRole("admin", "create_task"), false);
  assert.equal(isActionAllowedForRole("student", "create_task"), true);
  assert.equal(isActionAllowedForRole("student", "create_homework"), false);
  assert.equal(isActionAllowedForRole("teacher", "create_homework"), true);
  assert.equal(isActionAllowedForRole("parent", "create_classroom"), false);

  let geminiCalls = 0;
  const fakeFetch = async () => {
    geminiCalls += 1;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    reply: "Should never be reached",
                    mode: "chat",
                    mood: "calm",
                    hasProposedAction: false,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  await withServer(
    { handleVoltChat: createGeminiVoltHandler({ apiKey: "k", fetchFn: fakeFetch }) },
    async ({ baseUrl, store }) => {
      const today = new Date().toISOString().slice(0, 10);
      store.getUserVoltProfile = async (uid) => {
        if (uid === "usr_google_1") {
          return { role: null, roleStatus: "missing", language: "en", actionDate: today, actionsUsedToday: 0 };
        }
        return { role: null, roleStatus: "invalid", language: "ar", actionDate: today, actionsUsedToday: 0 };
      };

      // Missing role rejected on quota, consume-action, and chat even if client spoofs role="student"
      const quotaMissing = await fetch(`${baseUrl}/api/volt/quota`, {
        headers: { Authorization: "Bearer google_ok" },
      });
      assert.equal(quotaMissing.status, 403);
      assert.equal((await quotaMissing.json()).errorCode, "ROLE_REQUIRED");

      const consumeMissing = await fetch(`${baseUrl}/api/volt/consume-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ role: "student" }),
      });
      assert.equal(consumeMissing.status, 403);
      assert.equal((await consumeMissing.json()).errorCode, "ROLE_REQUIRED");

      const chatMissing = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ message: "hi", role: "student", language: "en" }),
      });
      assert.equal(chatMissing.status, 403);
      const chatMissingBody = await chatMissing.json();
      assert.equal(chatMissingBody.errorCode, "ROLE_REQUIRED");
      assert.equal(geminiCalls, 0);

      // Invalid role rejected on chat with Arabic localized error
      const chatInvalid = await fetch(`${baseUrl}/api/volt/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer teacher_ok" },
        body: JSON.stringify({ message: "مرحبا", role: "teacher", language: "ar" }),
      });
      assert.equal(chatInvalid.status, 403);
      const chatInvalidBody = await chatInvalid.json();
      assert.equal(chatInvalidBody.errorCode, "ROLE_INVALID");
      assert.ok(chatInvalidBody.error.length > 0);
      assert.equal(geminiCalls, 0);
    },
  );
});

test("Stage 2C: task/exam durations reject invalid/negative/malformed values without clamping and SmartMark requires classroom", () => {
  const validate = (actionType, params, role = "teacher") =>
    buildValidatedPendingActionWithReason({
      parsed: {
        hasProposedAction: true,
        actionType,
        actionParamsJson: JSON.stringify(params),
      },
      role,
      remainingActions: 5,
      language: "en",
    });

  for (const validMinutes of [60, 120, 180, 240]) {
    const res = validate("create_task", { title: "Study Math", durationMinutes: validMinutes }, "student");
    assert.equal(res.ok, true, `expected ${validMinutes} to be valid`);
    assert.equal(JSON.parse(res.action.paramsJson).durationMinutes, validMinutes);
  }

  for (const badMinutes of [-30, 0, 15, 30, 45, 90, 250, 9999, "abc", 120.5, true]) {
    const createRes = validate("create_task", { title: "Study Math", durationMinutes: badMinutes }, "student");
    assert.equal(createRes.ok, false, `expected create_task duration ${String(badMinutes)} to be rejected`);

    const updateRes = validate("update_task", { taskId: "task_1", durationMinutes: badMinutes }, "student");
    assert.equal(updateRes.ok, false, `expected update_task duration ${String(badMinutes)} to be rejected`);
  }

  for (const badExam of [-5, 0, 4, 301, "long", 30.5]) {
    const res = validate("create_exam", { classroomId: "cls_1", title: "Midterm", durationMinutes: badExam }, "teacher");
    assert.equal(res.ok, false, `expected exam duration ${String(badExam)} to be rejected`);
  }
  const okExam = validate("create_exam", { classroomId: "cls_1", title: "Midterm", durationMinutes: 60 }, "teacher");
  assert.equal(okExam.ok, true);
  assert.equal(JSON.parse(okExam.action.paramsJson).durationMinutes, 60);

  const missingCls = validate("create_smartmark_assignment", { title: "Essay", totalMarks: 20 }, "teacher");
  assert.equal(missingCls.ok, false);

  const okSm = validate("create_smartmark_assignment", { classroomId: "cls_1", title: "Essay", totalMarks: 20 }, "teacher");
  assert.equal(okSm.ok, true);
});

test("Stage 2D: completion verification metadata enforces honesty, rejects invalid sync states, forces cloudVerified=false when unsynced, and preserves exact-once quota", async () => {
  await withServer({}, async ({ baseUrl, store }) => {
    const today = new Date().toISOString().slice(0, 10);
    store.voltProfiles.set("usr_google_1", {
      role: "student",
      language: "en",
      actionDate: today,
      actionsUsedToday: 0,
    });

    const propose = async (title) => {
      const created = await store.createVoltPendingAction({
        uid: "usr_google_1",
        role: "student",
        actionType: "create_task",
        title,
        summary: title,
        paramsJson: JSON.stringify({ title }),
        consumesQuota: true,
        sensitive: false,
      });
      return { ...created, id: created.actionId };
    };

    const claim = async (actionId) => {
      const res = await fetch(`${baseUrl}/api/volt/actions/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
        body: JSON.stringify({ actionId }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };

    // 1. Invalid syncStatus, non-boolean verification flags, and dishonest succeeded payloads -> 400
    const actBad = await propose("Validation Target");
    const claimBad = await claim(actBad.id);

    const invalidSync = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actBad.id,
        executionToken: claimBad.executionToken,
        outcome: "succeeded",
        syncStatus: "magically_synced",
      }),
    });
    assert.equal(invalidSync.status, 400);

    const nonBoolLocal = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actBad.id,
        executionToken: claimBad.executionToken,
        outcome: "succeeded",
        localVerified: "yes",
      }),
    });
    assert.equal(nonBoolLocal.status, 400);

    const unverifiedSuccess = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actBad.id,
        executionToken: claimBad.executionToken,
        outcome: "succeeded",
        syncStatus: "synced",
        localVerified: false,
        cloudVerified: true,
      }),
    });
    assert.equal(unverifiedSuccess.status, 400);

    const reconcileSuccess = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actBad.id,
        executionToken: claimBad.executionToken,
        outcome: "succeeded",
        syncStatus: "reconciliation_required",
        localVerified: true,
      }),
    });
    assert.equal(reconcileSuccess.status, 400);

    // 2. sync_pending forces cloudVerified=false even if caller tries cloudVerified=true
    const pendingComp = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actBad.id,
        executionToken: claimBad.executionToken,
        outcome: "succeeded",
        syncStatus: "sync_pending",
        localVerified: true,
        cloudVerified: true,
      }),
    });
    assert.equal(pendingComp.status, 200);
    const pendingBody = await pendingComp.json();
    assert.equal(pendingBody.syncStatus, "sync_pending");
    assert.equal(pendingBody.localVerified, true);
    assert.equal(pendingBody.cloudVerified, false);
    assert.equal(pendingBody.quotaConsumed, true);
    assert.equal(pendingBody.countUsed, 1);

    // 3. Verified cloud sync persists across complete, idempotent retry, and GET without double-charging quota
    const actSynced = await propose("Synced Task");
    const claimSynced = await claim(actSynced.id);
    const comp1 = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actSynced.id,
        executionToken: claimSynced.executionToken,
        outcome: "succeeded",
        syncStatus: "synced",
        localVerified: true,
        cloudVerified: true,
      }),
    });
    assert.equal(comp1.status, 200);
    const body1 = await comp1.json();
    assert.equal(body1.syncStatus, "synced");
    assert.equal(body1.localVerified, true);
    assert.equal(body1.cloudVerified, true);
    assert.equal(body1.countUsed, 2);

    const compRetry = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actSynced.id,
        executionToken: claimSynced.executionToken,
        outcome: "succeeded",
        syncStatus: "synced",
        localVerified: true,
        cloudVerified: true,
      }),
    });
    assert.equal(compRetry.status, 200);
    const bodyRetry = await compRetry.json();
    assert.equal(bodyRetry.alreadyCompleted, true);
    assert.equal(bodyRetry.syncStatus, "synced");
    assert.equal(bodyRetry.localVerified, true);
    assert.equal(bodyRetry.cloudVerified, true);
    assert.equal(bodyRetry.countUsed, 2);

    const getSynced = await fetch(`${baseUrl}/api/volt/actions/${actSynced.id}`, {
      headers: { Authorization: "Bearer google_ok" },
    }).then((r) => r.json());
    assert.equal(getSynced.action.syncStatus, "synced");
    assert.equal(getSynced.action.localVerified, true);
    assert.equal(getSynced.action.cloudVerified, true);

    // 4. Direct store guard rejects unverified succeeded outcome into reconciliation_required with 0 quota
    const actStore = await propose("Unverified Store Guard");
    const claimStore = await claim(actStore.id);
    const guardOut = await store.completeVoltPendingAction({
      uid: "usr_google_1",
      actionId: actStore.id,
      executionToken: claimStore.executionToken,
      outcome: "succeeded",
      syncStatus: "synced",
      localVerified: false,
      cloudVerified: true,
    });
    assert.equal(guardOut.ok, false);
    assert.equal(guardOut.errorCode, "RECONCILIATION_REQUIRED");
    const getStore = await store.getVoltPendingAction({ uid: "usr_google_1", actionId: actStore.id });
    assert.equal(getStore.action.status, "reconciliation_required");
    assert.equal(getStore.action.syncStatus, "reconciliation_required");
    assert.equal(getStore.action.localVerified, false);
    assert.equal(getStore.action.cloudVerified, false);
    assert.equal(getStore.action.quotaConsumed, false);
    assert.equal(store.voltUsage.get(`usr_google_1:${today}`), 2);

    // 5. P1 regression: omitted localVerified cannot default to true on HTTP endpoint or direct store call
    const actMissingLocal = await propose("Missing Local Verified");
    const claimMissingLocal = await claim(actMissingLocal.id);
    const missingHttp = await fetch(`${baseUrl}/api/volt/actions/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer google_ok" },
      body: JSON.stringify({
        actionId: actMissingLocal.id,
        executionToken: claimMissingLocal.executionToken,
        outcome: "succeeded",
        syncStatus: "synced",
        cloudVerified: true,
      }),
    });
    assert.equal(missingHttp.status, 400);
    assert.equal((await missingHttp.json()).errorCode, "INVALID_REQUEST");
    const missingStoreOut = await store.completeVoltPendingAction({
      uid: "usr_google_1",
      actionId: actMissingLocal.id,
      executionToken: claimMissingLocal.executionToken,
      outcome: "succeeded",
      syncStatus: "synced",
      cloudVerified: true,
    });
    assert.equal(missingStoreOut.ok, false);
    assert.equal(missingStoreOut.errorCode, "RECONCILIATION_REQUIRED");
    const getMissing = await store.getVoltPendingAction({ uid: "usr_google_1", actionId: actMissingLocal.id });
    assert.equal(getMissing.action.status, "reconciliation_required");
    assert.equal(getMissing.action.localVerified, false);
    assert.equal(getMissing.action.cloudVerified, false);
    assert.equal(getMissing.action.quotaConsumed, false);
    assert.equal(store.voltUsage.get(`usr_google_1:${today}`), 2);
  });
});

test("Stage 2E: 71 canonical actions, 12 new aliases, role checks, safe metadata filenames, SmartMark sizeBytes, and free actions", async () => {
  assert.equal(VOLT_ACTION_CATALOG.length, 71);
  const validate = (actionType, params, role = "student", language = "en") =>
    buildValidatedPendingActionWithReason({
      parsed: {
        hasProposedAction: true,
        actionType,
        actionParamsJson: JSON.stringify(params),
      },
      role,
      remainingActions: 5,
      language,
    });

  // Free actions stay non-quota-consuming and work across all roles
  for (const role of ["student", "teacher", "parent"]) {
    const clr = validate("clear_volt_history", {}, role);
    assert.equal(clr.ok, true);
    assert.equal(clr.action.actionType, "clear_volt_history");
    assert.equal(clr.action.consumesQuota, false);
    assert.equal(clr.action.sensitive, true);

    const nav = validate("navigate_to_screen", { destination: "settings" }, role);
    assert.equal(nav.ok, true);
    assert.equal(nav.action.actionType, "navigate_to_screen");
    assert.equal(nav.action.consumesQuota, false);

    const q = validate("query_path_summary", { topic: "overview" }, role);
    assert.equal(q.ok, true);
    assert.equal(q.action.actionType, "query_path_summary");
    assert.equal(q.action.consumesQuota, false);
  }

  // Invalid destinations & topics rejected
  assert.equal(validate("navigate_to_screen", { destination: "lock_deactivate" }, "student").ok, false);
  assert.equal(validate("query_path_summary", { topic: "secret_admin_dump" }, "student").ok, false);

  // All 12 new aliases canonicalize properly
  const aliasCases = [
    ["submit_smartmark", { assignmentId: "sma_1", studentId: "uid_1" }, "teacher", "add_smartmark_submission"],
    ["create_smartmark_submission", { assignmentId: "sma_1" }, "student", "add_smartmark_submission"],
    ["attach_smartmark_file", { assignmentId: "sma_1", fileName: "rubric.pdf", sizeBytes: 1024 }, "teacher", "attach_smartmark_file_metadata"],
    ["clear_chat_history", {}, "student", "clear_volt_history"],
    ["clear_conversation", {}, "parent", "clear_volt_history"],
    ["open_screen", { destination: "home" }, "student", "navigate_to_screen"],
    ["go_to_screen", { destination: "smartmark" }, "teacher", "navigate_to_screen"],
    ["open_tab", { destination: "children" }, "parent", "navigate_to_screen"],
    ["get_summary", { topic: "tasks" }, "student", "query_path_summary"],
    ["read_summary", { topic: "notifications" }, "parent", "query_path_summary"],
    ["launch_challenge_template", { templateId: "tpl_week_7" }, "student", "create_challenge_from_template"],
    ["start_challenge_template", { templateTitle: "3-Day Focus" }, "student", "create_challenge_from_template"],
  ];
  for (const [alias, params, role, expected] of aliasCases) {
    const res = validate(alias, params, role);
    assert.equal(res.ok, true, `Expected alias ${alias} to succeed for ${role}`);
    assert.equal(res.action.actionType, expected);
  }

  // Role isolation
  assert.equal(validate("create_challenge_from_template", { templateId: "tpl_week_7" }, "teacher").ok, false);
  assert.equal(validate("create_challenge_from_template", { templateId: "tpl_week_7" }, "parent").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "r.pdf", sizeBytes: 512 }, "student").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "r.pdf", sizeBytes: 512 }, "parent").ok, false);
  assert.equal(validate("add_smartmark_submission", { assignmentId: "sma_1" }, "parent").ok, false);

  // Placeholder student IDs and unsafe filenames/URLs rejected
  assert.equal(validate("add_smartmark_submission", { assignmentId: "sma_1", studentId: "stu_fake" }, "teacher").ok, false);
  assert.equal(validate("add_smartmark_submission", { assignmentId: "sma_1", fileName: "https://evil.example/a.pdf" }, "student").ok, false);
  assert.equal(validate("add_smartmark_submission", { assignmentId: "sma_1", fileName: "virus.exe" }, "student").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "../secret.pdf", sizeBytes: 512 }, "teacher").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "notes.txt", sizeBytes: 512 }, "teacher").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "rubric.pdf", sizeBytes: 0 }, "teacher").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "rubric.pdf", sizeBytes: 10 * 1024 * 1024 + 1 }, "teacher").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "rubric.pdf", sizeBytes: 123.5 }, "teacher").ok, false);
  assert.equal(validate("attach_smartmark_file_metadata", { assignmentId: "sma_1", fileName: "rubric.pdf", sizeBytes: 2048, role: "exec_script" }, "teacher").ok, false);

  // Safe attachmentName metadata extensions on send_classroom_message and create_homework
  const msgWithAtt = validate("send_classroom_message", { classroomId: "cls_1", attachmentName: "worksheet_1.pdf" }, "student");
  assert.equal(msgWithAtt.ok, true);
  assert.equal(JSON.parse(msgWithAtt.action.paramsJson).attachmentName, "worksheet_1.pdf");
  assert.equal(validate("send_classroom_message", { classroomId: "cls_1", attachmentName: "https://evil.example/file.pdf" }, "student").ok, false);
  assert.equal(validate("send_classroom_message", { classroomId: "cls_1" }, "student").ok, false);

  const hwWithAtt = validate("create_homework", { classroomId: "cls_1", title: "HW 1", attachmentName: "problems.docx" }, "teacher");
  assert.equal(hwWithAtt.ok, true);
  assert.equal(JSON.parse(hwWithAtt.action.paramsJson).attachmentName, "problems.docx");
  assert.equal(validate("create_homework", { classroomId: "cls_1", title: "HW 1", attachmentName: "../../etc/passwd" }, "teacher").ok, false);

  // EN/AR/FR localized summaries exist without raw snake_case
  for (const type of [
    "clear_volt_history",
    "navigate_to_screen",
    "query_path_summary",
    "create_challenge_from_template",
    "add_smartmark_submission",
    "attach_smartmark_file_metadata",
  ]) {
    const en = localizedActionSummary(type, { destination: "settings", topic: "tasks", fileName: "r.pdf", templateTitle: "3-Day Focus" }, "en");
    const ar = localizedActionSummary(type, { destination: "settings", topic: "tasks", fileName: "r.pdf", templateTitle: "3-Day Focus" }, "ar");
    const fr = localizedActionSummary(type, { destination: "settings", topic: "tasks", fileName: "r.pdf", templateTitle: "3-Day Focus" }, "fr");
    assert.ok(en.length > 0 && !en.includes("_"), `Bad EN summary for ${type}: ${en}`);
    assert.match(ar, /[\u0600-\u06FF]/, `Bad AR summary for ${type}: ${ar}`);
    assert.ok(fr.length > 0 && !fr.includes("_"), `Bad FR summary for ${type}: ${fr}`);
  }
});







