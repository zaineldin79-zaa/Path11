import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import { hashToken, isRateLimited } from './auth.ts';
import { createNotification } from './notifications.ts';
import { computeClassroomLeaderboard } from './classroomSummit.ts';
import { getStudentTotalPoints } from './autoPoints.ts';
import {
  LOW_MARK_THRESHOLD_PERCENT,
  PARENT_INVITE_EXPIRATION_MS,
  isParentApprovedForStudent,
  loadChildAssignments,
  recordParentConnectionAudit,
} from './parentHelpers.ts';
import type {
  ParentAssignmentKind,
  ParentAssignmentRecord,
  ParentAssignmentStatus,
} from './parentHelpers.ts';
export type { ParentAssignmentRecord, ParentAssignmentStatus };
import { getApprovedChildrenActivity, getStudentActivityStatus } from './presence.ts';

interface ParentRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
  getBaseAppUrl: (req: Request) => string;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function generateInviteCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

function normalizeInviteCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length === 8) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
  }
  return cleaned;
}

function extractTokenFromLinkOrRaw(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.includes('parentInvite=')) {
      const url = new URL(trimmed.startsWith('http') ? trimmed : `https://path.local/?${trimmed.replace(/^\?/, '')}`);
      const tok = url.searchParams.get('parentInvite');
      if (tok && tok.trim().length >= 20) return tok.trim();
    }
  } catch {
    // Fall through to raw check
  }
  if (/^[A-Za-z0-9_-]{24,}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function getClientKey(req: Request, scope: string): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `${scope}:${ip}`;
}

export function getChildClassroomStandings(studentId: string) {
  const rooms = db
    .prepare(
      `SELECT c.id, c.name, c.subject
       FROM classroom_members m
       INNER JOIN classrooms c ON c.id = m.classroom_id
       WHERE m.user_id = ? AND m.role = 'student'
       ORDER BY c.name ASC`,
    )
    .all(studentId) as Array<{ id: string; name: string; subject: string | null }>;

  return rooms.map((room) => {
    const { entries } = computeClassroomLeaderboard(room.id, studentId);
    const mine = entries.find((e) => e.userId === studentId);
    return {
      classroomId: room.id,
      classroomName: room.name,
      subject: room.subject,
      rank: mine?.rank ?? null,
      totalPoints: mine?.totalPoints ?? 0,
      hasMarks: mine?.hasMarks ?? false,
      totalStudents: entries.length,
      isTopThree: mine?.rank !== null && mine?.rank !== undefined && mine.rank <= 3,
    };
  });
}

function buildChildSummary(studentId: string, parentId: string) {
  const student = db
    .prepare(
      `SELECT id, username, display_name, avatar_url, created_at
       FROM users WHERE id = ? AND user_type = 'student'`,
    )
    .get(studentId) as
    | { id: string; username: string; display_name: string | null; avatar_url: string | null; created_at: string }
    | undefined;
  if (!student) return null;

  const assignments = loadChildAssignments(studentId);
  const released = assignments.filter((a) => a.isResultReleased && a.percentage !== null);
  const avgPercentage =
    released.length > 0
      ? round2(released.reduce((acc, a) => acc + (a.percentage ?? 0), 0) / released.length)
      : null;

  const pendingAssignments = assignments.filter(
    (a) => a.status === 'assigned' || a.status === 'in_progress' || a.status === 'overdue',
  );
  const overdueCount = assignments.filter((a) => a.status === 'overdue').length;
  const lowMarkCount = released.filter((a) => a.isBelowThreshold).length;

  const recentExamResults = assignments
    .filter((a) => (a.kind === 'exam' || a.assignmentTypeLabel === 'Theoretical Exam') && a.isResultReleased)
    .slice(0, 4);

  const recentResults = released.slice(0, 5);
  const standings = getChildClassroomStandings(studentId);
  const totalPathPoints = getStudentTotalPoints(studentId);

  const achievements = db
    .prepare(
      `SELECT id, leaderboard_scope, classroom_id, leaderboard_name, rank_position, points, achieved_at
       FROM parent_top_three_achievements
       WHERE parent_id = ? AND student_id = ?
       ORDER BY achieved_at DESC
       LIMIT 10`,
    )
    .all(parentId, studentId) as Array<{
    id: string;
    leaderboard_scope: string;
    classroom_id: string | null;
    leaderboard_name: string;
    rank_position: number;
    points: number;
    achieved_at: string;
  }>;

  return {
    id: student.id,
    username: student.username,
    displayName: student.display_name?.trim() || student.username,
    avatarUrl: student.avatar_url ?? null,
    activityStatus: getStudentActivityStatus(student.id),
    totalPathPoints,
    classroomsCount: standings.length,
    totalAssignmentsCount: assignments.length,
    completedAssignmentsCount: assignments.filter(
      (a) => a.status === 'marked' || a.status === 'submitted' || a.status === 'pending_manual_review',
    ).length,
    pendingAssignmentsCount: pendingAssignments.length,
    overdueCount,
    lowMarkCount,
    averagePercentage: avgPercentage,
    standings,
    recentExamResults,
    recentResults,
    achievements: achievements.map((a) => ({
      id: a.id,
      scope: a.leaderboard_scope,
      classroomId: a.classroom_id,
      leaderboardName: a.leaderboard_name,
      rankPosition: Number(a.rank_position),
      points: round2(Number(a.points)),
      achievedAt: a.achieved_at,
    })),
  };
}

