import crypto from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import {
  calculateAutoPoints,
  LOW_MARK_THRESHOLD_PERCENT,
  parseStrictVoltRole,
  utcDateString,
  VOLT_DAILY_ACTION_LIMIT,
  type AuthBrokerStore,
  type AwardPointsOutcome,
  type AwardPointsRequest,
  type CredentialRecord,
  type RegisterInput,
  type RegisterOutcome,
  type ResetTokenRecord,
  type AppLanguageCode,
  type SetPasswordInput,
  type UserVoltProfile,
  type VoltActionConsumeResult,
  type VoltRole,
  type WeeklyReportResult,
} from "./types.js";
import { hasValidRawTaskDurationToken, isActionAllowedForRole } from "./voltActions.js";
import {
  canonicalizeParamsJson,
  computeVoltActionPayloadHash,
  constantTimeHashEquals,
  constantTimeTokenEquals,
  generateExecutionToken,
  generateServerActionId,
  isValidVoltSyncStatus,
  VOLT_EXECUTION_LEASE_MS,
  VOLT_PENDING_ACTION_TTL_MS,
  type CancelLedgerOutcome,
  type CompleteLedgerOutcome,
  type ConfirmLedgerOutcome,
  type CreateLedgerActionInput,
  type GetLedgerActionOutcome,
  type VoltPendingActionLedgerRecord,
  type VoltPendingActionStatus,
  type VoltSyncStatus,
} from "./voltLedger.js";

export type {
  AuthBrokerStore,
  AwardPointsOutcome,
  AwardPointsRequest,
  CredentialRecord,
  RegisterInput,
  RegisterOutcome,
  ResetTokenRecord,
  SetPasswordInput,
  VoltActionConsumeResult,
  WeeklyReportResult,
} from "./types.js";
export { generateUid } from "./types.js";

export class FirestoreAuthBrokerStore implements AuthBrokerStore {
  constructor(private readonly db: Firestore) {}

  async isUsernameAvailable(usernameLower: string): Promise<boolean> {
    const snap = await this.db.collection("usernames").doc(usernameLower).get();
    return !snap.exists;
  }

  async getCredentialByUid(uid: string): Promise<CredentialRecord | null> {
    const snap = await this.db.collection("authCredentials").doc(uid).get();
    return snap.exists ? (snap.data() as CredentialRecord) : null;
  }

  async getCredentialByUsername(usernameLower: string): Promise<CredentialRecord | null> {
    const uSnap = await this.db.collection("usernames").doc(usernameLower).get();
    if (!uSnap.exists) return null;
    const uid = uSnap.data()?.uid;
    if (typeof uid !== "string" || !uid) return null;
    return this.getCredentialByUid(uid);
  }

  async getCredentialByRecoveryEmailHash(emailHash: string): Promise<CredentialRecord | null> {
    const snap = await this.db
      .collection("authCredentials")
      .where("recoveryEmailHash", "==", emailHash)
      .limit(1)
      .get();
    if (snap.empty) return null;
    return snap.docs[0].data() as CredentialRecord;
  }

  async registerAtomic(input: RegisterInput): Promise<RegisterOutcome> {
    const usernameRef = this.db.collection("usernames").doc(input.usernameLower);
    const credRef = this.db.collection("authCredentials").doc(input.uid);
    const userRef = this.db.collection("users").doc(input.uid);
    const publicRef = userRef.collection("publicProfile").doc("main");
    const emailQuery = input.recoveryEmailHash
      ? this.db
          .collection("authCredentials")
          .where("recoveryEmailHash", "==", input.recoveryEmailHash)
          .limit(1)
      : null;

    return this.db.runTransaction(async (tx) => {
      const existingUsername = await tx.get(usernameRef);
      if (existingUsername.exists) {
        return { ok: false, code: "USERNAME_TAKEN" };
      }
      if (emailQuery) {
        const existingEmail = await tx.get(emailQuery);
        if (!existingEmail.empty) {
          return { ok: false, code: "EMAIL_TAKEN" };
        }
      }

      const nowMs = Date.now();
      const nowTs = FieldValue.serverTimestamp();
      const cred: CredentialRecord = {
        uid: input.uid,
        username: input.username,
        usernameLower: input.usernameLower,
        passwordHash: input.passwordHash,
        passwordSalt: input.passwordSalt,
        recoveryEmail: input.recoveryEmail,
        recoveryEmailHash: input.recoveryEmailHash,
        providers: ["password"],
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };

      tx.set(usernameRef, {
        uid: input.uid,
        username: input.username,
        createdAt: nowTs,
      });
      tx.set(credRef, cred);
      tx.set(userRef, {
        userId: input.uid,
        username: input.username,
        fullName: input.fullName,
        ...(input.recoveryEmail ? { recoveryEmail: input.recoveryEmail } : {}),
        onboardingCompleted: false,
        pathPoints: 0,
        streakDays: 0,
        authProviders: ["password"],
        hasPassword: true,
        createdAt: nowTs,
        updatedAt: nowTs,
      });
      tx.set(publicRef, {
        userId: input.uid,
        username: input.username,
        fullName: input.fullName,
        pathPoints: 0,
        streakDays: 0,
        profileVisibility: "friends",
        allowFriendRequests: true,
        updatedAt: nowTs,
      });

      return { ok: true, record: cred };
    });
  }

  async setPasswordAtomic(input: SetPasswordInput): Promise<RegisterOutcome> {
    const usernameRef = this.db.collection("usernames").doc(input.usernameLower);
    const credRef = this.db.collection("authCredentials").doc(input.uid);
    const userRef = this.db.collection("users").doc(input.uid);
    const publicRef = userRef.collection("publicProfile").doc("main");
    const emailQuery = input.recoveryEmailHash
      ? this.db
          .collection("authCredentials")
          .where("recoveryEmailHash", "==", input.recoveryEmailHash)
          .limit(1)
      : null;

    return this.db.runTransaction(async (tx) => {
      const existingUsername = await tx.get(usernameRef);
      if (existingUsername.exists && existingUsername.data()?.uid !== input.uid) {
        return { ok: false, code: "USERNAME_TAKEN" };
      }
      if (emailQuery) {
        const existingEmail = await tx.get(emailQuery);
        const conflict = existingEmail.docs.find((d) => d.id !== input.uid);
        if (conflict) {
          return { ok: false, code: "EMAIL_TAKEN" };
        }
      }

      const prevCred = await tx.get(credRef);
      const nowMs = Date.now();
      const nowTs = FieldValue.serverTimestamp();
      const mergedProviders = Array.from(
        new Set([...(prevCred.data()?.providers ?? []), ...input.providers, "password"]),
      );
      const cred: CredentialRecord = {
        uid: input.uid,
        username: input.username,
        usernameLower: input.usernameLower,
        passwordHash: input.passwordHash,
        passwordSalt: input.passwordSalt,
        recoveryEmail: input.recoveryEmail,
        recoveryEmailHash: input.recoveryEmailHash,
        providers: mergedProviders,
        createdAtMs: prevCred.exists ? (prevCred.data()?.createdAtMs ?? nowMs) : nowMs,
        updatedAtMs: nowMs,
      };

      if (!existingUsername.exists) {
        tx.set(usernameRef, { uid: input.uid, username: input.username, createdAt: nowTs });
      }
      tx.set(credRef, cred);
      tx.set(
        userRef,
        {
          userId: input.uid,
          username: input.username,
          ...(input.recoveryEmail ? { recoveryEmail: input.recoveryEmail } : {}),
          authProviders: mergedProviders,
          hasPassword: true,
          updatedAt: nowTs,
        },
        { merge: true },
      );
      tx.set(
        publicRef,
        {
          userId: input.uid,
          username: input.username,
          updatedAt: nowTs,
        },
        { merge: true },
      );

      return { ok: true, record: cred };
    });
  }

