import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db } from './db.ts';
import type { UserRecord } from './db.ts';
import {
  INVITE_EXPIRATION_MS,
  validateAvatarStyle,
  validateGroupDescription,
  validateGroupName,
  validateSafeAvatarDataUrl,
} from './social.ts';
import {
  MAX_CLASSROOM_MEMBERS,
  extractClassInvite,
  generateClassroomCode,
  generateClassroomToken,
  getAttachmentsForScope,
  normalizeClassCode,
  saveAttachments,
  validateAttachments,
  validateShortText,
} from './classroomHelpers.ts';
import {
  createNotification,
  getClassroomName,
  getClassroomOtherMemberIds,
  getClassroomStudentIds,
} from './notifications.ts';
import {
  computeClassroomLeaderboard,
  getUnseenRankEvents,
  markRankEventsViewed,
  recordClassroomRankingChanges,
} from './classroomSummit.ts';
import {
  recordAcademicGradePoints,
  tryAwardFirstSubmissionBonus,
} from './autoPoints.ts';
import {
  evaluateAndNotifyParentsOfResult,
  notifyParentsOfAnnouncement,
  notifyParentsOfNewAssignment,
} from './parentHelpers.ts';

interface ClassroomRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
  getBaseAppUrl: (req: Request) => string;
}

interface ClassroomRow {
  id: string;
  name: string;
  subject: string | null;
  description: string | null;
  avatar_url: string | null;
  avatar_style: string;
  created_by: string;
  allow_student_messages: number;
  allow_student_attachments: number;
  created_at: string;
  updated_at: string;
}

interface ClassInviteRow {
  id: string;
  classroom_id: string;
  code: string;
  token: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

interface ClassMemberRow {
  classroom_id: string;
  user_id: string;
  role: 'teacher' | 'student';
  last_read_at: string | null;
  joined_at: string;
}

function getMembership(classroomId: string, userId: string): ClassMemberRow | null {
  const row = db
    .prepare(
      `SELECT classroom_id, user_id, role, last_read_at, joined_at
       FROM classroom_members
       WHERE classroom_id = ? AND user_id = ?`,
    )
    .get(classroomId, userId);
  return (row as ClassMemberRow | undefined) ?? null;
}

function getClassroomById(classroomId: string): ClassroomRow | null {
  const row = db
    .prepare(
      `SELECT id, name, subject, description, avatar_url, avatar_style, created_by,
              allow_student_messages, allow_student_attachments, created_at, updated_at
       FROM classrooms
       WHERE id = ?`,
    )
    .get(classroomId);
  return (row as ClassroomRow | undefined) ?? null;
}

function getClassroomMemberCount(classroomId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM classroom_members WHERE classroom_id = ?')
    .get(classroomId) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

function createUniqueClassInvitation(classroomId: string, createdBy: string): ClassInviteRow {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_EXPIRATION_MS).toISOString();

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = crypto.randomUUID();
    const code = generateClassroomCode();
    const token = generateClassroomToken();
    try {
      db.prepare(
        `INSERT INTO classroom_invitations (id, classroom_id, code, token, created_by, created_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(id, classroomId, code, token, createdBy, now.toISOString(), expiresAt);
      return {
        id,
        classroom_id: classroomId,
        code,
        token,
        created_by: createdBy,
        created_at: now.toISOString(),
        expires_at: expiresAt,
        revoked_at: null,
      };
    } catch {
      // Retry rare code/token collision
    }
  }
  throw new Error('Could not generate a unique classroom invitation.');
}

function getActiveClassInvitation(classroomId: string): ClassInviteRow | null {
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, classroom_id, code, token, created_by, created_at, expires_at, revoked_at
       FROM classroom_invitations
       WHERE classroom_id = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(classroomId, nowIso);
  return (row as ClassInviteRow | undefined) ?? null;
}

function formatClassInvite(inv: ClassInviteRow, baseUrl: string) {
  return {
    id: inv.id,
    code: inv.code,
    token: inv.token,
    inviteUrl: `${baseUrl}/?classInvite=${encodeURIComponent(inv.token)}`,
    createdAt: inv.created_at,
    expiresAt: inv.expires_at,
    revokedAt: inv.revoked_at,
  };
}

function findClassInviteByInput(rawCode: string | null, rawToken: string | null): ClassInviteRow | null {
  if (rawToken && rawToken.trim().length >= 16) {
    const row = db
      .prepare(
        `SELECT id, classroom_id, code, token, created_by, created_at, expires_at, revoked_at
         FROM classroom_invitations
         WHERE token = ?`,
      )
      .get(rawToken.trim());
    return (row as ClassInviteRow | undefined) ?? null;
  }
  if (rawCode && rawCode.trim()) {
    const normalized = normalizeClassCode(rawCode);
    const row = db
      .prepare(
        `SELECT id, classroom_id, code, token, created_by, created_at, expires_at, revoked_at
         FROM classroom_invitations
         WHERE UPPER(code) = ?`,
      )
      .get(normalized);
    return (row as ClassInviteRow | undefined) ?? null;
  }
  return null;
}

function formatClassroomSummary(
  row: ClassroomRow,
  role: 'teacher' | 'student',
  userId: string,
  lastReadAt: string | null,
) {
  const memberCount = getClassroomMemberCount(row.id);
  const unreadRow = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM classroom_messages
       WHERE classroom_id = ?
         AND sender_id != ?
         AND (? IS NULL OR created_at > ?)`,
    )
    .get(row.id, userId, lastReadAt, lastReadAt) as { count: number } | undefined;

  const latestMsg = db
    .prepare(
      `SELECT created_at FROM classroom_messages
       WHERE classroom_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(row.id) as { created_at: string } | undefined;

  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    description: row.description,
    avatarUrl: row.avatar_url,
    avatarStyle: row.avatar_style,
    role,
    memberCount,
    maxMembers: MAX_CLASSROOM_MEMBERS,
    remainingSpots: Math.max(0, MAX_CLASSROOM_MEMBERS - memberCount),
    isFull: memberCount >= MAX_CLASSROOM_MEMBERS,
    unreadCount: Number(unreadRow?.count ?? 0),
    allowStudentMessages: row.allow_student_messages === 1,
    allowStudentAttachments: row.allow_student_attachments === 1,
    recentActivityAt: latestMsg?.created_at ?? row.updated_at,
    createdAt: row.created_at,
  };
}

function isTeacherOfClassroom(user: UserRecord, classroomId: string): boolean {
  if (user.user_type !== 'teacher') return false;
  const membership = getMembership(classroomId, user.id);
  return membership?.role === 'teacher';
}

function isValidIsoOrNull(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Date must be a valid timestamp.' };
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return { ok: false, error: 'Date format is invalid.' };
  }
  return { ok: true, value: new Date(ms).toISOString() };
}

function parseFiniteMarks(raw: unknown, allowNull: boolean): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (allowNull) return { ok: true, value: null };
    return { ok: false, error: 'Marks value is required.' };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 10000) {
    return { ok: false, error: 'Marks must be a number between 0 and 10000.' };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

export function registerClassroomRoutes(
  app: Express,
  deps: ClassroomRouteDeps,
): void {
  const { getAuthenticatedUser, getBaseAppUrl } = deps;

  // List authenticated user's classrooms
  app.get('/api/classrooms', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view classrooms.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.subject, c.description, c.avatar_url, c.avatar_style,
                c.created_by, c.allow_student_messages, c.allow_student_attachments,
                c.created_at, c.updated_at, m.role, m.last_read_at
         FROM classroom_members m
         INNER JOIN classrooms c ON c.id = m.classroom_id
         WHERE m.user_id = ?
         ORDER BY c.updated_at DESC`,
      )
      .all(user.id) as unknown as Array<
      ClassroomRow & { role: 'teacher' | 'student'; last_read_at: string | null }
    >;

    const classrooms = rows.map((row) =>
      formatClassroomSummary(row, row.role, user.id, row.last_read_at),
    );
    res.status(200).json({ classrooms });
  });

