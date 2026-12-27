import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { FirestoreAuthBrokerStore } from "../dist/store.js";

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
const PROJECT_ID = "demo-no-project";
const DATABASE_ID = "ai-studio-android-path10-c9ce8a4e-c7d5-4125-9e19-4d1eff160499";

let app;
let db;
let store;

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST = EMULATOR_HOST;
  app = initializeApp({ projectId: PROJECT_ID }, `ledger-emu-${Date.now()}`);
  db = getFirestore(app, DATABASE_ID);
  store = new FirestoreAuthBrokerStore(db);
});

after(async () => {
  if (app) await deleteApp(app);
});

test("Firestore emulator: client REST access to users/{uid}/voltPendingActions/{actionId} is denied by firestore.rules", async () => {
  const uid = "emu_rules_user";
  await db.collection("users").doc(uid).set({ role: "student", language: "en" });
  const rec = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Test task",
    summary: "Create task Test task",
    paramsJson: JSON.stringify({ title: "Test task" }),
    consumesQuota: true,
    sensitive: false,
  });

  const docUrl = `http://${EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/users/${uid}/voltPendingActions/${rec.actionId}`;

  // Unauthenticated / non-admin client read must be denied (403)
  const readResp = await fetch(docUrl);
  assert.equal(readResp.status, 403, `Expected 403 on client read, got ${readResp.status}`);

  // Non-admin client write/tamper must be denied (403)
  const writeResp = await fetch(docUrl, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        status: { stringValue: "pending" },
        consumesQuota: { booleanValue: false },
      },
    }),
  });
  assert.equal(writeResp.status, 403, `Expected 403 on client write, got ${writeResp.status}`);
});

