import type {
  AppRestrictionConfig,
  LockPermissionStatus,
  RestrictionRuntimeResult,
} from './pathLockTypes';
import { MANAGED_APPS } from './pathLockTypes';

/**
 * Honest native bridge contract for PATH LOCK.
 *
 * - On iOS (WKWebView with `pathLock` handler): connects to FamilyControls,
 *   ManagedSettings, and DeviceActivity authorization and shields.
 * - On Android (WebView with `PathAndroidLock` bridge): connects to
 *   explicitly consented, Play-policy-compliant app restriction APIs.
 * - In standard web browsers: honestly reports `unsupported` rather than
 *   fabricating permissions or pretending apps are blocked.
 */

interface AndroidLockBridge {
  getPermissionStatus: () => string;
  requestPermissions: () => string;
  openSettings: () => void;
  getSupportedCapabilities: () => string;
  applyRestrictions: (payloadJson: string) => string;
  deactivateRestrictions: () => string;
}

interface IOSLockMessageHandler {
  postMessage: (message: { action: string; payload?: unknown }) => void;
}

declare global {
  interface Window {
    PathAndroidLock?: AndroidLockBridge;
  }
}

function getIOSLockHandler(): IOSLockMessageHandler | null {
  if (typeof window === 'undefined') return null;
  const wk = (window as unknown as {
    webkit?: { messageHandlers?: { pathLock?: IOSLockMessageHandler } };
  }).webkit;
  return wk?.messageHandlers?.pathLock ?? null;
}

export type PathLockPlatform = 'android' | 'ios' | 'web';

export interface PlatformCapabilities {
  platform: PathLockPlatform;
  supportsFullAppBlocking: boolean;
  supportsSelectiveInAppBlocking: boolean;
  summary: string;
}

export interface LockActionResult {
  permissionStatus: LockPermissionStatus;
  activatedCount: number;
  results: RestrictionRuntimeResult[];
  overallStatus: 'active' | 'permission_required' | 'unsupported' | 'failed';
  message: string;
}

export function detectPathLockPlatform(): PathLockPlatform {
  if (typeof window === 'undefined') return 'web';
  if (window.PathAndroidLock) return 'android';
  if (getIOSLockHandler()) return 'ios';
  return 'web';
}

export function getPlatformCapabilities(): PlatformCapabilities {
  const platform = detectPathLockPlatform();

  if (platform === 'ios' && getIOSLockHandler()) {
    return {
      platform: 'ios',
      supportsFullAppBlocking: true,
      supportsSelectiveInAppBlocking: false,
      summary:
        'Connected to iPhone Screen Time frameworks (FamilyControls / ManagedSettings). Full-app shields are supported once authorized; selective blocking inside third-party apps like Instagram Reels or YouTube Shorts is restricted by iOS.',
    };
  }

  if (platform === 'android' && window.PathAndroidLock) {
    let selective = false;
    try {
      const parsed = JSON.parse(window.PathAndroidLock.getSupportedCapabilities()) as {
        supportsSelectiveInAppBlocking?: boolean;
      };
      selective = Boolean(parsed.supportsSelectiveInAppBlocking);
    } catch {
      selective = false;
    }
    return {
      platform: 'android',
      supportsFullAppBlocking: true,
      supportsSelectiveInAppBlocking: selective,
      summary: selective
        ? 'Connected to Android restriction controls with explicit user consent.'
        : 'Connected to Android app-level controls. Selective blocking of individual screens inside third-party apps is unavailable without dedicated platform support.',
    };
  }

  return {
    platform: 'web',
    supportsFullAppBlocking: false,
    supportsSelectiveInAppBlocking: false,
    summary:
      'Running in a web browser. Native app blocking requires the Android or iPhone PATH app with OS permissions. Your restriction preferences are saved safely for when you open PATH on mobile.',
  };
}

function buildHonestPreviewResults(
  configs: AppRestrictionConfig[],
  statusForEnabled: 'permission_required' | 'unsupported',
  reason: string,
): RestrictionRuntimeResult[] {
  const results: RestrictionRuntimeResult[] = [];
  for (const cfg of configs) {
    const app = MANAGED_APPS.find((a) => a.id === cfg.appId);
    if (!app) continue;
    if (cfg.keepAllowed) {
      results.push({
        appId: app.id,
        label: `${app.name} — Allowed`,
        status: 'configured',
        reason: 'Kept accessible for essential communication.',
      });
      continue;
    }
    if (!cfg.enabled) continue;

    if (cfg.mode === 'full_app') {
      results.push({
        appId: app.id,
        label: `${app.name} — Full app`,
        status: statusForEnabled,
        reason,
      });
    } else {
      for (const featId of cfg.blockedFeatures) {
        const feat = app.features.find((f) => f.id === featId);
        if (!feat) continue;
        results.push({
          appId: app.id,
          featureId: feat.id,
          label: `${app.name} ${feat.label}`,
          status: 'unsupported',
          reason:
            statusForEnabled === 'unsupported'
              ? 'Not supported in a web browser. Selective in-app blocking also depends on OS support on mobile.'
              : feat.osSupportNote,
        });
      }
    }
  }
  return results;
}

