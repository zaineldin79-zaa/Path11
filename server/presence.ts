import { db } from './db.ts';

/**
 * A student is considered "active" if their last activity timestamp is within
 * this window AND they have not explicitly gone offline afterwards.
 * Keeps status accurate even after sudden internet loss or app termination.
 */
export const STUDENT_ACTIVE_WINDOW_MS = 2 * 60 * 1000;

/**
 * Minimum interval between passive SQLite writes per session/user to avoid
 * unnecessary database write churn.
 */
export const PRESENCE_WRITE_THROTTLE_MS = 30 * 1000;

/**
 * Minimum interval between explicit client heartbeats (unless forced on
 * login/register or returning to foreground).
 */
export const HEARTBEAT_WRITE_MIN_MS = 15 * 1000;

export interface StudentActivityStatus {
  status: 'active' | 'offline';
  lastActiveAt: string | null;
}

const lastSessionTouchMs = new Map<string, number>();
const lastUserTouchMs = new Map<string, number>();

export function shouldTouchSession(tokenHash: string, nowMs: number = Date.now()): boolean {
  const prev = lastSessionTouchMs.get(tokenHash);
  if (prev !== undefined && nowMs - prev < PRESENCE_WRITE_THROTTLE_MS) {
    return false;
  }
  lastSessionTouchMs.set(tokenHash, nowMs);
  return true;
}

export function clearSessionTouch(tokenHash: string): void {
  lastSessionTouchMs.delete(tokenHash);
}

/**
 * Records that a student was active right now. Writes are throttled in memory
 * so normal browsing/heartbeats never flood SQLite.
 */
export function touchUserPresence(
  userId: string,
  options?: { force?: boolean; minIntervalMs?: number },
): string | null {
  const nowMs = Date.now();
  const minInterval = options?.minIntervalMs ?? PRESENCE_WRITE_THROTTLE_MS;
  const prev = lastUserTouchMs.get(userId);
  if (!options?.force && prev !== undefined && nowMs - prev < minInterval) {
    return null;
  }

  const nowIso = new Date(nowMs).toISOString();
  db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(nowIso, userId);
  lastUserTouchMs.set(userId, nowMs);
  return nowIso;
}

/**
 * Marks a user as offline (e.g., on logout, page hide, or backgrounding) while
 * preserving last_active_at so parents still see when they were last active.
 */
export function markUserOffline(userId: string): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE users
     SET presence_offline_at = ?,
         last_active_at = COALESCE(last_active_at, ?)
     WHERE id = ?`,
  ).run(nowIso, nowIso, userId);
  lastUserTouchMs.delete(userId);
}

function computeActivityStatus(
  lastActiveAt: string | null | undefined,
  presenceOfflineAt: string | null | undefined,
  nowMs: number = Date.now(),
): StudentActivityStatus {
  const normalizedLastActive =
    typeof lastActiveAt === 'string' && lastActiveAt.trim() ? lastActiveAt : null;
  if (!normalizedLastActive) {
    return { status: 'offline', lastActiveAt: null };
  }

  const lastActiveMs = Date.parse(normalizedLastActive);
  if (!Number.isFinite(lastActiveMs)) {
    return { status: 'offline', lastActiveAt: null };
  }

  const offlineMs =
    typeof presenceOfflineAt === 'string' && presenceOfflineAt.trim()
      ? Date.parse(presenceOfflineAt)
      : Number.NaN;

  const explicitlyOffline = Number.isFinite(offlineMs) && offlineMs >= lastActiveMs;
  const withinWindow = nowMs - lastActiveMs <= STUDENT_ACTIVE_WINDOW_MS;

  return {
    status: !explicitlyOffline && withinWindow ? 'active' : 'offline',
    lastActiveAt: normalizedLastActive,
  };
}

/**
 * Reads only the student's presence timestamps (never tokens, IPs, or session metadata).
 * Falls back to the latest non-expired session timestamp if users.last_active_at is null.
 */
export function getStudentActivityStatus(studentId: string): StudentActivityStatus {
  const nowMs = Date.now();
  const row = db
    .prepare(
      `SELECT last_active_at, presence_offline_at
       FROM users
       WHERE id = ? AND user_type = 'student'`,
    )
    .get(studentId) as
    | { last_active_at: string | null; presence_offline_at: string | null }
    | undefined;

  if (!row) {
    return { status: 'offline', lastActiveAt: null };
  }

  let effectiveLastActive = row.last_active_at;
  if (!effectiveLastActive) {
    const fallback = db
      .prepare(
        `SELECT MAX(last_active_at) AS last_active_at
         FROM sessions
         WHERE user_id = ? AND expires_at > ?`,
      )
      .get(studentId, new Date(nowMs).toISOString()) as
      | { last_active_at: string | null }
      | undefined;
    effectiveLastActive = fallback?.last_active_at ?? null;
  }

  return computeActivityStatus(effectiveLastActive, row.presence_offline_at, nowMs);
}

/**
 * Returns activity status exclusively for students explicitly approved for this parent.
 */
export function getApprovedChildrenActivity(
  parentId: string,
): Array<{ studentId: string; status: 'active' | 'offline'; lastActiveAt: string | null }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const rows = db
    .prepare(
      `SELECT s.id AS student_id,
              s.last_active_at,
              s.presence_offline_at,
              (
                SELECT MAX(sess.last_active_at)
                FROM sessions sess
                WHERE sess.user_id = s.id AND sess.expires_at > ?
              ) AS session_last_active_at
       FROM parent_student_links l
       INNER JOIN users p ON p.id = l.parent_id
       INNER JOIN users s ON s.id = l.student_id
       WHERE l.parent_id = ?
         AND l.status = 'approved'
         AND p.user_type = 'parent'
         AND s.user_type = 'student'
       ORDER BY l.responded_at ASC, l.requested_at ASC`,
    )
    .all(nowIso, parentId) as Array<{
    student_id: string;
    last_active_at: string | null;
    presence_offline_at: string | null;
    session_last_active_at: string | null;
  }>;

  return rows.map((row) => {
    const effectiveLastActive = row.last_active_at ?? row.session_last_active_at ?? null;
    const status = computeActivityStatus(effectiveLastActive, row.presence_offline_at, nowMs);
    return {
      studentId: row.student_id,
      status: status.status,
      lastActiveAt: status.lastActiveAt,
    };
  });
}
