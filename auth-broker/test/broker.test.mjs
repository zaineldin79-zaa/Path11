import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrokerServer } from "../src/broker.ts";

function createMemoryStore() {
  const usernames = new Map(); // lower -> uid
  const creds = new Map(); // uid -> record
  const emailHashes = new Map(); // hash -> uid
  const resets = new Map(); // tokenHash -> record
  const voltUsage = new Map(); // `${uid}:${date}` -> countUsed
  const awardedKeys = new Set(); // `${sourceType}:${sourceId}:${studentId}`
  const bonusAwarded = new Set(); // `${sourceType}:${sourceId}`
  const parentLinks = new Map(); // `plink_${parentId}_${studentId}` -> "active"|"revoked"

  return {
    usernames,
    creds,
    resets,
    voltUsage,
    parentLinks,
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
    allowedOrigins: options?.allowedOrigins ?? ["https://allowed.path.app"],
    resetUrlBase: "https://path.app/reset",
    diagnostic: options?.diagnostic,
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

test("Diagnostic endpoint is disabled by default, requires strong Bearer token, and reports sanitized status", async () => {
  const expectedDb = "ai-studio-android-path10-c9ce8a4e-c7d5-4125-9e19-4d1eff160499";
  const strongToken = "diag_test_token_0123456789_abcdef";

  // Disabled when DIAGNOSTIC_TOKEN is unset
  await withServer({}, async ({ baseUrl }) => {
    const r = await fetch(`${baseUrl}/diag/firebase`);
    assert.equal(r.status, 404);
  });

  // Disabled when token is too short
  await withServer(
    {
      diagnostic: {
        token: "too_short",
        databaseId: expectedDb,
        firebaseAdminInitialized: true,
        probeFirestore: async () => {},
      },
    },
    async ({ baseUrl }) => {
      const r = await fetch(`${baseUrl}/diag/firebase`, {
        headers: { Authorization: "Bearer too_short" },
      });
      assert.equal(r.status, 404);
    },
  );

  // Enforces Bearer auth and returns sanitized probe status without leaking secrets/tokens
  let probeCalls = 0;
  await withServer(
    {
      diagnostic: {
        token: strongToken,
        databaseId: expectedDb,
        firebaseAdminInitialized: true,
        probeFirestore: async () => {
          probeCalls += 1;
        },
      },
    },
    async ({ baseUrl }) => {
      const noAuth = await fetch(`${baseUrl}/diag/firebase`);
      assert.equal(noAuth.status, 401);
      const badAuth = await fetch(`${baseUrl}/diag/firebase`, {
        headers: { Authorization: "Bearer wrong_token_0123456789_abcdef" },
      });
      assert.equal(badAuth.status, 401);
      assert.equal(probeCalls, 0);

      const okRes = await fetch(`${baseUrl}/diag/firebase`, {
        headers: { Authorization: `Bearer ${strongToken}` },
      });
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assert.equal(rawText.includes(strongToken), false);
      assert.equal(rawText.includes("custom_tok_"), false);
      const body = JSON.parse(rawText);
      assert.equal(body.ok, true);
      assert.equal(body.firebaseAdminInitialized, true);
      assert.equal(body.customTokenSigningOk, true);
      assert.equal(body.firestoreConnected, true);
      assert.equal(body.databaseId, expectedDb);
      assert.equal(body.databaseMatchesExpected, true);
      assert.equal(body.readOnlyProbe, "no_writes_no_user_data");
      assert.equal(probeCalls, 1);
    },
  );

  // Reports sanitized errorCode on Firestore failure with 503
  await withServer(
    {
      diagnostic: {
        token: strongToken,
        databaseId: expectedDb,
        firebaseAdminInitialized: true,
        probeFirestore: async () => {
          const err = new Error("secret private key detail must never leak");
          err.code = "PERMISSION_DENIED";
          throw err;
        },
      },
    },
    async ({ baseUrl }) => {
      const failRes = await fetch(`${baseUrl}/diag/firebase`, {
        headers: { Authorization: `Bearer ${strongToken}` },
      });
      assert.equal(failRes.status, 503);
      const rawText = await failRes.text();
      assert.equal(rawText.includes("secret private key"), false);
      const body = JSON.parse(rawText);
      assert.equal(body.ok, false);
      assert.equal(body.firestoreConnected, false);
      assert.equal(body.firestoreErrorCode, "PERMISSION_DENIED");
    },
  );
});