  // Create classroom (TEACHERS ONLY — server enforced)
  app.post('/api/classrooms', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to create a classroom.' });
      return;
    }
    if (user.user_type !== 'teacher') {
      res.status(403).json({
        error: 'Only Teacher accounts are allowed to create classrooms.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const nameCheck = validateGroupName(body?.name);
    if (!nameCheck.ok) {
      res.status(400).json({ error: nameCheck.error.replace('Group', 'Classroom') });
      return;
    }
    const subjectCheck = validateShortText(body?.subject, 'Subject', 2, 60, false);
    if (!subjectCheck.ok) {
      res.status(400).json({ error: subjectCheck.error });
      return;
    }
    const descCheck = validateGroupDescription(body?.description);
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error.replace('Group', 'Classroom') });
      return;
    }
    const avatarUrlCheck = validateSafeAvatarDataUrl(body?.avatarUrl);
    if (!avatarUrlCheck.ok) {
      res.status(400).json({ error: avatarUrlCheck.error });
      return;
    }
    const avatarStyle = validateAvatarStyle(body?.avatarStyle);

    const classroomId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    let inviteRow: ClassInviteRow;
    try {
      db.prepare(
        `INSERT INTO classrooms (id, name, subject, description, avatar_url, avatar_style, created_by,
                                 allow_student_messages, allow_student_attachments, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
      ).run(
        classroomId,
        nameCheck.value,
        subjectCheck.value,
        descCheck.value,
        avatarUrlCheck.value,
        avatarStyle,
        user.id,
        nowIso,
        nowIso,
      );

      db.prepare(
        `INSERT INTO classroom_members (classroom_id, user_id, role, last_read_at, joined_at)
         VALUES (?, ?, 'teacher', ?, ?)`,
      ).run(classroomId, user.id, nowIso, nowIso);

      inviteRow = createUniqueClassInvitation(classroomId, user.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const created = getClassroomById(classroomId)!;
    res.status(201).json({
      classroom: formatClassroomSummary(created, 'teacher', user.id, nowIso),
      invitation: formatClassInvite(inviteRow, getBaseAppUrl(req)),
    });
  });

  // Preview a classroom invitation before joining (public minimal info)
  app.get('/api/classrooms/invite-preview', (req, res) => {
    const rawToken = typeof req.query.token === 'string' ? req.query.token : null;
    const rawCode = typeof req.query.code === 'string' ? req.query.code : null;
    const rawInput = typeof req.query.input === 'string' ? req.query.input : null;

    let code = rawCode;
    let token = rawToken;
    if (!code && !token && rawInput) {
      const extracted = extractClassInvite(rawInput);
      code = extracted.code;
      token = extracted.token;
    }

    const invite = findClassInviteByInput(code, token);
    if (!invite) {
      res.status(200).json({ status: 'invalid', message: 'This classroom invitation could not be found.' });
      return;
    }
    if (invite.revoked_at) {
      res.status(200).json({ status: 'revoked', message: 'This classroom invitation has been revoked by the teacher.' });
      return;
    }
    if (invite.expires_at && Date.parse(invite.expires_at) <= Date.now()) {
      res.status(200).json({ status: 'expired', message: 'This classroom invitation has expired.' });
      return;
    }

    const classroom = getClassroomById(invite.classroom_id);
    if (!classroom) {
      res.status(200).json({ status: 'invalid', message: 'This classroom no longer exists.' });
      return;
    }

    const memberCount = getClassroomMemberCount(classroom.id);
    const remainingSpots = Math.max(0, MAX_CLASSROOM_MEMBERS - memberCount);
    const user = getAuthenticatedUser(req);

    const preview = {
      classroomId: classroom.id,
      name: classroom.name,
      subject: classroom.subject,
      description: classroom.description,
      avatarUrl: classroom.avatar_url,
      avatarStyle: classroom.avatar_style,
      memberCount,
      maxMembers: MAX_CLASSROOM_MEMBERS,
      remainingSpots,
    };

    if (user) {
      const existing = getMembership(classroom.id, user.id);
      if (existing) {
        res.status(200).json({ status: 'already_member', preview, message: 'You are already in this classroom.' });
        return;
      }
      if (user.user_type !== 'student') {
        res.status(200).json({
          status: 'teacher_blocked',
          preview,
          message: 'Only Student accounts can join a classroom via an invitation link or code.',
        });
        return;
      }
    }

    if (memberCount >= MAX_CLASSROOM_MEMBERS) {
      res.status(200).json({
        status: 'full',
        preview,
        message: 'This classroom has reached the maximum capacity of 100 members.',
      });
      return;
    }

    res.status(200).json({ status: 'valid', preview });
  });

  // Join classroom (STUDENTS ONLY, requires confirmation, atomic max 100 capacity)
  app.post('/api/classrooms/join', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to join a classroom.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({
        error: 'Only Student accounts can join classrooms using an invitation.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (body?.confirmed !== true) {
      res.status(400).json({ error: 'Please confirm that you want to join this classroom.' });
      return;
    }

    let code = typeof body?.code === 'string' ? body.code : null;
    let token = typeof body?.token === 'string' ? body.token : null;
    const rawInput = typeof body?.input === 'string' ? body.input : null;
    if (!code && !token && rawInput) {
      const extracted = extractClassInvite(rawInput);
      code = extracted.code;
      token = extracted.token;
    }

    const invite = findClassInviteByInput(code, token);
    if (!invite) {
      res.status(404).json({ error: 'This classroom invitation could not be found.' });
      return;
    }
    if (invite.revoked_at) {
      res.status(410).json({ error: 'This classroom invitation has been revoked.' });
      return;
    }
    if (invite.expires_at && Date.parse(invite.expires_at) <= Date.now()) {
      res.status(410).json({ error: 'This classroom invitation has expired.' });
      return;
    }

    const nowIso = new Date().toISOString();
    let classroom: ClassroomRow | null = null;

    db.exec('BEGIN IMMEDIATE');
    try {
      classroom = getClassroomById(invite.classroom_id);
      if (!classroom) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'This classroom no longer exists.' });
        return;
      }

      const existing = getMembership(classroom.id, user.id);
      if (existing) {
        db.exec('ROLLBACK');
        res.status(200).json({
          alreadyMember: true,
          classroom: formatClassroomSummary(classroom, existing.role, user.id, existing.last_read_at),
        });
        return;
      }

      const memberCount = getClassroomMemberCount(classroom.id);
      if (memberCount >= MAX_CLASSROOM_MEMBERS) {
        db.exec('ROLLBACK');
        res.status(409).json({
          error: 'This classroom is full (100 / 100 members). No more students can join.',
        });
        return;
      }

      db.prepare(
        `INSERT INTO classroom_members (classroom_id, user_id, role, last_read_at, joined_at)
         VALUES (?, ?, 'student', ?, ?)`,
      ).run(classroom.id, user.id, nowIso, nowIso);

      db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, classroom.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (classroom) {
      const studentLabel = user.display_name?.trim() || user.username;
      createNotification({
        userId: classroom.created_by,
        category: 'classrooms',
        preferenceKey: 'teacherClassroomRequests',
        title: 'New student joined classroom',
        message: `${studentLabel} (@${user.username}) joined ${classroom.name}.`,
        dedupeKey: `cls_join:${classroom.id}:${user.id}`,
        refType: 'classroom',
        refId: classroom.id,
        classroomId: classroom.id,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'members',
        targetItemId: classroom.id,
      });
    }

    res.status(200).json({
      alreadyMember: false,
      classroom: formatClassroomSummary(classroom!, 'student', user.id, nowIso),
    });
  });

  // Get classroom details (member-only; active invite exposed only to teacher)
  app.get('/api/classrooms/:id', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view this classroom.' });
      return;
    }

    const classroomId = req.params.id;
    const classroom = getClassroomById(classroomId);
    if (!classroom) {
      res.status(404).json({ error: 'Classroom not found.' });
      return;
    }

    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const members = db
      .prepare(
        `SELECT m.user_id, m.role, m.joined_at, u.username, u.display_name, u.avatar_url
         FROM classroom_members m
         INNER JOIN users u ON u.id = m.user_id
         WHERE m.classroom_id = ?
         ORDER BY CASE m.role WHEN 'teacher' THEN 0 ELSE 1 END, m.joined_at ASC`,
      )
      .all(classroomId) as Array<{
      user_id: string;
      role: 'teacher' | 'student';
      joined_at: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
    }>;

    const isTeacher = user.user_type === 'teacher' && membership.role === 'teacher';
    const activeInvite = isTeacher ? getActiveClassInvitation(classroomId) : null;

    res.status(200).json({
      classroom: formatClassroomSummary(classroom, membership.role, user.id, membership.last_read_at),
      members: members.map((m) => ({
        id: m.user_id,
        username: m.username,
        displayName: m.display_name?.trim() || m.username,
        avatarUrl: m.avatar_url,
        role: m.role,
        joinedAt: m.joined_at,
        isSelf: m.user_id === user.id,
      })),
      invitation: activeInvite ? formatClassInvite(activeInvite, getBaseAppUrl(req)) : null,
    });
  });

  // Update classroom communication settings (teacher only)
  app.patch('/api/classrooms/:id/settings', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can change settings.' });
      return;
    }

    const classroom = getClassroomById(classroomId);
    if (!classroom) {
      res.status(404).json({ error: 'Classroom not found.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const allowStudentMessages =
      typeof body?.allowStudentMessages === 'boolean'
        ? body.allowStudentMessages
          ? 1
          : 0
        : classroom.allow_student_messages;
    const allowStudentAttachments =
      typeof body?.allowStudentAttachments === 'boolean'
        ? body.allowStudentAttachments
          ? 1
          : 0
        : classroom.allow_student_attachments;

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE classrooms
       SET allow_student_messages = ?, allow_student_attachments = ?, updated_at = ?
       WHERE id = ?`,
    ).run(allowStudentMessages, allowStudentAttachments, nowIso, classroomId);

    res.status(200).json({
      allowStudentMessages: allowStudentMessages === 1,
      allowStudentAttachments: allowStudentAttachments === 1,
    });
  });

  // Remove member from classroom (teacher only; cannot remove self)
  app.delete('/api/classrooms/:id/members/:memberId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const memberId = req.params.memberId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can remove members.' });
      return;
    }
    if (memberId === user.id) {
      res.status(400).json({ error: 'The classroom teacher cannot remove themselves.' });
      return;
    }

    const result = db
      .prepare('DELETE FROM classroom_members WHERE classroom_id = ? AND user_id = ?')
      .run(classroomId, memberId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Member not found in this classroom.' });
      return;
    }
    res.status(200).json({ ok: true });
  });

  // Regenerate classroom invitation (teacher only)
  app.post('/api/classrooms/:id/invitations/regenerate', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can manage invitations.' });
      return;
    }

    const nowIso = new Date().toISOString();
    let newInvite: ClassInviteRow;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        'UPDATE classroom_invitations SET revoked_at = ? WHERE classroom_id = ? AND revoked_at IS NULL',
      ).run(nowIso, classroomId);
      newInvite = createUniqueClassInvitation(classroomId, user.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.status(201).json({ invitation: formatClassInvite(newInvite, getBaseAppUrl(req)) });
  });

  // Revoke classroom invitation (teacher only)
  app.post('/api/classrooms/:id/invitations/:invId/revoke', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const invId = req.params.invId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can revoke invitations.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        'UPDATE classroom_invitations SET revoked_at = ? WHERE id = ? AND classroom_id = ? AND revoked_at IS NULL',
      )
      .run(nowIso, invId, classroomId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Active invitation not found.' });
      return;
    }
    res.status(200).json({ ok: true });
  });

  // ---------------- CLASSROOM GROUP CHAT ----------------

  app.get('/api/classrooms/:id/messages', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE classroom_members SET last_read_at = ? WHERE classroom_id = ? AND user_id = ?',
    ).run(nowIso, classroomId, user.id);

    const rows = db
      .prepare(
        `SELECT m.id, m.classroom_id, m.sender_id, m.body, m.is_announcement, m.is_pinned,
                m.reply_to_id, m.created_at,
                u.username, u.display_name, u.avatar_url, u.user_type,
                r.body AS reply_body, ru.username AS reply_sender_username, ru.display_name AS reply_sender_name
         FROM classroom_messages m
         INNER JOIN users u ON u.id = m.sender_id
         LEFT JOIN classroom_messages r ON r.id = m.reply_to_id
         LEFT JOIN users ru ON ru.id = r.sender_id
         WHERE m.classroom_id = ?
         ORDER BY m.created_at ASC
         LIMIT 200`,
      )
      .all(classroomId) as Array<{
      id: string;
      sender_id: string;
      body: string;
      is_announcement: number;
      is_pinned: number;
      reply_to_id: string | null;
      created_at: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      user_type: string | null;
      reply_body: string | null;
      reply_sender_username: string | null;
      reply_sender_name: string | null;
    }>;

    const attachmentsMap = getAttachmentsForScope(
      'classroom_message',
      rows.map((r) => r.id),
    );

    const messages = rows.map((row) => ({
      id: row.id,
      senderId: row.sender_id,
      senderUsername: row.username,
      senderDisplayName: row.display_name?.trim() || row.username,
      senderAvatarUrl: row.avatar_url,
      senderRole: row.user_type === 'teacher' ? 'teacher' : 'student',
      isSelf: row.sender_id === user.id,
      body: row.body,
      isAnnouncement: row.is_announcement === 1,
      isPinned: row.is_pinned === 1,
      replyTo: row.reply_to_id
        ? {
            id: row.reply_to_id,
            senderName: row.reply_sender_name?.trim() || row.reply_sender_username || 'Member',
            bodySnippet: (row.reply_body ?? '').slice(0, 90),
          }
        : null,
      attachments: attachmentsMap.get(row.id) ?? [],
      createdAt: row.created_at,
    }));

    res.status(200).json({ messages });
  });

  app.post('/api/classrooms/:id/messages', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const classroom = getClassroomById(classroomId);
    if (!classroom) {
      res.status(404).json({ error: 'Classroom not found.' });
      return;
    }

    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && membership.role === 'teacher';
    const body = req.body as Record<string, unknown> | undefined;
    const isAnnouncement = Boolean(body?.isAnnouncement);

    if (isAnnouncement && !isTeacher) {
      res.status(403).json({ error: 'Only the classroom teacher can send announcements.' });
      return;
    }
    if (!isTeacher && classroom.allow_student_messages !== 1) {
      res.status(403).json({ error: 'The teacher has paused student messages in this classroom.' });
      return;
    }

    const attachmentsCheck = validateAttachments(body?.attachments);
    if (!attachmentsCheck.ok) {
      res.status(400).json({ error: attachmentsCheck.error });
      return;
    }
    if (!isTeacher && attachmentsCheck.value.length > 0 && classroom.allow_student_attachments !== 1) {
      res.status(403).json({ error: 'The teacher has disabled student file attachments.' });
      return;
    }

    const textCheck = validateShortText(
      body?.body,
      'Message',
      1,
      2000,
      attachmentsCheck.value.length === 0,
    );
    if (!textCheck.ok) {
      res.status(400).json({ error: textCheck.error });
      return;
    }

    let replyToId: string | null = null;
    if (typeof body?.replyToId === 'string' && body.replyToId.trim()) {
      const target = db
        .prepare('SELECT id FROM classroom_messages WHERE id = ? AND classroom_id = ?')
        .get(body.replyToId.trim(), classroomId) as { id: string } | undefined;
      if (target) replyToId = target.id;
    }

    const messageId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO classroom_messages (id, classroom_id, sender_id, body, is_announcement, is_pinned, reply_to_id, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        messageId,
        classroomId,
        user.id,
        textCheck.value ?? '',
        isAnnouncement ? 1 : 0,
        replyToId,
        nowIso,
      );

      saveAttachments(user.id, 'classroom_message', messageId, attachmentsCheck.value);
      db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, classroomId);
      db.prepare(
        'UPDATE classroom_members SET last_read_at = ? WHERE classroom_id = ? AND user_id = ?',
      ).run(nowIso, classroomId, user.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (isAnnouncement) {
      const recipients = getClassroomOtherMemberIds(classroomId, user.id);
      const snippet = (textCheck.value ?? 'New classroom announcement.').slice(0, 140);
      for (const recipientId of recipients) {
        createNotification({
          userId: recipientId,
          category: 'classrooms',
          preferenceKey: recipientId === classroom.created_by ? 'teacherAnnouncements' : undefined,
          title: `Announcement · ${classroom.name}`,
          message: snippet,
          dedupeKey: `cls_ann:${messageId}`,
          refType: 'classroom_announcement',
          refId: messageId,
          classroomId,
          targetScreen: 'community',
          targetSection: 'classrooms',
          targetSubtab: 'chat',
          targetItemId: messageId,
        });
      }
      notifyParentsOfAnnouncement({ classroomId, messageId, snippet });
    }

    res.status(201).json({ id: messageId, createdAt: nowIso });
  });

  app.post('/api/classrooms/:id/messages/:msgId/pin', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const msgId = req.params.msgId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can pin or unpin messages.' });
      return;
    }

    const msg = db
      .prepare('SELECT id, is_pinned FROM classroom_messages WHERE id = ? AND classroom_id = ?')
      .get(msgId, classroomId) as { id: string; is_pinned: number } | undefined;
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const nextPinned = msg.is_pinned === 1 ? 0 : 1;
    db.prepare('UPDATE classroom_messages SET is_pinned = ? WHERE id = ?').run(nextPinned, msgId);
    res.status(200).json({ isPinned: nextPinned === 1 });
  });

  // ---------------- HOMEWORK MANAGEMENT ----------------

  app.get('/api/classrooms/:id/homework', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && membership.role === 'teacher';
    const assignments = db
      .prepare(
        `SELECT id, title, instructions, max_marks, due_at, created_at, updated_at
         FROM homework_assignments
         WHERE classroom_id = ?
         ORDER BY created_at DESC`,
      )
      .all(classroomId) as Array<{
      id: string;
      title: string;
      instructions: string;
      max_marks: number | null;
      due_at: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const assignmentIds = assignments.map((a) => a.id);
    const assignmentAttachments = getAttachmentsForScope('homework_assignment', assignmentIds);

    const totalStudentsRow = db
      .prepare(
        `SELECT COUNT(*) AS count FROM classroom_members
         WHERE classroom_id = ? AND role = 'student'`,
      )
      .get(classroomId) as { count: number } | undefined;
    const totalStudents = Number(totalStudentsRow?.count ?? 0);

    const results = assignments.map((a) => {
      if (isTeacher) {
        const stats = db
          .prepare(
            `SELECT
               SUM(CASE WHEN status IN ('submitted', 'under_review', 'marked') THEN 1 ELSE 0 END) AS submitted_count,
               SUM(CASE WHEN status = 'marked' THEN 1 ELSE 0 END) AS marked_count
             FROM homework_submissions
             WHERE assignment_id = ?`,
          )
          .get(a.id) as { submitted_count: number | null; marked_count: number | null } | undefined;

        return {
          id: a.id,
          title: a.title,
          instructions: a.instructions,
          maxMarks: a.max_marks,
          dueAt: a.due_at,
          createdAt: a.created_at,
          attachments: assignmentAttachments.get(a.id) ?? [],
          teacherStats: {
            totalStudents,
            submittedCount: Number(stats?.submitted_count ?? 0),
            markedCount: Number(stats?.marked_count ?? 0),
          },
          mySubmission: null,
        };
      }

      const sub = db
        .prepare(
          `SELECT id, answer_text, status, marks_awarded, feedback, submitted_at, graded_at, returned_at, updated_at
           FROM homework_submissions
           WHERE assignment_id = ? AND student_id = ?`,
        )
        .get(a.id, user.id) as
        | {
            id: string;
            answer_text: string | null;
            status: 'in_progress' | 'submitted' | 'under_review' | 'marked';
            marks_awarded: number | null;
            feedback: string | null;
            submitted_at: string | null;
            graded_at: string | null;
            returned_at: string | null;
            updated_at: string;
          }
        | undefined;

      const subAttachments = sub
        ? getAttachmentsForScope('homework_submission', [sub.id]).get(sub.id) ?? []
        : [];

      return {
        id: a.id,
        title: a.title,
        instructions: a.instructions,
        maxMarks: a.max_marks,
        dueAt: a.due_at,
        createdAt: a.created_at,
        attachments: assignmentAttachments.get(a.id) ?? [],
        teacherStats: null,
        mySubmission: sub
          ? {
              id: sub.id,
              answerText: sub.answer_text ?? '',
              status: sub.status,
              marksAwarded: sub.status === 'marked' ? sub.marks_awarded : null,
              feedback: sub.status === 'marked' ? sub.feedback : null,
              submittedAt: sub.submitted_at,
              returnedAt: sub.returned_at,
              updatedAt: sub.updated_at,
              attachments: subAttachments,
            }
          : null,
      };
    });

    res.status(200).json({ assignments: results });
  });

  app.post('/api/classrooms/:id/homework', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can assign homework.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const titleCheck = validateShortText(body?.title, 'Title', 2, 120, true);
    if (!titleCheck.ok) {
      res.status(400).json({ error: titleCheck.error });
      return;
    }
    if (!titleCheck.value) {
      res.status(400).json({ error: 'Title is required.' });
      return;
    }
    const instructionsCheck = validateShortText(body?.instructions, 'Instructions', 2, 4000, true);
    if (!instructionsCheck.ok) {
      res.status(400).json({ error: instructionsCheck.error });
      return;
    }
    if (!instructionsCheck.value) {
      res.status(400).json({ error: 'Instructions are required.' });
      return;
    }
    const maxMarksCheck = parseFiniteMarks(body?.maxMarks, true);
    if (!maxMarksCheck.ok) {
      res.status(400).json({ error: maxMarksCheck.error });
      return;
    }
    const dueCheck = isValidIsoOrNull(body?.dueAt);
    if (!dueCheck.ok) {
      res.status(400).json({ error: dueCheck.error });
      return;
    }
    const attCheck = validateAttachments(body?.attachments);
    if (!attCheck.ok) {
      res.status(400).json({ error: attCheck.error });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO homework_assignments (id, classroom_id, created_by, title, instructions, max_marks, due_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        classroomId,
        user.id,
        titleCheck.value,
        instructionsCheck.value,
        maxMarksCheck.value,
        dueCheck.value,
        nowIso,
        nowIso,
      );
      saveAttachments(user.id, 'homework_assignment', id, attCheck.value);
      db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, classroomId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const clsName = getClassroomName(classroomId);
    const studentIds = getClassroomStudentIds(classroomId);
    for (const studentId of studentIds) {
      createNotification({
        userId: studentId,
        category: 'academic',
        preferenceKey: 'assignmentNew',
        title: 'New homework assigned',
        message: `${clsName}: ${titleCheck.value}`,
        dedupeKey: `hw_new:${id}`,
        refType: 'homework',
        refId: id,
        classroomId,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'homework',
        targetItemId: id,
      });
    }
    notifyParentsOfNewAssignment({
      classroomId,
      assignmentKind: 'homework',
      assignmentId: id,
      title: titleCheck.value,
      dueAt: dueCheck.value,
    });

    res.status(201).json({ id, createdAt: nowIso });
  });

  app.post('/api/classrooms/:id/homework/:hwId/submit', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only students can submit homework.' });
      return;
    }
    const classroomId = req.params.id;
    const hwId = req.params.hwId;
    const membership = getMembership(classroomId, user.id);
    if (!membership || membership.role !== 'student') {
      res.status(403).json({ error: 'You are not a student in this classroom.' });
      return;
    }

    const assignment = db
      .prepare('SELECT id, due_at FROM homework_assignments WHERE id = ? AND classroom_id = ?')
      .get(hwId, classroomId) as { id: string; due_at: string | null } | undefined;
    if (!assignment) {
      res.status(404).json({ error: 'Homework assignment not found.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const isDraft = body?.status === 'in_progress';
    const nextStatus = isDraft ? 'in_progress' : 'submitted';

    const existing = db
      .prepare('SELECT id, status FROM homework_submissions WHERE assignment_id = ? AND student_id = ?')
      .get(hwId, user.id) as { id: string; status: string } | undefined;

    if (existing && (existing.status === 'under_review' || existing.status === 'marked')) {
      res.status(409).json({
        error: 'This submission is already under review or marked and cannot be overwritten.',
      });
      return;
    }

    const attCheck = validateAttachments(body?.attachments);
    if (!attCheck.ok) {
      res.status(400).json({ error: attCheck.error });
      return;
    }
    const textCheck = validateShortText(
      body?.answerText,
      'Answer',
      1,
      6000,
      !isDraft && attCheck.value.length === 0,
    );
    if (!textCheck.ok) {
      res.status(400).json({ error: textCheck.error });
      return;
    }

    const nowIso = new Date().toISOString();
    const submissionId = existing?.id ?? crypto.randomUUID();

    db.exec('BEGIN IMMEDIATE');
    try {
      if (existing) {
        db.prepare(
          `UPDATE homework_submissions
           SET answer_text = ?, status = ?, submitted_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          textCheck.value ?? '',
          nextStatus,
          isDraft ? null : nowIso,
          nowIso,
          submissionId,
        );
      } else {
        db.prepare(
          `INSERT INTO homework_submissions (id, assignment_id, student_id, answer_text, status, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          submissionId,
          hwId,
          user.id,
          textCheck.value ?? '',
          nextStatus,
          isDraft ? null : nowIso,
          nowIso,
        );
      }
      saveAttachments(user.id, 'homework_submission', submissionId, attCheck.value);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const hasValidHomeworkContent =
      Boolean(textCheck.value && textCheck.value.trim().length > 0) ||
      attCheck.value.length > 0;
    if (!isDraft && hasValidHomeworkContent) {
      const wonBonus = tryAwardFirstSubmissionBonus({
        classroomId,
        assignmentKind: 'homework',
        assignmentId: hwId,
        studentId: user.id,
        submissionId,
        submittedAtIso: nowIso,
        deadlineIso: assignment.due_at,
        isValidSubmission: true,
      });
      if (wonBonus) {
        recordClassroomRankingChanges(classroomId);
      }
    }

    res.status(200).json({ id: submissionId, status: nextStatus, updatedAt: nowIso });
  });

  app.get('/api/classrooms/:id/homework/:hwId/submissions', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const hwId = req.params.hwId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can review homework submissions.' });
      return;
    }

    const assignment = db
      .prepare('SELECT id, title, max_marks FROM homework_assignments WHERE id = ? AND classroom_id = ?')
      .get(hwId, classroomId) as { id: string; title: string; max_marks: number | null } | undefined;
    if (!assignment) {
      res.status(404).json({ error: 'Homework assignment not found.' });
      return;
    }

    const students = db
      .prepare(
        `SELECT m.user_id, u.username, u.display_name, u.avatar_url,
                s.id AS submission_id, s.answer_text, s.status, s.marks_awarded,
                s.feedback, s.submitted_at, s.graded_at, s.returned_at, s.updated_at
         FROM classroom_members m
         INNER JOIN users u ON u.id = m.user_id
         LEFT JOIN homework_submissions s ON s.assignment_id = ? AND s.student_id = m.user_id
         WHERE m.classroom_id = ? AND m.role = 'student'
         ORDER BY u.username ASC`,
      )
      .all(hwId, classroomId) as Array<{
      user_id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      submission_id: string | null;
      answer_text: string | null;
      status: 'in_progress' | 'submitted' | 'under_review' | 'marked' | null;
      marks_awarded: number | null;
      feedback: string | null;
      submitted_at: string | null;
      graded_at: string | null;
      returned_at: string | null;
      updated_at: string | null;
    }>;

    const subIds = students.map((s) => s.submission_id).filter((id): id is string => Boolean(id));
    const attachmentsMap = getAttachmentsForScope('homework_submission', subIds);

    res.status(200).json({
      assignment: {
        id: assignment.id,
        title: assignment.title,
        maxMarks: assignment.max_marks,
      },
      submissions: students.map((s) => ({
        studentId: s.user_id,
        username: s.username,
        displayName: s.display_name?.trim() || s.username,
        avatarUrl: s.avatar_url,
        submissionId: s.submission_id,
        status: s.status ?? 'not_started',
        answerText: s.answer_text ?? '',
        marksAwarded: s.marks_awarded,
        feedback: s.feedback ?? '',
        submittedAt: s.submitted_at,
        returnedAt: s.returned_at,
        attachments: s.submission_id ? attachmentsMap.get(s.submission_id) ?? [] : [],
      })),
    });
  });

  app.patch('/api/classrooms/:id/homework/:hwId/submissions/:subId/grade', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const hwId = req.params.hwId;
    const subId = req.params.subId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can mark homework.' });
      return;
    }

    const assignment = db
      .prepare('SELECT id, max_marks FROM homework_assignments WHERE id = ? AND classroom_id = ?')
      .get(hwId, classroomId) as { id: string; max_marks: number | null } | undefined;
    if (!assignment) {
      res.status(404).json({ error: 'Homework assignment not found.' });
      return;
    }

    const sub = db
      .prepare('SELECT id, marks_awarded FROM homework_submissions WHERE id = ? AND assignment_id = ?')
      .get(subId, hwId) as { id: string; marks_awarded: number | null } | undefined;
    if (!sub) {
      res.status(404).json({ error: 'Submission not found.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const status = body?.status === 'under_review' ? 'under_review' : 'marked';
    const marksCheck = parseFiniteMarks(body?.marksAwarded, true);
    if (!marksCheck.ok) {
      res.status(400).json({ error: marksCheck.error });
      return;
    }
    if (
      assignment.max_marks !== null &&
      marksCheck.value !== null &&
      marksCheck.value > assignment.max_marks
    ) {
      res.status(400).json({
        error: `Marks cannot exceed the maximum of ${assignment.max_marks}.`,
      });
      return;
    }
    const feedbackCheck = validateShortText(body?.feedback, 'Feedback', 0, 2000, false);
    if (!feedbackCheck.ok) {
      res.status(400).json({ error: feedbackCheck.error });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE homework_submissions
       SET status = ?, marks_awarded = ?, feedback = ?,
           graded_at = ?, returned_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      status,
      marksCheck.value,
      feedbackCheck.value,
      status === 'marked' ? nowIso : null,
      status === 'marked' ? nowIso : null,
      nowIso,
      subId,
    );

    if (status === 'marked') {
      const hwMeta = db
        .prepare(
          `SELECT a.title, a.max_marks, s.student_id, s.submitted_at
           FROM homework_submissions s
           INNER JOIN homework_assignments a ON a.id = s.assignment_id
           WHERE s.id = ?`,
        )
        .get(subId) as
        | { title: string; max_marks: number | null; student_id: string; submitted_at: string | null }
        | undefined;
      if (hwMeta) {
        if (marksCheck.value !== null && hwMeta.max_marks !== null && hwMeta.max_marks > 0) {
          recordAcademicGradePoints({
            classroomId,
            assignmentKind: 'homework',
            assignmentId: hwId,
            studentId: hwMeta.student_id,
            marksEarned: marksCheck.value,
            totalMarks: hwMeta.max_marks,
            submissionTimestamp: hwMeta.submitted_at,
          });
        }
        const clsName = getClassroomName(classroomId);
        const gradeText =
          marksCheck.value !== null
            ? assignment.max_marks !== null
              ? `${marksCheck.value} / ${assignment.max_marks}`
              : `${marksCheck.value} pts`
            : 'Marked';
        createNotification({
          userId: hwMeta.student_id,
          category: 'academic',
          preferenceKey: feedbackCheck.value
            ? ['assignmentReleasedMarks', 'assignmentTeacherFeedback']
            : 'assignmentReleasedMarks',
          title: 'Homework graded',
          message: `${hwMeta.title} (${clsName}): ${gradeText}${feedbackCheck.value ? ' · Teacher feedback added.' : ''}`,
          dedupeKey: `hw_graded:${subId}:${Math.floor(Date.now() / 60000)}`,
          refType: 'homework',
          refId: hwId,
          classroomId,
          targetScreen: 'community',
          targetSection: 'classrooms',
          targetSubtab: 'homework',
          targetItemId: hwId,
        });
        evaluateAndNotifyParentsOfResult({
          studentId: hwMeta.student_id,
          classroomId,
          assignmentKind: 'homework',
          assignmentId: hwId,
          submissionId: subId,
          assignmentTitle: hwMeta.title,
          marksEarned: marksCheck.value,
          maxMarks: hwMeta.max_marks,
          feedback: feedbackCheck.value,
          isCorrection: sub.marks_awarded !== null && sub.marks_awarded !== marksCheck.value,
        });
      }
      recordClassroomRankingChanges(classroomId);
    }

    res.status(200).json({ ok: true, status });
  });

  // ---------------- EXAMINATIONS & TESTS ----------------

  app.get('/api/classrooms/:id/exams', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const isTeacher = user.user_type === 'teacher' && membership.role === 'teacher';
    const exams = db
      .prepare(
        `SELECT id, title, subject, instructions, total_marks, starts_at, ends_at,
                time_limit_minutes, results_released, created_at
         FROM exams
         WHERE classroom_id = ?
         ORDER BY created_at DESC`,
      )
      .all(classroomId) as Array<{
      id: string;
      title: string;
      subject: string | null;
      instructions: string | null;
      total_marks: number;
      starts_at: string | null;
      ends_at: string | null;
      time_limit_minutes: number | null;
      results_released: number;
      created_at: string;
    }>;

    const results = exams.map((exam) => {
      const questions = db
        .prepare(
          `SELECT id, order_index, question_type, prompt, options_json, correct_answer, marks
           FROM exam_questions
           WHERE exam_id = ?
           ORDER BY order_index ASC`,
        )
        .all(exam.id) as Array<{
        id: string;
        order_index: number;
        question_type: 'multiple_choice' | 'true_false' | 'short_answer' | 'written';
        prompt: string;
        options_json: string | null;
        correct_answer: string | null;
        marks: number;
      }>;

      const released = exam.results_released === 1;
      const revealAnswers = isTeacher || released;

      const formattedQuestions = questions.map((q) => {
        let options: string[] = [];
        if (q.options_json) {
          try {
            const parsed = JSON.parse(q.options_json);
            if (Array.isArray(parsed)) options = parsed.map(String);
          } catch {
            options = [];
          }
        }
        return {
          id: q.id,
          questionType: q.question_type,
          prompt: q.prompt,
          options,
          marks: q.marks,
          // CRITICAL: Never expose correct answers to students before teacher releases results
          correctAnswer: revealAnswers ? q.correct_answer : null,
        };
      });

      if (isTeacher) {
        const subStats = db
          .prepare(
            `SELECT COUNT(*) AS submitted_count,
                    SUM(CASE WHEN status = 'graded' THEN 1 ELSE 0 END) AS graded_count
             FROM exam_submissions WHERE exam_id = ?`,
          )
          .get(exam.id) as { submitted_count: number; graded_count: number | null } | undefined;

        return {
          id: exam.id,
          title: exam.title,
          subject: exam.subject,
          instructions: exam.instructions,
          totalMarks: exam.total_marks,
          startsAt: exam.starts_at,
          endsAt: exam.ends_at,
          timeLimitMinutes: exam.time_limit_minutes,
          resultsReleased: released,
          createdAt: exam.created_at,
          questions: formattedQuestions,
          teacherStats: {
            submittedCount: Number(subStats?.submitted_count ?? 0),
            gradedCount: Number(subStats?.graded_count ?? 0),
          },
          mySubmission: null,
        };
      }

      const mySub = db
        .prepare(
          `SELECT id, answers_json, question_marks_json, auto_marks, manual_marks,
                  total_marks_awarded, feedback, status, submitted_at, graded_at
           FROM exam_submissions
           WHERE exam_id = ? AND student_id = ?`,
        )
        .get(exam.id, user.id) as
        | {
            id: string;
            answers_json: string;
            question_marks_json: string | null;
            auto_marks: number | null;
            manual_marks: number | null;
            total_marks_awarded: number | null;
            feedback: string | null;
            status: 'submitted' | 'graded';
            submitted_at: string;
            graded_at: string | null;
          }
        | undefined;

      let myAnswers: Record<string, string> = {};
      let myQuestionMarks: Record<string, number> = {};
      if (mySub) {
        try {
          myAnswers = JSON.parse(mySub.answers_json) as Record<string, string>;
        } catch {
          myAnswers = {};
        }
        if (released && mySub.question_marks_json) {
          try {
            myQuestionMarks = JSON.parse(mySub.question_marks_json) as Record<string, number>;
          } catch {
            myQuestionMarks = {};
          }
        }
      }

      return {
        id: exam.id,
        title: exam.title,
        subject: exam.subject,
        instructions: exam.instructions,
        totalMarks: exam.total_marks,
        startsAt: exam.starts_at,
        endsAt: exam.ends_at,
        timeLimitMinutes: exam.time_limit_minutes,
        resultsReleased: released,
        createdAt: exam.created_at,
        questions: formattedQuestions,
        teacherStats: null,
        mySubmission: mySub
          ? {
              id: mySub.id,
              status: mySub.status,
              answers: myAnswers,
              questionMarks: released ? myQuestionMarks : null,
              autoMarks: released ? mySub.auto_marks : null,
              manualMarks: released ? mySub.manual_marks : null,
              totalMarksAwarded: released ? mySub.total_marks_awarded : null,
              feedback: released ? mySub.feedback : null,
              submittedAt: mySub.submitted_at,
              gradedAt: mySub.graded_at,
            }
          : null,
      };
    });

    res.status(200).json({ exams: results });
  });

  app.post('/api/classrooms/:id/exams', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can create exams.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const titleCheck = validateShortText(body?.title, 'Exam title', 2, 120, true);
    if (!titleCheck.ok) {
      res.status(400).json({ error: titleCheck.error });
      return;
    }
    if (!titleCheck.value) {
      res.status(400).json({ error: 'Exam title is required.' });
      return;
    }
    const subjectCheck = validateShortText(body?.subject, 'Subject', 0, 60, false);
    if (!subjectCheck.ok) {
      res.status(400).json({ error: subjectCheck.error });
      return;
    }
    const instCheck = validateShortText(body?.instructions, 'Instructions', 0, 3000, false);
    if (!instCheck.ok) {
      res.status(400).json({ error: instCheck.error });
      return;
    }
    const startsCheck = isValidIsoOrNull(body?.startsAt);
    if (!startsCheck.ok) {
      res.status(400).json({ error: startsCheck.error });
      return;
    }
    const endsCheck = isValidIsoOrNull(body?.endsAt);
    if (!endsCheck.ok) {
      res.status(400).json({ error: endsCheck.error });
      return;
    }

    let timeLimitMinutes: number | null = null;
    if (body?.timeLimitMinutes !== undefined && body?.timeLimitMinutes !== null && body?.timeLimitMinutes !== '') {
      const mins = Number(body.timeLimitMinutes);
      if (!Number.isInteger(mins) || mins < 1 || mins > 600) {
        res.status(400).json({ error: 'Time limit must be between 1 and 600 minutes.' });
        return;
      }
      timeLimitMinutes = mins;
    }

    if (!Array.isArray(body?.questions) || body.questions.length === 0) {
      res.status(400).json({ error: 'Please add at least one question.' });
      return;
    }
    if (body.questions.length > 100) {
      res.status(400).json({ error: 'An exam can have up to 100 questions.' });
      return;
    }

    const validatedQuestions: Array<{
      id: string;
      type: 'multiple_choice' | 'true_false' | 'short_answer' | 'written';
      prompt: string;
      options: string[] | null;
      correctAnswer: string | null;
      marks: number;
    }> = [];

    let totalMarks = 0;
    for (let i = 0; i < body.questions.length; i += 1) {
      const rawQ = body.questions[i] as Record<string, unknown> | null;
      if (!rawQ || typeof rawQ !== 'object') {
        res.status(400).json({ error: `Question ${i + 1} is invalid.` });
        return;
      }
      const qType = rawQ.questionType;
      if (
        qType !== 'multiple_choice' &&
        qType !== 'true_false' &&
        qType !== 'short_answer' &&
        qType !== 'written'
      ) {
        res.status(400).json({ error: `Question ${i + 1} has an invalid type.` });
        return;
      }
      const promptCheck = validateShortText(rawQ.prompt, `Question ${i + 1}`, 2, 1000, true);
      if (!promptCheck.ok) {
        res.status(400).json({ error: promptCheck.error });
        return;
      }
      if (!promptCheck.value) {
        res.status(400).json({ error: `Question ${i + 1} prompt is required.` });
        return;
      }
      const marksCheck = parseFiniteMarks(rawQ.marks ?? 1, false);
      if (!marksCheck.ok || marksCheck.value === null || marksCheck.value <= 0) {
        res.status(400).json({ error: `Question ${i + 1} marks must be greater than 0.` });
        return;
      }

      let options: string[] | null = null;
      let correctAnswer: string | null = null;

      if (qType === 'multiple_choice') {
        if (!Array.isArray(rawQ.options) || rawQ.options.length < 2) {
          res.status(400).json({ error: `Question ${i + 1} needs at least 2 options.` });
          return;
        }
        options = rawQ.options
          .map((o) => String(o ?? '').trim())
          .filter((o) => o.length > 0)
          .slice(0, 8);
        if (options.length < 2) {
          res.status(400).json({ error: `Question ${i + 1} needs at least 2 non-empty options.` });
          return;
        }
        const rawAns = typeof rawQ.correctAnswer === 'string' ? rawQ.correctAnswer.trim() : '';
        if (!rawAns || !options.includes(rawAns)) {
          res.status(400).json({ error: `Question ${i + 1} must specify a valid correct option.` });
          return;
        }
        correctAnswer = rawAns;
      } else if (qType === 'true_false') {
        options = ['True', 'False'];
        const rawAns = typeof rawQ.correctAnswer === 'string' ? rawQ.correctAnswer.trim() : '';
        if (rawAns !== 'True' && rawAns !== 'False') {
          res.status(400).json({ error: `Question ${i + 1} must specify True or False as the answer.` });
          return;
        }
        correctAnswer = rawAns;
      } else if (typeof rawQ.correctAnswer === 'string' && rawQ.correctAnswer.trim()) {
        correctAnswer = rawQ.correctAnswer.trim().slice(0, 1000);
      }

      totalMarks += marksCheck.value;
      validatedQuestions.push({
        id: crypto.randomUUID(),
        type: qType,
        prompt: promptCheck.value,
        options,
        correctAnswer,
        marks: marksCheck.value,
      });
    }

    const examId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    totalMarks = Math.round(totalMarks * 100) / 100;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO exams (id, classroom_id, created_by, title, subject, instructions,
                            total_marks, starts_at, ends_at, time_limit_minutes, results_released,
                            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        examId,
        classroomId,
        user.id,
        titleCheck.value,
        subjectCheck.value,
        instCheck.value,
        totalMarks,
        startsCheck.value,
        endsCheck.value,
        timeLimitMinutes,
        nowIso,
        nowIso,
      );

      const qStmt = db.prepare(
        `INSERT INTO exam_questions (id, exam_id, order_index, question_type, prompt, options_json, correct_answer, marks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      validatedQuestions.forEach((q, idx) => {
        qStmt.run(
          q.id,
          examId,
          idx,
          q.type,
          q.prompt,
          q.options ? JSON.stringify(q.options) : null,
          q.correctAnswer,
          q.marks,
        );
      });

      db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, classroomId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const clsName = getClassroomName(classroomId);
    const studentIds = getClassroomStudentIds(classroomId);
    for (const studentId of studentIds) {
      createNotification({
        userId: studentId,
        category: 'academic',
        preferenceKey: 'assignmentNew',
        title: 'New examination scheduled',
        message: `${clsName}: ${titleCheck.value}`,
        dedupeKey: `exam_new:${examId}`,
        refType: 'exam',
        refId: examId,
        classroomId,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'exams',
        targetItemId: examId,
      });
    }
    notifyParentsOfNewAssignment({
      classroomId,
      assignmentKind: 'exam',
      assignmentId: examId,
      title: titleCheck.value,
      dueAt: endsCheck.value ?? startsCheck.value,
    });

    res.status(201).json({ id: examId, totalMarks, createdAt: nowIso });
  });

  // Student submits an exam (server auto-marks objective questions)
  app.post('/api/classrooms/:id/exams/:examId/submit', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    if (user.user_type !== 'student') {
      res.status(403).json({ error: 'Only students can take exams.' });
      return;
    }
    const classroomId = req.params.id;
    const examId = req.params.examId;
    const membership = getMembership(classroomId, user.id);
    if (!membership || membership.role !== 'student') {
      res.status(403).json({ error: 'You are not a student in this classroom.' });
      return;
    }

    const exam = db
      .prepare('SELECT id, starts_at, ends_at FROM exams WHERE id = ? AND classroom_id = ?')
      .get(examId, classroomId) as
      | { id: string; starts_at: string | null; ends_at: string | null }
      | undefined;
    if (!exam) {
      res.status(404).json({ error: 'Exam not found.' });
      return;
    }

    const nowMs = Date.now();
    if (exam.starts_at && nowMs < Date.parse(exam.starts_at)) {
      res.status(403).json({ error: 'This exam has not started yet.' });
      return;
    }
    if (exam.ends_at && nowMs > Date.parse(exam.ends_at)) {
      res.status(403).json({ error: 'The deadline for this exam has passed.' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM exam_submissions WHERE exam_id = ? AND student_id = ?')
      .get(examId, user.id);
    if (existing) {
      res.status(409).json({ error: 'You have already submitted this exam.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const rawAnswers = body?.answers;
    if (!rawAnswers || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers)) {
      res.status(400).json({ error: 'Please provide your exam answers.' });
      return;
    }

    const questions = db
      .prepare(
        `SELECT id, question_type, correct_answer, marks
         FROM exam_questions WHERE exam_id = ? ORDER BY order_index ASC`,
      )
      .all(examId) as Array<{
      id: string;
      question_type: 'multiple_choice' | 'true_false' | 'short_answer' | 'written';
      correct_answer: string | null;
      marks: number;
    }>;

    const cleanAnswers: Record<string, string> = {};
    const questionMarks: Record<string, number> = {};
    let autoMarks = 0;
    let hasManualQuestions = false;

    for (const q of questions) {
      const val = (rawAnswers as Record<string, unknown>)[q.id];
      const strVal = typeof val === 'string' ? val.trim().slice(0, 4000) : '';
      cleanAnswers[q.id] = strVal;

      if (q.question_type === 'multiple_choice' || q.question_type === 'true_false') {
        const isCorrect = q.correct_answer !== null && strVal === q.correct_answer;
        const awarded = isCorrect ? q.marks : 0;
        questionMarks[q.id] = awarded;
        autoMarks += awarded;
      } else {
        hasManualQuestions = true;
      }
    }

    autoMarks = Math.round(autoMarks * 100) / 100;
    const status = hasManualQuestions ? 'submitted' : 'graded';
    const totalAwarded = hasManualQuestions ? null : autoMarks;
    const nowIso = new Date().toISOString();
    const submissionId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO exam_submissions (id, exam_id, student_id, answers_json, question_marks_json,
                                     auto_marks, manual_marks, total_marks_awarded, feedback,
                                     status, submitted_at, graded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      submissionId,
      examId,
      user.id,
      JSON.stringify(cleanAnswers),
      JSON.stringify(questionMarks),
      autoMarks,
      hasManualQuestions ? null : 0,
      totalAwarded,
      status,
      nowIso,
      status === 'graded' ? nowIso : null,
    );

    const hasValidExamAnswers = Object.values(cleanAnswers).some((val) => val.length > 0);
    if (hasValidExamAnswers) {
      const wonBonus = tryAwardFirstSubmissionBonus({
        classroomId,
        assignmentKind: 'exam',
        assignmentId: examId,
        studentId: user.id,
        submissionId,
        submittedAtIso: nowIso,
        deadlineIso: exam.ends_at,
        isValidSubmission: true,
      });
      if (wonBonus) {
        recordClassroomRankingChanges(classroomId);
      }
    }

    // Do NOT expose autoMarks or questionMarks before results_released = 1
    res.status(201).json({ id: submissionId, status: 'submitted', submittedAt: nowIso });
  });

  app.get('/api/classrooms/:id/exams/:examId/submissions', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const examId = req.params.examId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can view exam submissions.' });
      return;
    }

    const exam = db
      .prepare('SELECT id, total_marks, results_released FROM exams WHERE id = ? AND classroom_id = ?')
      .get(examId, classroomId) as
      | { id: string; total_marks: number; results_released: number }
      | undefined;
    if (!exam) {
      res.status(404).json({ error: 'Exam not found.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT s.id, s.student_id, s.answers_json, s.question_marks_json,
                s.auto_marks, s.manual_marks, s.total_marks_awarded,
                s.feedback, s.status, s.submitted_at, s.graded_at,
                u.username, u.display_name, u.avatar_url
         FROM exam_submissions s
         INNER JOIN users u ON u.id = s.student_id
         WHERE s.exam_id = ?
         ORDER BY s.submitted_at ASC`,
      )
      .all(examId) as Array<{
      id: string;
      student_id: string;
      answers_json: string;
      question_marks_json: string | null;
      auto_marks: number | null;
      manual_marks: number | null;
      total_marks_awarded: number | null;
      feedback: string | null;
      status: 'submitted' | 'graded';
      submitted_at: string;
      graded_at: string | null;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
    }>;

    res.status(200).json({
      submissions: rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        username: r.username,
        displayName: r.display_name?.trim() || r.username,
        avatarUrl: r.avatar_url,
        answers: JSON.parse(r.answers_json) as Record<string, string>,
        questionMarks: r.question_marks_json
          ? (JSON.parse(r.question_marks_json) as Record<string, number>)
          : {},
        autoMarks: r.auto_marks,
        manualMarks: r.manual_marks,
        totalMarksAwarded: r.total_marks_awarded,
        feedback: r.feedback ?? '',
        status: r.status,
        submittedAt: r.submitted_at,
        gradedAt: r.graded_at,
      })),
    });
  });

  app.patch('/api/classrooms/:id/exams/:examId/submissions/:subId/grade', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const examId = req.params.examId;
    const subId = req.params.subId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can mark exams.' });
      return;
    }

    const sub = db
      .prepare(
        `SELECT id, question_marks_json, auto_marks, total_marks_awarded
         FROM exam_submissions WHERE id = ? AND exam_id = ?`,
      )
      .get(subId, examId) as
      | { id: string; question_marks_json: string | null; auto_marks: number | null; total_marks_awarded: number | null }
      | undefined;
    if (!sub) {
      res.status(404).json({ error: 'Exam submission not found.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const manualInput =
      body?.manualQuestionMarks && typeof body.manualQuestionMarks === 'object'
        ? (body.manualQuestionMarks as Record<string, unknown>)
        : {};

    const questions = db
      .prepare('SELECT id, question_type, marks FROM exam_questions WHERE exam_id = ?')
      .all(examId) as Array<{
      id: string;
      question_type: string;
      marks: number;
    }>;

    const existingMarks = sub.question_marks_json
      ? (JSON.parse(sub.question_marks_json) as Record<string, number>)
      : {};

    let manualTotal = 0;
    let autoTotal = 0;

    for (const q of questions) {
      if (q.question_type === 'multiple_choice' || q.question_type === 'true_false') {
        autoTotal += Number(existingMarks[q.id] ?? 0);
      } else {
        const raw = manualInput[q.id];
        if (raw !== undefined && raw !== null && raw !== '') {
          const val = Number(raw);
          if (!Number.isFinite(val) || val < 0 || val > q.marks) {
            res.status(400).json({
              error: `Marks for a written question must be between 0 and ${q.marks}.`,
            });
            return;
          }
          existingMarks[q.id] = Math.round(val * 100) / 100;
        }
        manualTotal += Number(existingMarks[q.id] ?? 0);
      }
    }

    const feedbackCheck = validateShortText(body?.feedback, 'Feedback', 0, 2000, false);
    if (!feedbackCheck.ok) {
      res.status(400).json({ error: feedbackCheck.error });
      return;
    }

    const totalAwarded = Math.round((autoTotal + manualTotal) * 100) / 100;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE exam_submissions
       SET question_marks_json = ?, auto_marks = ?, manual_marks = ?,
           total_marks_awarded = ?, feedback = ?, status = 'graded', graded_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(existingMarks),
      Math.round(autoTotal * 100) / 100,
      Math.round(manualTotal * 100) / 100,
      totalAwarded,
      feedbackCheck.value,
      nowIso,
      subId,
    );

    const examReleasedRow = db
      .prepare('SELECT results_released, total_marks, title, subject FROM exams WHERE id = ? AND classroom_id = ?')
      .get(examId, classroomId) as { results_released: number; total_marks: number; title: string; subject: string | null } | undefined;
    if (examReleasedRow?.results_released === 1) {
      const subMeta = db
        .prepare('SELECT student_id, submitted_at FROM exam_submissions WHERE id = ?')
        .get(subId) as { student_id: string; submitted_at: string | null } | undefined;
      if (subMeta && examReleasedRow.total_marks > 0) {
        recordAcademicGradePoints({
          classroomId,
          assignmentKind: 'exam',
          assignmentId: examId,
          studentId: subMeta.student_id,
          marksEarned: totalAwarded,
          totalMarks: examReleasedRow.total_marks,
          submissionTimestamp: subMeta.submitted_at,
        });
        evaluateAndNotifyParentsOfResult({
          studentId: subMeta.student_id,
          classroomId,
          assignmentKind: 'exam',
          assignmentId: examId,
          submissionId: subId,
          assignmentTitle: examReleasedRow.title,
          subject: examReleasedRow.subject,
          marksEarned: totalAwarded,
          maxMarks: examReleasedRow.total_marks,
          feedback: feedbackCheck.value,
          isCorrection: sub.total_marks_awarded !== null && sub.total_marks_awarded !== totalAwarded,
        });
      }
      recordClassroomRankingChanges(classroomId);
    }

    res.status(200).json({
      ok: true,
      autoMarks: Math.round(autoTotal * 100) / 100,
      manualMarks: Math.round(manualTotal * 100) / 100,
      totalMarksAwarded: totalAwarded,
    });
  });

  app.post('/api/classrooms/:id/exams/:examId/release', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const examId = req.params.examId;
    if (!isTeacherOfClassroom(user, classroomId)) {
      res.status(403).json({ error: 'Only the classroom teacher can release exam results.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare('UPDATE exams SET results_released = 1, updated_at = ? WHERE id = ? AND classroom_id = ?')
      .run(nowIso, examId, classroomId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Exam not found.' });
      return;
    }
    const examMeta = db
      .prepare('SELECT title FROM exams WHERE id = ?')
      .get(examId) as { title: string } | undefined;
    const submittedStudents = db
      .prepare('SELECT student_id FROM exam_submissions WHERE exam_id = ?')
      .all(examId) as Array<{ student_id: string }>;
    const clsName = getClassroomName(classroomId);
    for (const s of submittedStudents) {
      createNotification({
        userId: s.student_id,
        category: 'academic',
        preferenceKey: 'assignmentReleasedMarks',
        title: 'Exam grades published',
        message: `Results for ${examMeta?.title ?? 'your exam'} (${clsName}) are now available.`,
        dedupeKey: `exam_rel:${examId}`,
        refType: 'exam',
        refId: examId,
        classroomId,
        targetScreen: 'community',
        targetSection: 'classrooms',
        targetSubtab: 'exams',
        targetItemId: examId,
      });
    }

    const examTotalRow = db
      .prepare('SELECT total_marks, title, subject FROM exams WHERE id = ? AND classroom_id = ?')
      .get(examId, classroomId) as { total_marks: number; title: string; subject: string | null } | undefined;
    if (examTotalRow && examTotalRow.total_marks > 0) {
      const gradedSubs = db
        .prepare(
          `SELECT id, student_id, total_marks_awarded, feedback, submitted_at
           FROM exam_submissions
           WHERE exam_id = ? AND status = 'graded' AND total_marks_awarded IS NOT NULL`,
        )
        .all(examId) as Array<{
        id: string;
        student_id: string;
        total_marks_awarded: number;
        feedback: string | null;
        submitted_at: string | null;
      }>;
      for (const gs of gradedSubs) {
        recordAcademicGradePoints({
          classroomId,
          assignmentKind: 'exam',
          assignmentId: examId,
          studentId: gs.student_id,
          marksEarned: gs.total_marks_awarded,
          totalMarks: examTotalRow.total_marks,
          submissionTimestamp: gs.submitted_at,
        });
        evaluateAndNotifyParentsOfResult({
          studentId: gs.student_id,
          classroomId,
          assignmentKind: 'exam',
          assignmentId: examId,
          submissionId: gs.id,
          assignmentTitle: examTotalRow.title,
          subject: examTotalRow.subject,
          marksEarned: gs.total_marks_awarded,
          maxMarks: examTotalRow.total_marks,
          feedback: gs.feedback,
        });
      }
    }

    recordClassroomRankingChanges(classroomId);

    res.status(200).json({ ok: true, resultsReleased: true });
  });

  // ---------------- CLASSROOM SUMMIT LEADERBOARD ----------------
  // Computes genuine rankings strictly from awarded classroom marks
  // (marked homework, graded & released exams, official SmartMark results).
  app.get('/api/classrooms/:id/leaderboard', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }

    const { scoringConfigured, entries } = computeClassroomLeaderboard(classroomId, user.id);
    const unseenEvents = getUnseenRankEvents(classroomId, user.id);

    res.status(200).json({
      scoringConfigured,
      entries,
      unseenEvents,
    });
  });

  app.post('/api/classrooms/:id/leaderboard/events/ack', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const classroomId = req.params.id;
    const membership = getMembership(classroomId, user.id);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this classroom.' });
      return;
    }
    const body = (req.body ?? {}) as { eventIds?: unknown };
    const eventIds = Array.isArray(body.eventIds)
      ? body.eventIds.filter((id): id is string => typeof id === 'string')
      : [];
    const marked = markRankEventsViewed(classroomId, user.id, eventIds);
    res.status(200).json({ ok: true, marked });
  });
}
