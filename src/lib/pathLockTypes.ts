export type RestrictionStatus =
  | 'configured'
  | 'permission_required'
  | 'active'
  | 'unsupported'
  | 'failed';

export type RestrictionMode = 'full_app' | 'selective';

export type LockSessionStatus =
  | 'ready'
  | 'activating'
  | 'active'
  | 'permission_required'
  | 'unsupported'
  | 'failed';

export type LockPermissionStatus =
  | 'not_requested'
  | 'granted'
  | 'denied'
  | 'needs_settings'
  | 'unavailable';

export interface SelectiveFeatureDef {
  id: string;
  label: string;
  description: string;
  recommended: 'block' | 'allow';
  osSupportNote: string;
}

export interface ManagedAppDef {
  id: string;
  name: string;
  category: 'social' | 'video' | 'messaging';
  androidPackage: string;
  defaultMode: RestrictionMode;
  allowFullApp: boolean;
  allowSelective: boolean;
  selectiveLimitationNote: string | null;
  features: SelectiveFeatureDef[];
}

export interface AppRestrictionConfig {
  appId: string;
  enabled: boolean;
  mode: RestrictionMode;
  /** Feature IDs the user wants blocked when mode === 'selective' */
  blockedFeatures: string[];
  /** Explicit allow-list flag for essential communication apps */
  keepAllowed: boolean;
}

export interface RestrictionRuntimeResult {
  appId: string;
  featureId?: string;
  label: string;
  status: RestrictionStatus;
  reason: string;
}

export interface PathLockPersistedState {
  version: 1;
  selectedApps: Record<string, AppRestrictionConfig>;
  allowedAppIds: string[];
  lockStatus: LockSessionStatus;
  permissionStatus: LockPermissionStatus;
  lastActivationAt: string | null;
  lastActivationMessage: string | null;
  lastDeactivationAt: string | null;
  runtimeResults: RestrictionRuntimeResult[];
  deactivationSettings: {
    requireExactParagraph: true;
    countdownSeconds: 10;
  };
}

export const DEACTIVATION_PARAGRAPH =
  'I understand that I am deactivating PATH LOCK. I have chosen to pause my restrictions, and I accept responsibility for how I use my time. I can always return to PATH when I am ready to focus again.';

export const DEACTIVATION_COUNTDOWN_SECONDS = 10;

export const RESTRICTION_STATUS_META: Record<
  RestrictionStatus,
  { label: string; toneClass: string }
> = {
  configured: { label: 'Configured', toneClass: 'text-[#CFCFCF]' },
  permission_required: { label: 'Permission required', toneClass: 'text-[#FFD600]' },
  active: { label: 'Active', toneClass: 'text-[#FFD600]' },
  unsupported: { label: 'Unsupported', toneClass: 'text-[#9A9A9A]' },
  failed: { label: 'Failed', toneClass: 'text-[#FF7A7A]' },
};

