import { createRequire } from "node:module";
import { test, before, after, beforeEach } from "node:test";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_student";
const BOB_UID = "bob_teacher";
const CAROL_UID = "carol_parent";
const DAVE_UID = "dave_other";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function pastDate(ms = 2000) {
  return new Date(Date.now() - ms);
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Server-only authCredentials, passwordResetTokens, and authRateLimits are locked from all clients", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore();
    await admin.collection("authCredentials").doc(ALICE_UID).set({
      passwordHash: "salt:hash",
      usernameLower: "alice",
    });
    await admin.collection("passwordResetTokens").doc("hash123").set({
      uid: ALICE_UID,
    });
    await admin.collection("authRateLimits").doc("login_ip").set({
      count: 1,
    });
  });

  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const unauth = testEnv.unauthenticatedContext().firestore();

  await assertFails(alice.collection("authCredentials").doc(ALICE_UID).get());
  await assertFails(alice.collection("authCredentials").doc(ALICE_UID).set({ passwordHash: "x" }));
  await assertFails(unauth.collection("authCredentials").doc(ALICE_UID).get());
  await assertFails(alice.collection("passwordResetTokens").doc("hash123").get());
  await assertFails(alice.collection("authRateLimits").doc("login_ip").get());
});

test("Atomic username registry: owner creates once, no overwrite, no listing", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const unauth = testEnv.unauthenticatedContext().firestore();

  await assertSucceeds(
    alice.collection("usernames").doc("alice99").set({
      uid: ALICE_UID,
      username: "Alice99",
      createdAt: pastDate(),
    })
  );

  // Public availability check by exact ID succeeds (no PII)
  await assertSucceeds(unauth.collection("usernames").doc("alice99").get());
  // Listing usernames to scrape accounts is forbidden
  await assertFails(alice.collection("usernames").get());
  // Duplicate claim or overwrite by another user fails
  await assertFails(
    dave.collection("usernames").doc("alice99").set({
      uid: DAVE_UID,
      username: "alice99",
      createdAt: pastDate(),
    })
  );
  // Spoofing another UID fails
  await assertFails(
    dave.collection("usernames").doc("dave99").set({
      uid: ALICE_UID,
      username: "dave99",
      createdAt: pastDate(),
    })
  );
});

