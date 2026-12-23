import { useEffect, useState } from 'react';
import { FriendsSection } from './FriendsSection';
import { LeaderboardsSection } from './LeaderboardsSection';
import { ClassroomsHub } from '../classrooms/ClassroomsHub';
import { PathChallengesSection } from '../challenges/PathChallengesSection';
import type { PublicUser } from '../../lib/authApi';
import { fetchMyGroups } from '../../lib/socialApi';
import type { GroupSummary } from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';

export type CommunitySection = 'classrooms' | 'challenges' | 'friends' | 'leaderboards';

export interface CommunityNavRequest {
  id: string;
  section: CommunitySection;
  classroomId?: string | null;
  classroomTab?: 'chat' | 'homework' | 'exams' | 'members' | 'leaderboard' | null;
  itemId?: string | null;
}

interface GroupsHubProps {
  user: PublicUser;
  onUserUpdated: (user: PublicUser) => void;
  navRequest?: CommunityNavRequest | null;
  onNavRequestConsumed?: () => void;
}

export function GroupsHub({
  user,
  onUserUpdated,
  navRequest = null,
  onNavRequestConsumed,
}: GroupsHubProps) {
  const { tx } = useLanguage();
  const [section, setSection] = useState<CommunitySection>('classrooms');
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [deepLinkClassroomId, setDeepLinkClassroomId] = useState<string | null>(null);
  const [deepLinkClassroomTab, setDeepLinkClassroomTab] = useState<
    'chat' | 'homework' | 'exams' | 'members' | 'leaderboard' | null
  >(null);
  const [deepLinkChallengeId, setDeepLinkChallengeId] = useState<string | null>(null);

  // Load any existing legacy groups silently strictly so the Group leaderboard category still works
  useEffect(() => {
    let cancelled = false;
    void fetchMyGroups().then((res) => {
      if (!cancelled && res.ok) {
        setGroups(res.groups);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Honor deep-link navigation triggered from Notification Centre or push notifications
  useEffect(() => {
    if (!navRequest) return;
    setSection(navRequest.section);
    if (navRequest.section === 'classrooms' && navRequest.classroomId) {
      setDeepLinkClassroomId(navRequest.classroomId);
      setDeepLinkClassroomTab(navRequest.classroomTab ?? null);
    } else if (navRequest.section === 'challenges' && navRequest.itemId) {
      setDeepLinkChallengeId(navRequest.itemId);
    }
    onNavRequestConsumed?.();
  }, [navRequest, onNavRequestConsumed]);

  return (
    <main className="animate-screen-enter relative z-10 flex-1 w-full max-w-[680px] mx-auto px-5 sm:px-8 pt-4 pb-[calc(116px+env(safe-area-inset-bottom))] space-y-6">
      {/* Main header */}
      <div className="space-y-1">
        <h1 className="font-display font-bold text-[clamp(1.85rem,6vw,2.25rem)] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
          {tx('Community', 'المجتمع')}
        </h1>
        <p className="text-[15px] text-[#9A9A9A]">{tx('Achieve more together.', 'ننجز أكثر معًا.')}</p>
      </div>

      {/* Exactly four tabs: Classrooms, Challenges, Friends, Leaderboards */}
      <div
        role="tablist"
        aria-label={tx('Student Community sections', 'أقسام مجتمع الطلاب')}
        className="grid grid-cols-4 gap-1 p-1 rounded-2xl bg-[#121212] border border-[#222222]"
      >
        {(
          [
            { id: 'classrooms', label: tx('Classrooms', 'الفصول') },
            { id: 'challenges', label: tx('Challenges', 'التحديات') },
            { id: 'friends', label: tx('Friends', 'الأصدقاء') },
            { id: 'leaderboards', label: tx('Leaderboards', 'التصنيفات') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            onClick={() => setSection(item.id)}
            className={`min-h-[42px] px-1 sm:px-2 rounded-xl text-[10.5px] sm:text-[12.5px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
              section === item.id
                ? 'bg-[#FFD600] text-black'
                : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {section === 'classrooms' && (
        <ClassroomsHub
          user={user}
          initialClassroomId={deepLinkClassroomId}
          initialDetailTab={deepLinkClassroomTab}
          onInitialNavigationConsumed={() => {
            setDeepLinkClassroomId(null);
            setDeepLinkClassroomTab(null);
          }}
        />
      )}

      {section === 'challenges' && (
        <PathChallengesSection
          highlightedChallengeId={deepLinkChallengeId}
          onHighlightConsumed={() => setDeepLinkChallengeId(null)}
        />
      )}

      {section === 'friends' && (
        <FriendsSection user={user} onUserUpdated={onUserUpdated} />
      )}

      {section === 'leaderboards' && (
        <LeaderboardsSection
          user={user}
          groups={groups}
          onUserUpdated={onUserUpdated}
        />
      )}
    </main>
  );
}
