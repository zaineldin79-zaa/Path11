import { db } from './db.ts';
import { createNotification } from './notifications.ts';

export type ChallengeFormatId = '1v1' | '1v1v1' | '1v1v1v1';

export const CHALLENGE_FORMAT_RULES: Record<
  ChallengeFormatId,
  { format: ChallengeFormatId; totalParticipants: 2 | 3 | 4; friendsRequired: 1 | 2 | 3 }
> = {
  '1v1': { format: '1v1', totalParticipants: 2, friendsRequired: 1 },
  '1v1v1': { format: '1v1v1', totalParticipants: 3, friendsRequired: 2 },
  '1v1v1v1': { format: '1v1v1v1', totalParticipants: 4, friendsRequired: 3 },
};

export const APPROVED_DURATION_PRESETS = [1, 3, 7, 14, 30] as const;
export const MIN_DURATION_DAYS = 1;
export const MAX_DURATION_DAYS = 365;

export interface ParticipantProgressMetrics {
  userId: string;
  /** Average daily completion percentage (0..100) across days with required tasks. Null if no required tasks scheduled in window yet. */
  completionPercent: number | null;
  /** Percentage (0..100) of scheduled required-task days completed on-schedule based on verified timestamps. Null if not enough data yet. */
  consistencyPercent: number | null;
  /** Number of challenge days evaluated so far that contained required tasks. */
  daysEvaluated: number;
  /** Daily aggregate snapshots (never includes private task titles, notes, or schedules). */
  dailySnapshots: Array<{
    date: string;
    completionPercent: number;
    onSchedule: boolean | null;
  }>;
}

export interface RankedStanding {
  userId: string;
  rank: number | null;
  isWinner: boolean;
  isTie: boolean;
}

/**
 * Converts an ISO timestamp to YYYY-MM-DD in UTC.
 */