test("Private user profile blocks client score/streak/auth-flag tampering while allowing legitimate updates", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const created = pastDate(10000);

  // Cannot create profile with inflated points, streak, or hasPassword=true
  await assertFails(
    alice.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      username: "alice99",
      pathPoints: 5000,
      streakDays: 0,
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      username: "alice99",
      hasPassword: true,
      authProviders: ["password"],
      createdAt: created,
      updatedAt: created,
    })
  );

  // Legitimate initial create (default 0 points/streak, Google provider)
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      username: "alice99",
      fullName: "Alice Student",
      role: "STUDENT",
      language: "EN",
      onboardingCompleted: true,
      pathPoints: 0,
      streakDays: 0,
      authProviders: ["google.com"],
      hasPassword: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Cross-user read & listing denied
  await assertFails(dave.collection("users").doc(ALICE_UID).get());
  await assertFails(dave.collection("users").get());
  // Role cannot change once onboardingCompleted == true
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({
      role: "TEACHER",
      updatedAt: pastDate(),
    })
  );
  // Direct mutation of trusted points, streak, authProviders, hasPassword denied
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ pathPoints: 999, updatedAt: pastDate() })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ streakDays: 99, updatedAt: pastDate() })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ hasPassword: true, updatedAt: pastDate() })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ authProviders: ["password"], updatedAt: pastDate() })
  );
  // Valid partial update succeeds
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).update({
      fullName: "Alice M.",
      updatedAt: pastDate(),
    })
  );
  // Reject unknown ghost field and future timestamp
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ isAdmin: true, updatedAt: pastDate() })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).update({ fullName: "Future", updatedAt: new Date(Date.now() + 120000) })
  );

  // Public profile blocks inflated create points, role switching after onboarding, and point mutation
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("publicProfile").doc("main").set({
      userId: ALICE_UID,
      username: "alice99",
      fullName: "Alice M.",
      role: "STUDENT",
      pathPoints: 500,
      streakDays: 0,
      updatedAt: pastDate(),
    })
  );
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("publicProfile").doc("main").set({
      userId: ALICE_UID,
      username: "alice99",
      fullName: "Alice M.",
      role: "STUDENT",
      pathPoints: 0,
      streakDays: 0,
      profileVisibility: "friends",
      allowFriendRequests: true,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("publicProfile").doc("main").update({
      pathPoints: 100,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("publicProfile").doc("main").update({
      role: "TEACHER",
      updatedAt: pastDate(),
    })
  );
  await assertSucceeds(
    dave.collection("users").doc(ALICE_UID).collection("publicProfile").doc("main").get()
  );
});

test("Planner tasks allowed for owner; VOLT usage, VOLT events, and achievements are server-only", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const now = pastDate(5000);

  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("tasks").doc("tsk_1").set({
      userId: ALICE_UID,
      title: "Study Calculus",
      subject: "Math",
      scheduledDate: "2026-12-23",
      durationMinutes: 45,
      isRequired: true,
      completed: false,
      onSchedule: true,
      notes: "Chapter 4",
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertSucceeds(alice.collection("users").doc(ALICE_UID).collection("tasks").get());
  await assertFails(dave.collection("users").doc(ALICE_UID).collection("tasks").get());

  // Seed server-written VOLT usage & achievement
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore();
    await admin.collection("users").doc(ALICE_UID).collection("voltActionUsage").doc("2026-12-23").set({
      userId: ALICE_UID,
      date: "2026-12-23",
      countUsed: 10,
      limit: 10,
      updatedAt: now,
    });
    await admin.collection("users").doc(ALICE_UID).collection("achievements").doc("ach_1").set({
      userId: ALICE_UID,
      key: "points_100",
      unlocked: true,
    });
  });

  // Owner can read server-managed VOLT usage and achievements, NEVER write/reset them
  await assertSucceeds(alice.collection("users").doc(ALICE_UID).collection("voltActionUsage").doc("2026-12-23").get());
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("voltActionUsage").doc("2026-12-24").set({
      userId: ALICE_UID,
      date: "2026-12-24",
      countUsed: 0,
      limit: 10,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("voltActionUsage").doc("2026-12-23").update({
      countUsed: 1,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("voltUsageEvents").doc("evt_1").set({
      userId: ALICE_UID,
      actionType: "fake",
    })
  );
  await assertSucceeds(alice.collection("users").doc(ALICE_UID).collection("achievements").doc("ach_1").get());
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("achievements").doc("ach_2").set({
      userId: ALICE_UID,
      key: "streak_7",
      unlocked: true,
    })
  );
});

test("Freedom rewards enforce bounds and preserve createdAt immutability", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = pastDate(5000);
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("freedomRewards").doc("fr_bad").set({
      userId: ALICE_UID,
      date: "2026-12-23",
      unlockedMinutes: 9999,
      claimed: false,
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertSucceeds(
    alice.collection("users").doc(ALICE_UID).collection("freedomRewards").doc("fr_1").set({
      userId: ALICE_UID,
      date: "2026-12-23",
      unlockedMinutes: 30,
      claimed: false,
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertFails(
    alice.collection("users").doc(ALICE_UID).collection("freedomRewards").doc("fr_1").update({
      createdAt: pastDate(1000),
      updatedAt: pastDate(),
    })
  );
});

test("Parent invitations: only intended student can accept/reject; parent can only revoke; unrelated denied", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const carol = testEnv.authenticatedContext(CAROL_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const created = pastDate(5000);
  const futureExpiry = Date.now() + 24 * 60 * 60 * 1000;

  // Register Alice's username so invite resolution binds strictly to ALICE_UID
  await assertSucceeds(
    alice.collection("usernames").doc("alice99").set({
      uid: ALICE_UID,
      username: "alice99",
      createdAt: created,
    })
  );

  // Carol (parent) creates pending invitation targeting alice99
  await assertSucceeds(
    carol.collection("parentInvitations").doc("INV123").set({
      targetId: CAROL_UID,
      code: "INV123",
      createdByUserId: CAROL_UID,
      revoked: false,
      studentUsername: "alice99",
      expiresAt: futureExpiry,
      status: "pending",
      createdAt: created,
    })
  );

  // Parent logs matching 'invited' audit with inviteCode -> succeeds
  await assertSucceeds(
    carol.collection("parentConnectionAudit").doc("pca_inv_1").set({
      parentId: CAROL_UID,
      studentId: "alice99",
      action: "invited",
      inviteCode: "INV123",
      note: "24h code generated",
      createdAt: created,
    })
  );

  // Parent CANNOT fabricate audit for unrelated student/parent
  await assertFails(
    dave.collection("parentConnectionAudit").doc("pca_fake").set({
      parentId: CAROL_UID,
      studentId: ALICE_UID,
      action: "approved",
      note: "spoof",
      createdAt: created,
    })
  );

  // Unrelated user Dave CANNOT read or accept/reject Alice's invitation
  await assertFails(dave.collection("parentInvitations").doc("INV123").get());
  await assertFails(
    dave.collection("parentInvitations").doc("INV123").update({ status: "accepted", revoked: true })
  );
  await assertFails(
    dave.collection("parentInvitations").doc("INV123").update({ status: "rejected", revoked: true })
  );

  // Parent CANNOT accept own invitation
  await assertFails(
    carol.collection("parentInvitations").doc("INV123").update({ status: "accepted", revoked: true })
  );

  // Intended student Alice CAN read invitation
  await assertSucceeds(alice.collection("parentInvitations").doc("INV123").get());

  // Non-deterministic link ID denied even with valid invite
  const badBatch = alice.batch();
  badBatch.set(alice.collection("parentLinks").doc("plink_random"), {
    parentId: CAROL_UID,
    studentId: ALICE_UID,
    participantUids: [CAROL_UID, ALICE_UID],
    studentName: "Alice",
    studentUsername: "alice99",
    inviteCode: "INV123",
    status: "active",
    createdAt: created,
    updatedAt: created,
  });
  badBatch.update(alice.collection("parentInvitations").doc("INV123"), {
    status: "accepted",
    revoked: true,
  });
  await assertFails(badBatch.commit());

  // Student CANNOT create active link without accepting invite in same batch
  await assertFails(
    alice.collection("parentLinks").doc(`plink_${CAROL_UID}_${ALICE_UID}`).set({
      parentId: CAROL_UID,
      studentId: ALICE_UID,
      participantUids: [CAROL_UID, ALICE_UID],
      studentName: "Alice",
      studentUsername: "alice99",
      status: "active",
      createdAt: created,
      updatedAt: created,
    })
  );

  // Legitimate atomic batch: accept invite + create deterministic link + log approved audit
  const okBatch = alice.batch();
  const detLinkId = `plink_${CAROL_UID}_${ALICE_UID}`;
  okBatch.set(alice.collection("parentLinks").doc(detLinkId), {
    parentId: CAROL_UID,
    studentId: ALICE_UID,
    participantUids: [CAROL_UID, ALICE_UID],
    studentName: "Alice",
    studentUsername: "alice99",
    inviteCode: "INV123",
    status: "active",
    createdAt: created,
    updatedAt: created,
  });
  okBatch.update(alice.collection("parentInvitations").doc("INV123"), {
    status: "accepted",
    revoked: true,
  });
  okBatch.set(alice.collection("parentConnectionAudit").doc("pca_app_1"), {
    parentId: CAROL_UID,
    studentId: ALICE_UID,
    action: "approved",
    note: "Student approved parent link",
    createdAt: created,
  });
  await assertSucceeds(okBatch.commit());

  // Accepted invite cannot be modified again or deleted
  await assertFails(
    carol.collection("parentInvitations").doc("INV123").update({ status: "pending", revoked: false })
  );
  await assertFails(carol.collection("parentInvitations").doc("INV123").delete());

  // Revocation allowed; reopening revoked link and deleting link DENIED
  await assertSucceeds(
    carol.collection("parentLinks").doc(detLinkId).update({ status: "revoked", updatedAt: pastDate() })
  );
  await assertFails(
    alice.collection("parentLinks").doc(detLinkId).update({ status: "active", updatedAt: pastDate() })
  );
  await assertFails(alice.collection("parentLinks").doc(detLinkId).delete());
});

test("Parent monitoring records block client fabrication and enforce active link on reads/acks", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const carol = testEnv.authenticatedContext(CAROL_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const now = pastDate(5000);
  const detLinkId = `plink_${CAROL_UID}_${ALICE_UID}`;

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore();
    await admin.collection("parentLinks").doc(detLinkId).set({
      parentId: CAROL_UID,
      studentId: ALICE_UID,
      participantUids: [CAROL_UID, ALICE_UID],
      studentName: "Alice",
      studentUsername: "alice99",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await admin.collection("parentLowMarkAlerts").doc("alert_1").set({
      studentId: ALICE_UID,
      parentUids: [CAROL_UID],
      studentName: "Alice",
      assessmentTitle: "Quiz 1",
      scorePercent: 40,
      acknowledged: false,
      updatedAt: now,
    });
    await admin.collection("parentWeeklyReports").doc("pwr_1").set({
      studentId: ALICE_UID,
      parentUids: [CAROL_UID],
      weekStartDate: "2026-12-17",
      weekEndDate: "2026-12-23",
      totalFocusMinutes: 120,
      requiredCompletionPercent: 80,
      averageMarkPercent: 75,
      lowMarkCount: 1,
      summaryText: "Weekly summary",
      updatedAt: now,
    });
    await admin.collection("parentTopThreeAchievements").doc("pt3_1").set({
      studentId: ALICE_UID,
      parentUids: [CAROL_UID],
      studentName: "Alice",
      classroomId: "cls_1",
      classroomName: "Physics",
      rank: 1,
      points: 110,
      createdAt: now,
    });
  });

  // Clients cannot fabricate alerts, weekly reports, or top-3 achievements
  await assertFails(
    dave.collection("parentLowMarkAlerts").doc("alert_fake").set({
      studentId: ALICE_UID,
      parentUids: [DAVE_UID],
      scorePercent: 10,
    })
  );
  await assertFails(
    alice.collection("parentWeeklyReports").doc("pwr_fake").set({
      studentId: ALICE_UID,
      parentUids: [CAROL_UID],
    })
  );
  await assertFails(
    carol.collection("parentTopThreeAchievements").doc("pt3_fake").set({
      studentId: ALICE_UID,
      parentUids: [CAROL_UID],
      rank: 1,
    })
  );

  // Active linked parent can read and acknowledge (cannot un-acknowledge)
  await assertSucceeds(carol.collection("parentLowMarkAlerts").doc("alert_1").get());
  await assertSucceeds(carol.collection("parentWeeklyReports").doc("pwr_1").get());
  await assertSucceeds(carol.collection("parentTopThreeAchievements").doc("pt3_1").get());
  await assertSucceeds(
    carol.collection("parentLowMarkAlerts").doc("alert_1").update({
      acknowledged: true,
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    carol.collection("parentLowMarkAlerts").doc("alert_1").update({
      acknowledged: false,
      updatedAt: pastDate(),
    })
  );

  // Unrelated user denied
  await assertFails(dave.collection("parentLowMarkAlerts").doc("alert_1").get());
  await assertFails(dave.collection("parentWeeklyReports").doc("pwr_1").get());
  await assertFails(dave.collection("parentTopThreeAchievements").doc("pt3_1").get());

  // After link is revoked, Carol loses read access immediately
  await assertSucceeds(
    alice.collection("parentLinks").doc(detLinkId).update({ status: "revoked", updatedAt: pastDate() })
  );
  await assertFails(carol.collection("parentLowMarkAlerts").doc("alert_1").get());
  await assertFails(carol.collection("parentWeeklyReports").doc("pwr_1").get());
  await assertFails(carol.collection("parentTopThreeAchievements").doc("pt3_1").get());
});

test("Classrooms, invite-verified membership, server-only scoring/leaderboards, and safe submissions", async () => {
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const created = pastDate(10000);

  // Teacher creates classroom + own member doc + invite atomically in one batch
  const createBatch = bob.batch();
  createBatch.set(bob.collection("classrooms").doc("cls_1"), {
    teacherId: BOB_UID,
    teacherName: "Mr. Bob",
    name: "Physics 101",
    subject: "Physics",
    inviteCode: "PHY101",
    memberUids: [BOB_UID],
    createdAt: created,
    updatedAt: created,
  });
  createBatch.set(bob.collection("classrooms").doc("cls_1").collection("members").doc(BOB_UID), {
    userId: BOB_UID,
    username: "mrbob",
    fullName: "Mr. Bob",
    role: "TEACHER",
    points: 0,
    rank: 1,
    joinedAt: created,
  });
  createBatch.set(bob.collection("classroomInvites").doc("PHY101"), {
    targetId: "cls_1",
    code: "PHY101",
    createdByUserId: BOB_UID,
    revoked: false,
    useCount: 0,
    createdAt: created,
  });
  await assertSucceeds(createBatch.commit());

  // Student CANNOT list invite codes
  await assertFails(alice.collection("classroomInvites").get());

  // Student CANNOT self-add to classroom without incrementing invite useCount
  await assertFails(
    alice.collection("classrooms").doc("cls_1").update({
      memberUids: [BOB_UID, ALICE_UID],
      updatedAt: pastDate(),
    })
  );

  // Student CANNOT write spoofed TEACHER member doc or inflated points
  const spoofBatch = dave.batch();
  spoofBatch.update(dave.collection("classrooms").doc("cls_1"), {
    memberUids: [BOB_UID, DAVE_UID],
    updatedAt: pastDate(),
  });
  spoofBatch.set(dave.collection("classrooms").doc("cls_1").collection("members").doc(DAVE_UID), {
    userId: DAVE_UID,
    username: "dave",
    fullName: "Dave",
    role: "TEACHER",
    points: 9999,
    rank: 1,
    joinedAt: pastDate(),
  });
  spoofBatch.update(dave.collection("classroomInvites").doc("PHY101"), { useCount: 1 });
  await assertFails(spoofBatch.commit());

  // Legitimate invite-verified classroom join batch succeeds
  const joinBatch = alice.batch();
  joinBatch.update(alice.collection("classrooms").doc("cls_1"), {
    memberUids: [BOB_UID, ALICE_UID],
    updatedAt: pastDate(),
  });
  joinBatch.set(alice.collection("classrooms").doc("cls_1").collection("members").doc(ALICE_UID), {
    userId: ALICE_UID,
    username: "alice99",
    fullName: "Alice",
    role: "STUDENT",
    points: 0,
    rank: 2,
    joinedAt: pastDate(),
  });
  joinBatch.update(alice.collection("classroomInvites").doc("PHY101"), { useCount: 1 });
  await assertSucceeds(joinBatch.commit());

  // Student can edit display name only, NOT points/rank/role
  await assertSucceeds(
    alice.collection("classrooms").doc("cls_1").collection("members").doc(ALICE_UID).update({
      fullName: "Alice M.",
      updatedAt: pastDate(),
    })
  );
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("members").doc(ALICE_UID).update({
      points: 500,
      updatedAt: pastDate(),
    })
  );

  // Scoring, ledger, point audit, leaderboards & bonuses are strictly server-only
  await assertFails(
    alice.collection("pointLedger").doc("pts_fake").set({
      studentId: ALICE_UID,
      actorId: ALICE_UID,
      finalPoints: 100,
    })
  );
  await assertFails(
    alice.collection("studentPointAudit").doc("spa_fake").set({
      studentId: ALICE_UID,
      delta: 100,
    })
  );
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("rankSnapshots").doc(ALICE_UID).set({
      classroomId: "cls_1",
      studentId: ALICE_UID,
      rank: 1,
      points: 9999,
    })
  );
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("rankEvents").doc("ev_fake").set({
      classroomId: "cls_1",
      studentId: ALICE_UID,
      previousRank: 2,
      newRank: 1,
    })
  );
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("firstSubmissionBonuses").doc("fsb_fake").set({
      studentId: ALICE_UID,
    })
  );

  // Homework submission blocks self-grading
  await assertSucceeds(
    bob.collection("classrooms").doc("cls_1").collection("homework").doc("hw_1").set({
      classroomId: "cls_1",
      title: "Lab 1",
    })
  );
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("homework").doc("hw_1").collection("submissions").doc(ALICE_UID).set({
      studentId: ALICE_UID,
      homeworkId: "hw_1",
      earnedMarks: 100,
      graded: true,
    })
  );
  await assertSucceeds(
    alice.collection("classrooms").doc("cls_1").collection("homework").doc("hw_1").collection("submissions").doc(ALICE_UID).set({
      studentId: ALICE_UID,
      homeworkId: "hw_1",
      graded: false,
      submittedAt: pastDate(),
    })
  );
  await assertSucceeds(
    bob.collection("classrooms").doc("cls_1").collection("homework").doc("hw_1").collection("submissions").doc(ALICE_UID).update({
      earnedMarks: 85,
      graded: true,
    })
  );

  // Exam submission blocks spoofed marksEarned/graded/teacherId
  await assertFails(
    alice.collection("classrooms").doc("cls_1").collection("examSubmissions").doc("exsub_bad").set({
      examId: "ex_1",
      classroomId: "cls_1",
      studentId: ALICE_UID,
      teacherId: ALICE_UID,
      marksEarned: 100,
      totalMarks: 100,
      graded: true,
      submittedAt: pastDate(),
    })
  );
  await assertSucceeds(
    alice.collection("classrooms").doc("cls_1").collection("examSubmissions").doc("exsub_ok").set({
      examId: "ex_1",
      classroomId: "cls_1",
      studentId: ALICE_UID,
      teacherId: BOB_UID,
      marksEarned: 0,
      totalMarks: 100,
      graded: false,
      submittedAt: pastDate(),
    })
  );
  await assertSucceeds(
    bob.collection("classrooms").doc("cls_1").collection("examSubmissions").doc("exsub_ok").update({
      marksEarned: 92,
      graded: true,
    })
  );
});

test("SmartMark rubrics, unreleased submissions, and student grade spoofing blocked", async () => {
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = pastDate(10000);

  await assertSucceeds(
    bob.collection("classrooms").doc("cls_1").set({
      teacherId: BOB_UID,
      teacherName: "Mr. Bob",
      name: "Physics 101",
      subject: "Physics",
      inviteCode: "PHY101",
      memberUids: [BOB_UID],
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertSucceeds(
    bob.collection("smartMarkAssignments").doc("sm_1").set({
      teacherId: BOB_UID,
      classroomId: "cls_1",
      title: "Midterm Essay",
      subject: "Physics",
      type: "THEORETICAL",
      totalMarks: 50,
      dueDate: "2026-12-30",
      memberUids: [BOB_UID, ALICE_UID],
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertSucceeds(
    bob.collection("smartMarkAssignments").doc("sm_1").collection("rubrics").doc("main").set({
      userId: BOB_UID,
      summary: "Secret mark scheme",
    })
  );
  // Student cannot submit with aiTotalMarks/finalTotalMarks
  await assertFails(
    alice.collection("smartMarkAssignments").doc("sm_1").collection("submissions").doc("sub_spoof").set({
      assignmentId: "sm_1",
      teacherId: BOB_UID,
      studentId: ALICE_UID,
      studentName: "Alice",
      status: "PENDING",
      aiTotalMarks: 50,
      totalMarks: 50,
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertSucceeds(
    bob.collection("smartMarkAssignments").doc("sm_1").collection("submissions").doc("sub_1").set({
      assignmentId: "sm_1",
      teacherId: BOB_UID,
      studentId: ALICE_UID,
      studentName: "Alice",
      status: "AI_GRADED",
      aiTotalMarks: 40,
      finalTotalMarks: 40,
      totalMarks: 50,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Student CANNOT read teacher rubric or unreleased submission
  await assertFails(alice.collection("smartMarkAssignments").doc("sm_1").collection("rubrics").doc("main").get());
  await assertFails(alice.collection("smartMarkAssignments").doc("sm_1").collection("submissions").doc("sub_1").get());

  // After release, student CAN read their own submission
  await assertSucceeds(
    bob.collection("smartMarkAssignments").doc("sm_1").collection("submissions").doc("sub_1").update({
      status: "RELEASED",
      updatedAt: pastDate(),
    })
  );
  await assertSucceeds(alice.collection("smartMarkAssignments").doc("sm_1").collection("submissions").doc("sub_1").get());
});

test("Groups and challenges enforce invite-verified joins, creator metadata ownership, and member daily progress", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const dave = testEnv.authenticatedContext(DAVE_UID).firestore();
  const created = pastDate(5000);

  // Group creation batch + invite-verified join
  const grpBatch = alice.batch();
  grpBatch.set(alice.collection("groups").doc("grp_1"), {
    ownerId: ALICE_UID,
    name: "Study Squad",
    inviteCode: "GRP101",
    memberUids: [ALICE_UID],
    memberNames: ["Alice"],
    createdAt: created,
    updatedAt: created,
  });
  grpBatch.set(alice.collection("groups").doc("grp_1").collection("members").doc(ALICE_UID), {
    userId: ALICE_UID,
    joinedAt: created,
  });
  grpBatch.set(alice.collection("groupInvites").doc("GRP101"), {
    targetId: "grp_1",
    code: "GRP101",
    createdByUserId: ALICE_UID,
    revoked: false,
    useCount: 0,
    createdAt: created,
  });
  await assertSucceeds(grpBatch.commit());

  // Cannot join group without incrementing invite
  await assertFails(
    dave.collection("groups").doc("grp_1").update({
      memberUids: [ALICE_UID, DAVE_UID],
      memberNames: ["Alice", "Dave"],
      updatedAt: pastDate(),
    })
  );
  // Valid invite join succeeds
  const gJoin = bob.batch();
  gJoin.update(bob.collection("groups").doc("grp_1"), {
    memberUids: [ALICE_UID, BOB_UID],
    memberNames: ["Alice", "Bob"],
    updatedAt: pastDate(),
  });
  gJoin.set(bob.collection("groups").doc("grp_1").collection("members").doc(BOB_UID), {
    userId: BOB_UID,
    joinedAt: pastDate(),
  });
  gJoin.update(bob.collection("groupInvites").doc("GRP101"), { useCount: 1 });
  await assertSucceeds(gJoin.commit());

  // Challenge metadata locked to creator; non-creator can only leave self; dailyProgress requires membership
  await assertSucceeds(
    alice.collection("challenges").doc("chg_1").set({
      creatorId: ALICE_UID,
      title: "7-Day Sprint",
      format: "1v1",
      durationDays: 7,
      startDate: "2026-12-20",
      endDate: "2026-12-27",
      isActive: true,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: created,
      updatedAt: created,
    })
  );
  await assertFails(
    bob.collection("challenges").doc("chg_1").update({ title: "Hijacked", updatedAt: pastDate() })
  );
  await assertFails(
    dave.collection("challenges").doc("chg_1").collection("dailyProgress").doc("p_dave").set({
      userId: DAVE_UID,
      requiredTotal: 2,
      requiredCompleted: 2,
      onScheduleCompleted: 2,
      completionPercent: 100,
    })
  );
  await assertSucceeds(
    bob.collection("challenges").doc("chg_1").collection("dailyProgress").doc("p_bob").set({
      userId: BOB_UID,
      requiredTotal: 2,
      requiredCompleted: 2,
      onScheduleCompleted: 2,
      completionPercent: 100,
    })
  );
  // Bob can remove only himself
  await assertSucceeds(
    bob.collection("challenges").doc("chg_1").update({
      memberUids: [ALICE_UID],
      updatedAt: pastDate(),
    })
  );
});
