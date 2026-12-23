// Secure, non-credential device cache & idempotent offline sync queue for PATH Student Mode.
// Never stores auth tokens, passwords, answer keys, or marks submissions as succeeded while offline.
import { apiFetch } from './apiClient';

export interface OfflineQueuedOp {
  clientOpId: string;
  type: 'planner_create_task' | 'planner_toggle_task' | 'revision_update_status';
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface OfflineSyncResultItem {
  clientOpId: string;
  status: 'synced' | 'duplicate' | 'conflict' | 'error';
  message?: string;
  serverId?: string;
}

const CACHE_PREFIX = 'path_offline_cache_v1:';
const QUEUE_PREFIX = 'path_offline_queue_v1:';
const DRAFT_PREFIX = 'path_offline_draft_v1:';

function safeReadJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function saveOfflineCache<T>(userId: string, scope: string, data: T): void {
  safeWriteJson(`${CACHE_PREFIX}${userId}:${scope}`, {
    savedAt: new Date().toISOString(),
    data,
  });
}

export function readOfflineCache<T>(userId: string, scope: string): { savedAt: string; data: T } | null {
  return safeReadJson<{ savedAt: string; data: T }>(`${CACHE_PREFIX}${userId}:${scope}`);
}

export function saveAssignmentDraft(
  userId: string,
  assignmentId: string,
  draft: { writtenAnswer?: string; mcqAnswers?: Record<string, number[]> },
): void {
  safeWriteJson(`${DRAFT_PREFIX}${userId}:${assignmentId}`, {
    updatedAt: new Date().toISOString(),
    ...draft,
  });
}

export function readAssignmentDraft(userId: string, assignmentId: string): {
  updatedAt: string;
  writtenAnswer?: string;
  mcqAnswers?: Record<string, number[]>;
} | null {
  return safeReadJson(`${DRAFT_PREFIX}${userId}:${assignmentId}`);
}

export function clearAssignmentDraft(userId: string, assignmentId: string): void {
  try {
    window.localStorage.removeItem(`${DRAFT_PREFIX}${userId}:${assignmentId}`);
  } catch {
    // ignore
  }
}

export function getOfflineQueue(userId: string): OfflineQueuedOp[] {
  return safeReadJson<OfflineQueuedOp[]>(`${QUEUE_PREFIX}${userId}`) ?? [];
}

export function enqueueOfflineOp(
  userId: string,
  op: Omit<OfflineQueuedOp, 'clientOpId' | 'createdAt'>,
): OfflineQueuedOp {
  const queue = getOfflineQueue(userId);
  const entry: OfflineQueuedOp = {
    ...op,
    clientOpId: `op_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    createdAt: new Date().toISOString(),
  };
  queue.push(entry);
  safeWriteJson(`${QUEUE_PREFIX}${userId}`, queue.slice(-50));
  window.dispatchEvent(new CustomEvent('path:offline-queue-changed', { detail: { userId } }));
  return entry;
}

export function removeOfflineOps(userId: string, opIds: string[]): void {
  const drop = new Set(opIds);
  const remaining = getOfflineQueue(userId).filter((op) => !drop.has(op.clientOpId));
  safeWriteJson(`${QUEUE_PREFIX}${userId}`, remaining);
  window.dispatchEvent(new CustomEvent('path:offline-queue-changed', { detail: { userId } }));
}

export async function flushOfflineQueue(userId: string): Promise<{
  ok: boolean;
  synced: number;
  conflicts: OfflineSyncResultItem[];
  errors: OfflineSyncResultItem[];
}> {
  if (!navigator.onLine) {
    return { ok: false, synced: 0, conflicts: [], errors: [] };
  }
  const queue = getOfflineQueue(userId);
  if (queue.length === 0) {
    return { ok: true, synced: 0, conflicts: [], errors: [] };
  }

  try {
    const res = await apiFetch('/api/offline/sync', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'PATH-Web',
      },
      body: JSON.stringify({ operations: queue }),
    });
    if (!res.ok) {
      return { ok: false, synced: 0, conflicts: [], errors: [] };
    }
    const body = (await res.json()) as { results?: OfflineSyncResultItem[] };
    const results = Array.isArray(body.results) ? body.results : [];
    const doneIds: string[] = [];
    const conflicts: OfflineSyncResultItem[] = [];
    const errors: OfflineSyncResultItem[] = [];
    let synced = 0;

    for (const r of results) {
      if (r.status === 'synced' || r.status === 'duplicate') {
        doneIds.push(r.clientOpId);
        synced += 1;
      } else if (r.status === 'conflict') {
        doneIds.push(r.clientOpId);
        conflicts.push(r);
      } else {
        errors.push(r);
      }
    }

    if (doneIds.length > 0) {
      removeOfflineOps(userId, doneIds);
    }
    return { ok: true, synced, conflicts, errors };
  } catch {
    return { ok: false, synced: 0, conflicts: [], errors: [] };
  }
}
