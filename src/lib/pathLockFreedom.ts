import {
  deactivatePathLockRestrictions,
  detectPathLockPlatform,
} from './pathLockBridge';
import { loadPathLockState, savePathLockState } from './pathLockStorage';
import { recordPathLockNotification } from './notificationsApi';

export type FreedomUnlockOutcome =
  | 'unlocked_native'
  | 'os_failed'
  | 'web_browser'
  | 'not_active';

export interface FreedomUnlockResult {
  outcome: FreedomUnlockOutcome;
  message: string;
}

export function formatFreedomExpiryTime(expiresAtIso: string): string {
  const docLang =
    typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'ar'
      : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
        ? 'fr'
        : 'en';
  const locale =
    docLang === 'fr' ? 'fr-FR' : docLang === 'ar' ? 'ar-EG-u-nu-latn' : undefined;
  const ms = Date.parse(expiresAtIso);
  if (Number.isNaN(ms)) return docLang === 'fr' ? '00:00' : '12:00 AM';
  return new Date(ms).toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Honestly releases active PATH LOCK restrictions when Freedom Mode is earned.
 * - Preserves all saved restriction preferences (selectedApps, allowedAppIds, settings).
 * - Never falsely reports apps as unlocked on web browsers or when the OS returns an error.
 * - Never interferes with essential phone functions or emergency access.
 */
export async function deactivatePathLockForFreedomMode(
  userId: string,
): Promise<FreedomUnlockResult> {
  const platform = detectPathLockPlatform();
  const state = loadPathLockState(userId);
  const isCurrentlyActive = state.lockStatus === 'active';

  if (!isCurrentlyActive) {
    if (platform === 'web') {
      return {
        outcome: 'web_browser',
        message:
          'No device-level app blocking is active in a web browser. On Android or iPhone, earning Freedom Mode automatically releases active PATH LOCK restrictions while keeping your saved setup.',
      };
    }
    return {
      outcome: 'not_active',
      message:
        'PATH LOCK was not active, so your apps are already unrestricted. Your saved settings remain preserved.',
    };
  }

  const res = await deactivatePathLockRestrictions();
  const nowIso = new Date().toISOString();

  if (!res.ok) {
    void recordPathLockNotification('restriction_failure');
    return {
      outcome: 'os_failed',
      message:
        res.message ||
        'Your device could not release PATH LOCK restrictions automatically. Please open PATH LOCK or your device Settings to disable them.',
    };
  }

  void recordPathLockNotification('freedom_unlocked');

  // Persist unlocked status while preserving every saved app restriction & setting
  savePathLockState(userId, {
    ...state,
    lockStatus: 'ready',
    runtimeResults: [],
    lastDeactivationAt: nowIso,
    lastActivationMessage:
      'PATH LOCK was automatically paused for Freedom Mode until midnight. Your saved restrictions are preserved.',
  });

  if (platform === 'web') {
    return {
      outcome: 'web_browser',
      message:
        'Freedom Mode paused your PATH LOCK session. Device-level app unlocking requires the native Android or iPhone PATH app.',
    };
  }

  return {
    outcome: 'unlocked_native',
    message:
      platform === 'ios'
        ? 'PATH LOCK Screen Time shields have been removed until midnight. Essential phone functions and emergency access remain available.'
        : 'PATH LOCK restrictions have been lifted until midnight. Essential phone functions and emergency access remain available.',
  };
}
