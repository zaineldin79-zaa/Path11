import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { db, findUserById, toPublicUser } from './db.ts';
import type { UserRecord } from './db.ts';
import {
  INVITE_EXPIRATION_MS,
  areUsersBlocked,
  extractTokenFromInviteInput,
  generateInviteCode,
  generateInviteToken,
  getBlockedUserIds,
  normalizeInviteCode,
  rankLeaderboardEntries,
  validateAvatarStyle,
  validateDisplayName,
  validateGroupDescription,
  validateGroupName,
  validateSafeAvatarDataUrl,
} from './social.ts';
import { createNotification } from './notifications.ts';

interface SocialRouteDeps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
  getBaseAppUrl: (req: Request) => string;
}

interface InvitationRow {
  id: string;
  group_id: string;
  code: string;
  token: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

function createUniqueInvitation(groupId: string, createdBy: string): InvitationRow {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_EXPIRATION_MS).toISOString();

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = crypto.randomUUID();
    const code = generateInviteCode();
    const token = generateInviteToken();
    try {
      db.prepare(
        `INSERT INTO group_invitations (id, group_id, code, token, created_by, created_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(id, groupId, code, token, createdBy, now.toISOString(), expiresAt);
      return {
        id,
        group_id: groupId,
        code,
        token,
        created_by: createdBy,
        created_at: now.toISOString(),
        expires_at: expiresAt,
        revoked_at: null,
      };
    } catch {
      // Retry on rare code/token uniqueness collision
    }
  }
  throw new Error('Could not generate a unique invitation.');
}

function formatInvitation(inv: InvitationRow, baseUrl: string) {
  return {
    id: inv.id,
    code: inv.code,
    token: inv.token,
    inviteUrl: `${baseUrl}/?invite=${encodeURIComponent(inv.token)}`,
    createdAt: inv.created_at,
    expiresAt: inv.expires_at,
    revokedAt: inv.revoked_at,
  };
}

function getActiveInvitationForGroup(groupId: string): InvitationRow | null {
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, group_id, code, token, created_by, created_at, expires_at, revoked_at
       FROM group_invitations
       WHERE group_id = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(groupId, nowIso);
  return (row as InvitationRow | undefined) ?? null;
}

function getGroupMemberRole(groupId: string, userId: string): 'admin' | 'member' | null {
  const row = db
    .prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(groupId, userId) as { role: 'admin' | 'member' } | undefined;
  return row?.role ?? null;
}

function findInvitationByCodeOrToken(
  code: string | null,
  token: string | null,
): InvitationRow | null {
  if (token) {
    const row = db
      .prepare(
        `SELECT id, group_id, code, token, created_by, created_at, expires_at, revoked_at
         FROM group_invitations WHERE token = ?`,
      )
      .get(token);
    return (row as InvitationRow | undefined) ?? null;
  }
  if (code) {
    const row = db
      .prepare(
        `SELECT id, group_id, code, token, created_by, created_at, expires_at, revoked_at
         FROM group_invitations WHERE code = ?`,
      )
      .get(normalizeInviteCode(code));
    return (row as InvitationRow | undefined) ?? null;
  }
  return null;
}

function getSafeUserCard(row: {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  user_type: string | null;
  score: number | null;
}) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name?.trim() || row.username,
    avatarUrl: row.avatar_url ?? null,
    userType:
      row.user_type === 'student' ||
      row.user_type === 'teacher' ||
      row.user_type === 'parent'
        ? row.user_type
        : null,
    score: typeof row.score === 'number' ? row.score : null,
  };
}

export function registerSocialRoutes(app: Express, deps: SocialRouteDeps): void {
  const { getAuthenticatedUser, getBaseAppUrl } = deps;

  // Account privacy & optional display name settings
  app.patch('/api/account/privacy', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to update privacy settings.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const nextSearchVisible =
      typeof body?.searchVisible === 'boolean'
        ? body.searchVisible
          ? 1
          : 0
        : user.search_visible !== 0
          ? 1
          : 0;
    const nextGlobalVisible =
      typeof body?.globalLeaderboardVisible === 'boolean'
        ? body.globalLeaderboardVisible
          ? 1
          : 0
        : user.global_leaderboard_visible === 1
          ? 1
          : 0;

    let nextDisplayName = user.display_name;
    if (body && 'displayName' in body) {
      const check = validateDisplayName(body.displayName);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      nextDisplayName = check.value;
    }

    db.prepare(
      `UPDATE users
       SET search_visible = ?, global_leaderboard_visible = ?, display_name = ?
       WHERE id = ?`,
    ).run(nextSearchVisible, nextGlobalVisible, nextDisplayName, user.id);

    const updated = findUserById(user.id);
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    res.status(200).json({ user: toPublicUser(updated) });
  });

  // ------------------------------------------------------------------
  // GROUPS
  // ------------------------------------------------------------------

  app.get('/api/groups', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your groups.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT g.id, g.name, g.description, g.avatar_url, g.avatar_style, g.created_by, g.created_at, g.updated_at,
                gm.role, gm.joined_at,
                (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                (SELECT MAX(m2.joined_at) FROM group_members m2 WHERE m2.group_id = g.id) AS latest_member_at
         FROM groups g
         INNER JOIN group_members gm ON gm.group_id = g.id
         WHERE gm.user_id = ?
         ORDER BY COALESCE(g.updated_at, g.created_at) DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      name: string;
      description: string | null;
      avatar_url: string | null;
      avatar_style: string;
      created_by: string;
      created_at: string;
      updated_at: string;
      role: 'admin' | 'member';
      joined_at: string;
      member_count: number;
      latest_member_at: string | null;
    }>;

    res.status(200).json({
      groups: rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        avatarUrl: r.avatar_url,
        avatarStyle: r.avatar_style,
        role: r.role,
        memberCount: Number(r.member_count) || 1,
        recentActivityAt: r.latest_member_at || r.updated_at || r.created_at,
        createdAt: r.created_at,
      })),
    });
  });

  app.post('/api/groups', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to create a group.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const nameCheck = validateGroupName(body?.name);
    if (!nameCheck.ok) {
      res.status(400).json({ error: nameCheck.error });
      return;
    }

    const descCheck = validateGroupDescription(body?.description);
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }

    const avatarCheck = validateSafeAvatarDataUrl(body?.avatarUrl);
    if (!avatarCheck.ok) {
      res.status(400).json({ error: avatarCheck.error });
      return;
    }

    const avatarStyle = validateAvatarStyle(body?.avatarStyle);
    const groupId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `INSERT INTO groups (id, name, description, avatar_url, avatar_style, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        groupId,
        nameCheck.value,
        descCheck.value,
        avatarCheck.value,
        avatarStyle,
        user.id,
        nowIso,
        nowIso,
      );
      db.prepare(
        `INSERT INTO group_members (group_id, user_id, role, joined_at)
         VALUES (?, ?, 'admin', ?)`,
      ).run(groupId, user.id, nowIso);
      const invitation = createUniqueInvitation(groupId, user.id);
      db.exec('COMMIT');

      res.status(201).json({
        group: {
          id: groupId,
          name: nameCheck.value,
          description: descCheck.value,
          avatarUrl: avatarCheck.value,
          avatarStyle,
          role: 'admin' as const,
          memberCount: 1,
          recentActivityAt: nowIso,
          createdAt: nowIso,
        },
        invitation: formatInvitation(invitation, getBaseAppUrl(req)),
      });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      res.status(500).json({ error: 'Could not create the group right now.' });
    }
  });

  // Safe minimal preview for opening a shared invitation link or checking an invite code
  app.get('/api/groups/invite-preview', (req, res) => {
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const rawCode = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const rawInput = typeof req.query.input === 'string' ? req.query.input.trim() : '';

    let code: string | null = rawCode ? normalizeInviteCode(rawCode) : null;
    let token: string | null = rawToken || null;

    if (!code && !token && rawInput) {
      const extracted = extractTokenFromInviteInput(rawInput);
      code = extracted.code;
      token = extracted.token;
    }

    if (!code && !token) {
      res.status(200).json({
        status: 'invalid',
        message: 'Please enter a valid invitation code or link.',
      });
      return;
    }

    const invitation = findInvitationByCodeOrToken(code, token);
    if (!invitation) {
      res.status(200).json({
        status: 'invalid',
        message: 'This invitation link or code could not be found.',
      });
      return;
    }

    if (invitation.revoked_at) {
      res.status(200).json({
        status: 'revoked',
        message: 'This invitation link has been revoked by a group administrator.',
      });
      return;
    }

    if (invitation.expires_at && Date.parse(invitation.expires_at) <= Date.now()) {
      res.status(200).json({
        status: 'expired',
        message: 'This invitation link has expired. Ask the group admin for a new one.',
      });
      return;
    }

    const group = db
      .prepare(
        `SELECT g.id, g.name, g.description, g.avatar_url, g.avatar_style,
                (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count
         FROM groups g WHERE g.id = ?`,
      )
      .get(invitation.group_id) as
      | {
          id: string;
          name: string;
          description: string | null;
          avatar_url: string | null;
          avatar_style: string;
          member_count: number;
        }
      | undefined;

    if (!group) {
      res.status(200).json({
        status: 'invalid',
        message: 'This group no longer exists.',
      });
      return;
    }

    const user = getAuthenticatedUser(req);
    const alreadyMember = user ? Boolean(getGroupMemberRole(group.id, user.id)) : false;

    res.status(200).json({
      status: alreadyMember ? 'already_member' : 'valid',
      requiresAuth: !user,
      group: {
        id: group.id,
        name: group.name,
        description: group.description,
        avatarUrl: group.avatar_url,
        avatarStyle: group.avatar_style,
        memberCount: Number(group.member_count) || 1,
      },
      expiresAt: invitation.expires_at,
    });
  });

  app.post('/api/groups/join', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to join a group.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (body?.confirmed !== true) {
      res.status(400).json({ error: 'Please confirm before joining this group.' });
      return;
    }

    let code: string | null = typeof body?.code === 'string' && body.code.trim()
      ? normalizeInviteCode(body.code)
      : null;
    let token: string | null = typeof body?.token === 'string' && body.token.trim()
      ? body.token.trim()
      : null;

    if (!code && !token && typeof body?.input === 'string') {
      const extracted = extractTokenFromInviteInput(body.input);
      code = extracted.code;
      token = extracted.token;
    }

    const invitation = findInvitationByCodeOrToken(code, token);
    if (!invitation) {
      res.status(404).json({ error: 'This invitation link or code is invalid.' });
      return;
    }
    if (invitation.revoked_at) {
      res.status(410).json({ error: 'This invitation link has been revoked by the administrator.' });
      return;
    }
    if (invitation.expires_at && Date.parse(invitation.expires_at) <= Date.now()) {
      res.status(410).json({ error: 'This invitation link has expired.' });
      return;
    }

    const existingRole = getGroupMemberRole(invitation.group_id, user.id);
    if (existingRole) {
      res.status(409).json({
        error: 'You are already a member of this group.',
        groupId: invitation.group_id,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `INSERT INTO group_members (group_id, user_id, role, joined_at)
         VALUES (?, ?, 'member', ?)`,
      ).run(invitation.group_id, user.id, nowIso);
      db.prepare('UPDATE groups SET updated_at = ? WHERE id = ?').run(nowIso, invitation.group_id);
      db.exec('COMMIT');

      const groupRow = db
        .prepare(
          `SELECT g.id, g.name, g.description, g.avatar_url, g.avatar_style, g.created_at, g.updated_at,
                  (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count
           FROM groups g WHERE g.id = ?`,
        )
        .get(invitation.group_id) as {
        id: string;
        name: string;
        description: string | null;
        avatar_url: string | null;
        avatar_style: string;
        created_at: string;
        updated_at: string;
        member_count: number;
      };

      res.status(200).json({
        group: {
          id: groupRow.id,
          name: groupRow.name,
          description: groupRow.description,
          avatarUrl: groupRow.avatar_url,
          avatarStyle: groupRow.avatar_style,
          role: 'member' as const,
          memberCount: Number(groupRow.member_count) || 1,
          recentActivityAt: groupRow.updated_at,
          createdAt: groupRow.created_at,
        },
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
        res.status(409).json({ error: 'You are already a member of this group.' });
        return;
      }
      res.status(500).json({ error: 'Could not join this group right now.' });
    }
  });

  app.get('/api/groups/:groupId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view group details.' });
      return;
    }

    const groupId = req.params.groupId;
    const myRole = getGroupMemberRole(groupId, user.id);
    if (!myRole) {
      res.status(403).json({ error: 'You do not have access to this group.' });
      return;
    }

    const group = db
      .prepare(
        `SELECT id, name, description, avatar_url, avatar_style, created_by, created_at, updated_at
         FROM groups WHERE id = ?`,
      )
      .get(groupId) as
      | {
          id: string;
          name: string;
          description: string | null;
          avatar_url: string | null;
          avatar_style: string;
          created_by: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const memberRows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.user_type, u.score, gm.role, gm.joined_at
         FROM group_members gm
         INNER JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = ?
         ORDER BY CASE WHEN gm.role = 'admin' THEN 0 ELSE 1 END, gm.joined_at ASC`,
      )
      .all(groupId) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      user_type: string | null;
      score: number | null;
      role: 'admin' | 'member';
      joined_at: string;
    }>;

    const baseUrl = getBaseAppUrl(req);
    const activeInvitation =
      myRole === 'admin' ? getActiveInvitationForGroup(groupId) : null;

    res.status(200).json({
      group: {
        id: group.id,
        name: group.name,
        description: group.description,
        avatarUrl: group.avatar_url,
        avatarStyle: group.avatar_style,
        role: myRole,
        memberCount: memberRows.length,
        createdAt: group.created_at,
        updatedAt: group.updated_at,
      },
      members: memberRows.map((m) => ({
        ...getSafeUserCard(m),
        role: m.role,
        joinedAt: m.joined_at,
        isCurrentUser: m.id === user.id,
      })),
      invitation: activeInvitation ? formatInvitation(activeInvitation, baseUrl) : null,
    });
  });

  app.post('/api/groups/:groupId/invitations/regenerate', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to manage invitations.' });
      return;
    }

    const groupId = req.params.groupId;
    if (getGroupMemberRole(groupId, user.id) !== 'admin') {
      res.status(403).json({ error: 'Only group administrators can manage invitations.' });
      return;
    }

    const nowIso = new Date().toISOString();
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `UPDATE group_invitations
         SET revoked_at = ?
         WHERE group_id = ? AND revoked_at IS NULL`,
      ).run(nowIso, groupId);
      const next = createUniqueInvitation(groupId, user.id);
      db.prepare('UPDATE groups SET updated_at = ? WHERE id = ?').run(nowIso, groupId);
      db.exec('COMMIT');

      res.status(200).json({
        invitation: formatInvitation(next, getBaseAppUrl(req)),
      });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: 'Could not generate a new invitation link.' });
    }
  });

  app.post('/api/groups/:groupId/invitations/:invitationId/revoke', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to manage invitations.' });
      return;
    }

    const { groupId, invitationId } = req.params;
    if (getGroupMemberRole(groupId, user.id) !== 'admin') {
      res.status(403).json({ error: 'Only group administrators can revoke invitations.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE group_invitations
         SET revoked_at = ?
         WHERE id = ? AND group_id = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, invitationId, groupId);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Active invitation not found.' });
      return;
    }

    res.status(200).json({ ok: true, revokedAt: nowIso });
  });

  // ------------------------------------------------------------------
  // FRIENDS & BLOCKING
  // ------------------------------------------------------------------

  app.get('/api/friends', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view your friends.' });
      return;
    }

    const blockedIds = getBlockedUserIds(user.id);

    const friendshipRows = db
      .prepare(
        `SELECT f.id, f.requester_id, f.recipient_id, f.status, f.created_at, f.responded_at,
                u.id AS other_id, u.username, u.display_name, u.avatar_url, u.user_type, u.score
         FROM friendships f
         INNER JOIN users u
           ON u.id = CASE WHEN f.requester_id = ? THEN f.recipient_id ELSE f.requester_id END
         WHERE f.requester_id = ? OR f.recipient_id = ?
         ORDER BY COALESCE(f.responded_at, f.created_at) DESC`,
      )
      .all(user.id, user.id, user.id) as Array<{
      id: string;
      requester_id: string;
      recipient_id: string;
      status: 'pending' | 'accepted';
      created_at: string;
      responded_at: string | null;
      other_id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      user_type: string | null;
      score: number | null;
    }>;

    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];

    for (const row of friendshipRows) {
      if (blockedIds.has(row.other_id)) continue;
      const profile = getSafeUserCard({
        id: row.other_id,
        username: row.username,
        display_name: row.display_name,
        avatar_url: row.avatar_url,
        user_type: row.user_type,
        score: row.score,
      });

      if (row.status === 'accepted') {
        friends.push({
          requestId: row.id,
          ...profile,
          since: row.responded_at || row.created_at,
        });
      } else if (row.recipient_id === user.id) {
        incomingRequests.push({
          requestId: row.id,
          ...profile,
          sentAt: row.created_at,
        });
      } else {
        outgoingRequests.push({
          requestId: row.id,
          ...profile,
          sentAt: row.created_at,
        });
      }
    }

    const blockedRows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.user_type, u.score, b.created_at
         FROM blocked_users b
         INNER JOIN users u ON u.id = b.blocked_id
         WHERE b.blocker_id = ?
         ORDER BY b.created_at DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      user_type: string | null;
      score: number | null;
      created_at: string;
    }>;

    res.status(200).json({
      friends,
      incomingRequests,
      outgoingRequests,
      blockedUsers: blockedRows.map((b) => ({
        ...getSafeUserCard(b),
        blockedAt: b.created_at,
      })),
    });
  });

  app.get('/api/friends/search', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to search for users.' });
      return;
    }

    const rawQuery = typeof req.query.username === 'string' ? req.query.username.trim() : '';
    const queryLower = rawQuery.replace(/^@/, '').toLowerCase();
    if (!queryLower) {
      res.status(200).json({ results: [] });
      return;
    }

    const blockedIds = getBlockedUserIds(user.id);

    const rows = db
      .prepare(
        `SELECT id, username, display_name, avatar_url, user_type, score, search_visible,
                profile_visibility, friend_request_privacy
         FROM users
         WHERE (username_lower = ? OR username_lower LIKE ?)
           AND search_visible != 0
           AND (id = ? OR profile_visibility != 'private')
         ORDER BY CASE WHEN username_lower = ? THEN 0 ELSE 1 END, username_lower ASC
         LIMIT 20`,
      )
      .all(queryLower, `${queryLower}%`, user.id, queryLower) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      user_type: string | null;
      score: number | null;
      search_visible: number | null;
      profile_visibility: string | null;
      friend_request_privacy: string | null;
    }>;

    const results = rows
      .filter((row) => !blockedIds.has(row.id))
      .map((row) => {
        if (row.id === user.id) {
          return {
            ...getSafeUserCard(row),
            relationship: 'self' as const,
            requestId: null,
          };
        }

        const rel = db
          .prepare(
            `SELECT id, requester_id, recipient_id, status
             FROM friendships
             WHERE (requester_id = ? AND recipient_id = ?)
                OR (requester_id = ? AND recipient_id = ?)
             LIMIT 1`,
          )
          .get(user.id, row.id, row.id, user.id) as
          | { id: string; requester_id: string; recipient_id: string; status: 'pending' | 'accepted' }
          | undefined;

        let relationship: 'none' | 'friends' | 'outgoing' | 'incoming' = 'none';
        if (rel?.status === 'accepted') relationship = 'friends';
        else if (rel?.status === 'pending' && rel.requester_id === user.id) relationship = 'outgoing';
        else if (rel?.status === 'pending' && rel.recipient_id === user.id) relationship = 'incoming';

        return {
          ...getSafeUserCard(row),
          relationship,
          requestId: rel?.id ?? null,
        };
      });

    res.status(200).json({ results });
  });

  app.post('/api/friends/requests', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to send friend requests.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const targetUserId = typeof body?.targetUserId === 'string' ? body.targetUserId.trim() : '';
    if (!targetUserId) {
      res.status(400).json({ error: 'Please choose a user to add.' });
      return;
    }
    if (targetUserId === user.id) {
      res.status(400).json({ error: 'You cannot add yourself as a friend.' });
      return;
    }

    const target = findUserById(targetUserId);
    if (!target || target.search_visible === 0 || target.profile_visibility === 'private') {
      res.status(404).json({ error: 'User not found or unavailable for friend requests.' });
      return;
    }
    if (target.friend_request_privacy === 'nobody') {
      res.status(403).json({ error: 'This user is not accepting friend requests right now.' });
      return;
    }
    if (areUsersBlocked(user.id, target.id)) {
      res.status(403).json({ error: 'Unable to send a friend request to this user.' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT id, requester_id, status
         FROM friendships
         WHERE (requester_id = ? AND recipient_id = ?)
            OR (requester_id = ? AND recipient_id = ?)
         LIMIT 1`,
      )
      .get(user.id, target.id, target.id, user.id) as
      | { id: string; requester_id: string; status: 'pending' | 'accepted' }
      | undefined;

    if (existing) {
      if (existing.status === 'accepted') {
        res.status(409).json({ error: 'You are already friends with this user.' });
        return;
      }
      if (existing.requester_id === user.id) {
        res.status(409).json({ error: 'You have already sent a friend request.' });
        return;
      }
      res.status(409).json({
        error: 'This user already sent you a friend request. Check your incoming requests.',
      });
      return;
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO friendships (id, requester_id, recipient_id, status, created_at, responded_at)
       VALUES (?, ?, ?, 'pending', ?, NULL)`,
    ).run(id, user.id, target.id, nowIso);

    const senderLabel = user.display_name?.trim() || user.username;
    createNotification({
      userId: target.id,
      category: 'friends',
      title: 'New friend request',
      message: `${senderLabel} (@${user.username}) sent you a friend request.`,
      dedupeKey: `friend_req:${id}`,
      refType: 'friend_request',
      refId: id,
      targetScreen: 'community',
      targetSection: 'friends',
      targetSubtab: 'incoming',
      targetItemId: id,
    });

    res.status(201).json({
      request: {
        requestId: id,
        ...getSafeUserCard(target),
        sentAt: nowIso,
      },
    });
  });

  app.post('/api/friends/requests/:requestId/respond', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to respond to requests.' });
      return;
    }

    const requestId = req.params.requestId;
    const action = (req.body as Record<string, unknown> | undefined)?.action;
    if (action !== 'accept' && action !== 'decline') {
      res.status(400).json({ error: 'Invalid action.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, requester_id, recipient_id, status
         FROM friendships WHERE id = ?`,
      )
      .get(requestId) as
      | { id: string; requester_id: string; recipient_id: string; status: 'pending' | 'accepted' }
      | undefined;

    if (!row || row.recipient_id !== user.id || row.status !== 'pending') {
      res.status(404).json({ error: 'Pending friend request not found.' });
      return;
    }

    if (action === 'decline') {
      db.prepare('DELETE FROM friendships WHERE id = ?').run(requestId);
      res.status(200).json({ ok: true, status: 'declined' });
      return;
    }

    if (areUsersBlocked(user.id, row.requester_id)) {
      db.prepare('DELETE FROM friendships WHERE id = ?').run(requestId);
      res.status(403).json({ error: 'Cannot accept a request from a blocked user.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE friendships SET status = 'accepted', responded_at = ? WHERE id = ?`,
    ).run(nowIso, requestId);

    const accepterLabel = user.display_name?.trim() || user.username;
    createNotification({
      userId: row.requester_id,
      category: 'friends',
      title: 'Friend request accepted',
      message: `${accepterLabel} (@${user.username}) accepted your friend request.`,
      dedupeKey: `friend_accept:${requestId}`,
      refType: 'friend',
      refId: user.id,
      targetScreen: 'community',
      targetSection: 'friends',
      targetItemId: user.id,
    });

    res.status(200).json({ ok: true, status: 'accepted' });
  });

  app.delete('/api/friends/requests/:requestId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to cancel requests.' });
      return;
    }

    const result = db
      .prepare(
        `DELETE FROM friendships
         WHERE id = ? AND requester_id = ? AND status = 'pending'`,
      )
      .run(req.params.requestId, user.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Outgoing request not found.' });
      return;
    }

    res.status(200).json({ ok: true });
  });

  app.delete('/api/friends/:friendUserId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to remove friends.' });
      return;
    }

    const otherId = req.params.friendUserId;
    const result = db
      .prepare(
        `DELETE FROM friendships
         WHERE status = 'accepted'
           AND ((requester_id = ? AND recipient_id = ?) OR (requester_id = ? AND recipient_id = ?))`,
      )
      .run(user.id, otherId, otherId, user.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Friendship not found.' });
      return;
    }

    res.status(200).json({ ok: true });
  });

  app.post('/api/friends/block', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to block a user.' });
      return;
    }

    const targetUserId = (req.body as Record<string, unknown> | undefined)?.targetUserId;
    if (typeof targetUserId !== 'string' || !targetUserId.trim()) {
      res.status(400).json({ error: 'Invalid user.' });
      return;
    }
    if (targetUserId === user.id) {
      res.status(400).json({ error: 'You cannot block yourself.' });
      return;
    }

    const target = findUserById(targetUserId);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        `INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at)
         VALUES (?, ?, ?)`,
      ).run(user.id, target.id, nowIso);
      // Remove any existing friendship or pending request in either direction
      db.prepare(
        `DELETE FROM friendships
         WHERE (requester_id = ? AND recipient_id = ?)
            OR (requester_id = ? AND recipient_id = ?)`,
      ).run(user.id, target.id, target.id, user.id);
      db.exec('COMMIT');
      res.status(200).json({ ok: true });
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      res.status(500).json({ error: 'Could not block this user right now.' });
    }
  });

  app.delete('/api/friends/block/:targetUserId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to unblock a user.' });
      return;
    }

    db.prepare(
      'DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?',
    ).run(user.id, req.params.targetUserId);

    res.status(200).json({ ok: true });
  });

  // ------------------------------------------------------------------
  // LEADERBOARDS (Scoring-agnostic: displays NULL as unset until designed)
  // ------------------------------------------------------------------

  app.get('/api/leaderboards/global', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view the global leaderboard.' });
      return;
    }

    const blockedIds = getBlockedUserIds(user.id);
    const rows = db
      .prepare(
        `SELECT id, username, display_name, avatar_url, score
         FROM users
         WHERE global_leaderboard_visible = 1
         ORDER BY (score IS NULL) ASC, score DESC, username_lower ASC
         LIMIT 100`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      score: number | null;
    }>;

    const entries = rankLeaderboardEntries(
      rows
        .filter((r) => !blockedIds.has(r.id))
        .map((r) => ({
          userId: r.id,
          username: r.username,
          displayName: r.display_name?.trim() || r.username,
          avatarUrl: r.avatar_url ?? null,
          score: typeof r.score === 'number' ? r.score : null,
          isCurrentUser: r.id === user.id,
        })),
    );

    const currentUserEntry = entries.find((e) => e.isCurrentUser) ?? null;

    res.status(200).json({
      optedIn: user.global_leaderboard_visible === 1,
      scoringAvailable: entries.some((e) => e.score !== null),
      entries,
      currentUserEntry,
    });
  });

  app.get('/api/leaderboards/friends', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view the friends leaderboard.' });
      return;
    }

    const blockedIds = getBlockedUserIds(user.id);
    const friendRows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.score
         FROM friendships f
         INNER JOIN users u
           ON u.id = CASE WHEN f.requester_id = ? THEN f.recipient_id ELSE f.requester_id END
         WHERE f.status = 'accepted'
           AND (f.requester_id = ? OR f.recipient_id = ?)`,
      )
      .all(user.id, user.id, user.id) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      score: number | null;
    }>;

    const allParticipants = [
      {
        userId: user.id,
        username: user.username,
        displayName: user.display_name?.trim() || user.username,
        avatarUrl: user.avatar_url ?? null,
        score: typeof user.score === 'number' ? user.score : null,
        isCurrentUser: true,
      },
      ...friendRows
        .filter((r) => !blockedIds.has(r.id))
        .map((r) => ({
          userId: r.id,
          username: r.username,
          displayName: r.display_name?.trim() || r.username,
          avatarUrl: r.avatar_url ?? null,
          score: typeof r.score === 'number' ? r.score : null,
          isCurrentUser: false,
        })),
    ];

    const entries = rankLeaderboardEntries(allParticipants);
    res.status(200).json({
      friendCount: friendRows.filter((r) => !blockedIds.has(r.id)).length,
      scoringAvailable: entries.some((e) => e.score !== null),
      entries,
      currentUserEntry: entries.find((e) => e.isCurrentUser) ?? null,
    });
  });

  app.get('/api/leaderboards/group/:groupId', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view the group leaderboard.' });
      return;
    }

    const groupId = req.params.groupId;
    if (!getGroupMemberRole(groupId, user.id)) {
      res.status(403).json({ error: 'You must be a member of this group to view its leaderboard.' });
      return;
    }

    const memberRows = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.avatar_url, u.score, gm.role
         FROM group_members gm
         INNER JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = ?`,
      )
      .all(groupId) as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      score: number | null;
      role: 'admin' | 'member';
    }>;

    const entries = rankLeaderboardEntries(
      memberRows.map((m) => ({
        userId: m.id,
        username: m.username,
        displayName: m.display_name?.trim() || m.username,
        avatarUrl: m.avatar_url ?? null,
        score: typeof m.score === 'number' ? m.score : null,
        isCurrentUser: m.id === user.id,
        role: m.role,
      })),
    );

    res.status(200).json({
      groupId,
      scoringAvailable: entries.some((e) => e.score !== null),
      entries,
      currentUserEntry: entries.find((e) => e.isCurrentUser) ?? null,
    });
  });

  // Top Students leaderboard — aggregates genuinely awarded classroom points only.
  // Never invents point values, scoring rules, or fabricated students/scores.
  app.get('/api/leaderboards/top-students', (req, res) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to view the Top Students leaderboard.' });
      return;
    }

    const blockedIds = getBlockedUserIds(user.id);
    const rows = db
      .prepare(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.avatar_url,
           COALESCE(hw.hw_points, 0) AS hw_points,
           COALESCE(hw.hw_count, 0) AS hw_count,
           COALESCE(ex.exam_points, 0) AS exam_points,
           COALESCE(ex.exam_count, 0) AS exam_count
         FROM users u
         LEFT JOIN (
           SELECT
             s.student_id,
             SUM(s.marks_awarded) AS hw_points,
             COUNT(*) AS hw_count
           FROM homework_submissions s
           INNER JOIN homework_assignments a ON a.id = s.assignment_id
           WHERE s.status = 'marked'
             AND s.marks_awarded IS NOT NULL
           GROUP BY s.student_id
         ) hw ON hw.student_id = u.id
         LEFT JOIN (
           SELECT
             s.student_id,
             SUM(s.total_marks_awarded) AS exam_points,
             COUNT(*) AS exam_count
           FROM exam_submissions s
           INNER JOIN exams e ON e.id = s.exam_id
           WHERE s.status = 'graded'
             AND e.results_released = 1
             AND s.total_marks_awarded IS NOT NULL
           GROUP BY s.student_id
         ) ex ON ex.student_id = u.id
         WHERE u.user_type = 'student'
           AND (COALESCE(hw.hw_count, 0) + COALESCE(ex.exam_count, 0)) > 0
         ORDER BY (COALESCE(hw.hw_points, 0) + COALESCE(ex.exam_points, 0)) DESC,
                  u.username_lower ASC
         LIMIT 100`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      hw_points: number;
      hw_count: number;
      exam_points: number;
      exam_count: number;
    }>;

    const entries = rankLeaderboardEntries(
      rows
        .filter((r) => !blockedIds.has(r.id))
        .map((r) => {
          const total = Math.round((Number(r.hw_points) + Number(r.exam_points)) * 100) / 100;
          return {
            userId: r.id,
            username: r.username,
            displayName: r.display_name?.trim() || r.username,
            avatarUrl: r.avatar_url ?? null,
            score: total,
            isCurrentUser: r.id === user.id,
          };
        }),
    );

    const existingMe = entries.find((e) => e.isCurrentUser) ?? null;
    const currentUserEntry =
      existingMe ??
      (user.user_type === 'student'
        ? {
            userId: user.id,
            username: user.username,
            displayName: user.display_name?.trim() || user.username,
            avatarUrl: user.avatar_url ?? null,
            score: null,
            position: null,
            isCurrentUser: true,
          }
        : null);

    res.status(200).json({
      scoringAvailable: entries.length > 0,
      entries,
      currentUserEntry,
    });
  });
}
