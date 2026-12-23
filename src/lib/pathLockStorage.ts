import {
  MANAGED_APPS,
  createDefaultPersistedState,
} from './pathLockTypes';
import type { PathLockPersistedState } from './pathLockTypes';

function getStorageKey(userId: string): string {
  return `path_lock_state_v1_${userId}`;
}

export function loadPathLockState(userId: string): PathLockPersistedState {
  const defaults = createDefaultPersistedState();
  if (typeof window === 'undefined') return defaults;

  try {
    const raw = window.localStorage.getItem(getStorageKey(userId));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PathLockPersistedState>;
    if (!parsed || parsed.version !== 1) return defaults;

    const mergedApps = { ...defaults.selectedApps };
    if (parsed.selectedApps && typeof parsed.selectedApps === 'object') {
      for (const app of MANAGED_APPS) {
        const stored = parsed.selectedApps[app.id];
        if (!stored || typeof stored !== 'object') continue;
        const validFeatureIds = new Set(app.features.map((f) => f.id));
        const blockedFeatures = Array.isArray(stored.blockedFeatures)
          ? stored.blockedFeatures.filter((id): id is string => validFeatureIds.has(id))
          : mergedApps[app.id].blockedFeatures;
        mergedApps[app.id] = {
          appId: app.id,
          enabled: Boolean(stored.enabled),
          mode:
            stored.mode === 'full_app' || (stored.mode === 'selective' && app.allowSelective)
              ? stored.mode
              : app.defaultMode,
          blockedFeatures,
          keepAllowed: Boolean(stored.keepAllowed),
        };
      }
    }

    const allowedAppIds = Array.isArray(parsed.allowedAppIds)
      ? parsed.allowedAppIds.filter((id): id is string => typeof id === 'string')
      : defaults.allowedAppIds;

    const allowedStatuses = new Set([
      'ready',
      'active',
      'permission_required',
      'unsupported',
      'failed',
    ]);
    const lockStatus =
      typeof parsed.lockStatus === 'string' && allowedStatuses.has(parsed.lockStatus)
        ? (parsed.lockStatus as PathLockPersistedState['lockStatus'])
        : 'ready';

    return {
      version: 1,
      selectedApps: mergedApps,
      allowedAppIds,
      lockStatus,
      permissionStatus: parsed.permissionStatus ?? 'not_requested',
      lastActivationAt:
        typeof parsed.lastActivationAt === 'string' ? parsed.lastActivationAt : null,
      lastActivationMessage:
        typeof parsed.lastActivationMessage === 'string'
          ? parsed.lastActivationMessage
          : null,
      lastDeactivationAt:
        typeof parsed.lastDeactivationAt === 'string' ? parsed.lastDeactivationAt : null,
      runtimeResults: Array.isArray(parsed.runtimeResults) ? parsed.runtimeResults : [],
      deactivationSettings: {
        requireExactParagraph: true,
        countdownSeconds: 10,
      },
    };
  } catch {
    return defaults;
  }
}

export function savePathLockState(
  userId: string,
  state: PathLockPersistedState,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getStorageKey(userId), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