test("Firestore emulator: atomic confirm race, reservation cap at 10, idempotent receipt debit, failure=0, cancel=0, tamper, and lease recovery", async () => {
  const uid = `emu_user_${Date.now()}`;
  const otherUid = `emu_other_${Date.now()}`;
  const fixedNow = Date.parse("2026-12-26T12:00:00.000Z");
  const serverDate = "2026-12-26";

  await db.collection("users").doc(uid).set({ role: "student", language: "en" });
  await db.collection("users").doc(otherUid).set({ role: "teacher", language: "en" });

  // 1. Concurrent confirms on the same pending action -> strictly 1 wins
  const act1 = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Algebra",
    summary: "Create Algebra task",
    paramsJson: JSON.stringify({ b: 2, a: 1 }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  assert.equal(act1.paramsJson, JSON.stringify({ a: 1, b: 2 }));

  const [r1, r2] = await Promise.all([
    store.confirmVoltPendingAction({ uid, actionId: act1.actionId, payloadHash: act1.payloadHash, paramsJson: act1.paramsJson, nowMs: fixedNow + 100 }),
    store.confirmVoltPendingAction({ uid, actionId: act1.actionId, payloadHash: act1.payloadHash, paramsJson: act1.paramsJson, nowMs: fixedNow + 100 }),
  ]);
  const wins = [r1, r2].filter((x) => x.ok);
  const losses = [r1, r2].filter((x) => !x.ok);
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].status, 409);
  assert.equal(losses[0].errorCode, "ACTION_IN_PROGRESS");

  // Cross-UID access denied (404 under user subcollection isolation)
  const crossGet = await store.getVoltPendingAction({ uid: otherUid, actionId: act1.actionId, nowMs: fixedNow + 200 });
  assert.equal(crossGet.ok, false);
  assert.equal(crossGet.status, 404);

  // 2. Idempotent completion debits quota strictly once with receipt doc keyed by actionId
  const execToken = wins[0].executionToken;
  const done1 = await store.completeVoltPendingAction({ uid, actionId: act1.actionId, executionToken: execToken, outcome: "succeeded", localVerified: true, nowMs: fixedNow + 500 });
  const done2 = await store.completeVoltPendingAction({ uid, actionId: act1.actionId, executionToken: execToken, outcome: "succeeded", localVerified: true, nowMs: fixedNow + 600 });
  assert.equal(done1.ok, true);
  assert.equal(done1.quotaConsumed, true);
  assert.equal(done1.countUsed, 1);
  assert.equal(done2.ok, true);
  assert.equal(done2.alreadyCompleted, true);
  assert.equal(done2.countUsed, 1);

  const usageSnap = await db.collection("users").doc(uid).collection("voltActionUsage").doc(serverDate).get();
  assert.equal(usageSnap.data().countUsed, 1);
  const receiptSnap = await db.collection("users").doc(uid).collection("voltUsageEvents").doc(act1.actionId).get();
  assert.equal(receiptSnap.exists, true);

  // 3. Stored payload tamper detection via SHA-256 recomputation
  const actTamper = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Tamper",
    summary: "Tamper test",
    paramsJson: JSON.stringify({ title: "Original" }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  await db.collection("users").doc(uid).collection("voltPendingActions").doc(actTamper.actionId).update({
    paramsJson: JSON.stringify({ title: "Tampered" }),
  });
  const tamperConfirm = await store.confirmVoltPendingAction({
    uid,
    actionId: actTamper.actionId,
    nowMs: fixedNow + 100,
  });
  assert.equal(tamperConfirm.ok, false);
  assert.equal(tamperConfirm.errorCode, "PAYLOAD_MISMATCH");

  // 4. Failed action & cancelled action charge 0
  const actFail = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Fail",
    summary: "Fail test",
    paramsJson: JSON.stringify({ title: "Fail" }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  const failClaim = await store.confirmVoltPendingAction({ uid, actionId: actFail.actionId, nowMs: fixedNow + 100 });
  assert.equal(failClaim.ok, true);
  const failDone = await store.completeVoltPendingAction({ uid, actionId: actFail.actionId, executionToken: failClaim.executionToken, outcome: "failed", failureReason: "boom", nowMs: fixedNow + 200 });
  assert.equal(failDone.ok, true);
  assert.equal(failDone.quotaConsumed, false);
  assert.equal(failDone.countUsed, 1);

  const actCancel = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Cancel",
    summary: "Cancel test",
    paramsJson: JSON.stringify({ title: "Cancel" }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  const cancelRes = await store.cancelVoltPendingAction({ uid, actionId: actCancel.actionId, nowMs: fixedNow + 100 });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.quotaConsumed, false);

  // 5. Concurrent quota reservation blocks 16th paid action when countUsed == 14
  await db.collection("users").doc(uid).collection("voltActionUsage").doc(serverDate).set({
    userId: uid,
    date: serverDate,
    countUsed: 14,
    limit: 15,
  });
  const slotA = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Slot A",
    summary: "Slot A",
    paramsJson: JSON.stringify({ title: "Slot A" }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  const slotB = await store.createVoltPendingAction({
    uid,
    role: "student",
    actionType: "create_task",
    title: "Slot B",
    summary: "Slot B",
    paramsJson: JSON.stringify({ title: "Slot B" }),
    consumesQuota: true,
    sensitive: false,
    nowMs: fixedNow,
  });
  const [sa, sb] = await Promise.all([
    store.confirmVoltPendingAction({ uid, actionId: slotA.actionId, nowMs: fixedNow + 100 }),
    store.confirmVoltPendingAction({ uid, actionId: slotB.actionId, nowMs: fixedNow + 100 }),
  ]);
  const quotaWins = [sa, sb].filter((x) => x.ok);
  const quotaLosses = [sa, sb].filter((x) => !x.ok);
  assert.equal(quotaWins.length, 1);
  assert.equal(quotaLosses.length, 1);
  assert.equal(quotaLosses[0].status, 429);
  assert.equal(quotaLosses[0].errorCode, "QUOTA_EXHAUSTED");

  // 6. Lease-expired executing action promotes to reconciliation_required
  const promoted = await store.getVoltPendingAction({
    uid,
    actionId: quotaWins[0].actionId,
    nowMs: quotaWins[0].executionLeaseExpiresAtMs + 5_000,
  });
  assert.equal(promoted.ok, true);
  assert.equal(promoted.action.status, "reconciliation_required");
  assert.equal(promoted.action.failureReason, "execution_lease_expired");
});

test("Firestore emulator (Stage 2C): strict role validation, teacher ownership, cross-classroom SmartMark, and member checks", async () => {
  const ts = Date.now();
  const missingRoleUid = `emu_norole_${ts}`;
  const badRoleUid = `emu_badrole_${ts}`;
  const teacherA = `emu_ta_${ts}`;
  const teacherB = `emu_tb_${ts}`;
  const studentMember = `emu_sm_${ts}`;
  const studentOutsider = `emu_so_${ts}`;
  const clsA = `emu_clsa_${ts}`;
  const clsB = `emu_clsb_${ts}`;
  const smA = `emu_sma_${ts}`;

  await db.collection("users").doc(missingRoleUid).set({ language: "en" });
  await db.collection("users").doc(badRoleUid).set({ role: "SUPERADMIN", language: "en" });
  await db.collection("users").doc(teacherA).set({ role: "TEACHER", language: "en" });
  await db.collection("users").doc(teacherB).set({ role: "TEACHER", language: "en" });
  await db.collection("users").doc(studentMember).set({ role: "STUDENT", language: "en", pathPoints: 0 });
  await db.collection("users").doc(studentOutsider).set({ role: "STUDENT", language: "en", pathPoints: 0 });

  // 1. Missing and invalid roles never default to student
  const missingProf = await store.getUserVoltProfile(missingRoleUid);
  assert.equal(missingProf.role, null);
  assert.equal(missingProf.roleStatus, "missing");

  const badProf = await store.getUserVoltProfile(badRoleUid);
  assert.equal(badProf.role, null);
  assert.equal(badProf.roleStatus, "invalid");

  await assert.rejects(
    () =>
      store.createVoltPendingAction({
        uid: missingRoleUid,
        role: null,
        actionType: "create_task",
        title: "No role",
        summary: "No role",
        paramsJson: JSON.stringify({ title: "No role" }),
        consumesQuota: true,
        sensitive: false,
      }),
    /ROLE_REQUIRED/,
  );

  // Demoted/missing role fails confirmVoltPendingAction even for previously issued action
  const demotedUid = `emu_demoted_${ts}`;
  await db.collection("users").doc(demotedUid).set({ role: "STUDENT", language: "en" });
  const preDemoteAct = await store.createVoltPendingAction({
    uid: demotedUid,
    role: "student",
    actionType: "create_task",
    title: "Valid before demote",
    summary: "Valid",
    paramsJson: JSON.stringify({ title: "Valid before demote" }),
    consumesQuota: true,
    sensitive: false,
  });
  await db.collection("users").doc(demotedUid).update({ role: "INVALID_ROLE" });
  const demotedConfirm = await store.confirmVoltPendingAction({
    uid: demotedUid,
    actionId: preDemoteAct.actionId,
  });
  assert.equal(demotedConfirm.ok, false);
  assert.equal(demotedConfirm.status, 403);
  assert.equal(demotedConfirm.errorCode, "ROLE_INVALID");

  // 2. Classroom ownership, cross-classroom SmartMark, and student membership enforcement
  await db.collection("classrooms").doc(clsA).set({ name: "Class A", teacherId: teacherA });
  await db.collection("classrooms").doc(clsB).set({ name: "Class B", teacherId: teacherB });
  await db.collection("classrooms").doc(clsA).collection("members").doc(studentMember).set({
    userId: studentMember,
    name: "Member Student",
    role: "STUDENT",
    pathPoints: 0,
  });
  await db.collection("smartMarkAssignments").doc(smA).set({
    teacherId: teacherA,
    classroomId: clsA,
    title: "Essay A",
    totalMarks: 100,
  });
  await db.collection("smartMarkAssignments").doc(smA).collection("submissions").doc("sub_m").set({
    studentId: studentMember,
    status: "RELEASED",
    finalTotalMarks: 90,
    totalMarks: 100,
  });

  // Non-member rejected even by classroom owner
  const nonMemberAward = await store.awardVerifiedPoints({
    callerUid: teacherA,
    classroomId: clsA,
    sourceType: "smartmark",
    sourceId: smA,
    studentId: studentOutsider,
  });
  assert.equal(nonMemberAward.ok, false);
  assert.equal(nonMemberAward.status, 403);

  // Teacher B cannot award SmartMark points for Teacher A's classroom
  const otherTeacherAward = await store.awardVerifiedPoints({
    callerUid: teacherB,
    classroomId: clsA,
    sourceType: "smartmark",
    sourceId: smA,
    studentId: studentMember,
  });
  assert.equal(otherTeacherAward.ok, false);
  assert.equal(otherTeacherAward.status, 403);

  // Cross-classroom spoofing rejected (smA belongs to clsA, not clsB)
  await db.collection("classrooms").doc(clsB).collection("members").doc(studentMember).set({
    userId: studentMember,
    name: "Member Student",
    role: "STUDENT",
    pathPoints: 0,
  });
  await db.collection("smartMarkAssignments").doc(smA).update({ teacherId: teacherB });
  const crossClassroom = await store.awardVerifiedPoints({
    callerUid: teacherB,
    classroomId: clsB,
    sourceType: "smartmark",
    sourceId: smA,
    studentId: studentMember,
  });
  assert.equal(crossClassroom.ok, false);
  assert.equal(crossClassroom.status, 403);

  // Restore true owner teacherA -> legitimate award succeeds!
  await db.collection("smartMarkAssignments").doc(smA).update({ teacherId: teacherA });
  const legitAward = await store.awardVerifiedPoints({
    callerUid: teacherA,
    classroomId: clsA,
    sourceType: "smartmark",
    sourceId: smA,
    studentId: studentMember,
  });
  assert.equal(legitAward.ok, true);
  assert.equal(legitAward.studentId, studentMember);

  // Stage 2C final parity: real store.ts rejects raw 60.0 and 6e1 duration tokens on create & confirm
  for (const badRaw of ['{"title":"Math","durationMinutes":60.0}', '{"title":"Math","durationMinutes":6e1}']) {
    await assert.rejects(
      () =>
        store.createVoltPendingAction({
          uid: studentMember,
          role: "student",
          actionType: "create_task",
          title: "Math",
          summary: "Add task Math",
          paramsJson: badRaw,
          consumesQuota: true,
          sensitive: false,
        }),
      /INVALID_CANONICAL_PARAMS/,
    );
  }
  const okPending = await store.createVoltPendingAction({
    uid: studentMember,
    role: "student",
    actionType: "create_task",
    title: "Math",
    summary: "Add task Math",
    paramsJson: '{"title":"Math","durationMinutes":60}',
    consumesQuota: true,
    sensitive: false,
  });
  for (const badRaw of ['{"durationMinutes":60.0,"title":"Math"}', '{"durationMinutes":6e1,"title":"Math"}']) {
    const res = await store.confirmVoltPendingAction({
      uid: studentMember,
      actionId: okPending.actionId,
      payloadHash: okPending.payloadHash,
      paramsJson: badRaw,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, "PAYLOAD_MISMATCH");
  }
});

