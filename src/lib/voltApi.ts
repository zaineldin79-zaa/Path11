import { useEffect, useRef } from 'react';
import { apiFetch } from './apiClient';

export type VoltMood =
  | 'idle'
  | 'greeting'
  | 'thinking'
  | 'responding'
  | 'excited'
  | 'celebrating';

export type VoltRole = 'student' | 'teacher' | 'parent';
export type VoltMode = 'chat' | 'action' | 'tutorial';
export type VoltActionStatus = 'pending' | 'executed' | 'cancelled' | 'failed' | 'expired';

export interface VoltActionDetailItem {
  label: string;
  value: string;
}

export interface VoltTimetablePreviewItem {
  taskDate: string;
  startTime: string;
  durationMinutes: number;
  breakMinutes: number;
  subjectName: string;
  topicName: string | null;
  title: string;
  sourceKind: 'topic' | 'personal' | 'classroom_homework' | 'classroom_exam' | 'classroom_smartmark';
}

export interface VoltActionCard {
  id: string;
  actionType: string;
  title: string;
  summary: string;
  details: VoltActionDetailItem[];
  timetablePreview?: VoltTimetablePreviewItem[];
  requiresConfirmation: boolean;
  status: VoltActionStatus;
  resultMessage: string | null;
  attachmentName: string | null;
  attachmentMime: string | null;
  attachmentSize: number | null;
  refreshScopes: string[];
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoltMessage {
  id: string;
  role: 'user' | 'assistant';
  mode: VoltMode;
  content: string;
  mood: VoltMood;
  action?: VoltActionCard | null;
  createdAt: string;
}

export interface VoltActionQuota {
  limit: number;
  used: number;
  remaining: number;
  limitReached: boolean;
  localDateKey: string;
  timezone: string;
  resetAt: string;
}

export interface VoltAttachmentInput {
  filename: string;
  mimeType: string;
  dataUrl: string;
}

export interface VoltStateResponse {
  aiConfigured: boolean;
  role: VoltRole;
  language?: 'en' | 'ar' | 'fr';
  chatUnlimited: boolean;
  tutorialUnlimited: boolean;
  actionQuota: VoltActionQuota;
  availableActions: string[];
  pendingActions: VoltActionCard[];
  messages: VoltMessage[];
}

export function getBrowserTimezoneInfo(): { tzName?: string; tzOffset: number } {
  const tzOffset = new Date().getTimezoneOffset();
  try {
    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tzName ? { tzName, tzOffset } : { tzOffset };
  } catch {
    return { tzOffset };
  }
}

export async function fetchVoltState(): Promise<
  | { ok: true; data: VoltStateResponse }
  | { ok: false; error: string }
> {
  try {
    const tz = getBrowserTimezoneInfo();
    const qs = new URLSearchParams();
    if (tz.tzName) qs.set('tzName', tz.tzName);
    qs.set('tzOffset', String(tz.tzOffset));

    const res = await apiFetch(`/api/volt/state?${qs.toString()}`, {
      method: 'GET',
      credentials: 'include',
    });
    const data = (await res.json().catch(() => null)) as
      | (VoltStateResponse & { error?: string })
      | null;
    if (!res.ok || !data) {
      return { ok: false, error: data?.error || 'Could not load AI Volt.' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error while connecting to AI Volt.' };
  }
}

export function parseRetryAfterSeconds(
  jsonValue: unknown,
  headerValue: string | null | undefined,
): number | undefined {
  if (typeof jsonValue === 'number' && Number.isFinite(jsonValue) && jsonValue > 0) {
    return Math.ceil(jsonValue);
  }
  if (typeof headerValue === 'string' && headerValue.trim()) {
    const parsed = Number(headerValue.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return undefined;
}

export function formatVoltRateLimitMessage(
  lang: 'en' | 'ar' | 'fr',
  retryAfterSeconds: number | undefined,
): string {
  if (
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    const secs = Math.ceil(retryAfterSeconds);
    if (secs <= 90) {
      if (lang === 'ar') {
        return `AI Volt مشغول الآن. يرجى الانتظار حوالي ${secs} ثانية ثم المحاولة مرة أخرى.`;
      }
      if (lang === 'fr') {
        return `AI Volt est occupé pour le moment. Veuillez patienter environ ${secs} seconde${secs > 1 ? 's' : ''} puis réessayer.`;
      }
      return `AI Volt is busy right now. Please wait about ${secs} second${secs === 1 ? '' : 's'} and try again.`;
    }
    const mins = Math.ceil(secs / 60);
    if (lang === 'ar') {
      return `AI Volt مشغول الآن. يرجى الانتظار حوالي ${mins} دقيقة ثم المحاولة مرة أخرى.`;
    }
    if (lang === 'fr') {
      return `AI Volt est occupé pour le moment. Veuillez patienter environ ${mins} minute${mins > 1 ? 's' : ''} puis réessayer.`;
    }
    return `AI Volt is busy right now. Please wait about ${mins} minute${mins === 1 ? '' : 's'} and try again.`;
  }
  if (lang === 'ar') {
    return 'AI Volt مشغول مؤقتًا. يرجى المحاولة مرة أخرى لاحقًا.';
  }
  if (lang === 'fr') {
    return 'AI Volt est temporairement occupé. Veuillez réessayer plus tard.';
  }
  return 'AI Volt is temporarily busy. Please try again later.';
}

export async function sendVoltMessage(params: {
  message: string;
  mode?: VoltMode;
  clientMessageId: string;
  currentView: string;
  attachment?: VoltAttachmentInput | null;
}): Promise<
  | {
      ok: true;
      userMessage: VoltMessage;
      assistantMessage: VoltMessage;
      actionQuota: VoltActionQuota;
    }
  | {
      ok: false;
      error: string;
      status: number;
      limitReached?: boolean;
      duplicate?: boolean;
      inFlight?: boolean;
      aiConfigured?: boolean;
      retryAfterSeconds?: number;
      actionQuota?: VoltActionQuota;
    }
> {
  try {
    const tz = getBrowserTimezoneInfo();
    const res = await apiFetch('/api/volt/chat', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: params.message,
        ...(params.mode ? { mode: params.mode } : {}),
        clientMessageId: params.clientMessageId,
        currentView: params.currentView,
        tzName: tz.tzName,
        tzOffset: tz.tzOffset,
        ...(params.attachment ? { attachment: params.attachment } : {}),
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      userMessage?: VoltMessage;
      assistantMessage?: VoltMessage;
      actionQuota?: VoltActionQuota;
      error?: string;
      limitReached?: boolean;
      duplicate?: boolean;
      inFlight?: boolean;
      aiConfigured?: boolean;
      retryAfterSeconds?: number;
    } | null;

    if (!res.ok || !data?.userMessage || !data?.assistantMessage || !data?.actionQuota) {
      const retryAfterSeconds =
        res.status === 429 && !data?.inFlight
          ? parseRetryAfterSeconds(data?.retryAfterSeconds, res.headers.get('retry-after'))
          : undefined;
      return {
        ok: false,
        status: res.status,
        error: data?.error || 'AI Volt could not respond right now. Please try again.',
        limitReached: Boolean(data?.limitReached),
        duplicate: Boolean(data?.duplicate),
        inFlight: Boolean(data?.inFlight),
        aiConfigured: data?.aiConfigured,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        actionQuota: data?.actionQuota,
      };
    }

    return {
      ok: true,
      userMessage: data.userMessage,
      assistantMessage: data.assistantMessage,
      actionQuota: data.actionQuota,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Connection issue. Please check your internet and try again.',
    };
  }
}

export async function confirmVoltAction(actionId: string): Promise<
  | {
      ok: true;
      action: VoltActionCard;
      actionQuota: VoltActionQuota;
      refreshScopes: string[];
      extra: Record<string, unknown> | null;
    }
  | {
      ok: false;
      error: string;
      status: number;
      limitReached?: boolean;
      action?: VoltActionCard | null;
      actionQuota?: VoltActionQuota;
    }
> {
  try {
    const tz = getBrowserTimezoneInfo();
    const res = await apiFetch(`/api/volt/actions/${encodeURIComponent(actionId)}/confirm`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tzName: tz.tzName,
        tzOffset: tz.tzOffset,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      action?: VoltActionCard | null;
      actionQuota?: VoltActionQuota;
      refreshScopes?: string[];
      extra?: Record<string, unknown> | null;
      error?: string;
      limitReached?: boolean;
    } | null;

    if (!res.ok || !data?.ok || !data.action || !data.actionQuota) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || 'Could not execute action.',
        limitReached: Boolean(data?.limitReached),
        action: data?.action ?? null,
        actionQuota: data?.actionQuota,
      };
    }

    return {
      ok: true,
      action: data.action,
      actionQuota: data.actionQuota,
      refreshScopes: Array.isArray(data.refreshScopes) ? data.refreshScopes : [],
      extra: data.extra ?? null,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Network error while executing action. No credit was used.',
    };
  }
}

export async function cancelVoltAction(actionId: string): Promise<
  | { ok: true; action: VoltActionCard; actionQuota: VoltActionQuota }
  | { ok: false; error: string; actionQuota?: VoltActionQuota }
> {
  try {
    const res = await apiFetch(`/api/volt/actions/${encodeURIComponent(actionId)}/cancel`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      action?: VoltActionCard;
      actionQuota?: VoltActionQuota;
      error?: string;
    } | null;

    if (!res.ok || !data?.ok || !data.action || !data.actionQuota) {
      return {
        ok: false,
        error: data?.error || 'Could not cancel action.',
        actionQuota: data?.actionQuota,
      };
    }
    return {
      ok: true,
      action: data.action,
      actionQuota: data.actionQuota,
    };
  } catch {
    return { ok: false, error: 'Network error while cancelling action.' };
  }
}

export async function clearVoltHistory(): Promise<
  | { ok: true; actionQuota: VoltActionQuota }
  | { ok: false; error: string }
> {
  try {
    const res = await apiFetch('/api/volt/history', {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      actionQuota?: VoltActionQuota;
      error?: string;
    } | null;
    if (!res.ok || !data?.actionQuota) {
      return { ok: false, error: data?.error || 'Could not clear conversation.' };
    }
    return { ok: true, actionQuota: data.actionQuota };
  } catch {
    return { ok: false, error: 'Network error while clearing conversation.' };
  }
}

export function formatNextAvailableTime(
  iso: string | null,
  nowMs = Date.now(),
  lang: 'en' | 'ar' | 'fr' = 'en',
): string {
  if (!iso) {
    return lang === 'ar' ? 'منتصف الليل' : lang === 'fr' ? 'à minuit' : 'at midnight';
  }
  const targetMs = Date.parse(iso);
  if (Number.isNaN(targetMs)) {
    return lang === 'ar' ? 'منتصف الليل' : lang === 'fr' ? 'à minuit' : 'at midnight';
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) {
    return lang === 'ar'
      ? 'خلال أقل من دقيقة'
      : lang === 'fr'
        ? "dans moins d'une minute"
        : 'in less than a minute';
  }
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const clockStr = new Date(targetMs).toLocaleTimeString(
    lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : undefined,
    {
      hour: 'numeric',
      minute: '2-digit',
    },
  );
  if (lang === 'ar') {
    if (hours > 0 && minutes > 0) return `خلال ${hours} س و${minutes} د (${clockStr})`;
    if (hours > 0) return `خلال ${hours} س (${clockStr})`;
    return `خلال ${minutes} د (${clockStr})`;
  }
  if (lang === 'fr') {
    if (hours > 0 && minutes > 0) return `dans ${hours}h ${minutes}m (${clockStr})`;
    if (hours > 0) return `dans ${hours}h (${clockStr})`;
    return `dans ${minutes}m (${clockStr})`;
  }
  if (hours > 0 && minutes > 0) return `in ${hours}h ${minutes}m (${clockStr})`;
  if (hours > 0) return `in ${hours}h (${clockStr})`;
  return `in ${minutes}m (${clockStr})`;
}

export function formatAttachmentSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const VOLT_ACTION_COMPLETED_EVENT = 'path-volt-action-completed';

export type VoltActionRefreshScope =
  | 'planner'
  | 'study_plan'
  | 'settings'
  | 'notifications'
  | 'classrooms'
  | 'smartmark';

export interface VoltActionCompletedDetail {
  action?: VoltActionCard | null;
  refreshScopes?: string[];
  extra?: Record<string, unknown> | null;
}

/**
 * Subscribe to the existing `path-volt-action-completed` event for specific
 * data scopes. Registers a single listener per mount with guaranteed cleanup,
 * ignores non-executed actions, and keeps handler state fresh via a ref.
 */
export function useVoltActionRefresh(
  scopes: readonly VoltActionRefreshScope[],
  handler: (detail: VoltActionCompletedDetail) => void,
  enabled = true,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const scopesKey = scopes.join(',');

  useEffect(() => {
    if (!enabled || !scopesKey) return;
    const allowedScopes = new Set(scopesKey.split(','));

    const onVoltAction = (event: Event) => {
      const detail = (event as CustomEvent<VoltActionCompletedDetail | undefined>).detail;
      if (!detail || detail.action?.status !== 'executed') return;
      const incoming = Array.isArray(detail.refreshScopes) ? detail.refreshScopes : [];
      if (!incoming.some((scope) => allowedScopes.has(scope))) return;
      handlerRef.current(detail);
    };

    window.addEventListener(VOLT_ACTION_COMPLETED_EVENT, onVoltAction);
    return () => {
      window.removeEventListener(VOLT_ACTION_COMPLETED_EVENT, onVoltAction);
    };
  }, [enabled, scopesKey]);
}
