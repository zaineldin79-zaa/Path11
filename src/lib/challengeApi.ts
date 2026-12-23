import { apiFetch } from './apiClient';

export type ChallengeFormatId = '1v1' | '1v1v1' | '1v1v1v1';

export interface ChallengeFormatRule {
  format: ChallengeFormatId;
  totalParticipants: 2 | 3 | 4;
  friendsRequired: 1 | 2 | 3;
}

export interface ChallengeConfig {
  formats: ChallengeFormatRule[];
  durationPresets: number[];
  minDurationDays: number;
  maxDurationDays: number;
}

export interface ChallengeParticipant {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isSelf: boolean;
  isInitiator: boolean;
  inviteStatus: 'accepted' | 'invited' | 'declined';
  respondedAt: string | null;
  completionPercent: number | null;
  consistencyPercent: number | null;
  daysEvaluated: number;
  rank: number | null;
  isWinner: boolean;
  isTie: boolean;
}

export interface ChallengeItem {
  id: string;
  format: ChallengeFormatId;
  participantLimit: 2 | 3 | 4;
  durationDays: number;
  createdBy: string;
  status: 'pending' | 'active' | 'completed' | 'cancelled';
  startedAt: string | null;
  endsAt: string | null;
  remainingMs: number | null;
  completedAt: string | null;
  winnerUserId: string | null;
  isTie: boolean;
  createdAt: string;
  myInviteStatus: 'accepted' | 'invited' | 'declined';
  participantCount: number;
  participants: ChallengeParticipant[];
}

async function requestJson<T>(
  url: string,
  options?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await apiFetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'PATH-Web',
        ...(options?.headers ?? {}),
      },
    });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        error:
          typeof payload.error === 'string'
            ? payload.error
            : 'Something went wrong. Please try again.',
      };
    }
    return { ok: true, data: payload as T };
  } catch {
    return { ok: false, error: 'Could not reach the server. Please try again.' };
  }
}

export async function fetchChallengeConfig() {
  const res = await requestJson<ChallengeConfig>('/api/challenges/config');
  if (!res.ok) return res;
  return { ok: true as const, ...res.data };
}

export async function fetchMyChallenges() {
  const res = await requestJson<{ challenges: ChallengeItem[] }>('/api/challenges');
  if (!res.ok) return res;
  return { ok: true as const, challenges: res.data.challenges };
}

export async function createChallenge(
  format: ChallengeFormatId,
  durationDays: number,
  friendUserIds: string[],
) {
  const res = await requestJson<{ challenge: ChallengeItem }>('/api/challenges', {
    method: 'POST',
    body: JSON.stringify({ format, durationDays, friendUserIds }),
  });
  if (!res.ok) return res;
  return { ok: true as const, challenge: res.data.challenge };
}

export async function respondToChallenge(
  challengeId: string,
  action: 'accept' | 'decline',
) {
  const res = await requestJson<{ challenge: ChallengeItem }>(
    `/api/challenges/${encodeURIComponent(challengeId)}/respond`,
    {
      method: 'POST',
      body: JSON.stringify({ action }),
    },
  );
  if (!res.ok) return res;
  return { ok: true as const, challenge: res.data.challenge };
}
