import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrokerServer } from "../src/broker.ts";
import { createGeminiVoltHandler, DEFAULT_VOLT_GEMINI_MODEL } from "../src/volt.ts";
import { VOLT_ACTION_CATALOG, localizedActionSummary } from "../src/voltActions.ts";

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

  return {
    usernames,
    creds,
    resets,
    voltUsage,
    parentLinks,
    voltProfiles,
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

test("Arabic & mixed-language VOLT audit: all 65 action summaries, theme/language normalization, Arabic errors, and Arabic attachment filename preservation", async () => {
  assert.equal(VOLT_ACTION_CATALOG.length, 65);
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



