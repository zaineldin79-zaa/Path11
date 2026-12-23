import crypto from 'node:crypto';
import { db } from './db.ts';
import { createNotification } from './notifications.ts';
import { rankLeaderboardEntries } from './social.ts';
import { getStudentClassroomPoints } from './autoPoints.ts';
import { recordAndNotifyParentTopThree } from './parentHelpers.ts';

export interface SummitLeaderboardEntry {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isSelf: boolean;
  homeworkCompleted: number;
  homeworkTotal: number;
  homeworkMarks: number;
  homeworkMaxMarks: number;
  examsCompleted: number;
  examsTotal: number;
  examMarks: number;
  examMaxMarks: number;
  smartmarkCompleted: number;
  smartmarkMarks: number;
  smartmarkMaxMarks: number;
  totalPoints: number;
  pathScore: number | null;
  hasMarks: boolean;
  rank: number | null;
}

export interface SummitRankEvent {
  id: string;
  userId: string;
  fromRank: number | null;
  toRank: number;
  points: number;
  eventType: 'climbed' | 'summit' | 'overtaken';
  eventSeq: number;
  createdAt: string;
}

function roundPoints(val: number): number {
  return Math.round(val * 100) / 100;
}

function formatOrdinal(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}

function getClassroomName(classroomId: string): string {
  const row = db
    .prepare('SELECT name FROM classrooms WHERE id = ?')
    .get(classroomId) as { name: string } | undefined;
  return row?.name ?? 'your classroom';
}

/**
 * Computes genuine classroom rankings using existing classroom points only:
 * - Marked homework submissions (marks_awarded)
 * - Graded & released exam submissions (total_marks_awarded)
 * - Official SmartMark submissions (auto_marked / teacher_reviewed, official_total_marks)
 * Ties follow the existing `rankLeaderboardEntries` competition ranking rules (1, 2, 2, 4).
 */
