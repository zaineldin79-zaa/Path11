import { useEffect, useState } from 'react';
import { Trophy } from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import type { PublicUser } from '../../lib/authApi';
import {
  fetchFriendsLeaderboard,
  fetchGlobalLeaderboard,
  fetchGroupLeaderboard,
  fetchTopStudentsLeaderboard,
  updatePrivacySettings,
} from '../../lib/socialApi';
import type { GroupSummary, LeaderboardEntry } from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';

type LeaderboardTab = 'top_students' | 'global' | 'friends' | 'group';

interface LeaderboardsSectionProps {
  user: PublicUser;
  groups: GroupSummary[];
  initialGroupId?: string | null;
  onUserUpdated: (user: PublicUser) => void;
}

export function LeaderboardsSection({
  user,
  groups,
  initialGroupId = null,
  onUserUpdated,
}: LeaderboardsSectionProps) {
  const { tx, language } = useLanguage();
  const [tab, setTab] = useState<LeaderboardTab>(initialGroupId ? 'group' : 'top_students');
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    initialGroupId || groups[0]?.id || '',
  );

  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [currentUserEntry, setCurrentUserEntry] = useState<LeaderboardEntry | null>(null);
  const [optedIn, setOptedIn] = useState(Boolean(user.globalLeaderboardVisible));
  const [scoringAvailable, setScoringAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingOptIn, setSavingOptIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialGroupId) {
      setTab('group');
      setSelectedGroupId(initialGroupId);
    }
  }, [initialGroupId]);

  useEffect(() => {
    if (!selectedGroupId && groups.length > 0) {
      setSelectedGroupId(groups[0].id);
    }
  }, [groups, selectedGroupId]);

  const loadLeaderboard = async () => {
    setError(null);
    if (tab === 'group' && !selectedGroupId) {
      setEntries([]);
      setCurrentUserEntry(null);
      setScoringAvailable(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    if (tab === 'top_students') {
      const res = await fetchTopStudentsLeaderboard();
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setScoringAvailable(res.scoringAvailable);
      setEntries(res.entries);
      setCurrentUserEntry(res.currentUserEntry);
    } else if (tab === 'global') {
      const res = await fetchGlobalLeaderboard();
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setOptedIn(res.optedIn);
      setScoringAvailable(res.scoringAvailable);
      setEntries(res.entries);
      setCurrentUserEntry(res.currentUserEntry);
    } else if (tab === 'friends') {
      const res = await fetchFriendsLeaderboard();
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setScoringAvailable(res.scoringAvailable);
      setEntries(res.entries);
      setCurrentUserEntry(res.currentUserEntry);
    } else {
      const res = await fetchGroupLeaderboard(selectedGroupId);
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setScoringAvailable(res.scoringAvailable);
      setEntries(res.entries);
      setCurrentUserEntry(res.currentUserEntry);
    }
  };

  useEffect(() => {
    void loadLeaderboard();
  }, [tab, selectedGroupId]);

  const handleToggleGlobalOptIn = async () => {
    if (savingOptIn) return;
    setSavingOptIn(true);
    setError(null);
    const res = await updatePrivacySettings({
      globalLeaderboardVisible: !optedIn,
    });
    setSavingOptIn(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setOptedIn(Boolean(res.user.globalLeaderboardVisible));
    onUserUpdated(res.user);
    void loadLeaderboard();
  };

  const title =
    tab === 'top_students'
      ? tx('Top Students', 'أفضل الطلاب')
      : tab === 'global'
        ? tx('Global Leaderboard', 'التصنيف العالمي')
        : tab === 'friends'
          ? tx('Friends Leaderboard', 'تصنيف الأصدقاء')
          : tx('Group Leaderboard', 'تصنيف المجموعة');

  return (
    <div className="space-y-5">
      {/* Top Students + existing Global, Friends, and Group leaderboard categories */}
      <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#141414] border border-[#222222]">
        {(
          [
            { id: 'top_students', label: tx('Top Students', 'الأفضل') },
            { id: 'global', label: tx('Global', 'العالمي') },
            { id: 'friends', label: tx('Friends', 'الأصدقاء') },
            { id: 'group', label: tx('Group', 'المجموعة') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-[40px] px-1 rounded-lg text-[11px] sm:text-[12.5px] font-semibold cursor-pointer whitespace-nowrap truncate transition-colors ${
              tab === item.id
                ? 'bg-[#FFD600] text-black'
                : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Header card — prominent trophy treatment for Top Students */}
      {tab === 'top_students' ? (
        <div className="rounded-3xl bg-[#111111] border border-[#FFD600]/35 p-5 flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#1B1606] border border-[#FFD600]/45 flex items-center justify-center shrink-0">
            <Trophy className="w-5 h-5 text-[#FFD600]" strokeWidth={2.1} />
          </div>
          <div className="space-y-1 min-w-0">
            <h2 className="font-display font-bold text-[20px] leading-tight text-white">
              {tx('Top Students', 'أفضل الطلاب')}
            </h2>
            <p className="text-[13px] leading-[1.5] text-[#9A9A9A]">
              {tx(
                'Ranked highest to lowest using real points awarded through marked classroom homework and released exam results.',
                'مرتبون من الأعلى إلى الأدنى وفق النقاط الفعلية الممنوحة من الواجبات المصححة ونتائج الامتحانات المعلنة.',
              )}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <h2 className="font-display font-bold text-[20px] text-white">{title}</h2>
          {!scoringAvailable && (
            <p className="text-[13px] leading-[1.5] text-[#8C8C8C]">
              {language === 'ar' ? (
                <>
                  لم يتم إعداد نظام النقاط في <span className="font-brand-latin">PATH</span> بعد. سيُرتَّب التصنيف تلقائيًا من الأعلى إلى الأدنى فور توفر نقاط فعلية.
                </>
              ) : (
                'PATH scoring has not been configured yet. Rankings will automatically sort highest-first once real score values exist.'
              )}
            </p>
          )}
        </div>
      )}

      {/* Global opt-in control */}
      {tab === 'global' && (
        <div className="flex items-center justify-between gap-4 py-3 border-t border-b border-[#1E1E1E]">
          <div className="min-w-0">
            <p className="text-[14px] font-medium text-white">
              {tx('Show me in Global rankings', 'أظهرني في التصنيف العالمي')}
            </p>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx('Opt in to appear on the Global Leaderboard', 'فعّل الخيار للظهور في لوحة التصنيف العالمي')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            dir="ltr"
            aria-checked={optedIn}
            disabled={savingOptIn}
            onClick={() => void handleToggleGlobalOptIn()}
            className={`relative w-12 h-7 rounded-full shrink-0 transition-colors duration-200 cursor-pointer disabled:opacity-60 ${
              optedIn ? 'bg-[#FFD600]' : 'bg-[#2A2A2A]'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full transition-transform duration-200 ${
                optedIn ? 'translate-x-5 bg-black' : 'translate-x-0 bg-[#9A9A9A]'
              }`}
            />
          </button>
        </div>
      )}

      {/* Group selector when on Group Leaderboard */}
      {tab === 'group' && groups.length > 0 && (
        <div className="space-y-1.5">
          <label htmlFor="leaderboard-group-select" className="text-[12px] text-[#8C8C8C]">
            {tx('Selected group', 'المجموعة المحددة')}
          </label>
          <select
            id="leaderboard-group-select"
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            className="w-full min-h-[48px] px-4 rounded-xl bg-[#141414] border border-[#2A2A2A] text-white text-[14px] focus:outline-none focus:border-[#FFD600]"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Current user ranking highlight */}
      {currentUserEntry && (
        <div className="rounded-2xl bg-[#171406] border border-[#FFD600]/45 px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-8 text-center font-display font-bold text-[15px] text-[#FFD600] tabular-nums shrink-0 path-ltr">
              {currentUserEntry.position !== null ? `#${currentUserEntry.position}` : '—'}
            </span>
            <AvatarBadge
              name={currentUserEntry.displayName}
              imageUrl={currentUserEntry.avatarUrl}
              style="gold"
              size="sm"
              shape="circle"
            />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-white truncate">
                {tx('Your position', 'ترتيبك')} · <span dir="auto">{currentUserEntry.displayName}</span>
              </p>
              <p className="text-[12px] text-[#C8BE88] truncate">
                <span className="path-ltr">@{currentUserEntry.username}</span>
              </p>
            </div>
          </div>
          <span className="text-[14px] font-bold text-[#FFD600] tabular-nums shrink-0">
            {currentUserEntry.score !== null
              ? tab === 'top_students'
                ? `${currentUserEntry.score.toLocaleString('en-US')} ${tx('pts', 'نقطة')}`
                : currentUserEntry.score.toLocaleString('en-US')
              : '—'}
          </span>
        </div>
      )}

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] py-8 text-center">
          {tx('Loading leaderboard…', 'جارٍ تحميل التصنيف…')}
        </p>
      ) : tab === 'group' && groups.length === 0 ? (
        <div className="rounded-2xl bg-[#111111] border border-[#222222] p-6 text-center space-y-1.5">
          <p className="text-[15px] font-medium text-white">
            {tx('No group leaderboards available', 'لا توجد تصنيفات مجموعات متاحة')}
          </p>
          <p className="text-[13px] text-[#8C8C8C]">
            {tx(
              'Existing group leaderboards will appear here automatically if you belong to one.',
              'ستظهر تصنيفات المجموعات الحالية هنا تلقائيًا إذا كنت عضوًا في إحداها.',
            )}
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-2xl bg-[#111111] border border-[#222222] p-6 text-center space-y-1.5">
          <p className="text-[15px] font-medium text-white">
            {tab === 'top_students'
              ? tx('No classroom points awarded yet', 'لم تُمنح نقاط فصول بعد')
              : tab === 'global'
                ? tx('No opted-in rankings yet', 'لا توجد تصنيفات مشتركين بعد')
                : tx('No leaderboard entries yet', 'لا توجد مشاركات في التصنيف بعد')}
          </p>
          <p className="text-[13px] text-[#8C8C8C]">
            {tab === 'top_students'
              ? tx(
                  'Rankings update automatically whenever teachers mark homework or release exam results.',
                  'تتحدث الترتيبات تلقائيًا عندما يصحح المعلمون الواجبات أو يعلنون نتائج الامتحانات.',
                )
              : tab === 'global'
                ? tx(
                    'Turn on the toggle above to opt into the Global Leaderboard.',
                    'فعّل المفتاح أعلاه للانضمام إلى التصنيف العالمي.',
                  )
                : tx(
                    'Add friends to compare progress once scoring launches.',
                    'أضف أصدقاء لمقارنة التقدم فور تفعيل النقاط.',
                  )}
          </p>
        </div>
      ) : (
        <ul className="border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A]">
          {entries.map((entry) => (
            <li
              key={entry.userId}
              className="py-3.5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`w-7 text-center font-display font-bold text-[14px] tabular-nums shrink-0 ${
                    entry.position === 1
                      ? 'text-[#FFD600]'
                      : entry.isCurrentUser
                        ? 'text-white'
                        : 'text-[#8C8C8C]'
                  }`}
                >
                  {entry.position !== null ? entry.position : '—'}
                </span>
                <AvatarBadge
                  name={entry.displayName}
                  imageUrl={entry.avatarUrl}
                  style={entry.isCurrentUser ? 'amber' : 'obsidian'}
                  size="sm"
                  shape="circle"
                />
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-white truncate">
                    <span dir="auto">{entry.displayName}</span>
                    {entry.isCurrentUser ? ` ${tx('(You)', '(أنت)')}` : ''}
                  </p>
                  <p className="text-[12px] text-[#8C8C8C] truncate">
                    <span className="path-ltr">@{entry.username}</span>
                  </p>
                </div>
              </div>

              <span className="text-[14px] font-semibold text-[#D4D4D4] tabular-nums shrink-0">
                {entry.score !== null
                  ? tab === 'top_students'
                    ? `${entry.score.toLocaleString('en-US')} ${tx('pts', 'نقطة')}`
                    : entry.score.toLocaleString('en-US')
                  : '—'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
