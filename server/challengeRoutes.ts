import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import { areUsersBlocked } from './social.ts';
import { createNotification } from './notifications.ts';
import {
  APPROVED_DURATION_PRESETS,
  CHALLENGE_FORMAT_RULES,
  MAX_DURATION_DAYS,
  MIN_DURATION_DAYS,
  refreshAndMaybeFinalizeChallenge,
} from './challengeScoring.ts';
import type { ChallengeFormatId } from './challengeScoring.ts';

interface ChallengeRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const VALID_FORMATS = new Set<string>(['1v1', '1v1v1', '1v1v1v1']);
const DAY_MS = 24 * 60 * 60 * 1000;

function areConfirmedFriends(userA: string, userB: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM friendships
       WHERE status = 'accepted'
         AND ((requester_id = ? AND recipient_id = ?)
           OR (requester_id = ? AND recipient_id = ?))
       LIMIT 1`,
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

function loadChallengeForUser(challengeId: string, viewerId: string) {
  const challenge = db
    .prepare(
      `SELECT id, initiator_id, format, duration_days, status,
              started_at, ends_at, completed_at, winner_user_id, is_tie, created_at
       FROM planner_challenges
       WHERE id = ?`,
    )
    .get(challengeId) as
    | {
        id: string;
        initiator_id: string;
        format: ChallengeFormatId;
        duration_days: number;
        status: 'pending' | 'active' | 'completed' | 'cancelled';
        started_at: string | null;
        ends_at: string | null;
        completed_at: string | null;
        winner_user_id: string | null;
        is_tie: number;
        created_at: string;
      }
    | undefined;

  if (!challenge) return null;

  const participants = db
    .prepare(
      `SELECT p.user_id, p.invite_status, p.completion_percent, p.consistency_percent,
              p.days_evaluated, p.rank, p.is_winner, p.responded_at, p.joined_at,
              u.username, u.display_name, u.avatar_url
       FROM planner_challenge_participants p
       INNER JOIN users u ON u.id = p.user_id
       WHERE p.challenge_id = ?
       ORDER BY
         CASE WHEN p.rank IS NULL THEN 1 ELSE 0 END ASC,
         p.rank ASC,
         p.joined_at ASC`,
    )
    .all(challengeId) as Array<{
    user_id: string;
    invite_status: 'accepted' | 'invited' | 'declined';
    completion_percent: number | null;
    consistency_percent: number | null;
    days_evaluated: number;
    rank: number | null;
    is_winner: number;
    responded_at: string | null;
    joined_at: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
  }>;

  const me = participants.find((p) => p.user_id === viewerId);
  if (!me) return null;

  const nowMs = Date.now();
  const endMs = challenge.ends_at ? Date.parse(challenge.ends_at) : NaN;
  const remainingMs =
    challenge.status === 'active' && !Number.isNaN(endMs)
      ? Math.max(0, endMs - nowMs)
      : null;

  const rules = CHALLENGE_FORMAT_RULES[challenge.format];
  const isTie = challenge.is_tie === 1;

  return {
    id: challenge.id,
    format: challenge.format,
    participantLimit: rules.totalParticipants,
    durationDays: challenge.duration_days,
    createdBy: challenge.initiator_id,
    status: challenge.status,
    startedAt: challenge.started_at,
    endsAt: challenge.ends_at,
    remainingMs,
    completedAt: challenge.completed_at,
    winnerUserId: challenge.winner_user_id,
    isTie,
    createdAt: challenge.created_at,
    myInviteStatus: me.invite_status,
    participantCount: participants.length,
    // Strictly aggregate progress metrics — never exposes private planner task descriptions or schedules.
    participants: participants.map((p) => ({
      userId: p.user_id,
      username: p.username,
      displayName: p.display_name?.trim() || p.username,
      avatarUrl: p.avatar_url,
      isSelf: p.user_id === viewerId,
      isInitiator: p.user_id === challenge.initiator_id,
      inviteStatus: p.invite_status,
      respondedAt: p.responded_at,
      completionPercent:
        typeof p.completion_percent === 'number' ? p.completion_percent : null,
      consistencyPercent:
        typeof p.consistency_percent === 'number' ? p.consistency_percent : null,
      daysEvaluated: Number(p.days_evaluated ?? 0),
      rank: typeof p.rank === 'number' ? p.rank : null,
      isWinner: p.is_winner === 1,
      isTie: isTie && p.rank === 1,
    })),
  };
}

export function registerChallengeRoutes(
  app: Express,
  deps: ChallengeRouteDeps,
): void {
  const { getAuthenticatedUser } = deps;

  // Returns ONLY the three approved formats and duration options (no activity catalogue templates)
  app.get('/api/challenges/config', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view challenges.' });
      return;
    }

    res.status(200).json({
      formats: [
        CHALLENGE_FORMAT_RULES['1v1'],
        CHALLENGE_FORMAT_RULES['1v1v1'],
        CHALLENGE_FORMAT_RULES['1v1v1v1'],
      ],
      durationPresets: [...APPROVED_DURATION_PRESETS],
      minDurationDays: MIN_DURATION_DAYS,
      maxDurationDays: MAX_DURATION_DAYS,
    });
  });

  // Backwards-safe endpoint returning zero templates (catalogue removed)
  app.get('/api/challenges/templates', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view challenges.' });
      return;
    }
    res.status(200).json({
      formats: [
        CHALLENGE_FORMAT_RULES['1v1'],
        CHALLENGE_FORMAT_RULES['1v1v1'],
        CHALLENGE_FORMAT_RULES['1v1v1v1'],
      ],
      durationPresets: [...APPROVED_DURATION_PRESETS],
      minDurationDays: MIN_DURATION_DAYS,
      maxDurationDays: MAX_DURATION_DAYS,
      templates: [],
    });
  });

  // List caller's challenges (auto-refreshes verified planner metrics & finalizes ended challenges)
  app.get('/api/challenges', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your challenges.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT c.id, c.status
         FROM planner_challenge_participants p
         INNER JOIN planner_challenges c ON c.id = p.challenge_id
         WHERE p.user_id = ?
         ORDER BY c.created_at DESC`,
      )
      .all(user.id) as Array<{ id: string; status: string }>;

    for (const row of rows) {
      if (row.status === 'active') {
        try {
          refreshAndMaybeFinalizeChallenge(row.id);
        } catch {
          // Continue returning other challenges cleanly
        }
      }
    }

    const challenges = rows
      .map((r) => loadChallengeForUser(r.id, user.id))
      .filter((item): item is NonNullable<typeof item> => item !== null);

    res.status(200).json({ challenges });
  });

  // Create a challenge strictly using 1v1 / 1v1v1 / 1v1v1v1, chosen duration, and exact accepted friends
  app.post('/api/challenges', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to start a challenge.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const rawFormat = typeof body?.format === 'string' ? body.format.trim() : '';
    if (!VALID_FORMATS.has(rawFormat)) {
      res.status(400).json({
        error: 'Please select one of the official PATH formats: 1v1, 1v1v1, or 1v1v1v1.',
      });
      return;
    }
    const format = rawFormat as ChallengeFormatId;
    const rules = CHALLENGE_FORMAT_RULES[format];

    const rawDuration = Number(body?.durationDays);
    if (
      !Number.isInteger(rawDuration) ||
      rawDuration < MIN_DURATION_DAYS ||
      rawDuration > MAX_DURATION_DAYS
    ) {
      res.status(400).json({
        error: `Challenge duration must be a whole number of days between ${MIN_DURATION_DAYS} and ${MAX_DURATION_DAYS}.`,
      });
      return;
    }

    const rawFriendIds = body?.friendUserIds;
    if (!Array.isArray(rawFriendIds)) {
      res.status(400).json({
        error: `Please select exactly ${rules.friendsRequired} accepted ${
          rules.friendsRequired === 1 ? 'friend' : 'friends'
        } for ${format}.`,
      });
      return;
    }

    const cleanedIds = rawFriendIds
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    if (cleanedIds.includes(user.id)) {
      res.status(400).json({ error: 'You cannot invite yourself to a challenge.' });
      return;
    }

    const uniqueFriendIds = Array.from(new Set(cleanedIds));
    if (uniqueFriendIds.length !== cleanedIds.length) {
      res.status(400).json({ error: 'Duplicate participants are not allowed.' });
      return;
    }

    if (uniqueFriendIds.length !== rules.friendsRequired) {
      res.status(400).json({
        error: `${format} requires exactly ${rules.friendsRequired} accepted ${
          rules.friendsRequired === 1 ? 'friend' : 'friends'
        } (${rules.totalParticipants} participants total).`,
      });
      return;
    }

    for (const friendId of uniqueFriendIds) {
      if (areUsersBlocked(user.id, friendId)) {
        res.status(403).json({ error: 'You cannot invite a blocked user to a challenge.' });
        return;
      }
      if (!areConfirmedFriends(user.id, friendId)) {
        res.status(403).json({
          error: 'You can only invite accepted PATH friends to a challenge.',
        });
        return;
      }
    }

    const challengeId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO planner_challenges (
           id, initiator_id, format, duration_days, status,
           started_at, ends_at, completed_at, winner_user_id, is_tie, final_rankings_json, created_at
         ) VALUES (?, ?, ?, ?, 'pending', NULL, NULL, NULL, NULL, 0, NULL, ?)`,
      ).run(challengeId, user.id, format, rawDuration, nowIso);

      const pStmt = db.prepare(
        `INSERT INTO planner_challenge_participants (
           challenge_id, user_id, invite_status, completion_percent, consistency_percent,
           days_evaluated, rank, is_winner, responded_at, joined_at
         ) VALUES (?, ?, ?, NULL, NULL, 0, NULL, 0, ?, ?)`,
      );
      pStmt.run(challengeId, user.id, 'accepted', nowIso, nowIso);
      for (const friendId of uniqueFriendIds) {
        pStmt.run(challengeId, friendId, 'invited', null, nowIso);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const created = loadChallengeForUser(challengeId, user.id);
    if (created) {
      const senderLabel = user.display_name?.trim() || user.username;
      const daysLabel = `${rawDuration} ${rawDuration === 1 ? 'day' : 'days'}`;
      for (const friendId of uniqueFriendIds) {
        createNotification({
          userId: friendId,
          category: 'challenges',
          preferenceKey: 'challengeInvitations',
          title: 'Challenge invitation',
          message: `${senderLabel} invited you to a ${format} challenge (${daysLabel}).`,
          dedupeKey: `challenge_inv:${challengeId}:${friendId}`,
          refType: 'challenge',
          refId: challengeId,
          targetScreen: 'community',
          targetSection: 'challenges',
          targetItemId: challengeId,
        });
      }
    }

    res.status(201).json({ challenge: created });
  });

  // Accept or decline a challenge invitation (starts only once EVERY participant accepts)
  app.post('/api/challenges/:id/respond', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const challengeId = req.params.id;
    const body = req.body as Record<string, unknown> | undefined;
    const action = body?.action;
    if (action !== 'accept' && action !== 'decline') {
      res.status(400).json({ error: 'Invalid response action.' });
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let startedNow = false;
    let challengeFormat = '';
    let durationDays = 1;

    db.exec('BEGIN IMMEDIATE');
    try {
      const challenge = db
        .prepare('SELECT id, format, duration_days, status FROM planner_challenges WHERE id = ?')
        .get(challengeId) as
        | { id: string; format: string; duration_days: number; status: string }
        | undefined;
      if (!challenge) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Challenge not found.' });
        return;
      }
      if (challenge.status !== 'pending') {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'This challenge is no longer waiting for responses.' });
        return;
      }
      challengeFormat = challenge.format;
      durationDays = challenge.duration_days;

      const participant = db
        .prepare(
          'SELECT invite_status FROM planner_challenge_participants WHERE challenge_id = ? AND user_id = ?',
        )
        .get(challengeId, user.id) as { invite_status: string } | undefined;
      if (!participant) {
        db.exec('ROLLBACK');
        res.status(403).json({ error: 'You are not invited to this challenge.' });
        return;
      }
      if (participant.invite_status !== 'invited') {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'You have already responded to this invitation.' });
        return;
      }

      if (action === 'decline') {
        db.prepare(
          `UPDATE planner_challenge_participants
           SET invite_status = 'declined', responded_at = ?
           WHERE challenge_id = ? AND user_id = ?`,
        ).run(nowIso, challengeId, user.id);
        db.prepare(
          `UPDATE planner_challenges SET status = 'cancelled' WHERE id = ?`,
        ).run(challengeId);
      } else {
        db.prepare(
          `UPDATE planner_challenge_participants
           SET invite_status = 'accepted', responded_at = ?
           WHERE challenge_id = ? AND user_id = ?`,
        ).run(nowIso, challengeId, user.id);

        const remaining = db
          .prepare(
            `SELECT COUNT(*) AS count FROM planner_challenge_participants
             WHERE challenge_id = ? AND invite_status != 'accepted'`,
          )
          .get(challengeId) as { count: number };

        // Start strictly when every required participant has accepted
        if (Number(remaining.count) === 0) {
          const endsAtIso = new Date(nowMs + challenge.duration_days * DAY_MS).toISOString();
          db.prepare(
            `UPDATE planner_challenges
             SET status = 'active', started_at = ?, ends_at = ?
             WHERE id = ?`,
          ).run(nowIso, endsAtIso, challengeId);
          startedNow = true;
        }
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (startedNow) {
      try {
        refreshAndMaybeFinalizeChallenge(challengeId);
      } catch {
        // Non-blocking initial snapshot refresh
      }
    }

    const updated = loadChallengeForUser(challengeId, user.id);
    if (updated) {
      const actorLabel = user.display_name?.trim() || user.username;
      const daysLabel = `${durationDays} ${durationDays === 1 ? 'day' : 'days'}`;

      if (startedNow) {
        // Notify EVERY participant that the challenge has started
        for (const p of updated.participants) {
          createNotification({
            userId: p.userId,
            category: 'challenges',
            preferenceKey: 'challengeAcceptance',
            title: 'Challenge started!',
            message: `Everyone accepted your ${challengeFormat} challenge (${daysLabel}). Track your Daily Plan to stay ahead.`,
            dedupeKey: `challenge_started:${challengeId}:${p.userId}`,
            refType: 'challenge',
            refId: challengeId,
            targetScreen: 'community',
            targetSection: 'challenges',
            targetItemId: challengeId,
          });
        }
      } else {
        const notifyTargets = updated.participants
          .filter((p) => p.userId !== user.id && p.inviteStatus !== 'declined')
          .map((p) => p.userId);
        for (const targetId of notifyTargets) {
          createNotification({
            userId: targetId,
            category: 'challenges',
            preferenceKey: 'challengeAcceptance',
            title:
              action === 'accept' ? 'Challenge invite accepted' : 'Challenge invite declined',
            message:
              action === 'accept'
                ? `${actorLabel} accepted your ${challengeFormat} challenge (${daysLabel}).`
                : `${actorLabel} declined your ${challengeFormat} challenge (${daysLabel}).`,
            dedupeKey: `challenge_resp:${challengeId}:${user.id}:${action}`,
            refType: 'challenge',
            refId: challengeId,
            targetScreen: 'community',
            targetSection: 'challenges',
            targetItemId: challengeId,
          });
        }
      }
    }

    res.status(200).json({ challenge: updated });
  });

  // Self-reported challenge completion is disabled; results compute strictly from verified planner_tasks.
  app.post('/api/challenges/:id/complete', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    res.status(410).json({
      error:
        'Manual challenge completion is disabled. Challenges complete automatically using verified Daily Planner progress when the challenge duration ends.',
    });
  });
}