export function computeClassroomLeaderboard(
  classroomId: string,
  viewerUserId: string | null,
): {
  scoringConfigured: boolean;
  entries: SummitLeaderboardEntry[];
} {
  const students = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_url
       FROM classroom_members m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.classroom_id = ? AND m.role = 'student'
       ORDER BY u.username_lower ASC`,
    )
    .all(classroomId) as unknown as Array<{
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
  }>;

  const totalHw = Number(
    (
      db
        .prepare('SELECT COUNT(*) AS c FROM homework_assignments WHERE classroom_id = ?')
        .get(classroomId) as { c: number }
    )?.c ?? 0,
  );

  const totalReleasedExams = Number(
    (
      db
        .prepare('SELECT COUNT(*) AS c FROM exams WHERE classroom_id = ? AND results_released = 1')
        .get(classroomId) as { c: number }
    )?.c ?? 0,
  );

  let anyScored = false;
  const rawEntries = students.map((student) => {
    const hwAgg = db
      .prepare(
        `SELECT COUNT(*) AS completed,
                COALESCE(SUM(s.marks_awarded), 0) AS marks_sum,
                COALESCE(SUM(CASE WHEN s.marks_awarded IS NOT NULL THEN a.max_marks ELSE 0 END), 0) AS max_sum
         FROM homework_submissions s
         INNER JOIN homework_assignments a ON a.id = s.assignment_id
         WHERE a.classroom_id = ? AND s.student_id = ? AND s.status = 'marked'`,
      )
      .get(classroomId, student.id) as {
      completed: number;
      marks_sum: number;
      max_sum: number;
    };

    const examAgg = db
      .prepare(
        `SELECT COUNT(*) AS completed,
                COALESCE(SUM(s.total_marks_awarded), 0) AS marks_sum,
                COALESCE(SUM(CASE WHEN s.total_marks_awarded IS NOT NULL THEN e.total_marks ELSE 0 END), 0) AS max_sum
         FROM exam_submissions s
         INNER JOIN exams e ON e.id = s.exam_id
         WHERE e.classroom_id = ? AND e.results_released = 1
           AND s.student_id = ? AND s.status = 'graded'`,
      )
      .get(classroomId, student.id) as {
      completed: number;
      marks_sum: number;
      max_sum: number;
    };

    const smAgg = db
      .prepare(
        `SELECT COUNT(*) AS completed,
                COALESCE(SUM(s.official_total_marks), 0) AS marks_sum,
                COALESCE(SUM(CASE WHEN s.official_total_marks IS NOT NULL THEN s.max_marks ELSE 0 END), 0) AS max_sum
         FROM smartmark_submissions s
         INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
         WHERE a.classroom_id = ? AND s.student_id = ?
           AND s.status IN ('auto_marked', 'teacher_reviewed')
           AND s.official_total_marks IS NOT NULL`,
      )
      .get(classroomId, student.id) as {
      completed: number;
      marks_sum: number;
      max_sum: number;
    };

    const homeworkMarks = roundPoints(Number(hwAgg.marks_sum ?? 0));
    const examMarks = roundPoints(Number(examAgg.marks_sum ?? 0));
    const smartmarkMarks = roundPoints(Number(smAgg.marks_sum ?? 0));
    const ledger = getStudentClassroomPoints(classroomId, student.id);
    const totalPoints = ledger.hasLedgerPoints
      ? ledger.totalPoints
      : roundPoints(homeworkMarks + examMarks + smartmarkMarks);
    const hasMarks =
      ledger.hasLedgerPoints ||
      Number(hwAgg.max_sum ?? 0) > 0 ||
      Number(examAgg.max_sum ?? 0) > 0 ||
      Number(smAgg.max_sum ?? 0) > 0 ||
      totalPoints > 0;

    if (hasMarks) anyScored = true;

    return {
      userId: student.id,
      username: student.username,
      displayName: student.display_name?.trim() || student.username,
      avatarUrl: student.avatar_url ?? null,
      isSelf: viewerUserId ? student.id === viewerUserId : false,
      homeworkCompleted: Number(hwAgg.completed ?? 0),
      homeworkTotal: totalHw,
      homeworkMarks,
      homeworkMaxMarks: roundPoints(Number(hwAgg.max_sum ?? 0)),
      examsCompleted: Number(examAgg.completed ?? 0),
      examsTotal: totalReleasedExams,
      examMarks,
      examMaxMarks: roundPoints(Number(examAgg.max_sum ?? 0)),
      smartmarkCompleted: Number(smAgg.completed ?? 0),
      smartmarkMarks,
      smartmarkMaxMarks: roundPoints(Number(smAgg.max_sum ?? 0)),
      totalPoints,
      hasMarks,
    };
  });

  const ranked = rankLeaderboardEntries(
    rawEntries.map((r) => ({
      userId: r.userId,
      username: r.username,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl,
      score: r.hasMarks ? r.totalPoints : null,
      isCurrentUser: r.isSelf,
    })),
  );

  const byUserId = new Map(rawEntries.map((r) => [r.userId, r]));
  const entries: SummitLeaderboardEntry[] = ranked.map((rk) => {
    const base = byUserId.get(rk.userId)!;
    return {
      ...base,
      pathScore: base.hasMarks ? base.totalPoints : null,
      rank: rk.position,
    };
  });

  return {
    scoringConfigured: anyScored,
    entries,
  };
}

/**
 * Compares live classroom rankings against the last stored snapshot.
 * Records genuine rank-change events (played once per viewer) and dispatches
 * deduplicated PATH notifications for climbs, reaching the summit, and overtakes.
 */
export function recordClassroomRankingChanges(classroomId: string): SummitRankEvent[] {
  const { entries } = computeClassroomLeaderboard(classroomId, null);
  if (entries.length === 0) return [];

  const prevRows = db
    .prepare(
      'SELECT user_id, last_rank, last_points FROM classroom_rank_snapshots WHERE classroom_id = ?',
    )
    .all(classroomId) as unknown as Array<{
    user_id: string;
    last_rank: number | null;
    last_points: number;
  }>;
  const prevByUser = new Map(prevRows.map((r) => [r.user_id, r]));

  const maxSeqRow = db
    .prepare(
      'SELECT COALESCE(MAX(event_seq), 0) AS max_seq FROM classroom_rank_events WHERE classroom_id = ?',
    )
    .get(classroomId) as { max_seq: number } | undefined;
  let nextSeq = Number(maxSeqRow?.max_seq ?? 0) + 1;

  const hadPreviousRankedSnapshot = prevRows.some((r) => r.last_rank !== null);
  const nowIso = new Date().toISOString();
  const classroomName = getClassroomName(classroomId);
  const createdEvents: SummitRankEvent[] = [];

  const upsertSnapshot = db.prepare(
    `INSERT INTO classroom_rank_snapshots (classroom_id, user_id, last_rank, last_points, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(classroom_id, user_id) DO UPDATE SET
       last_rank = excluded.last_rank,
       last_points = excluded.last_points,
       updated_at = excluded.updated_at`,
  );

  const insertEvent = db.prepare(
    `INSERT INTO classroom_rank_events (
       id, classroom_id, user_id, from_rank, to_rank, points, event_type, event_seq, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const entry of entries) {
    const prev = prevByUser.get(entry.userId);
    const prevRank = prev?.last_rank ?? null;
    const nextRank = entry.rank;

    upsertSnapshot.run(classroomId, entry.userId, nextRank, entry.totalPoints, nowIso);

    if (nextRank === null || nextRank > 5) continue;
    if (prevRank === nextRank) continue;

    // Determine genuine event type (only emit overtakes/climbs if a prior rank existed OR first entry onto the top 5 podium with prior classroom rankings)
    let eventType: SummitRankEvent['eventType'] | null = null;
    if (prevRank !== null && nextRank < prevRank) {
      eventType = nextRank === 1 ? 'summit' : 'climbed';
    } else if (prevRank !== null && nextRank > prevRank) {
      eventType = 'overtaken';
    } else if (prevRank === null && hadPreviousRankedSnapshot && nextRank === 1) {
      eventType = 'summit';
    } else if (prevRank === null && hadPreviousRankedSnapshot && nextRank <= 5) {
      eventType = 'climbed';
    }

    if (!eventType) continue;

    const eventId = crypto.randomUUID();
    const seq = nextSeq++;
    insertEvent.run(
      eventId,
      classroomId,
      entry.userId,
      prevRank,
      nextRank,
      entry.totalPoints,
      eventType,
      seq,
      nowIso,
    );

    createdEvents.push({
      id: eventId,
      userId: entry.userId,
      fromRank: prevRank,
      toRank: nextRank,
      points: entry.totalPoints,
      eventType,
      eventSeq: seq,
      createdAt: nowIso,
    });

    // Dispatch deduped PATH notification honoring user preferences & quiet hours
    const title =
      eventType === 'summit'
        ? "You've reached the classroom summit! 🏆"
        : eventType === 'climbed'
          ? `You've climbed to ${formatOrdinal(nextRank)} place! ⚡`
          : "You've been overtaken in the classroom leaderboard.";

    const message =
      eventType === 'summit'
        ? `You now lead ${classroomName} with ${entry.totalPoints} pts.`
        : eventType === 'climbed'
          ? `Great climb in ${classroomName} (${entry.totalPoints} pts).`
          : `You moved to ${formatOrdinal(nextRank)} place in ${classroomName} (${entry.totalPoints} pts).`;

    createNotification({
      userId: entry.userId,
      category: 'classrooms',
      preferenceKey:
        eventType === 'summit'
          ? 'summitAchievements'
          : eventType === 'climbed'
            ? 'summitRankChanges'
            : 'summitOvertaking',
      title,
      message,
      dedupeKey: `rank:${classroomId}:${entry.userId}:${seq}`,
      refType: 'classroom_leaderboard',
      refId: eventId,
      classroomId,
      targetScreen: 'community',
      targetSection: 'classrooms',
      targetSubtab: 'leaderboard',
      targetItemId: classroomId,
    });

    if (nextRank >= 1 && nextRank <= 3) {
      recordAndNotifyParentTopThree({
        studentId: entry.userId,
        classroomId,
        classroomName,
        rank: nextRank,
        points: entry.totalPoints,
        eventId,
        achievedAtIso: nowIso,
      });
    }
  }

  // Also capture initial top-three placements in newly scored classrooms so parents
  // always receive a genuine achievement when their child enters rank 1, 2, or 3.
  if (!hadPreviousRankedSnapshot) {
    for (const entry of entries) {
      if (entry.rank === null || entry.rank < 1 || entry.rank > 3 || !entry.hasMarks) continue;
      recordAndNotifyParentTopThree({
        studentId: entry.userId,
        classroomId,
        classroomName,
        rank: entry.rank,
        points: entry.totalPoints,
        eventId: `init:${classroomId}:${entry.userId}:r${entry.rank}`,
        achievedAtIso: nowIso,
      });
    }
  }

  return createdEvents;
}

export function getUnseenRankEvents(
  classroomId: string,
  viewerId: string,
): SummitRankEvent[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.user_id, e.from_rank, e.to_rank, e.points, e.event_type, e.event_seq, e.created_at
       FROM classroom_rank_events e
       LEFT JOIN classroom_rank_event_views v
         ON v.event_id = e.id AND v.viewer_id = ?
       WHERE e.classroom_id = ? AND v.event_id IS NULL
       ORDER BY e.event_seq ASC
       LIMIT 20`,
    )
    .all(viewerId, classroomId) as unknown as Array<{
    id: string;
    user_id: string;
    from_rank: number | null;
    to_rank: number;
    points: number;
    event_type: 'climbed' | 'summit' | 'overtaken';
    event_seq: number;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    fromRank: r.from_rank,
    toRank: r.to_rank,
    points: r.points,
    eventType: r.event_type,
    eventSeq: r.event_seq,
    createdAt: r.created_at,
  }));
}

export function markRankEventsViewed(
  classroomId: string,
  viewerId: string,
  eventIds: string[],
): number {
  const cleanIds = Array.from(new Set(eventIds.filter((x) => typeof x === 'string' && x.length > 0))).slice(0, 50);
  if (cleanIds.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO classroom_rank_event_views (event_id, viewer_id, viewed_at)
     SELECT id, ?, ? FROM classroom_rank_events WHERE id = ? AND classroom_id = ?`,
  );

  let marked = 0;
  for (const eid of cleanIds) {
    const res = stmt.run(viewerId, nowIso, eid, classroomId);
    marked += Number(res.changes ?? 0);
  }
  return marked;
}
