import crypto from 'node:crypto';
import { db } from './db.ts';

export const GROUP_AVATAR_STYLES = [
  'gold',
  'amber',
  'obsidian',
  'slate',
  'sand',
] as const;

export type GroupAvatarStyle = (typeof GROUP_AVATAR_STYLES)[number];

const AVATAR_STYLE_SET = new Set<string>(GROUP_AVATAR_STYLES);

// Unambiguous uppercase characters for human-friendly invite codes
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Invitations stay active for 14 days by default
export const INVITE_EXPIRATION_MS = 14 * 24 * 60 * 60 * 1000;

export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
  }
  return `PATH-${code}`;
}

export function generateInviteToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function validateGroupName(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Please enter a group name.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length < 2) {
    return { ok: false, error: 'Group name must be at least 2 characters.' };
  }
  if (trimmed.length > 48) {
    return { ok: false, error: 'Group name must be 48 characters or fewer.' };
  }
  return { ok: true, value: trimmed };
}

export function validateGroupDescription(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Group description must be text.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 240) {
    return { ok: false, error: 'Description must be 240 characters or fewer.' };
  }
  return { ok: true, value: trimmed };
}

export function validateAvatarStyle(raw: unknown): GroupAvatarStyle {
  if (typeof raw === 'string' && AVATAR_STYLE_SET.has(raw)) {
    return raw as GroupAvatarStyle;
  }
  return 'gold';
}

/**
 * Accepts only null/empty or compact safe raster image data URLs (PNG/JPEG/WebP <= 180KB).
 * Explicitly rejects SVG (script injection risk) and unsafe schemes (javascript:, etc.).
 */
export function validateSafeAvatarDataUrl(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Invalid image format.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };

  const safeDataUrlPattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  if (!safeDataUrlPattern.test(trimmed)) {
    return {
      ok: false,
      error: 'Avatar image must be a PNG, JPEG, or WebP image.',
    };
  }
  if (trimmed.length > 220_000) {
    return {
      ok: false,
      error: 'Avatar image is too large. Please pick a smaller image.',
    };
  }
  return { ok: true, value: trimmed };
}

export function validateDisplayName(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Display name must be text.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length < 2 || trimmed.length > 32) {
    return { ok: false, error: 'Display name must be 2 to 32 characters.' };
  }
  return { ok: true, value: trimmed };
}

export function areUsersBlocked(userA: string, userB: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM blocked_users
       WHERE (blocker_id = ? AND blocked_id = ?)
          OR (blocker_id = ? AND blocked_id = ?)
       LIMIT 1`,
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

export function getBlockedUserIds(userId: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT blocker_id, blocked_id FROM blocked_users
       WHERE blocker_id = ? OR blocked_id = ?`,
    )
    .all(userId, userId) as Array<{ blocker_id: string; blocked_id: string }>;

  const ids = new Set<string>();
  for (const row of rows) {
    if (row.blocker_id !== userId) ids.add(row.blocker_id);
    if (row.blocked_id !== userId) ids.add(row.blocked_id);
  }
  return ids;
}

export function extractTokenFromInviteInput(raw: string): {
  code: string | null;
  token: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { code: null, token: null };

  // Handle pasted full invitation link containing ?invite=<token>
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      const tokenParam = parsed.searchParams.get('invite');
      if (tokenParam && tokenParam.trim().length >= 16) {
        return { code: null, token: tokenParam.trim() };
      }
    }
  } catch {
    // Treat as raw code or token below
  }

  if (trimmed.includes('invite=')) {
    const match = /[?&]invite=([A-Za-z0-9_-]{16,64})/.exec(trimmed);
    if (match?.[1]) {
      return { code: null, token: match[1] };
    }
  }

  // Raw base64url token vs human-friendly PATH-XXXXXX code
  if (/^[A-Za-z0-9_-]{20,64}$/.test(trimmed)) {
    return { code: null, token: trimmed };
  }

  return { code: normalizeInviteCode(trimmed), token: null };
}

/**
 * Pure leaderboard ranking helper — keeps scoring integration isolated.
 * Users with null scores appear after scored users, ordered alphabetically by username.
 * When PATH's future scoring system populates `users.score`, rankings update automatically.
 */
export interface RankableEntry {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  score: number | null;
  isCurrentUser: boolean;
  role?: 'admin' | 'member';
}

export interface RankedEntry extends RankableEntry {
  position: number | null;
}

export function rankLeaderboardEntries(entries: RankableEntry[]): RankedEntry[] {
  const sorted = [...entries].sort((a, b) => {
    const aHasScore = typeof a.score === 'number' && Number.isFinite(a.score);
    const bHasScore = typeof b.score === 'number' && Number.isFinite(b.score);
    if (aHasScore && bHasScore) {
      if ((b.score as number) !== (a.score as number)) {
        return (b.score as number) - (a.score as number);
      }
    } else if (aHasScore !== bHasScore) {
      return aHasScore ? -1 : 1;
    }
    return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
  });

  let lastScore: number | null = null;
  let lastRank = 0;

  return sorted.map((entry, idx) => {
    if (typeof entry.score !== 'number' || !Number.isFinite(entry.score)) {
      return { ...entry, position: null };
    }
    if (entry.score === lastScore) {
      return { ...entry, position: lastRank };
    }
    lastScore = entry.score;
    lastRank = idx + 1;
    return { ...entry, position: lastRank };
  });
}
