import { apiFetch } from './apiClient';
import type { PublicUser } from './authApi';

export type GroupAvatarStyle = 'gold' | 'amber' | 'obsidian' | 'slate' | 'sand';

export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  avatarUrl: string | null;
  avatarStyle: GroupAvatarStyle;
  role: 'admin' | 'member';
  memberCount: number;
  recentActivityAt: string;
  createdAt: string;
}

export interface GroupInvitation {
  id: string;
  code: string;
  token: string;
  inviteUrl: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface SafeUserCard {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  userType: 'student' | 'teacher' | 'parent' | null;
  score: number | null;
}

export interface GroupMember extends SafeUserCard {
  role: 'admin' | 'member';
  joinedAt: string;
  isCurrentUser: boolean;
}

export interface GroupDetailResponse {
  group: Omit<GroupSummary, 'recentActivityAt'> & { updatedAt: string };
  members: GroupMember[];
  invitation: GroupInvitation | null;
}

export interface InvitePreviewResponse {
  status: 'valid' | 'already_member' | 'invalid' | 'expired' | 'revoked';
  requiresAuth?: boolean;
  message?: string;
  group?: {
    id: string;
    name: string;
    description: string | null;
    avatarUrl: string | null;
    avatarStyle: GroupAvatarStyle;
    memberCount: number;
  };
  expiresAt?: string | null;
}

export interface FriendEntry extends SafeUserCard {
  requestId: string;
  since: string;
}

export interface FriendRequestEntry extends SafeUserCard {
  requestId: string;
  sentAt: string;
}

export interface BlockedUserEntry extends SafeUserCard {
  blockedAt: string;
}

export interface SearchUserResult extends SafeUserCard {
  relationship: 'self' | 'none' | 'friends' | 'outgoing' | 'incoming';
  requestId: string | null;
}

export interface LeaderboardEntry {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  score: number | null;
  position: number | null;
  isCurrentUser: boolean;
  role?: 'admin' | 'member';
}

const HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

const GET_HEADERS: Record<string, string> = {
  'X-Requested-With': 'PATH-Web',
};

async function readJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function updatePrivacySettings(payload: {
  searchVisible?: boolean;
  globalLeaderboardVisible?: boolean;
  displayName?: string | null;
}): Promise<{ ok: true; user: PublicUser } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/account/privacy', {
      method: 'PATCH',
      credentials: 'include',
      headers: HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJson<{ user?: PublicUser; error?: string }>(res);
    if (!res.ok || !data?.user) {
      return { ok: false, error: data?.error ?? 'Could not save privacy settings.' };
    }
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchMyGroups(): Promise<
  { ok: true; groups: GroupSummary[] } | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/groups', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{ groups?: GroupSummary[]; error?: string }>(res);
    if (!res.ok || !data?.groups) {
      return { ok: false, error: data?.error ?? 'Could not load your groups.' };
    }
    return { ok: true, groups: data.groups };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function createGroup(payload: {
  name: string;
  description?: string;
  avatarStyle?: GroupAvatarStyle;
  avatarUrl?: string | null;
}): Promise<
  | { ok: true; group: GroupSummary; invitation: GroupInvitation }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/groups', {
      method: 'POST',
      credentials: 'include',
      headers: HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await readJson<{
      group?: GroupSummary;
      invitation?: GroupInvitation;
      error?: string;
    }>(res);
    if (!res.ok || !data?.group || !data?.invitation) {
      return { ok: false, error: data?.error ?? 'Could not create the group.' };
    }
    return { ok: true, group: data.group, invitation: data.invitation };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchGroupDetail(
  groupId: string,
): Promise<{ ok: true; data: GroupDetailResponse } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(`/api/groups/${encodeURIComponent(groupId)}`, {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<GroupDetailResponse & { error?: string }>(res);
    if (!res.ok || !data?.group) {
      return { ok: false, error: data?.error ?? 'Could not load group details.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function previewGroupInvite(params: {
  token?: string;
  code?: string;
  input?: string;
}): Promise<InvitePreviewResponse> {
  const qs = new URLSearchParams();
  if (params.token) qs.set('token', params.token);
  if (params.code) qs.set('code', params.code);
  if (params.input) qs.set('input', params.input);

  try {
    const res = await apiFetch(`/api/groups/invite-preview?${qs.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<InvitePreviewResponse>(res);
    if (!res.ok || !data) {
      return { status: 'invalid', message: 'Could not verify this invitation right now.' };
    }
    return data;
  } catch {
    return { status: 'invalid', message: 'Network error. Please try again.' };
  }
}

export async function joinGroupConfirmed(payload: {
  token?: string;
  code?: string;
  input?: string;
}): Promise<{ ok: true; group: GroupSummary } | { ok: false; error: string; groupId?: string }> {
  try {
    const res = await apiFetch('/api/groups/join', {
      method: 'POST',
      credentials: 'include',
      headers: HEADERS,
      body: JSON.stringify({ ...payload, confirmed: true }),
    });
    const data = await readJson<{ group?: GroupSummary; error?: string; groupId?: string }>(res);
    if (!res.ok || !data?.group) {
      return {
        ok: false,
        error: data?.error ?? 'Could not join this group.',
        groupId: data?.groupId,
      };
    }
    return { ok: true, group: data.group };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function regenerateGroupInvitation(
  groupId: string,
): Promise<{ ok: true; invitation: GroupInvitation } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/groups/${encodeURIComponent(groupId)}/invitations/regenerate`,
      {
        method: 'POST',
        credentials: 'include',
        headers: HEADERS,
      },
    );
    const data = await readJson<{ invitation?: GroupInvitation; error?: string }>(res);
    if (!res.ok || !data?.invitation) {
      return { ok: false, error: data?.error ?? 'Could not generate a new link.' };
    }
    return { ok: true, invitation: data.invitation };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function revokeGroupInvitation(
  groupId: string,
  invitationId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/groups/${encodeURIComponent(groupId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
      {
        method: 'POST',
        credentials: 'include',
        headers: HEADERS,
      },
    );
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not revoke the invitation.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchFriendsData(): Promise<
  | {
      ok: true;
      friends: FriendEntry[];
      incomingRequests: FriendRequestEntry[];
      outgoingRequests: FriendRequestEntry[];
      blockedUsers: BlockedUserEntry[];
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/friends', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{
      friends?: FriendEntry[];
      incomingRequests?: FriendRequestEntry[];
      outgoingRequests?: FriendRequestEntry[];
      blockedUsers?: BlockedUserEntry[];
      error?: string;
    }>(res);
    if (!res.ok || !data?.friends) {
      return { ok: false, error: data?.error ?? 'Could not load friends.' };
    }
    return {
      ok: true,
      friends: data.friends,
      incomingRequests: data.incomingRequests ?? [],
      outgoingRequests: data.outgoingRequests ?? [],
      blockedUsers: data.blockedUsers ?? [],
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function searchUsersByUsername(
  username: string,
): Promise<{ ok: true; results: SearchUserResult[] } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/friends/search?username=${encodeURIComponent(username)}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: GET_HEADERS,
      },
    );
    const data = await readJson<{ results?: SearchUserResult[]; error?: string }>(res);
    if (!res.ok || !data?.results) {
      return { ok: false, error: data?.error ?? 'Could not search users.' };
    }
    return { ok: true, results: data.results };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function sendFriendRequest(
  targetUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/friends/requests', {
      method: 'POST',
      credentials: 'include',
      headers: HEADERS,
      body: JSON.stringify({ targetUserId }),
    });
    const data = await readJson<{ error?: string }>(res);
    if (!res.ok) {
      return { ok: false, error: data?.error ?? 'Could not send request.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function respondToFriendRequest(
  requestId: string,
  action: 'accept' | 'decline',
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(
      `/api/friends/requests/${encodeURIComponent(requestId)}/respond`,
      {
        method: 'POST',
        credentials: 'include',
        headers: HEADERS,
        body: JSON.stringify({ action }),
      },
    );
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not update request.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function cancelFriendRequest(
  requestId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(`/api/friends/requests/${encodeURIComponent(requestId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: HEADERS,
    });
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not cancel request.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function removeFriend(
  friendUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(`/api/friends/${encodeURIComponent(friendUserId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: HEADERS,
    });
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not remove friend.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function blockUser(
  targetUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch('/api/friends/block', {
      method: 'POST',
      credentials: 'include',
      headers: HEADERS,
      body: JSON.stringify({ targetUserId }),
    });
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not block user.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function unblockUser(
  targetUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(`/api/friends/block/${encodeURIComponent(targetUserId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: HEADERS,
    });
    const data = await readJson<{ ok?: boolean; error?: string }>(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error ?? 'Could not unblock user.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchGlobalLeaderboard(): Promise<
  | {
      ok: true;
      optedIn: boolean;
      scoringAvailable: boolean;
      entries: LeaderboardEntry[];
      currentUserEntry: LeaderboardEntry | null;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/leaderboards/global', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{
      optedIn?: boolean;
      scoringAvailable?: boolean;
      entries?: LeaderboardEntry[];
      currentUserEntry?: LeaderboardEntry | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.entries) {
      return { ok: false, error: data?.error ?? 'Could not load global leaderboard.' };
    }
    return {
      ok: true,
      optedIn: Boolean(data.optedIn),
      scoringAvailable: Boolean(data.scoringAvailable),
      entries: data.entries,
      currentUserEntry: data.currentUserEntry ?? null,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchFriendsLeaderboard(): Promise<
  | {
      ok: true;
      friendCount: number;
      scoringAvailable: boolean;
      entries: LeaderboardEntry[];
      currentUserEntry: LeaderboardEntry | null;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/leaderboards/friends', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{
      friendCount?: number;
      scoringAvailable?: boolean;
      entries?: LeaderboardEntry[];
      currentUserEntry?: LeaderboardEntry | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.entries) {
      return { ok: false, error: data?.error ?? 'Could not load friends leaderboard.' };
    }
    return {
      ok: true,
      friendCount: data.friendCount ?? 0,
      scoringAvailable: Boolean(data.scoringAvailable),
      entries: data.entries,
      currentUserEntry: data.currentUserEntry ?? null,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchGroupLeaderboard(
  groupId: string,
): Promise<
  | {
      ok: true;
      groupId: string;
      scoringAvailable: boolean;
      entries: LeaderboardEntry[];
      currentUserEntry: LeaderboardEntry | null;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch(`/api/leaderboards/group/${encodeURIComponent(groupId)}`, {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{
      groupId?: string;
      scoringAvailable?: boolean;
      entries?: LeaderboardEntry[];
      currentUserEntry?: LeaderboardEntry | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.entries) {
      return { ok: false, error: data?.error ?? 'Could not load group leaderboard.' };
    }
    return {
      ok: true,
      groupId: data.groupId ?? groupId,
      scoringAvailable: Boolean(data.scoringAvailable),
      entries: data.entries,
      currentUserEntry: data.currentUserEntry ?? null,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export async function fetchTopStudentsLeaderboard(): Promise<
  | {
      ok: true;
      scoringAvailable: boolean;
      entries: LeaderboardEntry[];
      currentUserEntry: LeaderboardEntry | null;
    }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/leaderboards/top-students', {
      method: 'GET',
      credentials: 'include',
      headers: GET_HEADERS,
    });
    const data = await readJson<{
      scoringAvailable?: boolean;
      entries?: LeaderboardEntry[];
      currentUserEntry?: LeaderboardEntry | null;
      error?: string;
    }>(res);
    if (!res.ok || !data?.entries) {
      return { ok: false, error: data?.error ?? 'Could not load Top Students leaderboard.' };
    }
    return {
      ok: true,
      scoringAvailable: Boolean(data.scoringAvailable),
      entries: data.entries,
      currentUserEntry: data.currentUserEntry ?? null,
    };
  } catch {
    return { ok: false, error: 'Network error. Please try again.' };
  }
}

export function formatRelativeActivity(iso: string): string {
  const docLang =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr'
        : 'en';
  const locale =
    docLang === 'fr' ? 'fr-FR' : docLang === 'ar' ? 'ar-EG-u-nu-latn' : undefined;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) {
    return docLang === 'fr'
      ? 'Actif récemment'
      : docLang === 'ar'
        ? 'نشط مؤخرًا'
        : 'Recently active';
  }
  const diffMs = Date.now() - timestamp;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 2) {
    return docLang === 'fr'
      ? 'Actif à l’instant'
      : docLang === 'ar'
        ? 'نشط الآن'
        : 'Active just now';
  }
  if (mins < 60) {
    return docLang === 'fr'
      ? `Actif il y a ${mins} min`
      : docLang === 'ar'
        ? `نشط منذ ${mins} د`
        : `Active ${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return docLang === 'fr'
      ? `Actif il y a ${hours} h`
      : docLang === 'ar'
        ? `نشط منذ ${hours} س`
        : `Active ${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return docLang === 'fr'
      ? `Actif il y a ${days} j`
      : docLang === 'ar'
        ? `نشط منذ ${days} ي`
        : `Active ${days}d ago`;
  }
  return new Date(timestamp).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
  });
}