export const MANAGED_APPS: ManagedAppDef[] = [
  {
    id: 'instagram',
    name: 'Instagram',
    category: 'social',
    androidPackage: 'com.instagram.android',
    defaultMode: 'selective',
    allowFullApp: true,
    allowSelective: true,
    selectiveLimitationNote:
      'Neither iOS FamilyControls nor standard Android app-restriction APIs allow blocking individual screens inside Instagram. When selective control is unavailable on your device, switch to Full App Restriction.',
    features: [
      {
        id: 'reels',
        label: 'Reels',
        description: 'Block short-form vertical video scrolling.',
        recommended: 'block',
        osSupportNote: 'Requires OS-supported in-app content control (not supported on web or stock iOS Screen Time APIs).',
      },
      {
        id: 'explore',
        label: 'Explore',
        description: 'Block the discovery grid and trending posts.',
        recommended: 'block',
        osSupportNote: 'Requires OS-supported in-app content control.',
      },
      {
        id: 'recommended_feeds',
        label: 'Recommended feeds',
        description: 'Restrict algorithmic suggested posts in your feed.',
        recommended: 'block',
        osSupportNote: 'Requires OS-supported in-app content control.',
      },
      {
        id: 'endless_scrolling',
        label: 'Endless scrolling',
        description: 'Interrupt continuous passive feed scrolling.',
        recommended: 'block',
        osSupportNote: 'Requires OS-supported in-app content control.',
      },
      {
        id: 'direct_messages',
        label: 'Direct messages',
        description: 'Keep personal conversations accessible.',
        recommended: 'allow',
        osSupportNote: 'Preserved automatically where selective restriction is supported.',
      },
      {
        id: 'shared_videos',
        label: 'Videos shared by friends',
        description: 'Keep videos sent directly to you accessible.',
        recommended: 'allow',
        osSupportNote: 'Preserved automatically where selective restriction is supported.',
      },
    ],
  },
  {
    id: 'youtube',
    name: 'YouTube',
    category: 'video',
    androidPackage: 'com.google.android.youtube',
    defaultMode: 'selective',
    allowFullApp: true,
    allowSelective: true,
    selectiveLimitationNote:
      'Standard iOS and Android platform controls restrict YouTube as a whole app rather than hiding Shorts inside it. Use Full App Restriction when selective blocking is unavailable.',
    features: [
      {
        id: 'shorts',
        label: 'Shorts',
        description: 'Block short-form looping videos.',
        recommended: 'block',
        osSupportNote: 'Unavailable through standard web or stock iOS Screen Time shields.',
      },
      {
        id: 'endless_recommendations',
        label: 'Endless recommendations',
        description: 'Restrict autoplay and endless suggested feeds.',
        recommended: 'block',
        osSupportNote: 'Requires platform-supported in-app control.',
      },
      {
        id: 'shared_videos',
        label: 'Directly shared videos',
        description: 'Preserve access to links sent directly by teachers or friends.',
        recommended: 'allow',
        osSupportNote: 'Preserved where selective restriction is supported.',
      },
    ],
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    category: 'social',
    androidPackage: 'com.zhiliaoapp.musically',
    defaultMode: 'selective',
    allowFullApp: true,
    allowSelective: true,
    selectiveLimitationNote:
      'Standard mobile OS APIs cannot separate TikTok’s For You feed from direct messages. Full App Restriction is available as the reliable alternative on supported native builds.',
    features: [
      {
        id: 'for_you',
        label: 'For You feed',
        description: 'Restrict the main algorithmic video feed.',
        recommended: 'block',
        osSupportNote: 'Unavailable without dedicated platform-level in-app support.',
      },
      {
        id: 'endless_recommendations',
        label: 'Endless recommendations',
        description: 'Restrict continuous recommended video loops.',
        recommended: 'block',
        osSupportNote: 'Unavailable without dedicated platform-level in-app support.',
      },
      {
        id: 'communication',
        label: 'Communication',
        description: 'Keep direct messages accessible where possible.',
        recommended: 'allow',
        osSupportNote: 'Preserved where selective restriction is supported.',
      },
    ],
  },
  {
    id: 'messaging',
    name: 'Messaging Apps',
    category: 'messaging',
    androidPackage: 'com.google.android.apps.messaging',
    defaultMode: 'full_app',
    allowFullApp: true,
    allowSelective: false,
    selectiveLimitationNote: null,
    features: [],
  },
];

export function createDefaultPersistedState(): PathLockPersistedState {
  const selectedApps: Record<string, AppRestrictionConfig> = {};
  for (const app of MANAGED_APPS) {
    if (app.category === 'messaging') {
      selectedApps[app.id] = {
        appId: app.id,
        enabled: false,
        mode: 'full_app',
        blockedFeatures: [],
        keepAllowed: true,
      };
    } else {
      selectedApps[app.id] = {
        appId: app.id,
        enabled: true,
        mode: app.defaultMode,
        blockedFeatures: app.features
          .filter((f) => f.recommended === 'block')
          .map((f) => f.id),
        keepAllowed: false,
      };
    }
  }

  return {
    version: 1,
    selectedApps,
    allowedAppIds: ['messaging'],
    lockStatus: 'ready',
    permissionStatus: 'not_requested',
    lastActivationAt: null,
    lastActivationMessage: null,
    lastDeactivationAt: null,
    runtimeResults: [],
    deactivationSettings: {
      requireExactParagraph: true,
      countdownSeconds: 10,
    },
  };
}
