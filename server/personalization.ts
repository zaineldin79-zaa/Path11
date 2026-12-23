export const PERSONAL_GOAL_IDS = [
  'reduce_scrolling',
  'study_teaching_productivity',
  'focus_concentration',
  'better_habits',
  'time_management',
  'all',
] as const;

export type PersonalGoalId = (typeof PERSONAL_GOAL_IDS)[number];

const INDIVIDUAL_GOAL_IDS: PersonalGoalId[] = [
  'reduce_scrolling',
  'study_teaching_productivity',
  'focus_concentration',
  'better_habits',
  'time_management',
];

const PERSONAL_GOAL_SET = new Set<string>(PERSONAL_GOAL_IDS);

export const DISCOVERY_SOURCE_IDS = [
  'friend_family',
  'instagram',
  'tiktok',
  'youtube',
  'facebook',
  'search_engine',
  'school_work',
  'app_store',
  'online_ad',
  'influencer',
  'website_article',
  'other',
  'skipped',
] as const;

export type DiscoverySourceId = (typeof DISCOVERY_SOURCE_IDS)[number];

const DISCOVERY_SOURCE_SET = new Set<string>(DISCOVERY_SOURCE_IDS);

export const SCREEN_TIME_PERMISSION_STATUSES = [
  'not_requested',
  'granted',
  'denied',
  'unavailable',
  'skipped',
] as const;

export type ScreenTimePermissionStatus = (typeof SCREEN_TIME_PERMISSION_STATUSES)[number];

const SCREEN_TIME_PERMISSION_SET = new Set<string>(SCREEN_TIME_PERMISSION_STATUSES);

export const PERSONALIZATION_STEPS = [
  'language',
  'q1',
  'q2',
  'q3',
  'q4',
  'screen_time_intro',
  'complete',
] as const;

export type PersonalizationStep = (typeof PERSONALIZATION_STEPS)[number];

const STEP_RANK: Record<PersonalizationStep, number> = {
  language: 1,
  q1: 2,
  q2: 3,
  q3: 4,
  q4: 5,
  screen_time_intro: 6,
  complete: 7,
};

export function advanceStep(
  current: PersonalizationStep,
  next: PersonalizationStep,
): PersonalizationStep {
  return STEP_RANK[next] > STEP_RANK[current] ? next : current;
}

export function validatePersonalGoals(
  raw: unknown,
): { ok: true; value: PersonalGoalId[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Please select at least one goal.' };
  }

  const unique = new Set<PersonalGoalId>();
  for (const item of raw) {
    if (typeof item !== 'string' || !PERSONAL_GOAL_SET.has(item)) {
      return { ok: false, error: 'One or more selected goals are not valid.' };
    }
    unique.add(item as PersonalGoalId);
  }

  if (unique.size === 0) {
    return { ok: false, error: 'Please select at least one goal.' };
  }

  // Enforce consistency: selecting "all" includes every individual goal
  if (unique.has('all')) {
    for (const id of INDIVIDUAL_GOAL_IDS) {
      unique.add(id);
    }
  }

  return { ok: true, value: Array.from(unique) };
}

export function validateDiscoverySource(
  raw: unknown,
): { ok: true; value: DiscoverySourceId } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !DISCOVERY_SOURCE_SET.has(raw)) {
    return { ok: false, error: 'Please choose a valid option or skip.' };
  }
  return { ok: true, value: raw as DiscoverySourceId };
}

export function validateEstimatedMinutes(
  raw: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    return { ok: false, error: 'Please select a valid screen-time estimate.' };
  }
  if (raw < 0 || raw > 1440 || raw % 30 !== 0) {
    return {
      ok: false,
      error: 'Estimate must be between 0 and 24 hours in 30-minute increments.',
    };
  }
  return { ok: true, value: raw };
}

export function validateScreenTimeResult(raw: Record<string, unknown> | undefined):
  | {
      ok: true;
      value: {
        permissionStatus: ScreenTimePermissionStatus;
        actualScreenTimeMinutes: number | null;
        period: string | null;
        complete: boolean;
      };
    }
  | { ok: false; error: string } {
  const status = raw?.permissionStatus;
  if (
    typeof status !== 'string' ||
    !SCREEN_TIME_PERMISSION_SET.has(status) ||
    status === 'not_requested'
  ) {
    return { ok: false, error: 'Invalid screen-time permission status.' };
  }

  const complete = Boolean(raw?.complete);
  let actualScreenTimeMinutes: number | null = null;
  let period: string | null = null;

  if (status === 'granted') {
    const rawMinutes = raw?.actualScreenTimeMinutes;
    if (rawMinutes !== null && rawMinutes !== undefined) {
      if (
        typeof rawMinutes !== 'number' ||
        !Number.isFinite(rawMinutes) ||
        !Number.isInteger(rawMinutes) ||
        rawMinutes < 0 ||
        rawMinutes > 1440
      ) {
        return {
          ok: false,
          error: 'Actual daily average must be between 0 and 24 hours.',
        };
      }
      actualScreenTimeMinutes = rawMinutes;
    }

    const rawPeriod = raw?.period;
    if (typeof rawPeriod === 'string') {
      const cleaned = rawPeriod.trim().slice(0, 64);
      period = cleaned.length > 0 ? cleaned : null;
    } else if (actualScreenTimeMinutes !== null) {
      period = 'Previous 7 days';
    }
  }

  return {
    ok: true,
    value: {
      permissionStatus: status as ScreenTimePermissionStatus,
      actualScreenTimeMinutes,
      period,
      complete,
    },
  };
}

export function parseStoredGoals(raw: string | null): PersonalGoalId[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: PersonalGoalId[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && PERSONAL_GOAL_SET.has(item)) {
        result.push(item as PersonalGoalId);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function parseStoredDiscoverySource(raw: string | null): DiscoverySourceId | null {
  if (raw && DISCOVERY_SOURCE_SET.has(raw)) {
    return raw as DiscoverySourceId;
  }
  return null;
}

export function parseStoredPermissionStatus(raw: string | null): ScreenTimePermissionStatus {
  if (raw && SCREEN_TIME_PERMISSION_SET.has(raw)) {
    return raw as ScreenTimePermissionStatus;
  }
  return 'not_requested';
}

export function parseStoredStep(raw: {
  user_type: string | null;
  personal_goals_json: string | null;
  discovery_source: string | null;
  estimated_screen_time_minutes: number | null;
  personalization_step: string | null;
}): PersonalizationStep {
  if (raw.personalization_step === 'complete') {
    return 'complete';
  }
  if (raw.personalization_step === 'language') return 'language';
  if (!raw.user_type) return 'q1';
  const hasDiscovery = Boolean(parseStoredDiscoverySource(raw.discovery_source));
  // Goals/improvement step (q2) is skipped for all roles
  if (raw.personalization_step === 'q2' || raw.personalization_step === 'q3' || !hasDiscovery) {
    return 'q3';
  }
  // Teachers and Parents skip screen-time steps completely
  if (raw.user_type === 'teacher' || raw.user_type === 'parent') {
    return 'complete';
  }
  if (raw.personalization_step && raw.personalization_step in STEP_RANK) {
    const step = raw.personalization_step as PersonalizationStep;
    if (step === 'q4' || step === 'screen_time_intro') {
      return step;
    }
  }
  if (raw.estimated_screen_time_minutes === null) return 'q4';
  return 'screen_time_intro';
}