function toDateKeyUtc(isoOrMs: string | number): string {
  const date = new Date(isoOrMs);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysUtc(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return toDateKeyUtc(dt.getTime());
}

/**
 * Enumerates date keys from startDateKey through endDateKey inclusive.
 */
function listDateKeys(startDateKey: string, endDateKey: string): string[] {
  const keys: string[] = [];
  if (endDateKey < startDateKey) return keys;
  let cursor = startDateKey;
  let guard = 0;
  while (cursor <= endDateKey && guard < MAX_DURATION_DAYS + 5) {
    keys.push(cursor);
    cursor = addDaysUtc(cursor, 1);
    guard += 1;
  }
  return keys;
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Evaluates whether a single required task's verified `completed_at` timestamp aligns with
 * its planned date and optional `start_time` (within a generous same-day window, allowing
 * up to 24h drift only if no start_time was specified).
 * Strictly reads verified database records; never trusts self-reported claims.
 */
function isTaskCompletedOnSchedule(
  taskDate: string,
  startTime: string | null,
  durationMinutes: number | null,
  completedAtIso: string | null,
): boolean {
  if (!completedAtIso) return false;
  const completedMs = Date.parse(completedAtIso);
  if (Number.isNaN(completedMs)) return false;

  const completedDateKey = toDateKeyUtc(completedMs);
  if (!startTime || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(startTime)) {
    // No specific start hour scheduled — count as on-schedule when completed on the planned day
    return completedDateKey === taskDate;
  }

  // With a scheduled time, check that completion happened on the planned day and not drastically past the planned window
  const [y, m, d] = taskDate.split('-').map(Number);
  const [hh, mm] = startTime.split(':').map(Number);
  const scheduledStartMs = Date.UTC(y, m - 1, d, hh, mm);
  const blockMs = Math.max(30, durationMinutes ?? 60) * 60 * 1000;
  // Allow completing up to 2 hours past the end of the planned block (or any earlier time the same day)
  const latestOnScheduleMs = scheduledStartMs + blockMs + 2 * 60 * 60 * 1000;
  return completedDateKey === taskDate && completedMs <= latestOnScheduleMs;
}

/**
 * Computes verified aggregate challenge metrics for a single user across the challenge window.
 *
 * Anti-gaming & privacy guarantees:
 * - Reads ONLY `is_required = 1` tasks from `planner_tasks` (optional tasks are excluded).
 * - Uses average daily completion % rather than raw completed-task counts so users are never
 *   rewarded for creating extra or trivial tasks.
 * - Returns aggregate percentages only — NEVER exposes private task titles, notes, or schedules.
 */
export function calculateVerifiedParticipantMetrics(
  userId: string,
  startedAtIso: string,
  endsAtIso: string,
  nowMs: number = Date.now(),
): ParticipantProgressMetrics {
  const startDateKey = toDateKeyUtc(startedAtIso);
  const endMs = Date.parse(endsAtIso);
  const effectiveEndMs = Math.min(Number.isNaN(endMs) ? nowMs : endMs, nowMs);
  const evalEndDateKey = toDateKeyUtc(effectiveEndMs);
  const dateKeys = listDateKeys(startDateKey, evalEndDateKey);

  if (dateKeys.length === 0) {
    return {
      userId,
      completionPercent: null,
      consistencyPercent: null,
      daysEvaluated: 0,
      dailySnapshots: [],
    };
  }

  // Only select aggregate-needed columns; task titles and notes are never even queried.
  const rows = db
    .prepare(
      `SELECT task_date, start_time, duration_minutes, is_completed, completed_at
       FROM planner_tasks
       WHERE user_id = ?
         AND is_required = 1
         AND task_date BETWEEN ? AND ?`,
    )
    .all(userId, startDateKey, evalEndDateKey) as Array<{
    task_date: string;
    start_time: string | null;
    duration_minutes: number | null;
    is_completed: number;
    completed_at: string | null;
  }>;

  const byDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const bucket = byDate.get(row.task_date) ?? [];
    bucket.push(row);
    byDate.set(row.task_date, bucket);
  }

  const dailySnapshots: ParticipantProgressMetrics['dailySnapshots'] = [];
  let completionSum = 0;
  let completionDays = 0;
  let scheduledDays = 0;
  let onScheduleDays = 0;

  for (const dateKey of dateKeys) {
    const dayTasks = byDate.get(dateKey);
    if (!dayTasks || dayTasks.length === 0) {
      continue;
    }

    const totalRequired = dayTasks.length;
    const completedRequired = dayTasks.filter((t) => t.is_completed === 1).length;
    const dayPct = roundOneDecimal((completedRequired / totalRequired) * 100);

    let onScheduleCount = 0;
    for (const task of dayTasks) {
      if (
        task.is_completed === 1 &&
        isTaskCompletedOnSchedule(
          task.task_date,
          task.start_time,
          task.duration_minutes,
          task.completed_at,
        )
      ) {
        onScheduleCount += 1;
      }
    }

    const dayOnSchedule = onScheduleCount === totalRequired;
    scheduledDays += 1;
    if (dayOnSchedule) {
      onScheduleDays += 1;
    }

    completionSum += dayPct;
    completionDays += 1;
    dailySnapshots.push({
      date: dateKey,
      completionPercent: dayPct,
      onSchedule: dayOnSchedule,
    });
  }

  return {
    userId,
    completionPercent:
      completionDays > 0 ? roundOneDecimal(completionSum / completionDays) : null,
    consistencyPercent:
      scheduledDays > 0 ? roundOneDecimal((onScheduleDays / scheduledDays) * 100) : null,
    daysEvaluated: completionDays,
    dailySnapshots,
  };
}

/**
 * MODULAR SCORING & RANKING ADAPTER (Provisional — final weighted formula pending)
 *
 * Intentionally does NOT invent arbitrary points, XP, bonuses, or weighted formulas.
 * Orders participants neutrally using verified daily completion percentage first and
 * verified schedule consistency percentage second. Exact equal metrics are preserved
 * as ties rather than broken arbitrarily.
 */
export function computeProvisionalStandings(
  metrics: ParticipantProgressMetrics[],
): {
  standings: RankedStanding[];
  winnerUserId: string | null;
  isTie: boolean;
} {
  if (metrics.length === 0) {
    return { standings: [], winnerUserId: null, isTie: false };
  }

  const hasAnyVerifiedData = metrics.some((m) => m.daysEvaluated > 0);
  if (!hasAnyVerifiedData) {
    return {
      standings: metrics.map((m) => ({
        userId: m.userId,
        rank: null,
        isWinner: false,
        isTie: false,
      })),
      winnerUserId: null,
      isTie: false,
    };
  }

  const comparableValue = (m: ParticipantProgressMetrics) => ({
    completion: m.completionPercent ?? -1,
    consistency: m.consistencyPercent ?? -1,
  });

  const sorted = [...metrics].sort((a, b) => {
    const va = comparableValue(a);
    const vb = comparableValue(b);
    if (vb.completion !== va.completion) return vb.completion - va.completion;
    if (vb.consistency !== va.consistency) return vb.consistency - va.consistency;
    return 0;
  });

  const rankByUser = new Map<string, number>();
  let currentRank = 1;
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0) {
      const prev = comparableValue(sorted[i - 1]);
      const curr = comparableValue(sorted[i]);
      if (curr.completion !== prev.completion || curr.consistency !== prev.consistency) {
        currentRank = i + 1;
      }
    }
    rankByUser.set(sorted[i].userId, currentRank);
  }

  const topCount = sorted.filter((m) => rankByUser.get(m.userId) === 1).length;
  const isTie = topCount > 1;
  const winnerUserId = isTie ? null : sorted[0]?.userId ?? null;

  return {
    standings: metrics.map((m) => {
      const rank = rankByUser.get(m.userId) ?? null;
      return {
        userId: m.userId,
        rank,
        isWinner: rank === 1 && !isTie,
        isTie: rank === 1 && isTie,
      };
    }),
    winnerUserId,
    isTie,
  };
}

