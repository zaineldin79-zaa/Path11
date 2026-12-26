import crypto from "node:crypto";
import type {
  CancelLedgerOutcome,
  CompleteLedgerOutcome,
  ConfirmLedgerOutcome,
  CreateLedgerActionInput,
  GetLedgerActionOutcome,
  VoltPendingActionLedgerRecord,
  VoltPendingActionStatus,
} from "./voltLedger.ts";

export interface CredentialRecord {
  uid: string;
  username: string;
  usernameLower: string;
  passwordHash: string;
  passwordSalt: string;
  recoveryEmail: string | null;
  recoveryEmailHash: string | null;
  providers: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ResetTokenRecord {
  tokenHash: string;
  uid: string;
  expiresAtMs: number;
  used: boolean;
}

export interface RegisterInput {
  uid: string;
  username: string;
  usernameLower: string;
  fullName: string;
  passwordHash: string;
  passwordSalt: string;
  recoveryEmail: string | null;
  recoveryEmailHash: string | null;
}

export interface SetPasswordInput {
  uid: string;
  username: string;
  usernameLower: string;
  passwordHash: string;
  passwordSalt: string;
  recoveryEmail: string | null;
  recoveryEmailHash: string | null;
  providers: string[];
}

export type RegisterOutcome =
  | { ok: true; record: CredentialRecord }
  | { ok: false; code: "USERNAME_TAKEN" | "EMAIL_TAKEN" };

export interface VoltActionConsumeResult {
  allowed: boolean;
  date: string;
  countUsed: number;
  limit: number;
  eventId?: string;
}

export type ScoringSourceType = "homework" | "exam" | "smartmark";

export interface AwardPointsRequest {
  callerUid: string;
  sourceType: ScoringSourceType;
  sourceId: string;
  classroomId: string;
  studentId?: string;
  title?: string;
}

export type AwardPointsOutcome =
  | {
      ok: true;
      alreadyAwarded: boolean;
      studentId: string;
      basePoints: number;
      bonusPoints: number;
      finalPoints: number;
      newTotal: number;
      rank: number;
      lowMarkAlertCreated: boolean;
      topThreeCreated: boolean;
      ledgerId: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      error: string;
    };

export interface ParentWeeklyReportOutcome {
  ok: true;
  report: {
    id: string;
    studentId: string;
    parentUids: string[];
    weekStartDate: string;
    weekEndDate: string;
    totalFocusMinutes: number;
    requiredCompletionPercent: number;
    averageMarkPercent: number;
    lowMarkCount: number;
    summaryText: string;
  };
}

export type WeeklyReportResult =
  | ParentWeeklyReportOutcome
  | { ok: false; status: 400 | 403 | 404; error: string };

export type VoltRole = "student" | "teacher" | "parent";
export type AppLanguageCode = "en" | "ar" | "fr";
export type VoltChatMode = "chat" | "tutorial" | "action";
export type VoltChatMood = "idle" | "greeting" | "thinking" | "responding" | "excited" | "celebrating";

export function parseStrictVoltRole(
  raw: unknown,
): { role: VoltRole; status: "ok" } | { role: null; status: "missing" | "invalid" } {
  if (raw === null || raw === undefined) {
    return { role: null, status: "missing" };
  }
  if (typeof raw !== "string") {
    return { role: null, status: "invalid" };
  }
  const clean = raw.trim().toUpperCase();
  if (!clean) {
    return { role: null, status: "missing" };
  }
  if (clean === "STUDENT") return { role: "student", status: "ok" };
  if (clean === "TEACHER") return { role: "teacher", status: "ok" };
  if (clean === "PARENT") return { role: "parent", status: "ok" };
  return { role: null, status: "invalid" };
}

export interface UserVoltProfile {
  role: VoltRole | null;
  roleStatus?: "ok" | "missing" | "invalid";
  language: AppLanguageCode;
  actionDate: string;
  actionsUsedToday: number;
}

export interface VoltChatHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface VoltChatRequest {
  message: string;
  language: AppLanguageCode;
  history: VoltChatHistoryItem[];
  attachmentName?: string;
  attachmentText?: string;
  contextJson?: string;
}

export interface VoltChatPendingAction {
  id: string;
  actionType: string;
  title: string;
  summary: string;
  paramsJson: string;
  sensitive?: boolean;
  consumesQuota?: boolean;
  payloadHash?: string;
  expiresAtMs?: number;
  status?: VoltPendingActionStatus;
}

export interface VoltChatResponse {
  assistantMessage: {
    id: string;
    role: "assistant";
    mode: VoltChatMode;
    content: string;
    mood: VoltChatMood;
    action: VoltChatPendingAction | null;
    createdAt: string;
  };
  actionQuota: {
    used: number;
    limit: number;
    remaining: number;
    limitReached: boolean;
    date: string;
  };
  model: string;
}

export interface AuthBrokerStore {
  isUsernameAvailable(usernameLower: string): Promise<boolean>;
  getCredentialByUid(uid: string): Promise<CredentialRecord | null>;
  getCredentialByUsername(usernameLower: string): Promise<CredentialRecord | null>;
  getCredentialByRecoveryEmailHash(emailHash: string): Promise<CredentialRecord | null>;
  registerAtomic(input: RegisterInput): Promise<RegisterOutcome>;
  setPasswordAtomic(input: SetPasswordInput): Promise<RegisterOutcome>;
  createResetToken(record: ResetTokenRecord): Promise<void>;
  consumeResetTokenAndUpdatePassword(
    tokenHash: string,
    passwordHash: string,
    passwordSalt: string,
    nowMs: number,
  ): Promise<{ ok: true; uid: string } | { ok: false; error: string }>;
  consumeVoltAction(uid: string, actionType: string, now?: Date): Promise<VoltActionConsumeResult>;
  getUserVoltProfile?(uid: string, now?: Date): Promise<UserVoltProfile>;
  awardVerifiedPoints(input: AwardPointsRequest): Promise<AwardPointsOutcome>;
  generateWeeklyParentReport(callerUid: string, targetStudentId: string, now?: Date): Promise<WeeklyReportResult>;
  createVoltPendingAction?(input: CreateLedgerActionInput): Promise<VoltPendingActionLedgerRecord>;
  confirmVoltPendingAction?(input: {
    uid: string;
    actionId: string;
    payloadHash?: string;
    paramsJson?: string;
    nowMs?: number;
  }): Promise<ConfirmLedgerOutcome>;
  completeVoltPendingAction?(input: {
    uid: string;
    actionId: string;
    executionToken: string;
    outcome: "succeeded" | "failed" | "reconciliation_required";
    failureReason?: string;
    syncStatus?: import("./voltLedger.ts").VoltSyncStatus;
    localVerified?: boolean;
    cloudVerified?: boolean;
    nowMs?: number;
  }): Promise<CompleteLedgerOutcome>;
  cancelVoltPendingAction?(input: {
    uid: string;
    actionId: string;
    nowMs?: number;
  }): Promise<CancelLedgerOutcome>;
  getVoltPendingAction?(input: {
    uid: string;
    actionId: string;
    nowMs?: number;
  }): Promise<GetLedgerActionOutcome>;
}

export function generateUid(): string {
  return `usr_${crypto.randomBytes(12).toString("hex")}`;
}

export const VOLT_DAILY_ACTION_LIMIT = 10;
export const FIRST_SUBMISSION_BONUS_POINTS = 10.0;
export const LOW_MARK_THRESHOLD_PERCENT = 50.0;

export function utcDateString(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function calculateAutoPoints(
  marksEarned: number,
  totalMarks: number,
  isFirstSubmission: boolean,
): { basePoints: number; bonusPoints: number; finalPoints: number } {
  if (totalMarks <= 0) {
    const bonus = isFirstSubmission ? FIRST_SUBMISSION_BONUS_POINTS : 0;
    return { basePoints: 0, bonusPoints: bonus, finalPoints: bonus };
  }
  const raw = (marksEarned / totalMarks) * 100.0;
  const clamped = Math.max(0, Math.min(100, raw));
  const basePoints = Math.round(clamped * 100) / 100;
  const bonusPoints = isFirstSubmission ? FIRST_SUBMISSION_BONUS_POINTS : 0;
  const finalPoints = Math.round((basePoints + bonusPoints) * 100) / 100;
  return { basePoints, bonusPoints, finalPoints };
}