export async function requestPathLockPermissions(): Promise<{
  status: LockPermissionStatus;
  message: string;
}> {
  const platform = detectPathLockPlatform();

  if (platform === 'android' && window.PathAndroidLock) {
    try {
      const raw = JSON.parse(window.PathAndroidLock.requestPermissions()) as {
        status?: string;
        message?: string;
      };
      if (raw.status === 'granted') {
        return {
          status: 'granted',
          message: 'Android restriction permissions are active for PATH LOCK.',
        };
      }
      if (raw.status === 'needs_settings') {
        return {
          status: 'needs_settings',
          message:
            raw.message ||
            'Please open Android Settings to review and grant the requested permission for PATH LOCK.',
        };
      }
      return {
        status: 'denied',
        message:
          raw.message ||
          'Permission was not granted. PATH LOCK cannot apply restrictions until permission is enabled.',
      };
    } catch {
      return {
        status: 'unavailable',
        message: 'Could not check Android permissions right now.',
      };
    }
  }

  const iosHandler = platform === 'ios' ? getIOSLockHandler() : null;
  if (iosHandler) {
    return new Promise((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('path-ios-lock-permission', onEvent);
        resolve({
          status: 'unavailable',
          message: 'iPhone Screen Time permission request timed out.',
        });
      }, 15000);

      const onEvent = (event: Event) => {
        window.clearTimeout(timeout);
        window.removeEventListener('path-ios-lock-permission', onEvent);
        const detail = (event as CustomEvent<{ status?: string; message?: string }>).detail;
        if (detail?.status === 'granted') {
          resolve({
            status: 'granted',
            message: 'Apple FamilyControls authorization granted.',
          });
          return;
        }
        resolve({
          status: detail?.status === 'denied' ? 'denied' : 'unavailable',
          message:
            detail?.message ||
            'Screen Time authorization was not granted on this iPhone.',
        });
      };

      window.addEventListener('path-ios-lock-permission', onEvent);
      iosHandler.postMessage({ action: 'requestPermissions' });
    });
  }

  return {
    status: 'unavailable',
    message:
      'OS restriction permissions are only available inside the native Android or iPhone PATH app, not in a web browser.',
  };
}

export function openNativeLockSettings(): boolean {
  if (typeof window === 'undefined' || !window.PathAndroidLock) return false;
  window.PathAndroidLock.openSettings();
  return true;
}