  async createResetToken(record: ResetTokenRecord): Promise<void> {
    await this.db.collection("passwordResetTokens").doc(record.tokenHash).set(record);
  }

  async consumeResetTokenAndUpdatePassword(
    tokenHash: string,
    passwordHash: string,
    passwordSalt: string,
    nowMs: number,
  ): Promise<{ ok: true; uid: string } | { ok: false; error: string }> {
    const tokenRef = this.db.collection("passwordResetTokens").doc(tokenHash);
    return this.db.runTransaction(async (tx) => {
      const tokenSnap = await tx.get(tokenRef);
      if (!tokenSnap.exists) {
        return { ok: false, error: "Reset link is invalid or has expired." };
      }
      const data = tokenSnap.data() as ResetTokenRecord;
      if (data.used || data.expiresAtMs < nowMs) {
        return { ok: false, error: "Reset link is invalid or has expired." };
      }
      const credRef = this.db.collection("authCredentials").doc(data.uid);
      const credSnap = await tx.get(credRef);
      if (!credSnap.exists) {
        return { ok: false, error: "Reset link is invalid or has expired." };
      }
      tx.update(tokenRef, { used: true });
      tx.update(credRef, { passwordHash, passwordSalt, updatedAtMs: nowMs });
      return { ok: true, uid: data.uid };
    });
  }

