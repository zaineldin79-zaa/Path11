import crypto from "node:crypto";
import type { VoltRole } from "./types.ts";

export const VOLT_PENDING_ACTION_TTL_MS = 15 * 60 * 1000;
export const VOLT_EXECUTION_LEASE_MS = 60 * 1000;

export type VoltPendingActionStatus =
  | "pending"
  | "executing"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired"
  | "reconciliation_required";

export type VoltSyncStatus =
  | "not_applicable"
  | "local_only"
  | "verification_pending"
  | "sync_pending"
  | "synced"
  | "sync_failed"
  | "reconciliation_required";

export const VALID_VOLT_SYNC_STATUSES: ReadonlySet<VoltSyncStatus> = new Set([
  "not_applicable",
  "local_only",
  "verification_pending",
  "sync_pending",
  "synced",
  "sync_failed",
  "reconciliation_required",
]);

export function isValidVoltSyncStatus(raw: unknown): raw is VoltSyncStatus {
  return typeof raw === "string" && VALID_VOLT_SYNC_STATUSES.has(raw as VoltSyncStatus);
}

export interface VoltPendingActionLedgerRecord {
  actionId: string;
  uid: string;
  role: VoltRole;
  actionType: string;
  title: string;
  summary: string;
  paramsJson: string;
  payloadHash: string;
  consumesQuota: boolean;
  sensitive: boolean;
  status: VoltPendingActionStatus;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
  quotaDate?: string;
  executionToken?: string;
  claimedAtMs?: number;
  executionLeaseExpiresAtMs?: number;
  quotaConsumed?: boolean;
  quotaEventId?: string;
  countUsedAfter?: number;
  failureReason?: string;
  syncStatus?: VoltSyncStatus;
  localVerified?: boolean;
  cloudVerified?: boolean;
}

export interface CreateLedgerActionInput {
  uid: string;
  role: VoltRole;
  actionType: string;
  title: string;
  summary: string;
  paramsJson: string;
  consumesQuota: boolean;
  sensitive: boolean;
  nowMs?: number;
  ttlMs?: number;
}

export type ConfirmLedgerErrorCode =
  | "ACTION_NOT_FOUND"
  | "OWNER_MISMATCH"
  | "ROLE_REQUIRED"
  | "ROLE_INVALID"
  | "ROLE_MISMATCH"
  | "ROLE_FORBIDDEN"
  | "PAYLOAD_MISMATCH"
  | "ACTION_EXPIRED"
  | "ACTION_CANCELLED"
  | "ACTION_ALREADY_USED"
  | "ACTION_IN_PROGRESS"
  | "RECONCILIATION_REQUIRED"
  | "QUOTA_EXHAUSTED";

export type ConfirmLedgerOutcome =
  | {
      ok: true;
      actionId: string;
      actionType: string;
      paramsJson: string;
      payloadHash: string;
      consumesQuota: boolean;
      sensitive: boolean;
      status: "executing";
      executionToken: string;
      quotaDate: string;
      executionLeaseExpiresAtMs: number;
      expiresAtMs: number;
    }
  | {
      ok: false;
      status: 403 | 404 | 409 | 410 | 429;
      errorCode: ConfirmLedgerErrorCode;
      actionStatus?: VoltPendingActionStatus;
      date?: string;
      countUsed?: number;
      limit?: number;
      error: string;
    };

export type CompleteLedgerOutcome =
  | {
      ok: true;
      alreadyCompleted: boolean;
      actionId: string;
      status: "succeeded" | "failed" | "reconciliation_required";
      quotaConsumed: boolean;
      date: string;
      countUsed: number;
      limit: number;
      quotaEventId: string | null;
      syncStatus?: VoltSyncStatus;
      localVerified?: boolean;
      cloudVerified?: boolean;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      errorCode:
        | "ACTION_NOT_FOUND"
        | "OWNER_MISMATCH"
        | "INVALID_EXECUTION_TOKEN"
        | "INVALID_STATE"
        | "QUOTA_EXHAUSTED"
        | "RECONCILIATION_REQUIRED";
      actionStatus?: VoltPendingActionStatus;
      date?: string;
      countUsed?: number;
      limit?: number;
      error: string;
    };

export type CancelLedgerOutcome =
  | {
      ok: true;
      alreadyCancelled: boolean;
      actionId: string;
      status: "cancelled";
      quotaConsumed: false;
    }
  | {
      ok: false;
      status: 403 | 404 | 409 | 410;
      errorCode:
        | "ACTION_NOT_FOUND"
        | "OWNER_MISMATCH"
        | "ACTION_EXPIRED"
        | "ACTION_IN_PROGRESS"
        | "ACTION_ALREADY_USED"
        | "RECONCILIATION_REQUIRED";
      actionStatus?: VoltPendingActionStatus;
      error: string;
    };

export type GetLedgerActionOutcome =
  | {
      ok: true;
      action: {
        actionId: string;
        actionType: string;
        status: VoltPendingActionStatus;
        payloadHash: string;
        consumesQuota: boolean;
        sensitive: boolean;
        expiresAtMs: number;
        createdAtMs: number;
        updatedAtMs: number;
        quotaConsumed: boolean;
        quotaDate: string | null;
        countUsedAfter: number | null;
        failureReason: string | null;
        syncStatus: VoltSyncStatus | null;
        localVerified: boolean | null;
        cloudVerified: boolean | null;
      };
    }
  | {
      ok: false;
      status: 403 | 404;
      errorCode: "ACTION_NOT_FOUND" | "OWNER_MISMATCH";
      error: string;
    };

export function generateServerActionId(): string {
  return `vact_${crypto.randomBytes(12).toString("hex")}`;
}

export function generateExecutionToken(): string {
  return `vexec_${crypto.randomBytes(16).toString("hex")}`;
}

export function isValidActionId(raw: unknown): raw is string {
  return typeof raw === "string" && /^vact_[a-f0-9]{12,48}$/.test(raw);
}

function sortJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = sortJsonValue(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Produces a deterministic sorted-key JSON string for action parameters so
 * hash verification is invariant to JSON key ordering.
 */
export function canonicalizeParamsJson(rawParamsJson: string): string | null {
  try {
    const parsed = JSON.parse(rawParamsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return JSON.stringify(sortJsonValue(parsed));
  } catch {
    return null;
  }
}

export function computeVoltActionPayloadHash(params: {
  uid: string;
  role: VoltRole;
  actionType: string;
  paramsJson: string;
  consumesQuota: boolean;
  sensitive: boolean;
}): string {
  const canonicalParams = canonicalizeParamsJson(params.paramsJson);
  if (canonicalParams === null) {
    throw new Error("INVALID_CANONICAL_PARAMS");
  }
  const canonicalEnvelope = JSON.stringify({
    v: 1,
    uid: params.uid,
    role: params.role,
    actionType: params.actionType,
    params: JSON.parse(canonicalParams),
    consumesQuota: params.consumesQuota,
    sensitive: params.sensitive,
  });
  return crypto.createHash("sha256").update(canonicalEnvelope, "utf8").digest("hex");
}

export function constantTimeHashEquals(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== 64 || b.length !== 64) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function constantTimeTokenEquals(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}