export function registerParentRoutes(app: Express, deps: ParentRouteDeps): void {
  const { getAuthenticatedUser, getBaseAppUrl } = deps;

  // ---------------- STUDENT: MANAGE PARENT ACCESS ----------------

  app.get('/api/parent-links/student', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only Student accounts can manage parent access.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const activeInvite = db
      .prepare(
        `SELECT id, code, created_at, expires_at, used_count
         FROM parent_student_invitations
         WHERE student_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(user.id, nowIso) as
      | { id: string; code: string; created_at: string; expires_at: string; used_count: number }
      | undefined;

    const links = db
      .prepare(
        `SELECT l.id, l.parent_id, l.status, l.initiated_by, l.requested_at, l.responded_at, l.revoked_at,
                u.username, u.display_name, u.avatar_url
         FROM parent_student_links l
         INNER JOIN users u ON u.id = l.parent_id
         WHERE l.student_id = ?
         ORDER BY l.updated_at DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      parent_id: string;
      status: string;
      initiated_by: string;
      requested_at: string;
      responded_at: string | null;
      revoked_at: string | null;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
    }>;

    const audit = db
      .prepare(
        `SELECT a.id, a.event_type, a.method, a.note, a.created_at, u.username AS actor_username, u.display_name AS actor_name
         FROM parent_connection_audit a
         INNER JOIN users u ON u.id = a.actor_id
         WHERE a.student_id = ?
         ORDER BY a.created_at DESC
         LIMIT 25`,
      )
      .all(user.id) as Array<{
      id: string;
      event_type: string;
      method: string | null;
      note: string | null;
      created_at: string;
      actor_username: string;
      actor_name: string | null;
    }>;

    res.json({
      activeInvitation: activeInvite
        ? {
            id: activeInvite.id,
            code: activeInvite.code,
            createdAt: activeInvite.created_at,
            expiresAt: activeInvite.expires_at,
            usedCount: Number(activeInvite.used_count),
          }
        : null,
      pendingRequests: links
        .filter((l) => l.status === 'pending')
        .map((l) => ({
          id: l.id,
          parentId: l.parent_id,
          username: l.username,
          displayName: l.display_name?.trim() || l.username,
          avatarUrl: l.avatar_url ?? null,
          initiatedBy: l.initiated_by,
          requestedAt: l.requested_at,
        })),
      approvedParents: links
        .filter((l) => l.status === 'approved')
        .map((l) => ({
          id: l.id,
          parentId: l.parent_id,
          username: l.username,
          displayName: l.display_name?.trim() || l.username,
          avatarUrl: l.avatar_url ?? null,
          initiatedBy: l.initiated_by,
          connectedAt: l.responded_at ?? l.requested_at,
        })),
      auditHistory: audit.map((a) => ({
        id: a.id,
        eventType: a.event_type,
        method: a.method,
        note: a.note,
        actorName: a.actor_name?.trim() || a.actor_username,
        createdAt: a.created_at,
      })),
    });
  });

  app.post('/api/parent-links/student/invitations', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only Student accounts can generate parent invitations.' });
      return;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + PARENT_INVITE_EXPIRATION_MS).toISOString();

    // Revoke previous active invitations so only the freshest token/QR stays valid
    db.prepare(
      `UPDATE parent_student_invitations
       SET revoked_at = ?
       WHERE student_id = ? AND revoked_at IS NULL`,
    ).run(nowIso, user.id);

    let createdId = '';
    let createdCode = '';
    let rawToken = '';

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = crypto.randomUUID();
      const code = generateInviteCode();
      const token = crypto.randomBytes(24).toString('base64url');
      const tokenHash = hashToken(token);
      try {
        db.prepare(
          `INSERT INTO parent_student_invitations (
             id, student_id, code, token_hash, created_at, expires_at, revoked_at, used_count
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0)`,
        ).run(id, user.id, code, tokenHash, nowIso, expiresAt);
        createdId = id;
        createdCode = code;
        rawToken = token;
        break;
      } catch {
        // Retry rare collision
      }
    }

    if (!createdId) {
      res.status(500).json({ error: 'Could not generate a unique invitation. Please try again.' });
      return;
    }

    recordParentConnectionAudit({
      studentId: user.id,
      actorId: user.id,
      eventType: 'invite_created',
      method: 'qr_or_code',
      note: 'Generated a new 24-hour parent connection invitation.',
    });

    const inviteUrl = `${getBaseAppUrl(req)}/?parentInvite=${encodeURIComponent(rawToken)}`;
    res.status(201).json({
      invitation: {
        id: createdId,
        code: createdCode,
        inviteUrl,
        createdAt: nowIso,
        expiresAt,
      },
    });
  });

  app.post('/api/parent-links/student/invitations/:id/revoke', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only Student accounts can revoke invitations.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE parent_student_invitations
         SET revoked_at = ?
         WHERE id = ? AND student_id = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, req.params.id, user.id);

    if (Number(result.changes ?? 0) === 0) {
      res.status(404).json({ error: 'Active invitation not found.' });
      return;
    }

    recordParentConnectionAudit({
      studentId: user.id,
      actorId: user.id,
      eventType: 'invite_revoked',
      note: 'Revoked parent connection invitation.',
    });

    res.json({ ok: true });
  });

  app.post('/api/parent-links/student/requests/:linkId/approve', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only students can approve parent requests.' });
      return;
    }

    const link = db
      .prepare(
        `SELECT id, parent_id, student_id, status, initiated_by
         FROM parent_student_links
         WHERE id = ? AND student_id = ?`,
      )
      .get(req.params.linkId, user.id) as
      | { id: string; parent_id: string; student_id: string; status: string; initiated_by: string }
      | undefined;

    if (!link) {
      res.status(404).json({ error: 'Connection request not found.' });
      return;
    }
    if (link.status !== 'pending') {
      res.status(400).json({ error: 'This request is no longer pending.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE parent_student_links
       SET status = 'approved', responded_at = ?, revoked_at = NULL, revoked_by = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, nowIso, link.id);

    recordParentConnectionAudit({
      linkId: link.id,
      parentId: link.parent_id,
      studentId: user.id,
      actorId: user.id,
      eventType: 'approved',
      method: link.initiated_by,
      note: 'Student approved parent monitoring access.',
    });

    const studentName = user.display_name?.trim() || user.username;
    createNotification({
      userId: link.parent_id,
      category: 'security',
      title: 'Connection approved',
      message: `${studentName} approved your parent connection request. You can now monitor their academic progress.`,
      dedupeKey: `p_conn_ok:${link.id}:${nowIso.slice(0, 16)}`,
      refType: 'parent_link',
      refId: link.id,
      targetScreen: 'parent_dashboard',
      targetSection: `child:${user.id}`,
      targetSubtab: 'overview',
      targetItemId: user.id,
    });

    res.json({ ok: true, status: 'approved' });
  });

  app.post('/api/parent-links/student/requests/:linkId/reject', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only students can reject parent requests.' });
      return;
    }

    const link = db
      .prepare(
        `SELECT id, parent_id, status, initiated_by
         FROM parent_student_links
         WHERE id = ? AND student_id = ?`,
      )
      .get(req.params.linkId, user.id) as
      | { id: string; parent_id: string; status: string; initiated_by: string }
      | undefined;

    if (!link) {
      res.status(404).json({ error: 'Connection request not found.' });
      return;
    }
    if (link.status !== 'pending') {
      res.status(400).json({ error: 'This request is no longer pending.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE parent_student_links
       SET status = 'rejected', responded_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, nowIso, link.id);

    recordParentConnectionAudit({
      linkId: link.id,
      parentId: link.parent_id,
      studentId: user.id,
      actorId: user.id,
      eventType: 'rejected',
      method: link.initiated_by,
      note: 'Student declined parent connection request.',
    });

    res.json({ ok: true, status: 'rejected' });
  });

  app.delete('/api/parent-links/student/parents/:linkId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only students can disconnect parents.' });
      return;
    }

    const link = db
      .prepare(
        `SELECT id, parent_id, status, initiated_by
         FROM parent_student_links
         WHERE id = ? AND student_id = ?`,
      )
      .get(req.params.linkId, user.id) as
      | { id: string; parent_id: string; status: string; initiated_by: string }
      | undefined;

    if (!link || link.status !== 'approved') {
      res.status(404).json({ error: 'Connected parent not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE parent_student_links
       SET status = 'revoked', revoked_at = ?, revoked_by = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, user.id, nowIso, link.id);

    recordParentConnectionAudit({
      linkId: link.id,
      parentId: link.parent_id,
      studentId: user.id,
      actorId: user.id,
      eventType: 'revoked',
      method: link.initiated_by,
      note: 'Student revoked parent access.',
    });

    const studentName = user.display_name?.trim() || user.username;
    createNotification({
      userId: link.parent_id,
      category: 'security',
      title: 'Parent access disconnected',
      message: `${studentName} disconnected your parent access.`,
      dedupeKey: `p_conn_rev:${link.id}:${nowIso.slice(0, 16)}`,
      refType: 'parent_link',
      refId: link.id,
      targetScreen: 'parent_dashboard',
      targetSection: 'children',
      targetSubtab: null,
      targetItemId: null,
    });

    res.json({ ok: true });
  });

  // ---------------- PARENT: CONNECT TO CHILDREN ----------------

  app.get('/api/parent-links/parent', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }

    const links = db
      .prepare(
        `SELECT l.id, l.student_id, l.status, l.initiated_by, l.requested_at, l.responded_at, l.revoked_at,
                u.username, u.display_name, u.avatar_url,
                inv.expires_at AS inv_expires_at, inv.revoked_at AS inv_revoked_at
         FROM parent_student_links l
         INNER JOIN users u ON u.id = l.student_id
         LEFT JOIN parent_student_invitations inv ON inv.id = l.invitation_id
         WHERE l.parent_id = ?
         ORDER BY l.updated_at DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      student_id: string;
      status: string;
      initiated_by: string;
      requested_at: string;
      responded_at: string | null;
      revoked_at: string | null;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      inv_expires_at: string | null;
      inv_revoked_at: string | null;
    }>;

    const nowMs = Date.now();
    res.json({
      approvedChildren: links
        .filter((l) => l.status === 'approved')
        .map((l) => ({
          linkId: l.id,
          studentId: l.student_id,
          username: l.username,
          displayName: l.display_name?.trim() || l.username,
          avatarUrl: l.avatar_url ?? null,
          initiatedBy: l.initiated_by,
          connectedAt: l.responded_at ?? l.requested_at,
        })),
      pendingRequests: links
        .filter((l) => l.status === 'pending')
        .map((l) => {
          const expiresMs = l.inv_expires_at ? Date.parse(l.inv_expires_at) : NaN;
          const invitationValid =
            l.inv_expires_at !== null
              ? !l.inv_revoked_at && !Number.isNaN(expiresMs) && expiresMs > nowMs
              : null;
          return {
            linkId: l.id,
            studentId: l.student_id,
            username: l.username,
            displayName: l.display_name?.trim() || l.username,
            avatarUrl: l.avatar_url ?? null,
            initiatedBy: l.initiated_by,
            requestedAt: l.requested_at,
            invitationExpiresAt: l.inv_expires_at ?? null,
            invitationRevokedAt: l.inv_revoked_at ?? null,
            invitationValid,
          };
        }),
      history: links
        .filter((l) => l.status === 'rejected' || l.status === 'revoked')
        .slice(0, 10)
        .map((l) => ({
          linkId: l.id,
          studentId: l.student_id,
          username: l.username,
          displayName: l.display_name?.trim() || l.username,
          status: l.status,
          updatedAt: l.revoked_at ?? l.responded_at ?? l.requested_at,
        })),
    });
  });

  app.post('/api/parent-links/parent/connect-code', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Only Parent accounts can connect to students.' });
      return;
    }
    if (isRateLimited(getClientKey(req, 'parent_invite'), 20, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a moment and try again.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawCode = typeof body.code === 'string' ? body.code : '';
    const rawToken = typeof body.token === 'string' ? body.token : '';
    const source = body.source === 'qr' ? 'qr' : 'code';

    const extractedToken = extractTokenFromLinkOrRaw(rawToken || rawCode);
    let invite:
      | { id: string; student_id: string; expires_at: string; revoked_at: string | null }
      | undefined;

    if (extractedToken) {
      const tokenHash = hashToken(extractedToken);
      invite = db
        .prepare(
          `SELECT id, student_id, expires_at, revoked_at
           FROM parent_student_invitations
           WHERE token_hash = ?`,
        )
        .get(tokenHash) as typeof invite;
    } else if (rawCode.trim()) {
      const normalized = normalizeInviteCode(rawCode);
      invite = db
        .prepare(
          `SELECT id, student_id, expires_at, revoked_at
           FROM parent_student_invitations
           WHERE UPPER(code) = ?`,
        )
        .get(normalized) as typeof invite;
    } else {
      res.status(400).json({ error: 'Enter an invitation code, link, or scan a QR code.' });
      return;
    }

    if (!invite) {
      res.status(404).json({ error: 'Invitation not found. Please ask your child for a new code or QR.' });
      return;
    }
    if (invite.revoked_at) {
      res.status(410).json({ error: 'This invitation has been revoked by the student.' });
      return;
    }
    if (Date.parse(invite.expires_at) <= Date.now()) {
      res.status(410).json({ error: 'This invitation has expired. Please ask your child to generate a new one.' });
      return;
    }

    const student = db
      .prepare('SELECT id, username, display_name, user_type FROM users WHERE id = ?')
      .get(invite.student_id) as
      | { id: string; username: string; display_name: string | null; user_type: string | null }
      | undefined;
    if (!student || student.user_type !== 'student') {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }

    const existing = db
      .prepare(
        'SELECT id, status FROM parent_student_links WHERE parent_id = ? AND student_id = ?',
      )
      .get(user.id, student.id) as { id: string; status: string } | undefined;

    if (existing?.status === 'approved') {
      res.status(409).json({ error: `You are already connected to ${student.display_name || student.username}.` });
      return;
    }
    if (existing?.status === 'pending') {
      res.status(409).json({ error: 'A connection request is already waiting for student approval.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const linkId = existing?.id ?? crypto.randomUUID();
    if (existing) {
      db.prepare(
        `UPDATE parent_student_links
         SET status = 'pending', initiated_by = ?, invitation_id = ?, requested_at = ?,
             responded_at = NULL, revoked_at = NULL, revoked_by = NULL, updated_at = ?
         WHERE id = ?`,
      ).run(source, invite.id, nowIso, nowIso, linkId);
    } else {
      db.prepare(
        `INSERT INTO parent_student_links (
           id, parent_id, student_id, status, initiated_by, invitation_id,
           requested_at, responded_at, revoked_at, revoked_by, updated_at
         ) VALUES (?, ?, ?, 'pending', ?, ?, ?, NULL, NULL, NULL, ?)`,
      ).run(linkId, user.id, student.id, source, invite.id, nowIso, nowIso);
    }

    db.prepare(
      'UPDATE parent_student_invitations SET used_count = used_count + 1 WHERE id = ?',
    ).run(invite.id);

    recordParentConnectionAudit({
      linkId,
      parentId: user.id,
      studentId: student.id,
      actorId: user.id,
      eventType: 'requested',
      method: source,
      note: `Parent requested connection via ${source === 'qr' ? 'QR code' : 'invitation code/link'}.`,
    });

    const parentName = user.display_name?.trim() || user.username;
    createNotification({
      userId: student.id,
      category: 'security',
      title: 'Parent connection request',
      message: `${parentName} (@${user.username}) requested to connect to your account. Open Profile → Parent Access to approve or decline.`,
      dedupeKey: `s_preq:${linkId}:${nowIso.slice(0, 16)}`,
      refType: 'parent_request',
      refId: linkId,
      targetScreen: 'profile',
      targetSection: 'parent_access',
      targetSubtab: null,
      targetItemId: linkId,
    });

    res.status(201).json({
      ok: true,
      linkId,
      status: 'pending',
      student: {
        id: student.id,
        username: student.username,
        displayName: student.display_name?.trim() || student.username,
      },
      message: 'Connection request sent. Waiting for student approval.',
    });
  });

  app.get('/api/parent-links/parent/search-student', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Only Parent accounts can search for students.' });
      return;
    }
    if (isRateLimited(getClientKey(req, 'parent_search'), 30, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many searches. Please wait a moment.' });
      return;
    }

    const raw = typeof req.query.username === 'string' ? req.query.username.trim().replace(/^@/, '') : '';
    if (raw.length < 2) {
      res.json({ students: [] });
      return;
    }

    const lower = raw.toLowerCase();
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, l.status AS link_status
         FROM users u
         LEFT JOIN parent_student_links l
           ON l.student_id = u.id AND l.parent_id = ?
         WHERE u.user_type = 'student'
           AND (u.username_lower = ? OR (u.search_visible = 1 AND u.username_lower LIKE ?))
         ORDER BY CASE WHEN u.username_lower = ? THEN 0 ELSE 1 END, u.username_lower ASC
         LIMIT 8`,
      )
      .all(user.id, lower, `${lower}%`, lower) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      link_status: string | null;
    }>;

    res.json({
      students: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name?.trim() || r.username,
        avatarUrl: r.avatar_url ?? null,
        connectionStatus: r.link_status ?? 'none',
      })),
    });
  });

  app.post('/api/parent-links/parent/request-username', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Only Parent accounts can send connection requests.' });
      return;
    }
    if (isRateLimited(getClientKey(req, 'parent_req'), 20, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUsername = typeof body.username === 'string' ? body.username.trim().replace(/^@/, '') : '';
    if (!rawUsername) {
      res.status(400).json({ error: 'Please enter the student username.' });
      return;
    }

    const student = db
      .prepare(
        `SELECT id, username, display_name, user_type
         FROM users WHERE username_lower = ?`,
      )
      .get(rawUsername.toLowerCase()) as
      | { id: string; username: string; display_name: string | null; user_type: string | null }
      | undefined;

    if (!student || student.user_type !== 'student') {
      res.status(404).json({ error: 'No student account found with that username.' });
      return;
    }

    const existing = db
      .prepare(
        'SELECT id, status FROM parent_student_links WHERE parent_id = ? AND student_id = ?',
      )
      .get(user.id, student.id) as { id: string; status: string } | undefined;

    if (existing?.status === 'approved') {
      res.status(409).json({ error: `You are already connected to ${student.display_name || student.username}.` });
      return;
    }
    if (existing?.status === 'pending') {
      res.status(409).json({ error: 'A connection request is already pending for this student.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const linkId = existing?.id ?? crypto.randomUUID();
    if (existing) {
      db.prepare(
        `UPDATE parent_student_links
         SET status = 'pending', initiated_by = 'username', invitation_id = NULL,
             requested_at = ?, responded_at = NULL, revoked_at = NULL, revoked_by = NULL, updated_at = ?
         WHERE id = ?`,
      ).run(nowIso, nowIso, linkId);
    } else {
      db.prepare(
        `INSERT INTO parent_student_links (
           id, parent_id, student_id, status, initiated_by, invitation_id,
           requested_at, responded_at, revoked_at, revoked_by, updated_at
         ) VALUES (?, ?, ?, 'pending', 'username', NULL, ?, NULL, NULL, NULL, ?)`,
      ).run(linkId, user.id, student.id, nowIso, nowIso);
    }

    recordParentConnectionAudit({
      linkId,
      parentId: user.id,
      studentId: student.id,
      actorId: user.id,
      eventType: 'requested',
      method: 'username',
      note: 'Parent requested connection via username search.',
    });

    const parentName = user.display_name?.trim() || user.username;
    createNotification({
      userId: student.id,
      category: 'security',
      title: 'Parent connection request',
      message: `${parentName} (@${user.username}) requested to connect to your account. Open Profile → Parent Access to approve or decline.`,
      dedupeKey: `s_preq:${linkId}:${nowIso.slice(0, 16)}`,
      refType: 'parent_request',
      refId: linkId,
      targetScreen: 'profile',
      targetSection: 'parent_access',
      targetSubtab: null,
      targetItemId: linkId,
    });

    res.status(201).json({
      ok: true,
      linkId,
      status: 'pending',
      student: {
        id: student.id,
        username: student.username,
        displayName: student.display_name?.trim() || student.username,
      },
      message: 'Connection request sent. Waiting for student approval.',
    });
  });

  app.delete('/api/parent-links/parent/requests/:linkId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }

    const link = db
      .prepare(
        'SELECT id, student_id, status, initiated_by FROM parent_student_links WHERE id = ? AND parent_id = ?',
      )
      .get(req.params.linkId, user.id) as
      | { id: string; student_id: string; status: string; initiated_by: string }
      | undefined;

    if (!link) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE parent_student_links
       SET status = 'revoked', revoked_at = ?, revoked_by = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, user.id, nowIso, link.id);

    recordParentConnectionAudit({
      linkId: link.id,
      parentId: user.id,
      studentId: link.student_id,
      actorId: user.id,
      eventType: 'revoked',
      method: link.initiated_by,
      note: link.status === 'pending' ? 'Parent cancelled pending request.' : 'Parent disconnected from student.',
    });

    res.json({ ok: true });
  });

  // ---------------- PARENT: MONITORING DATA (ALL STRICTLY AUTHORIZED) ----------------

  app.get('/api/parent/overview', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }

    const approvedRows = db
      .prepare(
        `SELECT l.student_id
         FROM parent_student_links l
         INNER JOIN users u ON u.id = l.student_id
         WHERE l.parent_id = ? AND l.status = 'approved' AND u.user_type = 'student'
         ORDER BY l.responded_at ASC, l.requested_at ASC`,
      )
      .all(user.id) as Array<{ student_id: string }>;

    const pendingCountRow = db
      .prepare(
        `SELECT COUNT(*) AS c FROM parent_student_links WHERE parent_id = ? AND status = 'pending'`,
      )
      .get(user.id) as { c: number } | undefined;

    const children = approvedRows
      .map((r) => buildChildSummary(r.student_id, user.id))
      .filter((c): c is NonNullable<typeof c> => c !== null);

    const recentNotifications = db
      .prepare(
        `SELECT id, category, title, message, is_read, ref_type, ref_id, classroom_id,
                target_screen, target_section, target_subtab, target_item_id, created_at
         FROM notifications
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 6`,
      )
      .all(user.id) as Array<{
      id: string;
      category: string;
      title: string;
      message: string;
      is_read: number;
      ref_type: string | null;
      ref_id: string | null;
      classroom_id: string | null;
      target_screen: string | null;
      target_section: string | null;
      target_subtab: string | null;
      target_item_id: string | null;
      created_at: string;
    }>;

    const lowMarkAlertsCount = children.reduce((sum, c) => sum + c.lowMarkCount, 0);
    const pendingAssignmentsCount = children.reduce((sum, c) => sum + c.pendingAssignmentsCount, 0);

    const combinedRecentResults = children
      .flatMap((c) =>
        c.recentResults.map((r) => ({
          ...r,
          studentId: c.id,
          studentName: c.displayName,
        })),
      )
      .sort((a, b) => (Date.parse(b.releasedAt ?? '') || 0) - (Date.parse(a.releasedAt ?? '') || 0))
      .slice(0, 6);

    const combinedAchievements = children
      .flatMap((c) =>
        c.achievements.map((a) => ({
          ...a,
          studentId: c.id,
          studentName: c.displayName,
          studentAvatarUrl: c.avatarUrl,
        })),
      )
      .sort((a, b) => (Date.parse(b.achievedAt) || 0) - (Date.parse(a.achievedAt) || 0))
      .slice(0, 6);

    const averages = children
      .map((c) => c.averagePercentage)
      .filter((v): v is number => v !== null);
    const overallAverage =
      averages.length > 0 ? round2(averages.reduce((a, b) => a + b, 0) / averages.length) : null;

    res.json({
      children,
      pendingConnectionsCount: Number(pendingCountRow?.c ?? 0),
      totals: {
        connectedChildren: children.length,
        pendingAssignments: pendingAssignmentsCount,
        lowMarkAlerts: lowMarkAlertsCount,
        overallAveragePercentage: overallAverage,
      },
      recentResults: combinedRecentResults,
      recentAchievements: combinedAchievements,
      recentNotifications: recentNotifications.map((n) => ({
        id: n.id,
        category: n.category,
        title: n.title,
        message: n.message,
        isRead: n.is_read === 1,
        refType: n.ref_type,
        refId: n.ref_id,
        target: {
          screen: n.target_screen,
          section: n.target_section,
          subtab: n.target_subtab,
          itemId: n.target_item_id,
          classroomId: n.classroom_id,
        },
        createdAt: n.created_at,
      })),
    });
  });

  app.get('/api/parent/children/activity', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      children: getApprovedChildrenActivity(user.id),
      serverTime: new Date().toISOString(),
    });
  });

  app.get('/api/parent/children/:studentId/activity', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }
    const activity = getStudentActivityStatus(studentId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      studentId,
      status: activity.status,
      lastActiveAt: activity.lastActiveAt,
      serverTime: new Date().toISOString(),
    });
  });

  app.get('/api/parent/children/:studentId/dashboard', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }

    const summary = buildChildSummary(studentId, user.id);
    if (!summary) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }
    const assignments = loadChildAssignments(studentId);
    const lowMarkItems = assignments.filter((a) => a.isBelowThreshold);

    res.json({
      child: summary,
      lowMarkItems,
    });
  });

  app.get('/api/parent/children/:studentId/assignments', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }

    const assignments = loadChildAssignments(studentId);
    res.json({ assignments });
  });

  app.get('/api/parent/children/:studentId/assignments/:kind/:assignmentId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId, kind, assignmentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }
    if (kind !== 'homework' && kind !== 'exam' && kind !== 'smartmark') {
      res.status(400).json({ error: 'Invalid assignment type.' });
      return;
    }

    const all = loadChildAssignments(studentId);
    const match = all.find((a) => a.kind === kind && a.id === assignmentId);
    if (!match) {
      res.status(404).json({ error: 'Assignment not found for this student.' });
      return;
    }

    // Load strictly permitted details & released feedback (never answer keys or mark schemes!)
    let instructions: string | null = null;
    let questionFeedback: Array<{ label: string; marksAwarded: number | null; maxMarks: number; feedback: string }> = [];

    if (kind === 'homework') {
      const hw = db
        .prepare('SELECT instructions FROM homework_assignments WHERE id = ?')
        .get(assignmentId) as { instructions: string } | undefined;
      instructions = hw?.instructions ?? null;
    } else if (kind === 'exam') {
      const ex = db
        .prepare('SELECT instructions FROM exams WHERE id = ?')
        .get(assignmentId) as { instructions: string | null } | undefined;
      instructions = ex?.instructions ?? null;
    } else if (kind === 'smartmark') {
      const sm = db
        .prepare('SELECT instructions FROM smartmark_assignments WHERE id = ?')
        .get(assignmentId) as { instructions: string | null } | undefined;
      instructions = sm?.instructions ?? null;

      if (match.isResultReleased) {
        const sub = db
          .prepare(
            `SELECT id FROM smartmark_submissions
             WHERE assignment_id = ? AND student_id = ? AND is_provisional = 0`,
          )
          .get(assignmentId, studentId) as { id: string } | undefined;
        if (sub) {
          const qr = db
            .prepare(
              `SELECT question_label, official_marks_awarded, max_marks, official_feedback
               FROM smartmark_question_results
               WHERE submission_id = ?
               ORDER BY order_index ASC`,
            )
            .all(sub.id) as Array<{
            question_label: string;
            official_marks_awarded: number | null;
            max_marks: number;
            official_feedback: string;
          }>;
          questionFeedback = qr.map((q) => ({
            label: q.question_label,
            marksAwarded:
              typeof q.official_marks_awarded === 'number'
                ? round2(q.official_marks_awarded)
                : null,
            maxMarks: round2(Number(q.max_marks ?? 0)),
            feedback: q.official_feedback || '',
          }));
        }
      }
    }

    res.json({
      assignment: {
        ...match,
        instructions,
        questionFeedback,
      },
    });
  });

  app.get('/api/parent/children/:studentId/exams', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }

    const all = loadChildAssignments(studentId);
    const exams = all.filter(
      (a) =>
        a.kind === 'exam' ||
        a.assignmentTypeLabel === 'Theoretical Exam' ||
        a.assignmentTypeLabel === 'MCQ',
    );
    const releasedExams = exams
      .filter((a) => a.isResultReleased)
      .sort(
        (a, b) =>
          (Date.parse(b.releasedAt ?? b.deadline ?? '') || 0) -
          (Date.parse(a.releasedAt ?? a.deadline ?? '') || 0),
      );
    const upcomingOrPendingExams = exams.filter((a) => !a.isResultReleased);

    res.json({ releasedExams, upcomingOrPendingExams });
  });

  app.get('/api/parent/children/:studentId/achievements', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }
    const { studentId } = req.params;
    if (!isParentApprovedForStudent(user.id, studentId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }

    const standings = getChildClassroomStandings(studentId);
    const records = db
      .prepare(
        `SELECT id, leaderboard_scope, classroom_id, leaderboard_name, rank_position, points, achieved_at
         FROM parent_top_three_achievements
         WHERE parent_id = ? AND student_id = ?
         ORDER BY achieved_at DESC
         LIMIT 30`,
      )
      .all(user.id, studentId) as Array<{
      id: string;
      leaderboard_scope: string;
      classroom_id: string | null;
      leaderboard_name: string;
      rank_position: number;
      points: number;
      achieved_at: string;
    }>;

    res.json({
      standings,
      achievements: records.map((r) => ({
        id: r.id,
        scope: r.leaderboard_scope,
        classroomId: r.classroom_id,
        leaderboardName: r.leaderboard_name,
        rankPosition: Number(r.rank_position),
        points: round2(Number(r.points)),
        achievedAt: r.achieved_at,
      })),
    });
  });

  app.get('/api/parent/progress', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'parent') {
      res.status(403).json({ error: 'Parent accounts only.' });
      return;
    }

    const requestedChildId = typeof req.query.studentId === 'string' ? req.query.studentId : null;
    const approvedRows = db
      .prepare(
        `SELECT l.student_id, u.username, u.display_name, u.avatar_url
         FROM parent_student_links l
         INNER JOIN users u ON u.id = l.student_id
         WHERE l.parent_id = ? AND l.status = 'approved' AND u.user_type = 'student'
         ORDER BY l.responded_at ASC, l.requested_at ASC`,
      )
      .all(user.id) as Array<{
      student_id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
    }>;

    if (requestedChildId && !approvedRows.some((r) => r.student_id === requestedChildId)) {
      res.status(403).json({ error: 'You do not have approved access to this student.' });
      return;
    }

    const targetRows = requestedChildId
      ? approvedRows.filter((r) => r.student_id === requestedChildId)
      : approvedRows;

    const subjectTotals = new Map<string, { subject: string; sum: number; count: number; lowMarks: number }>();
    const statusCounts: Record<ParentAssignmentStatus, number> = {
      assigned: 0,
      in_progress: 0,
      submitted: 0,
      marked: 0,
      overdue: 0,
      pending_manual_review: 0,
    };
    const trendPoints: Array<{
      id: string;
      kind: ParentAssignmentKind;
      studentId: string;
      studentName: string;
      title: string;
      subject: string;
      percentage: number;
      marksObtained: number | null;
      totalMarks: number | null;
      date: string;
      isExam: boolean;
    }> = [];
    const examResults: Array<ParentAssignmentRecord & { studentId: string; studentName: string }> = [];
    const achievements: Array<{
      id: string;
      studentId: string;
      studentName: string;
      leaderboardName: string;
      rankPosition: number;
      points: number;
      achievedAt: string;
      classroomId: string | null;
    }> = [];

    for (const row of targetRows) {
      const studentName = row.display_name?.trim() || row.username;
      const assignments = loadChildAssignments(row.student_id);
      for (const a of assignments) {
        statusCounts[a.status] += 1;
        if (a.isResultReleased && a.percentage !== null) {
          const cur = subjectTotals.get(a.subject) ?? {
            subject: a.subject,
            sum: 0,
            count: 0,
            lowMarks: 0,
          };
          cur.sum += a.percentage;
          cur.count += 1;
          if (a.isBelowThreshold) cur.lowMarks += 1;
          subjectTotals.set(a.subject, cur);

          trendPoints.push({
            id: a.id,
            kind: a.kind,
            studentId: row.student_id,
            studentName,
            title: a.title,
            subject: a.subject,
            percentage: a.percentage,
            marksObtained: a.marksObtained,
            totalMarks: a.totalMarks,
            date: a.releasedAt ?? a.submittedAt ?? a.deadline ?? new Date().toISOString(),
            isExam: a.kind === 'exam' || a.assignmentTypeLabel === 'Theoretical Exam',
          });
        }
        if (
          a.isResultReleased &&
          (a.kind === 'exam' ||
            a.assignmentTypeLabel === 'Theoretical Exam' ||
            a.assignmentTypeLabel === 'MCQ')
        ) {
          examResults.push({ ...a, studentId: row.student_id, studentName });
        }
      }

      const achRows = db
        .prepare(
          `SELECT id, classroom_id, leaderboard_name, rank_position, points, achieved_at
           FROM parent_top_three_achievements
           WHERE parent_id = ? AND student_id = ?
           ORDER BY achieved_at DESC
           LIMIT 15`,
        )
        .all(user.id, row.student_id) as Array<{
        id: string;
        classroom_id: string | null;
        leaderboard_name: string;
        rank_position: number;
        points: number;
        achieved_at: string;
      }>;
      for (const ar of achRows) {
        achievements.push({
          id: ar.id,
          studentId: row.student_id,
          studentName,
          classroomId: ar.classroom_id,
          leaderboardName: ar.leaderboard_name,
          rankPosition: Number(ar.rank_position),
          points: round2(Number(ar.points)),
          achievedAt: ar.achieved_at,
        });
      }
    }

    trendPoints.sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
    examResults.sort(
      (a, b) =>
        (Date.parse(b.releasedAt ?? b.deadline ?? '') || 0) -
        (Date.parse(a.releasedAt ?? a.deadline ?? '') || 0),
    );
    achievements.sort((a, b) => (Date.parse(b.achievedAt) || 0) - (Date.parse(a.achievedAt) || 0));

    const subjectBreakdown = Array.from(subjectTotals.values())
      .map((s) => ({
        subject: s.subject,
        averagePercentage: round2(s.sum / s.count),
        gradedCount: s.count,
        lowMarkCount: s.lowMarks,
      }))
      .sort((a, b) => b.averagePercentage - a.averagePercentage);

    res.json({
      children: approvedRows.map((r) => ({
        id: r.student_id,
        username: r.username,
        displayName: r.display_name?.trim() || r.username,
        avatarUrl: r.avatar_url ?? null,
      })),
      selectedChildId: requestedChildId,
      statusCounts,
      subjectBreakdown,
      trendPoints: trendPoints.slice(-20),
      examResults,
      achievements,
    });
  });
}
