export type PersonalGoalId =
  | 'reduce_scrolling'
  | 'study_teaching_productivity'
  | 'focus_concentration'
  | 'better_habits'
  | 'time_management'
  | 'all';

export type DiscoverySourceId =
  | 'friend_family'
  | 'instagram'
  | 'tiktok'
  | 'youtube'
  | 'facebook'
  | 'search_engine'
  | 'school_work'
  | 'app_store'
  | 'online_ad'
  | 'influencer'
  | 'website_article'
  | 'other'
  | 'skipped';

export type ScreenTimePermissionStatus =
  | 'not_requested'
  | 'granted'
  | 'denied'
  | 'unavailable'
  | 'skipped';

export type PersonalizationStep =
  | 'q1'
  | 'language'
  | 'q2'
  | 'q3'
  | 'q4'
  | 'screen_time_intro'
  | 'complete';

export const INDIVIDUAL_GOAL_IDS: PersonalGoalId[] = [
  'reduce_scrolling',
  'study_teaching_productivity',
  'focus_concentration',
  'better_habits',
  'time_management',
];

export const PERSONAL_GOAL_LABELS: Record<PersonalGoalId, string> = {
  reduce_scrolling: 'Reduce phone addiction and scrolling.',
  study_teaching_productivity: 'Improve studying or teaching productivity.',
  focus_concentration: 'Improve focus and concentration.',
  better_habits: 'Build better daily habits.',
  time_management: 'Manage my time better.',
  all: 'All of the above.',
};

export const DISCOVERY_SOURCE_LABELS: Record<DiscoverySourceId, string> = {
  friend_family: 'Friend or family.',
  instagram: 'Instagram.',
  tiktok: 'TikTok.',
  youtube: 'YouTube.',
  facebook: 'Facebook.',
  search_engine: 'Google or another search engine.',
  school_work: 'School, university or workplace.',
  app_store: 'App Store or Google Play.',
  online_ad: 'Online advertisement.',
  influencer: 'Influencer or content creator.',
  website_article: 'Website, blog or article.',
  other: 'Other.',
  skipped: 'Skipped',
};

export function formatDuration(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;

  if (hours === 0) {
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }
  if (minutes === 0) {
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

export function formatCompactDuration(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function getScreenTimeComparison(
  estimatedMinutes: number,
  actualMinutes: number,
): {
  kind: 'higher' | 'lower' | 'close';
  title: string;
  message: string;
} {
  const diff = actualMinutes - estimatedMinutes;

  // Within ±30 minutes counts as a close estimate
  if (Math.abs(diff) <= 30) {
    return {
      kind: 'close',
      title: 'Your estimate was close!',
      message:
        "You're already aware of how you spend your time. That's an important first step. PATH is here to help you make even more intentional choices.",
    };
  }

  if (diff > 30) {
    return {
      kind: 'higher',
      title: 'A little more than you thought?',
      message:
        "Don't worry. There's no judgment here. We'll help you take back control of your time, one step at a time.",
    };
  }

  return {
    kind: 'lower',
    title: 'Good news!',
    message:
      "You're spending less time on your phone than you thought. That's a great starting point. Let's keep building on that and make even more room for what matters.",
  };
}
