/**
 * Real device screen-time bridge.
 *
 * Strictly honest: never invents, simulates, or falls back to fake screen-time figures.
 * - On Android WebView with PathScreenTimeBridge attached, uses UsageStatsManager.
 * - On iOS WKWebView with FamilyControls bridge attached, requests authorization and
 *   respects Apple's DeviceActivityReport privacy boundary.
 * - In standard web browsers without a native bridge, reports `unavailable`.
 */

interface AndroidBridge {
  hasUsageAccess: () => boolean;
  openUsageAccessSettings: () => void;
  getSevenDayAverage: () => string;
}

interface IOSMessageHandler {
  postMessage: (message: { action: string }) => void;
}

declare global {
  interface Window {
    PathAndroidScreenTime?: AndroidBridge;
    webkit?: {
      messageHandlers?: {
        pathScreenTime?: IOSMessageHandler;
      };
    };
  }
}

export type NativePlatform = 'android' | 'ios' | 'web';

export type ScreenTimeCheckResult =
  | {
      status: 'granted';
      platform: 'android' | 'ios';
      dailyAverageMinutes: number;
      period: string;
    }
  | {
      status: 'granted_extension_only';
      platform: 'ios';
      period: string;
      message: string;
    }
  | {
      status: 'needs_settings';
      platform: 'android';
      message: string;
    }
  | {
      status: 'insufficient_data';
      platform: 'android' | 'ios';
      period: string;
      message: string;
    }
  | {
      status: 'denied';
      platform: NativePlatform;
      message: string;
    }
  | {
      status: 'unavailable';
      platform: NativePlatform;
      message: string;
    };

export function detectNativeScreenTimePlatform(): NativePlatform {
  if (typeof window === 'undefined') return 'web';
  if (window.PathAndroidScreenTime) return 'android';
  if (window.webkit?.messageHandlers?.pathScreenTime) return 'ios';
  return 'web';
}

export function openAndroidUsageSettings(): boolean {
  if (typeof window === 'undefined' || !window.PathAndroidScreenTime) return false;
  window.PathAndroidScreenTime.openUsageAccessSettings();
  return true;
}

export function checkAndroidUsageAccess(): boolean {
  if (typeof window === 'undefined' || !window.PathAndroidScreenTime) return false;
  return window.PathAndroidScreenTime.hasUsageAccess();
}

export async function requestScreenTimeAccess(): Promise<ScreenTimeCheckResult> {
  const platform = detectNativeScreenTimePlatform();

  if (platform === 'android' && window.PathAndroidScreenTime) {
    const bridge = window.PathAndroidScreenTime;
    if (!bridge.hasUsageAccess()) {
      return {
        status: 'needs_settings',
        platform: 'android',
        message:
          "PATH needs Android's Usage Access permission to calculate your real 7-day daily average. Open Settings, turn on Usage Access for PATH, and return here.",
      };
    }

    try {
      const raw = JSON.parse(bridge.getSevenDayAverage()) as {
        status?: string;
        dailyAverageMinutes?: number;
        period?: string;
      };

      if (
        raw.status === 'granted' &&
        typeof raw.dailyAverageMinutes === 'number' &&
        Number.isFinite(raw.dailyAverageMinutes)
      ) {
        return {
          status: 'granted',
          platform: 'android',
          dailyAverageMinutes: Math.max(0, Math.min(1440, Math.round(raw.dailyAverageMinutes))),
          period: typeof raw.period === 'string' && raw.period.trim() ? raw.period.trim() : 'Previous 7 days',
        };
      }

      if (raw.status === 'insufficient_data') {
        return {
          status: 'insufficient_data',
          platform: 'android',
          period: typeof raw.period === 'string' ? raw.period : 'Previous 7 days',
          message:
            'Your device does not have enough foreground usage history yet. You can skip this step and check again later.',
        };
      }

      return {
        status: 'denied',
        platform: 'android',
        message: 'Usage Access was not granted. You can skip this step and continue without screen-time stats.',
      };
    } catch {
      return {
        status: 'unavailable',
        platform: 'android',
        message: 'We could not read screen-time statistics from this device right now.',
      };
    }
  }

  if (platform === 'ios' && window.webkit?.messageHandlers?.pathScreenTime) {
    const handler = window.webkit.messageHandlers.pathScreenTime;
    return new Promise<ScreenTimeCheckResult>((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('path-ios-screen-time', onResponse);
        resolve({
          status: 'unavailable',
          platform: 'ios',
          message: 'Screen Time authorization timed out. You can skip this step and try again later.',
        });
      }, 15000);

      const onResponse = (event: Event) => {
        window.clearTimeout(timeout);
        window.removeEventListener('path-ios-screen-time', onResponse);
        const detail = (event as CustomEvent<{
          status?: string;
          dailyAverageMinutes?: number;
          period?: string;
          message?: string;
        }>).detail;

        if (detail?.status === 'granted_extension_only') {
          resolve({
            status: 'granted_extension_only',
            platform: 'ios',
            period: detail.period || 'Previous 7 days',
            message:
              detail.message ||
              "Screen Time access is enabled. Because of Apple's privacy protections, raw totals are shown directly inside Apple's native Screen Time report rather than shared with this screen.",
          });
          return;
        }

        if (detail?.status === 'denied') {
          resolve({
            status: 'denied',
            platform: 'ios',
            message:
              'Screen Time authorization was declined. You can skip this step and continue without screen-time stats.',
          });
          return;
        }

        resolve({
          status: 'unavailable',
          platform: 'ios',
          message:
            'Automatic Screen Time reporting is not yet available on this iPhone build. You can skip this step for now.',
        });
      };

      window.addEventListener('path-ios-screen-time', onResponse);
      handler.postMessage({ action: 'requestAuthorization' });
    });
  }

  return {
    status: 'unavailable',
    platform: 'web',
    message:
      'Genuine screen-time tracking is not yet supported in a web browser. When you open PATH on Android (with Usage Access) or iPhone (with Screen Time), PATH will read your real 7-day daily average here. No estimated or sample numbers are substituted.',
  };
}