export interface StoredFinalRankingEntry {
  userId: string;
  rank: number | null;
  completionPercent: number | null;
  consistencyPercent: number | null;
  daysEvaluated: number;
  isWinner: boolean;
  isTie: boolean;
}

/**
 * Refreshes verified daily progress snapshots & participant aggregate metrics for an active
 * challenge, and automatically finalizes it once `now >= ends_at` (saving final rankings,
 * winner/tie state, and sending deduplicated completion notifications to every participant).
 */
export function refreshAndMaybeFinalizeChallenge(challengeId: string): void {
  const challenge = db
    .prepare(
      `SELECT id, format, duration_days, status, started_at, ends_at
       FROM planner_challenges
       WHERE id = ?`,
    )
    .get(challengeId) as
    | {
        id: string;
        format: ChallengeFormatId;
        duration_days: number;
        status: string;
        started_at: string | null;
        ends_at: string | null;
      }
    | undefined;

  if (!challenge || challenge.status !== 'active' || !challenge.started_at || !challenge.ends_at) {
    return;
  }

  const participants = db
    .prepare(
      `SELECT user_id FROM planner_challenge_participants
       WHERE challenge_id = ? AND invite_status = 'accepted'`,
    )
    .all(challengeId) as Array<{ user_id: string }>;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const endMs = Date.parse(challenge.ends_at);
  const shouldFinalize = !Number.isNaN(endMs) && nowMs >= endMs;

  const evalNowMs = shouldFinalize ? endMs : nowMs;
  const metricsList = participants.map((p) =>
    calculateVerifiedParticipantMetrics(p.user_id, challenge.started_at!, challenge.ends_at!, evalNowMs),
  );
  const { standings, winnerUserId, isTie } = computeProvisionalStandings(metricsList);
  const standingByUser = new Map(standings.map((s) => [s.userId, s]));

  const upsertSnapshot = db.prepare(
    `INSERT INTO challenge_daily_progress (
       challenge_id, user_id, progress_date, completion_percent, consistency_on_schedule, evaluated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(challenge_id, user_id, progress_date) DO UPDATE SET
       completion_percent = excluded.completion_percent,
       consistency_on_schedule = excluded.consistency_on_schedule,
       evaluated_at = excluded.evaluated_at`,
  );

  const updateParticipant = db.prepare(
    `UPDATE planner_challenge_participants
     SET completion_percent = ?,
         consistency_percent = ?,
         days_evaluated = ?,
         rank = ?,
         is_winner = ?
     WHERE challenge_id = ? AND user_id = ?`,
  );

  const finalRankings: StoredFinalRankingEntry[] = metricsList
    .map((m) => {
      const st = standingByUser.get(m.userId);
      return {
        userId: m.userId,
        rank: st?.rank ?? null,
        completionPercent: m.completionPercent,
        consistencyPercent: m.consistencyPercent,
        daysEvaluated: m.daysEvaluated,
        isWinner: Boolean(st?.isWinner),
        isTie: Boolean(st?.isTie),
      };
    })
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));

  let finalizedNow = false;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const m of metricsList) {
      for (const snap of m.dailySnapshots) {
        upsertSnapshot.run(
          challengeId,
          m.userId,
          snap.date,
          snap.completionPercent,
          snap.onSchedule === null ? null : snap.onSchedule ? 1 : 0,
          nowIso,
        );
      }
      const st = standingByUser.get(m.userId);
      updateParticipant.run(
        m.completionPercent,
        m.consistencyPercent,
        m.daysEvaluated,
        st?.rank ?? null,
        st?.isWinner ? 1 : 0,
        challengeId,
        m.userId,
      );
    }

    if (shouldFinalize) {
      const updateRes = db
        .prepare(
          `UPDATE planner_challenges
           SET status = 'completed',
               completed_at = ?,
               winner_user_id = ?,
               is_tie = ?,
               final_rankings_json = ?
           WHERE id = ? AND status = 'active'`,
        )
        .run(nowIso, winnerUserId, isTie ? 1 : 0, JSON.stringify(finalRankings), challengeId);
      finalizedNow = Number(updateRes.changes ?? 0) > 0;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (finalizedNow) {
    const winnerName = winnerUserId
      ? (() => {
          const row = db
            .prepare('SELECT username, display_name FROM users WHERE id = ?')
            .get(winnerUserId) as { username: string; display_name: string | null } | undefined;
          return row?.display_name?.trim() || row?.username || null;
        })()
      : null;

    const hasData = metricsList.some((m) => m.daysEvaluated > 0);
    for (const p of participants) {
      let message: string;
      if (!hasData) {
        message = `Your ${challenge.format} challenge (${challenge.duration_days}d) has ended. No required planner tasks were recorded during the window.`;
      } else if (isTie) {
        message = `Your ${challenge.format} challenge (${challenge.duration_days}d) ended in a tie. Tap to view the final rankings.`;
      } else if (winnerUserId === p.user_id) {
        message = `You finished #1 in your ${challenge.format} challenge (${challenge.duration_days}d)! Tap to view the final rankings.`;
      } else if (winnerName) {
        message = `Your ${challenge.format} challenge (${challenge.duration_days}d) is complete. ${winnerName} finished #1. Tap to view rankings.`;
      } else {
        message = `Your ${challenge.format} challenge (${challenge.duration_days}d) is complete. Tap to view the final rankings.`;
      }

      createNotification({
        userId: p.user_id,
        category: 'challenges',
        preferenceKey: ['challengeCompletion', 'challengeFinalResults'],
        title: 'Challenge completed',
        message,
        dedupeKey: `challenge_final:${challengeId}:${p.user_id}`,
        refType: 'challenge',
        refId: challengeId,
        targetScreen: 'community',
        targetSection: 'challenges',
        targetItemId: challengeId,
      });
    }
  }
}