  async consumeVoltAction(
    uid: string,
    actionType: string,
    now: Date = new Date(),
  ): Promise<VoltActionConsumeResult> {
    const serverDate = utcDateString(now);
    const usageRef = this.db.collection("users").doc(uid).collection("voltActionUsage").doc(serverDate);
    const eventId = `vue_${crypto.randomBytes(8).toString("hex")}`;
    const eventRef = this.db.collection("users").doc(uid).collection("voltUsageEvents").doc(eventId);
    const cleanAction = actionType.trim().slice(0, 64) || "planner_action";

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(usageRef);
      const current = snap.exists ? Number(snap.data()?.countUsed ?? 0) : 0;
      if (current >= VOLT_DAILY_ACTION_LIMIT) {
        return {
          allowed: false,
          date: serverDate,
          countUsed: current,
          limit: VOLT_DAILY_ACTION_LIMIT,
        };
      }
      const nextCount = current + 1;
      const nowTs = FieldValue.serverTimestamp();
      tx.set(
        usageRef,
        {
          userId: uid,
          date: serverDate,
          countUsed: nextCount,
          limit: VOLT_DAILY_ACTION_LIMIT,
          updatedAt: nowTs,
        },
        { merge: true },
      );
      tx.set(eventRef, {
        userId: uid,
        date: serverDate,
        actionType: cleanAction,
        countAfter: nextCount,
        createdAt: nowTs,
      });
      return {
        allowed: true,
        date: serverDate,
        countUsed: nextCount,
        limit: VOLT_DAILY_ACTION_LIMIT,
        eventId,
      };
    });
  }

  async getUserVoltProfile(uid: string, now: Date = new Date()): Promise<UserVoltProfile> {
    const serverDate = utcDateString(now);
    const [userSnap, usageSnap] = await Promise.all([
      this.db.collection("users").doc(uid).get(),
      this.db.collection("users").doc(uid).collection("voltActionUsage").doc(serverDate).get(),
    ]);

    const parsedRole = parseStrictVoltRole(userSnap.data()?.role);

    const rawLang = String(userSnap.data()?.language ?? "").trim().toUpperCase();
    const language: AppLanguageCode =
      rawLang === "AR" ? "ar" : rawLang === "FR" ? "fr" : "en";

    const rawCount = Number(usageSnap.data()?.countUsed ?? 0);
    const actionsUsedToday = Number.isFinite(rawCount)
      ? Math.max(0, Math.min(VOLT_DAILY_ACTION_LIMIT, Math.floor(rawCount)))
      : 0;

    return {
      role: parsedRole.role,
      roleStatus: parsedRole.status,
      language,
      actionDate: serverDate,
      actionsUsedToday,
    };
  }

  async awardVerifiedPoints(input: AwardPointsRequest): Promise<AwardPointsOutcome> {
    const classroomRef = this.db.collection("classrooms").doc(input.classroomId);
    const [clsSnap, callerSnap] = await Promise.all([
      classroomRef.get(),
      this.db.collection("users").doc(input.callerUid).get(),
    ]);
    if (!clsSnap.exists) {
      return { ok: false, status: 404, error: "Classroom not found." };
    }
    const callerRole = parseStrictVoltRole(callerSnap.data()?.role);
    if (callerRole.role === null) {
      return { ok: false, status: 403, error: "Authenticated account role is missing or invalid." };
    }
    const clsData = clsSnap.data() ?? {};
    const teacherId = String(clsData.teacherId ?? "");
    const classroomName = String(clsData.name ?? "Classroom");
    const isTeacher = callerRole.role === "teacher" && input.callerUid === teacherId;
    const targetStudentId = input.studentId?.trim() || input.callerUid;

    if (!isTeacher && targetStudentId !== input.callerUid) {
      return { ok: false, status: 403, error: "Only the classroom teacher may award points for another student." };
    }
    if (!isTeacher && callerRole.role !== "student") {
      return { ok: false, status: 403, error: "Your account role cannot earn or award classroom points." };
    }
    const targetMemberSnap = await classroomRef.collection("members").doc(targetStudentId).get();
    if (!targetMemberSnap.exists) {
      return { ok: false, status: 403, error: "Target student is not a member of this classroom." };
    }

    // Verify source record & compute authoritative marks server-side (never trust client-supplied points/bonus).
    let marksEarned = 0;
    let totalMarks = 0;
    let resolvedTitle = input.title?.trim().slice(0, 200) || "Assessment";

    if (input.sourceType === "homework") {
      if (!isTeacher) {
        return { ok: false, status: 403, error: "Homework points are awarded after teacher grading." };
      }
      const hwSnap = await classroomRef.collection("homework").doc(input.sourceId).get();
      if (!hwSnap.exists) {
        return { ok: false, status: 404, error: "Homework not found." };
      }
      const subSnap = await classroomRef
        .collection("homework")
        .doc(input.sourceId)
        .collection("submissions")
        .doc(targetStudentId)
        .get();
      if (!subSnap.exists) {
        return { ok: false, status: 404, error: "Homework submission not found." };
      }
      const earned = subSnap.data()?.earnedMarks;
      if (typeof earned !== "number" || !Number.isFinite(earned)) {
        return { ok: false, status: 400, error: "Homework submission is not graded yet." };
      }
      marksEarned = earned;
      totalMarks = Number(hwSnap.data()?.totalMarks ?? 100);
      resolvedTitle = String(hwSnap.data()?.title ?? resolvedTitle).slice(0, 200);
    } else if (input.sourceType === "exam") {
      const examRef = classroomRef.collection("exams").doc(input.sourceId);
      const examSnap = await examRef.get();
      if (!examSnap.exists) {
        return { ok: false, status: 404, error: "Exam not found." };
      }
      const examData = examSnap.data() ?? {};
      resolvedTitle = String(examData.title ?? resolvedTitle).slice(0, 200);
      totalMarks = Number(examData.totalMarks ?? 100);

      const subQuery = await classroomRef
        .collection("examSubmissions")
        .where("examId", "==", input.sourceId)
        .where("studentId", "==", targetStudentId)
        .limit(1)
        .get();
      if (subQuery.empty) {
        return { ok: false, status: 404, error: "Exam submission not found." };
      }
      const subDoc = subQuery.docs[0];
      const subData = subDoc.data();

      if (isTeacher && subData.graded === true) {
        marksEarned = Number(subData.marksEarned ?? 0);
        totalMarks = Number(subData.totalMarks ?? totalMarks);
      } else {
        // Auto-grade MCQ strictly against teacher-only answerKey/main
        const questions = Array.isArray(examData.questions) ? examData.questions : [];
        const allMcq = questions.length > 0 && questions.every((q) => Boolean(q?.isMcq));
        if (!allMcq) {
          return {
            ok: false,
            status: 403,
            error: "Non-MCQ exams must be graded by the teacher before awarding points.",
          };
        }
        const keySnap = await examRef.collection("answerKey").doc("main").get();
        const answerKey = (keySnap.data()?.answers ?? {}) as Record<string, string>;
        const answers = (subData.answers ?? {}) as Record<string, string>;
        let computed = 0;
        for (const q of questions) {
          const qId = String(q?.id ?? "");
          const expected = String(answerKey[qId] ?? "").trim().toLowerCase();
          const given = String(answers[qId] ?? "").trim().toLowerCase();
          if (expected && given === expected) {
            computed += Number(q?.marks ?? 0);
          }
        }
        marksEarned = computed;
        await subDoc.ref.update({ marksEarned: computed, graded: true });
      }
    } else if (input.sourceType === "smartmark") {
      if (!isTeacher) {
        return { ok: false, status: 403, error: "Only the teacher may award SmartMark points." };
      }
      const smRef = this.db.collection("smartMarkAssignments").doc(input.sourceId);
      const smSnap = await smRef.get();
      if (!smSnap.exists) {
        return { ok: false, status: 404, error: "SmartMark assignment not found." };
      }
      const smData = smSnap.data() ?? {};
      if (smData.teacherId !== input.callerUid) {
        return { ok: false, status: 403, error: "Only the assignment teacher may award points." };
      }
      if (String(smData.classroomId ?? "") !== input.classroomId) {
        return { ok: false, status: 403, error: "SmartMark assignment does not belong to this classroom." };
      }
      const subQuery = await smRef
        .collection("submissions")
        .where("studentId", "==", targetStudentId)
        .limit(1)
        .get();
      if (subQuery.empty) {
        return { ok: false, status: 404, error: "SmartMark submission not found." };
      }
      const subData = subQuery.docs[0].data();
      if (subData.status !== "RELEASED") {
        return { ok: false, status: 409, error: "SmartMark submission must be released first." };
      }
      marksEarned = Number(subData.finalTotalMarks ?? subData.aiTotalMarks ?? 0);
      totalMarks = Number(subData.totalMarks ?? smData.totalMarks ?? 100);
      resolvedTitle = `SmartMark: ${String(smData.title ?? resolvedTitle)}`.slice(0, 200);
    } else {
      return { ok: false, status: 400, error: "Unsupported scoring sourceType." };
    }

    if (totalMarks <= 0 || marksEarned < 0 || marksEarned > totalMarks) {
      return { ok: false, status: 400, error: "Invalid verified mark range." };
    }

    const ledgerId = `pts_${input.sourceType}_${input.sourceId}_${targetStudentId}`.slice(0, 128);
    const bonusDocId = `fsb_${input.sourceType}_${input.sourceId}`.slice(0, 128);
    const ledgerRef = this.db.collection("pointLedger").doc(ledgerId);
    const bonusRef = classroomRef.collection("firstSubmissionBonuses").doc(bonusDocId);
    const userRef = this.db.collection("users").doc(targetStudentId);
    const pubRef = userRef.collection("publicProfile").doc("main");
    const memberRef = classroomRef.collection("members").doc(targetStudentId);
    const allMembersCol = classroomRef.collection("members");

    // Fetch active linked parents (server-verified) for alert / top-3 notifications
    const linksSnap = await this.db
      .collection("parentLinks")
      .where("studentId", "==", targetStudentId)
      .where("status", "==", "active")
      .get();
    const activeParentUids = Array.from(
      new Set(
        linksSnap.docs
          .map((d) => String(d.data()?.parentId ?? ""))
          .filter((id) => id.length > 0 && id !== targetStudentId),
      ),
    );

    return this.db.runTransaction(async (tx) => {
      const existingLedger = await tx.get(ledgerRef);
      if (existingLedger.exists) {
        const prev = existingLedger.data() ?? {};
        const memSnap = await tx.get(memberRef);
        const userSnap = await tx.get(userRef);
        return {
          ok: true,
          alreadyAwarded: true,
          studentId: targetStudentId,
          basePoints: Number(prev.basePoints ?? 0),
          bonusPoints: Number(prev.bonusPoints ?? 0),
          finalPoints: Number(prev.finalPoints ?? 0),
          newTotal: Number(userSnap.data()?.pathPoints ?? 0),
          rank: Number(memSnap.data()?.rank ?? 1),
          lowMarkAlertCreated: false,
          topThreeCreated: false,
          ledgerId,
        };
      }

      const [bonusSnap, userSnap, membersSnap, prevRankSnap] = await Promise.all([
        tx.get(bonusRef),
        tx.get(userRef),
        tx.get(allMembersCol),
        tx.get(classroomRef.collection("rankSnapshots").doc(targetStudentId)),
      ]);

      const isFirst = !bonusSnap.exists;
      const calc = calculateAutoPoints(marksEarned, totalMarks, isFirst);
      const prevTotal = Number(userSnap.data()?.pathPoints ?? 0);
      const newTotal = Math.round((prevTotal + calc.finalPoints) * 100) / 100;
      const studentName = String(
        userSnap.data()?.fullName || userSnap.data()?.username || "Student",
      ).slice(0, 100);
      const nowTs = FieldValue.serverTimestamp();
      const scorePercent = Math.round(((marksEarned / totalMarks) * 100) * 100) / 100;

      // Recompute classroom rankings authoritatively
      const ranked = membersSnap.docs
        .map((d) => ({
          uid: d.id,
          name: String(d.data()?.fullName || d.data()?.username || "Student"),
          points: d.id === targetStudentId ? newTotal : Number(d.data()?.points ?? 0),
        }))
        .sort((a, b) => b.points - a.points);
      if (!ranked.some((m) => m.uid === targetStudentId)) {
        ranked.push({ uid: targetStudentId, name: studentName, points: newTotal });
        ranked.sort((a, b) => b.points - a.points);
      }

      const newRankIdx = ranked.findIndex((m) => m.uid === targetStudentId);
      const newRank = newRankIdx >= 0 ? newRankIdx + 1 : 1;
      const prevRank = prevRankSnap.exists ? Number(prevRankSnap.data()?.rank ?? newRank) : null;

      if (isFirst) {
        tx.set(bonusRef, {
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          classroomId: input.classroomId,
          studentId: targetStudentId,
          createdAt: nowTs,
        });
      }

      tx.set(ledgerRef, {
        studentId: targetStudentId,
        actorId: input.callerUid,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        classroomId: input.classroomId,
        marksEarned,
        totalMarks,
        basePoints: calc.basePoints,
        bonusPoints: calc.bonusPoints,
        finalPoints: calc.finalPoints,
        reason: resolvedTitle,
        createdAt: nowTs,
      });

      const auditId = `spa_${crypto.randomBytes(8).toString("hex")}`;
      tx.set(this.db.collection("studentPointAudit").doc(auditId), {
        studentId: targetStudentId,
        ledgerEntryId: ledgerId,
        previousTotal: prevTotal,
        delta: calc.finalPoints,
        newTotal,
        reason: resolvedTitle,
        createdAt: nowTs,
      });

      tx.set(userRef, { pathPoints: newTotal, updatedAt: nowTs }, { merge: true });
      tx.set(pubRef, { pathPoints: newTotal, updatedAt: nowTs }, { merge: true });

      ranked.forEach((m, idx) => {
        const rankNum = idx + 1;
        tx.set(
          classroomRef.collection("members").doc(m.uid),
          { userId: m.uid, points: m.points, rank: rankNum, updatedAt: nowTs },
          { merge: true },
        );
        tx.set(
          classroomRef.collection("rankSnapshots").doc(m.uid),
          {
            classroomId: input.classroomId,
            studentId: m.uid,
            studentName: m.name,
            rank: rankNum,
            points: m.points,
            updatedAt: nowTs,
          },
          { merge: true },
        );
      });

      if (prevRank !== null && newRank < prevRank) {
        const eventId = `cre_${crypto.randomBytes(8).toString("hex")}`;
        tx.set(classroomRef.collection("rankEvents").doc(eventId), {
          classroomId: input.classroomId,
          studentId: targetStudentId,
          studentName,
          previousRank: prevRank,
          newRank,
          points: newTotal,
          createdAt: nowTs,
        });
      }

      let lowMarkAlertCreated = false;
      if (scorePercent < LOW_MARK_THRESHOLD_PERCENT) {
        const alertId = `lmt_${crypto.randomBytes(8).toString("hex")}`;
        tx.set(this.db.collection("parentLowMarkAlerts").doc(alertId), {
          studentId: targetStudentId,
          parentUids: activeParentUids,
          studentName,
          assessmentTitle: resolvedTitle,
          scorePercent,
          acknowledged: false,
          createdAtMs: Date.now(),
          updatedAt: nowTs,
        });
        lowMarkAlertCreated = true;
      }

      let topThreeCreated = false;
      if (newRank >= 1 && newRank <= 3) {
        const top3Id = `pt3_${crypto.randomBytes(8).toString("hex")}`;
        tx.set(this.db.collection("parentTopThreeAchievements").doc(top3Id), {
          studentId: targetStudentId,
          parentUids: activeParentUids,
          studentName,
          classroomId: input.classroomId,
          classroomName: classroomName.slice(0, 120),
          rank: newRank,
          points: newTotal,
          createdAt: nowTs,
        });
        topThreeCreated = true;
      }

      return {
        ok: true,
        alreadyAwarded: false,
        studentId: targetStudentId,
        basePoints: calc.basePoints,
        bonusPoints: calc.bonusPoints,
        finalPoints: calc.finalPoints,
        newTotal,
        rank: newRank,
        lowMarkAlertCreated,
        topThreeCreated,
        ledgerId,
      };
    });
  }

  async generateWeeklyParentReport(
    callerUid: string,
    targetStudentId: string,
    now: Date = new Date(),
  ): Promise<WeeklyReportResult> {
    const studentId = targetStudentId.trim() || callerUid;
    if (callerUid !== studentId) {
      const linkSnap = await this.db
        .collection("parentLinks")
        .doc(`plink_${callerUid}_${studentId}`)
        .get();
      if (!linkSnap.exists || linkSnap.data()?.status !== "active") {
        return { ok: false, status: 403, error: "Active approved parent link required." };
      }
    }

    const weekEndDate = utcDateString(now);
    const weekStart = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    const weekStartDate = utcDateString(weekStart);

    const [linksSnap, historySnap, focusSnap, ledgerSnap, alertsSnap] = await Promise.all([
      this.db
        .collection("parentLinks")
        .where("studentId", "==", studentId)
        .where("status", "==", "active")
        .get(),
      this.db.collection("users").doc(studentId).collection("history").get(),
      this.db.collection("users").doc(studentId).collection("focusSessions").get(),
      this.db.collection("pointLedger").where("studentId", "==", studentId).get(),
      this.db
        .collection("parentLowMarkAlerts")
        .where("studentId", "==", studentId)
        .where("acknowledged", "==", false)
        .get(),
    ]);

    const parentUids = Array.from(
      new Set(
        linksSnap.docs
          .map((d) => String(d.data()?.parentId ?? ""))
          .filter((id) => id.length > 0 && id !== studentId),
      ),
    );

    const weekHist = historySnap.docs
      .map((d) => d.data())
      .filter((d) => typeof d.date === "string" && d.date >= weekStartDate && d.date <= weekEndDate);
    const requiredCompletionPercent =
      weekHist.length === 0
        ? 0
        : Math.round(
            (weekHist.reduce((sum, d) => sum + Number(d.completionPercent ?? 0), 0) / weekHist.length) *
              100,
          ) / 100;

    const totalFocusMinutes = focusSnap.docs.reduce(
      (sum, d) => sum + Number(d.data()?.completedMinutes ?? 0),
      0,
    );

    const markEntries = ledgerSnap.docs
      .map((d) => d.data())
      .filter((d) => Number(d.totalMarks ?? 0) > 0);
    const averageMarkPercent =
      markEntries.length === 0
        ? 0
        : Math.round(
            (markEntries.reduce(
              (sum, d) => sum + (Number(d.marksEarned ?? 0) / Number(d.totalMarks ?? 1)) * 100,
              0,
            ) /
              markEntries.length) *
              100,
          ) / 100;

    const lowMarkCount = alertsSnap.size;
    const reportId = `pwr_${studentId}_${weekEndDate}`.slice(0, 128);
    const summaryText = `Weekly summary: ${totalFocusMinutes} focus min · ${Math.round(requiredCompletionPercent)}% task completion · ${Math.round(averageMarkPercent)}% avg mark.`;

    await this.db.collection("parentWeeklyReports").doc(reportId).set({
      studentId,
      parentUids,
      weekStartDate,
      weekEndDate,
      totalFocusMinutes,
      requiredCompletionPercent,
      averageMarkPercent,
      lowMarkCount,
      summaryText,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      report: {
        id: reportId,
        studentId,
        parentUids,
        weekStartDate,
        weekEndDate,
        totalFocusMinutes,
        requiredCompletionPercent,
        averageMarkPercent,
        lowMarkCount,
        summaryText,
      },
    };
  }

  async createVoltPendingAction(input: CreateLedgerActionInput): Promise<VoltPendingActionLedgerRecord> {
    const parsedRole = parseStrictVoltRole(input.role);
    if (parsedRole.role === null) {
      throw new Error(parsedRole.status === "invalid" ? "ROLE_INVALID" : "ROLE_REQUIRED");
    }
    if (!isActionAllowedForRole(parsedRole.role, input.actionType)) {
      throw new Error("ROLE_FORBIDDEN");
    }
    const nowMs = input.nowMs ?? Date.now();
    const ttlMs = input.ttlMs ?? VOLT_PENDING_ACTION_TTL_MS;
    if (!hasValidRawTaskDurationToken(input.paramsJson, input.actionType)) {
      throw new Error("INVALID_CANONICAL_PARAMS");
    }
    const canonicalParams = canonicalizeParamsJson(input.paramsJson);
    if (canonicalParams === null) {
      throw new Error("INVALID_CANONICAL_PARAMS");
    }
    const actionId = generateServerActionId();
    const payloadHash = computeVoltActionPayloadHash({
      uid: input.uid,
      role: parsedRole.role,
      actionType: input.actionType,
      paramsJson: canonicalParams,
      consumesQuota: input.consumesQuota,
      sensitive: input.sensitive,
    });
    const record: VoltPendingActionLedgerRecord = {
      actionId,
      uid: input.uid,
      role: parsedRole.role,
      actionType: input.actionType,
      title: input.title,
      summary: input.summary,
      paramsJson: canonicalParams,
      payloadHash,
      consumesQuota: input.consumesQuota,
      sensitive: input.sensitive,
      status: "pending",
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      updatedAtMs: nowMs,
    };
    const ref = this.db
      .collection("users")
      .doc(input.uid)
      .collection("voltPendingActions")
      .doc(actionId);
    await ref.set({
      ...record,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return record;
  }

  async confirmVoltPendingAction(input: {
    uid: string;
    actionId: string;
    payloadHash?: string;
    paramsJson?: string;
    nowMs?: number;
  }): Promise<ConfirmLedgerOutcome> {
    const nowMs = input.nowMs ?? Date.now();
    const serverDate = utcDateString(new Date(nowMs));
    const userRef = this.db.collection("users").doc(input.uid);
    const pendingCol = userRef.collection("voltPendingActions");
    const actionRef = pendingCol.doc(input.actionId);
    const usageRef = userRef.collection("voltActionUsage").doc(serverDate);
    const activeExecutingQuery = pendingCol.where("status", "==", "executing");

    return this.db.runTransaction(async (tx) => {
      const [actionSnap, userSnap, usageSnap, executingSnap] = await Promise.all([
        tx.get(actionRef),
        tx.get(userRef),
        tx.get(usageRef),
        tx.get(activeExecutingQuery),
      ]);

      if (!actionSnap.exists) {
        return {
          ok: false,
          status: 404,
          errorCode: "ACTION_NOT_FOUND",
          error: "Pending action not found.",
        };
      }

      const data = actionSnap.data() as VoltPendingActionLedgerRecord;
      if (data.uid !== input.uid) {
        return {
          ok: false,
          status: 403,
          errorCode: "OWNER_MISMATCH",
          error: "You do not own this pending action.",
        };
      }

      const parsedRole = parseStrictVoltRole(userSnap.data()?.role);
      if (parsedRole.role === null) {
        return {
          ok: false,
          status: 403,
          errorCode: parsedRole.status === "invalid" ? "ROLE_INVALID" : "ROLE_REQUIRED",
          error:
            parsedRole.status === "invalid"
              ? "Your account role is invalid."
              : "Your account role is missing.",
        };
      }
      const authoritativeRole = parsedRole.role;
      if (data.role !== authoritativeRole) {
        return {
          ok: false,
          status: 403,
          errorCode: "ROLE_MISMATCH",
          error: "Account role no longer matches this pending action.",
        };
      }

      if (!isActionAllowedForRole(authoritativeRole, data.actionType)) {
        return {
          ok: false,
          status: 403,
          errorCode: "ROLE_FORBIDDEN",
          error: "You do not have permission to perform this action with your account role.",
        };
      }

      // Verify stored record integrity via canonical SHA-256 recomputation.
      const storedCanonicalParams = canonicalizeParamsJson(data.paramsJson);
      if (storedCanonicalParams === null) {
        return {
          ok: false,
          status: 409,
          errorCode: "PAYLOAD_MISMATCH",
          actionStatus: data.status,
          error: "Stored action parameters are invalid.",
        };
      }
      const recomputedHash = computeVoltActionPayloadHash({
        uid: data.uid,
        role: data.role,
        actionType: data.actionType,
        paramsJson: storedCanonicalParams,
        consumesQuota: Boolean(data.consumesQuota),
        sensitive: Boolean(data.sensitive),
      });
      if (!constantTimeHashEquals(recomputedHash, data.payloadHash)) {
        return {
          ok: false,
          status: 409,
          errorCode: "PAYLOAD_MISMATCH",
          actionStatus: data.status,
          error: "Action payload integrity check failed.",
        };
      }
      if (input.payloadHash !== undefined && !constantTimeHashEquals(input.payloadHash, data.payloadHash)) {
        return {
          ok: false,
          status: 409,
          errorCode: "PAYLOAD_MISMATCH",
          actionStatus: data.status,
          error: "Action payload hash does not match the server record.",
        };
      }
      if (input.paramsJson !== undefined) {
        if (!hasValidRawTaskDurationToken(input.paramsJson, data.actionType)) {
          return {
            ok: false,
            status: 409,
            errorCode: "PAYLOAD_MISMATCH",
            actionStatus: data.status,
            error: "Action parameters contain an invalid task duration format.",
          };
        }
        const clientCanonicalParams = canonicalizeParamsJson(input.paramsJson);
        if (clientCanonicalParams === null || clientCanonicalParams !== storedCanonicalParams) {
          return {
            ok: false,
            status: 409,
            errorCode: "PAYLOAD_MISMATCH",
            actionStatus: data.status,
            error: "Action parameters do not match the server record.",
          };
        }
      }

      // Enforce state transitions cleanly.
      if (data.status === "expired") {
        return {
          ok: false,
          status: 410,
          errorCode: "ACTION_EXPIRED",
          actionStatus: "expired",
          error: "This pending action has expired.",
        };
      }
      if (data.status === "cancelled") {
        return {
          ok: false,
          status: 409,
          errorCode: "ACTION_CANCELLED",
          actionStatus: "cancelled",
          error: "This action was cancelled.",
        };
      }
      if (data.status === "succeeded" || data.status === "failed") {
        return {
          ok: false,
          status: 409,
          errorCode: "ACTION_ALREADY_USED",
          actionStatus: data.status,
          error: "This action has already been processed.",
        };
      }
      if (data.status === "reconciliation_required") {
        return {
          ok: false,
          status: 409,
          errorCode: "RECONCILIATION_REQUIRED",
          actionStatus: "reconciliation_required",
          error: "This action requires status verification before retrying.",
        };
      }
      if (data.status === "executing") {
        const leaseExpired =
          typeof data.executionLeaseExpiresAtMs === "number" && nowMs >= data.executionLeaseExpiresAtMs;
        if (leaseExpired) {
          tx.update(actionRef, {
            status: "reconciliation_required",
            failureReason: "execution_lease_expired",
            updatedAtMs: nowMs,
            updatedAt: FieldValue.serverTimestamp(),
          });
          return {
            ok: false,
            status: 409,
            errorCode: "RECONCILIATION_REQUIRED",
            actionStatus: "reconciliation_required",
            error: "Previous execution timed out and requires reconciliation.",
          };
        }
        return {
          ok: false,
          status: 409,
          errorCode: "ACTION_IN_PROGRESS",
          actionStatus: "executing",
          error: "This action is already executing on another request or device.",
        };
      }

      if (nowMs >= data.expiresAtMs) {
        tx.update(actionRef, {
          status: "expired",
          updatedAtMs: nowMs,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {
          ok: false,
          status: 410,
          errorCode: "ACTION_EXPIRED",
          actionStatus: "expired",
          error: "This pending action has expired.",
        };
      }

      // Check quota + active in-flight reservations atomically for paid actions.
      const currentUsed = usageSnap.exists ? Number(usageSnap.data()?.countUsed ?? 0) : 0;
      if (data.consumesQuota) {
        const activeReservations = executingSnap.docs.reduce((acc, doc) => {
          if (doc.id === input.actionId) return acc;
          const d = doc.data() as Partial<VoltPendingActionLedgerRecord>;
          if (
            d.consumesQuota === true &&
            d.quotaDate === serverDate &&
            typeof d.executionLeaseExpiresAtMs === "number" &&
            d.executionLeaseExpiresAtMs > nowMs
          ) {
            return acc + 1;
          }
          return acc;
        }, 0);
        if (currentUsed + activeReservations >= VOLT_DAILY_ACTION_LIMIT) {
          return {
            ok: false,
            status: 429,
            errorCode: "QUOTA_EXHAUSTED",
            actionStatus: "pending",
            date: serverDate,
            countUsed: currentUsed,
            limit: VOLT_DAILY_ACTION_LIMIT,
            error: `Daily VOLT action limit (${VOLT_DAILY_ACTION_LIMIT}/day) reached.`,
          };
        }
      }

      const executionToken = generateExecutionToken();
      const executionLeaseExpiresAtMs = nowMs + VOLT_EXECUTION_LEASE_MS;
      tx.update(actionRef, {
        status: "executing",
        executionToken,
        quotaDate: serverDate,
        claimedAtMs: nowMs,
        executionLeaseExpiresAtMs,
        updatedAtMs: nowMs,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        actionId: data.actionId,
        actionType: data.actionType,
        paramsJson: storedCanonicalParams,
        payloadHash: data.payloadHash,
        consumesQuota: Boolean(data.consumesQuota),
        sensitive: Boolean(data.sensitive),
        status: "executing",
        executionToken,
        quotaDate: serverDate,
        executionLeaseExpiresAtMs,
        expiresAtMs: data.expiresAtMs,
      };
    });
  }

  async completeVoltPendingAction(input: {
    uid: string;
    actionId: string;
    executionToken: string;
    outcome: "succeeded" | "failed" | "reconciliation_required";
    failureReason?: string;
    syncStatus?: VoltSyncStatus;
    localVerified?: boolean;
    cloudVerified?: boolean;
    nowMs?: number;
  }): Promise<CompleteLedgerOutcome> {
    const nowMs = input.nowMs ?? Date.now();
    const userRef = this.db.collection("users").doc(input.uid);
    const actionRef = userRef.collection("voltPendingActions").doc(input.actionId);

    return this.db.runTransaction(async (tx) => {
      const actionSnap = await tx.get(actionRef);
      if (!actionSnap.exists) {
        return {
          ok: false,
          status: 404,
          errorCode: "ACTION_NOT_FOUND",
          error: "Pending action not found.",
        };
      }
      const data = actionSnap.data() as VoltPendingActionLedgerRecord;
      if (data.uid !== input.uid) {
        return {
          ok: false,
          status: 403,
          errorCode: "OWNER_MISMATCH",
          error: "You do not own this pending action.",
        };
      }
      if (!constantTimeTokenEquals(data.executionToken, input.executionToken)) {
        return {
          ok: false,
          status: 409,
          errorCode: "INVALID_EXECUTION_TOKEN",
          actionStatus: data.status,
          error: "Invalid execution token for this action.",
        };
      }

      const quotaDate = data.quotaDate || utcDateString(new Date(nowMs));
      const usageRef = userRef.collection("voltActionUsage").doc(quotaDate);
      const eventRef = userRef.collection("voltUsageEvents").doc(input.actionId);
      const [usageSnap, eventSnap] = await Promise.all([tx.get(usageRef), tx.get(eventRef)]);
      const currentUsed = usageSnap.exists ? Number(usageSnap.data()?.countUsed ?? 0) : 0;

      // Idempotent retry on already-finalized record with matching token & outcome.
      if (
        (data.status === "succeeded" ||
          data.status === "failed" ||
          data.status === "reconciliation_required") &&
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
          limit: VOLT_DAILY_ACTION_LIMIT,
          quotaEventId: data.quotaEventId ?? null,
          ...(data.syncStatus ? { syncStatus: data.syncStatus } : {}),
          ...(typeof data.localVerified === "boolean" ? { localVerified: data.localVerified } : {}),
          ...(typeof data.cloudVerified === "boolean" ? { cloudVerified: data.cloudVerified } : {}),
        };
      }

      if (data.status !== "executing") {
        return {
          ok: false,
          status: 409,
          errorCode:
            data.status === "reconciliation_required" ? "RECONCILIATION_REQUIRED" : "INVALID_STATE",
          actionStatus: data.status,
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          error: "Action is not in an executing state.",
        };
      }

      const safeReason =
        typeof input.failureReason === "string" ? input.failureReason.trim().slice(0, 240) : undefined;
      const nowTs = FieldValue.serverTimestamp();

      const normalizedSyncStatus: VoltSyncStatus | undefined =
        input.outcome === "reconciliation_required"
          ? "reconciliation_required"
          : input.syncStatus && isValidVoltSyncStatus(input.syncStatus)
            ? input.syncStatus
            : undefined;
      const normalizedLocalVerified: boolean | undefined =
        typeof input.localVerified === "boolean"
          ? input.localVerified
          : input.outcome === "failed"
            ? false
            : undefined;
      const normalizedCloudVerified: boolean | undefined =
        input.outcome === "succeeded" && normalizedSyncStatus === "synced"
          ? input.cloudVerified === true
          : input.outcome === "failed" || input.outcome === "reconciliation_required" || normalizedSyncStatus !== undefined
            ? false
            : undefined;

      const verificationPatch = {
        ...(normalizedSyncStatus ? { syncStatus: normalizedSyncStatus } : {}),
        ...(normalizedLocalVerified !== undefined ? { localVerified: normalizedLocalVerified } : {}),
        ...(normalizedCloudVerified !== undefined ? { cloudVerified: normalizedCloudVerified } : {}),
      };

      if (input.outcome === "failed" || input.outcome === "reconciliation_required") {
        tx.update(actionRef, {
          status: input.outcome,
          quotaConsumed: false,
          countUsedAfter: currentUsed,
          ...(safeReason ? { failureReason: safeReason } : {}),
          ...verificationPatch,
          updatedAtMs: nowMs,
          updatedAt: nowTs,
        });
        return {
          ok: true,
          alreadyCompleted: false,
          actionId: data.actionId,
          status: input.outcome,
          quotaConsumed: false,
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          quotaEventId: null,
          ...verificationPatch,
        };
      }

      // Reject missing or unverified success commits (never charge quota or mark succeeded without explicit localVerified === true).
      if (input.localVerified !== true || normalizedSyncStatus === "reconciliation_required") {
        tx.update(actionRef, {
          status: "reconciliation_required",
          quotaConsumed: false,
          countUsedAfter: currentUsed,
          failureReason: safeReason ?? (input.localVerified === undefined ? "missing_local_verification" : "unverified_outcome"),
          syncStatus: "reconciliation_required",
          localVerified: false,
          cloudVerified: false,
          updatedAtMs: nowMs,
          updatedAt: nowTs,
        });
        return {
          ok: false,
          status: 409,
          errorCode: "RECONCILIATION_REQUIRED",
          actionStatus: "reconciliation_required",
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          error: "Unverified action outcome cannot be finalized as succeeded.",
        };
      }

      // Free / read-only action: mark succeeded without debiting quota.
      if (!data.consumesQuota) {
        tx.update(actionRef, {
          status: "succeeded",
          quotaConsumed: false,
          countUsedAfter: currentUsed,
          ...verificationPatch,
          updatedAtMs: nowMs,
          updatedAt: nowTs,
        });
        return {
          ok: true,
          alreadyCompleted: false,
          actionId: data.actionId,
          status: "succeeded",
          quotaConsumed: false,
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          quotaEventId: null,
          ...verificationPatch,
        };
      }

      // Idempotency guard: if receipt event keyed by actionId already exists, never debit twice.
      if (eventSnap.exists) {
        tx.update(actionRef, {
          status: "succeeded",
          quotaConsumed: true,
          quotaEventId: input.actionId,
          countUsedAfter: currentUsed,
          updatedAtMs: nowMs,
          updatedAt: nowTs,
        });
        return {
          ok: true,
          alreadyCompleted: true,
          actionId: data.actionId,
          status: "succeeded",
          quotaConsumed: true,
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          quotaEventId: input.actionId,
        };
      }

      if (currentUsed >= VOLT_DAILY_ACTION_LIMIT) {
        tx.update(actionRef, {
          status: "reconciliation_required",
          quotaConsumed: false,
          failureReason: "quota_exhausted_at_commit",
          updatedAtMs: nowMs,
          updatedAt: nowTs,
        });
        return {
          ok: false,
          status: 409,
          errorCode: "QUOTA_EXHAUSTED",
          actionStatus: "reconciliation_required",
          date: quotaDate,
          countUsed: currentUsed,
          limit: VOLT_DAILY_ACTION_LIMIT,
          error: `Daily VOLT action limit (${VOLT_DAILY_ACTION_LIMIT}/day) reached.`,
        };
      }

      const nextCount = currentUsed + 1;
      tx.set(
        usageRef,
        {
          userId: input.uid,
          date: quotaDate,
          countUsed: nextCount,
          limit: VOLT_DAILY_ACTION_LIMIT,
          updatedAt: nowTs,
        },
        { merge: true },
      );
      tx.set(eventRef, {
        userId: input.uid,
        date: quotaDate,
        actionId: data.actionId,
        actionType: data.actionType,
        payloadHash: data.payloadHash,
        countAfter: nextCount,
        createdAt: nowTs,
      });
      tx.update(actionRef, {
        status: "succeeded",
        quotaConsumed: true,
        quotaEventId: data.actionId,
        countUsedAfter: nextCount,
        ...verificationPatch,
        updatedAtMs: nowMs,
        updatedAt: nowTs,
      });

      return {
        ok: true,
        alreadyCompleted: false,
        actionId: data.actionId,
        status: "succeeded",
        quotaConsumed: true,
        date: quotaDate,
        countUsed: nextCount,
        limit: VOLT_DAILY_ACTION_LIMIT,
        quotaEventId: data.actionId,
        ...verificationPatch,
      };
    });
  }

  async cancelVoltPendingAction(input: {
    uid: string;
    actionId: string;
    nowMs?: number;
  }): Promise<CancelLedgerOutcome> {
    const nowMs = input.nowMs ?? Date.now();
    const actionRef = this.db
      .collection("users")
      .doc(input.uid)
      .collection("voltPendingActions")
      .doc(input.actionId);

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(actionRef);
      if (!snap.exists) {
        return {
          ok: false,
          status: 404,
          errorCode: "ACTION_NOT_FOUND",
          error: "Pending action not found.",
        };
      }
      const data = snap.data() as VoltPendingActionLedgerRecord;
      if (data.uid !== input.uid) {
        return {
          ok: false,
          status: 403,
          errorCode: "OWNER_MISMATCH",
          error: "You do not own this pending action.",
        };
      }
      if (data.status === "cancelled") {
        return {
          ok: true,
          alreadyCancelled: true,
          actionId: data.actionId,
          status: "cancelled",
          quotaConsumed: false,
        };
      }
      if (data.status === "expired" || (data.status === "pending" && nowMs >= data.expiresAtMs)) {
        if (data.status === "pending") {
          tx.update(actionRef, {
            status: "expired",
            updatedAtMs: nowMs,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return {
          ok: false,
          status: 410,
          errorCode: "ACTION_EXPIRED",
          actionStatus: "expired",
          error: "This pending action has already expired.",
        };
      }
      if (data.status === "executing") {
        return {
          ok: false,
          status: 409,
          errorCode: "ACTION_IN_PROGRESS",
          actionStatus: "executing",
          error: "Cannot cancel an action that is already executing.",
        };
      }
      if (data.status === "reconciliation_required") {
        return {
          ok: false,
          status: 409,
          errorCode: "RECONCILIATION_REQUIRED",
          actionStatus: "reconciliation_required",
          error: "Action execution state is uncertain and cannot be cancelled.",
        };
      }
      if (data.status !== "pending") {
        return {
          ok: false,
          status: 409,
          errorCode: "ACTION_ALREADY_USED",
          actionStatus: data.status,
          error: "This action has already been processed.",
        };
      }

      tx.update(actionRef, {
        status: "cancelled",
        quotaConsumed: false,
        updatedAtMs: nowMs,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        ok: true,
        alreadyCancelled: false,
        actionId: data.actionId,
        status: "cancelled",
        quotaConsumed: false,
      };
    });
  }

  async getVoltPendingAction(input: {
    uid: string;
    actionId: string;
    nowMs?: number;
  }): Promise<GetLedgerActionOutcome> {
    const nowMs = input.nowMs ?? Date.now();
    const actionRef = this.db
      .collection("users")
      .doc(input.uid)
      .collection("voltPendingActions")
      .doc(input.actionId);

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(actionRef);
      if (!snap.exists) {
        return {
          ok: false,
          status: 404,
          errorCode: "ACTION_NOT_FOUND",
          error: "Pending action not found.",
        };
      }
      const data = snap.data() as VoltPendingActionLedgerRecord;
      if (data.uid !== input.uid) {
        return {
          ok: false,
          status: 403,
          errorCode: "OWNER_MISMATCH",
          error: "You do not own this pending action.",
        };
      }

      let status: VoltPendingActionStatus = data.status;
      let failureReason: string | null = data.failureReason ?? null;
      let updatedAtMs = data.updatedAtMs;

      if (status === "pending" && nowMs >= data.expiresAtMs) {
        status = "expired";
        updatedAtMs = nowMs;
        tx.update(actionRef, {
          status,
          updatedAtMs,
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else if (
        status === "executing" &&
        typeof data.executionLeaseExpiresAtMs === "number" &&
        nowMs >= data.executionLeaseExpiresAtMs
      ) {
        status = "reconciliation_required";
        failureReason = failureReason ?? "execution_lease_expired";
        updatedAtMs = nowMs;
        tx.update(actionRef, {
          status,
          failureReason,
          updatedAtMs,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {
        ok: true,
        action: {
          actionId: data.actionId,
          actionType: data.actionType,
          status,
          payloadHash: data.payloadHash,
          consumesQuota: Boolean(data.consumesQuota),
          sensitive: Boolean(data.sensitive),
          expiresAtMs: data.expiresAtMs,
          createdAtMs: data.createdAtMs,
          updatedAtMs,
          quotaConsumed: Boolean(data.quotaConsumed),
          quotaDate: data.quotaDate ?? null,
          countUsedAfter: typeof data.countUsedAfter === "number" ? data.countUsedAfter : null,
          failureReason,
          syncStatus: data.syncStatus ?? null,
          localVerified: typeof data.localVerified === "boolean" ? data.localVerified : null,
          cloudVerified: typeof data.cloudVerified === "boolean" ? data.cloudVerified : null,
        },
      };
    });
  }
}
