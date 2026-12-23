import { useEffect } from 'react';
import { apiFetch } from './apiClient';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'PATH-Web',
};

const HEARTBEAT_INTERVAL_MS = 45_000;

export async function sendPresenceHeartbeat(
  reason: 'mount' | 'interval' | 'resume' = 'interval',
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    await apiFetch('/api/presence/heartbeat', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify({ reason }),
    });
  } catch {
    // Best-effort presence signal; server times out automatically if disconnected.
  }
}

export function sendPresenceOffline(): void {
  try {
    void apiFetch('/api/presence/offline', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: '{}',
      keepalive: true,
    });
  } catch {
    // Ignore unload/network errors.
  }
}

/**
 * Lightweight presence reporter mounted while a student is signed in.
 * Sends a heartbeat on start, resume, reconnect, and every 45 seconds while
 * the screen is visible and online. Marks offline on page hide / tab backgrounding.
 */
export function useStudentPresence(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    void sendPresenceHeartbeat('mount');

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void sendPresenceHeartbeat('interval');
      }
    }, HEARTBEAT_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (navigator.onLine) {
          void sendPresenceHeartbeat('resume');
        }
      } else {
        sendPresenceOffline();
      }
    };

    const handleOnline = () => {
      if (document.visibilityState === 'visible') {
        void sendPresenceHeartbeat('resume');
      }
    };

    const handlePageHide = () => {
      sendPresenceOffline();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [enabled]);
}