export async function applyPathLockRestrictions(
  configs: AppRestrictionConfig[],
): Promise<LockActionResult> {
  const platform = detectPathLockPlatform();
  const activeConfigs = configs.filter((c) => c.enabled && !c.keepAllowed);

  if (activeConfigs.length === 0) {
    return {
      permissionStatus: platform === 'web' ? 'unavailable' : 'not_requested',
      activatedCount: 0,
      results: [],
      overallStatus: 'failed',
      message: 'Select at least one app or feature restriction before activating PATH LOCK.',
    };
  }

  if (platform === 'android' && window.PathAndroidLock) {
    try {
      const permRaw = window.PathAndroidLock.getPermissionStatus();
      if (permRaw !== 'granted') {
        return {
          permissionStatus: permRaw === 'needs_settings' ? 'needs_settings' : 'denied',
          activatedCount: 0,
          results: buildHonestPreviewResults(
            configs,
            'permission_required',
            'Required Android permission has not been granted yet.',
          ),
          overallStatus: 'permission_required',
          message:
            'Grant the required Android permission first before PATH LOCK can restrict selected apps.',
        };
      }

      const raw = JSON.parse(
        window.PathAndroidLock.applyRestrictions(JSON.stringify({ restrictions: activeConfigs })),
      ) as {
        results?: RestrictionRuntimeResult[];
        message?: string;
      };

      const results = Array.isArray(raw.results) ? raw.results : [];
      const activatedCount = results.filter((r) => r.status === 'active').length;

      if (activatedCount === 0) {
        return {
          permissionStatus: 'granted',
          activatedCount: 0,
          results:
            results.length > 0
              ? results
              : buildHonestPreviewResults(
                  configs,
                  'unsupported',
                  'No selected restrictions could be enforced by this Android device.',
                ),
          overallStatus: 'failed',
          message:
            raw.message ||
            'None of the selected restrictions could be applied on this device.',
        };
      }

      return {
        permissionStatus: 'granted',
        activatedCount,
        results,
        overallStatus: 'active',
        message: "You're in control. Stay focused.",
      };
    } catch {
      return {
        permissionStatus: 'unavailable',
        activatedCount: 0,
        results: buildHonestPreviewResults(
          configs,
          'unsupported',
          'Could not communicate with Android restriction controls.',
        ),
        overallStatus: 'failed',
        message: 'PATH LOCK could not apply restrictions right now.',
      };
    }
  }

  const iosHandler = platform === 'ios' ? getIOSLockHandler() : null;
  if (iosHandler) {
    return new Promise((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('path-ios-lock-apply', onEvent);
        resolve({
          permissionStatus: 'unavailable',
          activatedCount: 0,
          results: [],
          overallStatus: 'failed',
          message: 'Timed out waiting for iPhone Screen Time controls.',
        });
      }, 15000);

      const onEvent = (event: Event) => {
        window.clearTimeout(timeout);
        window.removeEventListener('path-ios-lock-apply', onEvent);
        const detail = (event as CustomEvent<{
          permissionStatus?: LockPermissionStatus;
          results?: RestrictionRuntimeResult[];
          message?: string;
        }>).detail;
        const results = Array.isArray(detail?.results) ? detail.results : [];
        const activatedCount = results.filter((r) => r.status === 'active').length;
        const perm = detail?.permissionStatus ?? 'unavailable';

        if (perm !== 'granted') {
          resolve({
            permissionStatus: perm,
            activatedCount: 0,
            results: buildHonestPreviewResults(
              configs,
              'permission_required',
              'Apple FamilyControls authorization is required.',
            ),
            overallStatus: 'permission_required',
            message:
              detail?.message ||
              'Authorize Screen Time in iOS Settings before activating PATH LOCK.',
          });
          return;
        }

        if (activatedCount === 0) {
          resolve({
            permissionStatus: 'granted',
            activatedCount: 0,
            results,
            overallStatus: 'failed',
            message:
              detail?.message ||
              'Selective in-app controls are unavailable on iOS. Choose Full App Restriction to apply a Screen Time shield.',
          });
          return;
        }

        resolve({
          permissionStatus: 'granted',
          activatedCount,
          results,
          overallStatus: 'active',
          message: "You're in control. Stay focused.",
        });
      };

      window.addEventListener('path-ios-lock-apply', onEvent);
      iosHandler.postMessage({
        action: 'applyRestrictions',
        payload: { restrictions: activeConfigs },
      });
    });
  }

  // Standard web browser: NEVER pretend restrictions are active
  return {
    permissionStatus: 'unavailable',
    activatedCount: 0,
    results: buildHonestPreviewResults(
      configs,
      'unsupported',
      'App blocking requires the native Android or iPhone PATH app. Your configuration is saved.',
    ),
    overallStatus: 'unsupported',
    message:
      'PATH LOCK cannot block apps inside a web browser. Your restrictions are saved—open PATH on Android or iPhone with OS permissions to enforce them.',
  };
}

export async function deactivatePathLockRestrictions(): Promise<{
  ok: boolean;
  message: string;
}> {
  const platform = detectPathLockPlatform();

  if (platform === 'android' && window.PathAndroidLock) {
    try {
      const raw = JSON.parse(window.PathAndroidLock.deactivateRestrictions()) as {
        ok?: boolean;
        message?: string;
      };
      return {
        ok: Boolean(raw.ok),
        message: raw.message || 'PATH LOCK restrictions have been turned off.',
      };
    } catch {
      return {
        ok: false,
        message: 'Could not release Android restrictions automatically. Check Android Settings.',
      };
    }
  }

  const iosHandler = platform === 'ios' ? getIOSLockHandler() : null;
  if (iosHandler) {
    return new Promise((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('path-ios-lock-deactivate', onEvent);
        resolve({
          ok: false,
          message: 'Timed out turning off iPhone Screen Time shields.',
        });
      }, 15000);

      const onEvent = (event: Event) => {
        window.clearTimeout(timeout);
        window.removeEventListener('path-ios-lock-deactivate', onEvent);
        const detail = (event as CustomEvent<{ ok?: boolean; message?: string }>).detail;
        resolve({
          ok: Boolean(detail?.ok),
          message: detail?.message || 'PATH LOCK shields have been removed.',
        });
      };

      window.addEventListener('path-ios-lock-deactivate', onEvent);
      iosHandler.postMessage({
        action: 'deactivateRestrictions',
      });
    });
  }

  return {
    ok: true,
    message: 'Session cleared. No OS-level app restrictions were active in this browser.',
  };
}
