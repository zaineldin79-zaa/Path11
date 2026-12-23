import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Check,
  Search,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { AvatarBadge } from './AvatarBadge';
import type { PublicUser } from '../../lib/authApi';
import {
  blockUser,
  cancelFriendRequest,
  fetchFriendsData,
  removeFriend,
  respondToFriendRequest,
  searchUsersByUsername,
  sendFriendRequest,
  unblockUser,
  updatePrivacySettings,
} from '../../lib/socialApi';
import type {
  BlockedUserEntry,
  FriendEntry,
  FriendRequestEntry,
  SearchUserResult,
} from '../../lib/socialApi';
import { useLanguage } from '../../lib/languageContext';
import { formatRoleLabel } from '../../lib/i18n';

interface FriendsSectionProps {
  user: PublicUser;
  onUserUpdated: (user: PublicUser) => void;
}

export function FriendsSection({ user, onUserUpdated }: FriendsSectionProps) {
  const { tx, language } = useLanguage();
  const [view, setView] = useState<'list' | 'search'>('list');
  const [friends, setFriends] = useState<FriendEntry[]>([]);
  const [incoming, setIncoming] = useState<FriendRequestEntry[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequestEntry[]>([]);
  const [blocked, setBlocked] = useState<BlockedUserEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchUserResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const [selectedFriend, setSelectedFriend] = useState<FriendEntry | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  const loadFriends = async () => {
    setLoading(true);
    setError(null);
    const res = await fetchFriendsData();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setFriends(res.friends);
    setIncoming(res.incomingRequests);
    setOutgoing(res.outgoingRequests);
    setBlocked(res.blockedUsers);
  };

  useEffect(() => {
    void loadFriends();
  }, []);

  useEffect(() => {
    if (view !== 'search') return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setIsSearching(true);
      setError(null);
      const res = await searchUsersByUsername(trimmed);
      if (cancelled) return;
      setIsSearching(false);
      setHasSearched(true);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSearchResults(res.results);
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, view]);

  const handleSendRequest = async (targetUserId: string) => {
    setBusyId(targetUserId);
    setError(null);
    const res = await sendFriendRequest(targetUserId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSearchResults((prev) =>
      prev.map((r) => (r.id === targetUserId ? { ...r, relationship: 'outgoing' } : r)),
    );
    void loadFriends();
  };

  const handleRespond = async (requestId: string, action: 'accept' | 'decline') => {
    setBusyId(requestId);
    setError(null);
    const res = await respondToFriendRequest(requestId, action);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadFriends();
  };

  const handleCancel = async (requestId: string) => {
    setBusyId(requestId);
    setError(null);
    const res = await cancelFriendRequest(requestId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadFriends();
  };

  const handleRemoveFriend = async (friendId: string) => {
    setBusyId(friendId);
    setError(null);
    const res = await removeFriend(friendId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSelectedFriend(null);
    void loadFriends();
  };

  const handleBlock = async (targetUserId: string) => {
    setBusyId(targetUserId);
    setError(null);
    const res = await blockUser(targetUserId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSelectedFriend(null);
    setSearchResults((prev) => prev.filter((r) => r.id !== targetUserId));
    void loadFriends();
  };

  const handleUnblock = async (targetUserId: string) => {
    setBusyId(targetUserId);
    setError(null);
    const res = await unblockUser(targetUserId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadFriends();
  };

  const handleToggleSearchVisibility = async () => {
    if (savingPrivacy) return;
    setSavingPrivacy(true);
    setError(null);
    const res = await updatePrivacySettings({
      searchVisible: user.searchVisible === false,
    });
    setSavingPrivacy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onUserUpdated(res.user);
  };

  if (view === 'search') {
    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => {
            setView('list');
            setSearchQuery('');
            setSearchResults([]);
            setHasSearched(false);
            setError(null);
          }}
          className="inline-flex items-center gap-2 min-h-[40px] -ms-1 text-[14px] font-medium text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" strokeWidth={2} />
          <span>{tx('Back to Friends', 'العودة إلى الأصدقاء')}</span>
        </button>

        <div className="space-y-1.5">
          <h2 className="font-display font-bold text-[20px] text-white">
            {tx('Add Friend', 'إضافة صديق')}
          </h2>
          <p className="text-[13px] text-[#9A9A9A]">
            {language === 'ar' ? (
              <>
                ابحث عن حسابات <span className="font-brand-latin">PATH</span> المسجّلة عبر اسم المستخدم الفريد.
              </>
            ) : (
              'Search registered PATH accounts by their unique username.'
            )}
          </p>
        </div>

        <div className="relative">
          <Search
            className="w-4 h-4 text-[#737373] absolute start-4 top-1/2 -translate-y-1/2 pointer-events-none"
            strokeWidth={2}
          />
          <input
            type="search"
            dir="ltr"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tx('Enter a username…', 'أدخل اسم المستخدم…')}
            autoCapitalize="none"
            autoCorrect="off"
            aria-label={tx('Search users by username', 'البحث عن المستخدمين باسم المستخدم')}
            className="w-full min-h-[50px] ps-11 pe-4 rounded-2xl bg-[#141414] border border-[#2A2A2A] text-white placeholder:text-[#6B6B6B] text-[15px] focus:outline-none focus:border-[#FFD600] transition-colors"
          />
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-[#FF7A7A]">
            {error}
          </p>
        )}

        {isSearching ? (
          <p className="text-[13px] text-[#8C8C8C] py-6 text-center">
            {tx('Searching…', 'جارٍ البحث…')}
          </p>
        ) : hasSearched && searchResults.length === 0 ? (
          <div className="rounded-2xl bg-[#111111] border border-[#222222] p-6 text-center space-y-1.5">
            <p className="text-[14px] font-medium text-white">
              {tx('No matching user found', 'لم يتم العثور على مستخدم مطابق')}
            </p>
            <p className="text-[13px] text-[#8C8C8C]">
              {tx(
                "Double-check the exact username. Users who hid search visibility won't appear here.",
                'تأكد من اسم المستخدم الصحيح. المستخدمون الذين أخفوا ظهورهم في البحث لن يظهروا هنا.',
              )}
            </p>
          </div>
        ) : searchResults.length > 0 ? (
          <ul className="border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A]">
            {searchResults.map((result) => (
              <li
                key={result.id}
                className="py-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <AvatarBadge
                    name={result.displayName}
                    imageUrl={result.avatarUrl}
                    style="obsidian"
                    size="md"
                    shape="circle"
                  />
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-white truncate" dir="auto">
                      {result.displayName}
                    </p>
                    <p className="text-[12px] text-[#8C8C8C] truncate">
                      <span className="path-ltr">@{result.username}</span>
                      {result.userType ? ` · ${formatRoleLabel(language, result.userType)}` : ''}
                    </p>
                  </div>
                </div>

                {result.relationship === 'self' ? (
                  <span className="text-[12px] text-[#8C8C8C] shrink-0">{tx('You', 'أنت')}</span>
                ) : result.relationship === 'friends' ? (
                  <span className="text-[12px] font-medium text-[#FFD600] shrink-0">
                    {tx('Friends', 'أصدقاء')}
                  </span>
                ) : result.relationship === 'outgoing' ? (
                  <span className="text-[12px] text-[#A3A3A3] shrink-0">
                    {tx('Requested', 'تم الإرسال')}
                  </span>
                ) : result.relationship === 'incoming' ? (
                  <button
                    type="button"
                    disabled={!result.requestId || busyId === result.requestId}
                    onClick={() => result.requestId && void handleRespond(result.requestId, 'accept')}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12px] cursor-pointer shrink-0"
                  >
                    {tx('Accept', 'قبول')}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyId === result.id}
                    onClick={() => void handleSendRequest(result.id)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.97] text-black font-display font-bold text-[12px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-60"
                  >
                    <UserPlus className="w-3.5 h-3.5" strokeWidth={2.2} />
                    <span>{tx('Add', 'إضافة')}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display font-bold text-[20px] text-white">
            {tx('Friends', 'الأصدقاء')}
          </h2>
          <p className="text-[13px] text-[#9A9A9A]">
            {tx(
              `${friends.length} ${friends.length === 1 ? 'confirmed friend' : 'confirmed friends'}`,
              `${friends.length} صديق مؤكد`,
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setView('search')}
          className="min-h-[44px] px-4 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.97] text-black font-display font-bold text-[13px] inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-[transform,background-color] duration-150"
        >
          <UserPlus className="w-4 h-4" strokeWidth={2.2} />
          <span>{tx('Add Friend', 'إضافة صديق')}</span>
        </button>
      </div>

      {/* Privacy control for search visibility */}
      <div className="flex items-center justify-between gap-4 py-3 border-t border-b border-[#1E1E1E]">
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-white">
            {tx('Appear in username search', 'الظهور في البحث باسم المستخدم')}
          </p>
          <p className="text-[12px] text-[#8C8C8C]">
            {language === 'ar' ? (
              <>
                اسمح لمستخدمي <span className="font-brand-latin">PATH</span> الآخرين بالعثور عليك عبر{' '}
                <span className="path-ltr">@{user.username}</span>
              </>
            ) : (
              <>Allow other PATH users to find you by @{user.username}</>
            )}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          dir="ltr"
          aria-checked={user.searchVisible !== false}
          disabled={savingPrivacy}
          onClick={() => void handleToggleSearchVisibility()}
          className={`relative w-12 h-7 rounded-full shrink-0 transition-colors duration-200 cursor-pointer disabled:opacity-60 ${
            user.searchVisible !== false ? 'bg-[#FFD600]' : 'bg-[#2A2A2A]'
          }`}
        >
          <span
            className={`absolute top-1 left-1 w-5 h-5 rounded-full transition-transform duration-200 ${
              user.searchVisible !== false
                ? 'translate-x-5 bg-black'
                : 'translate-x-0 bg-[#9A9A9A]'
            }`}
          />
        </button>
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] py-8 text-center">
          {tx('Loading friends…', 'جارٍ تحميل الأصدقاء…')}
        </p>
      ) : (
        <div className="space-y-6">
          {/* Incoming friend requests */}
          {incoming.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-[13px] font-semibold text-[#FFD600]">
                {tx(`Pending requests · ${incoming.length}`, `طلبات معلّقة · ${incoming.length}`)}
              </h3>
              <ul className="space-y-2.5">
                {incoming.map((req) => (
                  <li
                    key={req.requestId}
                    className="rounded-2xl bg-[#121212] border border-[#262626] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <AvatarBadge
                        name={req.displayName}
                        imageUrl={req.avatarUrl}
                        style="amber"
                        size="sm"
                        shape="circle"
                      />
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-white truncate" dir="auto">
                          {req.displayName}
                        </p>
                        <p className="text-[12px] text-[#8C8C8C] truncate">
                          <span className="path-ltr">@{req.username}</span>
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === req.requestId}
                        onClick={() => void handleRespond(req.requestId, 'accept')}
                        aria-label={tx(`Accept ${req.username}`, `قبول ${req.username}`)}
                        className="min-h-[38px] px-3 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[12px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                        <span>{tx('Accept', 'قبول')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === req.requestId}
                        onClick={() => void handleRespond(req.requestId, 'decline')}
                        aria-label={tx(`Decline ${req.username}`, `رفض ${req.username}`)}
                        className="min-w-[38px] min-h-[38px] rounded-xl bg-[#1C1C1C] border border-[#2E2E2E] text-[#CCCCCC] hover:text-white flex items-center justify-center cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Outgoing friend requests */}
          {outgoing.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-[13px] font-semibold text-[#A3A3A3]">
                {tx(`Sent requests · ${outgoing.length}`, `طلبات مرسلة · ${outgoing.length}`)}
              </h3>
              <ul className="border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A]">
                {outgoing.map((req) => (
                  <li
                    key={req.requestId}
                    className="py-3 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <AvatarBadge
                        name={req.displayName}
                        imageUrl={req.avatarUrl}
                        style="obsidian"
                        size="sm"
                        shape="circle"
                      />
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium text-white truncate" dir="auto">
                          {req.displayName}
                        </p>
                        <p className="text-[12px] text-[#8C8C8C] truncate">
                          <span className="path-ltr">@{req.username}</span> · {tx('Pending', 'معلّق')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === req.requestId}
                      onClick={() => void handleCancel(req.requestId)}
                      className="min-h-[36px] px-3 rounded-lg text-[12px] font-medium text-[#A3A3A3] hover:text-white cursor-pointer"
                    >
                      {tx('Cancel', 'إلغاء')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Confirmed friends list */}
          <section className="space-y-3">
            <h3 className="text-[13px] font-semibold text-[#D4D4D4]">
              {tx('Your friends', 'أصدقاؤك')}
            </h3>
            {friends.length === 0 ? (
              <div className="rounded-2xl bg-[#111111] border border-[#222222] p-6 text-center space-y-2">
                <p className="text-[15px] font-medium text-white">
                  {tx('No friends yet', 'لا يوجد أصدقاء بعد')}
                </p>
                <p className="text-[13px] leading-[1.55] text-[#8C8C8C]">
                  {language === 'ar' ? (
                    <>
                      ابحث باسم المستخدم للتواصل مع زملائك وأصدقائك على <span className="font-brand-latin">PATH</span>.
                    </>
                  ) : (
                    'Search by username to connect with classmates and friends on PATH.'
                  )}
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {friends.map((friend) => (
                  <li key={friend.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedFriend(friend)}
                      className="w-full rounded-2xl bg-[#121212] hover:bg-[#171717] border border-[#242424] p-3.5 flex items-center justify-between gap-3 text-start cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <AvatarBadge
                          name={friend.displayName}
                          imageUrl={friend.avatarUrl}
                          style="amber"
                          size="md"
                          shape="circle"
                        />
                        <div className="min-w-0">
                          <p className="text-[15px] font-semibold text-white truncate" dir="auto">
                            {friend.displayName}
                          </p>
                          <p className="text-[12px] text-[#8C8C8C] truncate">
                            <span className="path-ltr">@{friend.username}</span> · {tx('Friend', 'صديق')}
                          </p>
                        </div>
                      </div>
                      <span className="text-[12px] text-[#FFD600] font-medium shrink-0">
                        {tx('Profile', 'الملف الشخصي')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Blocked users list */}
          {blocked.length > 0 && (
            <section className="space-y-3 pt-2">
              <h3 className="text-[13px] font-semibold text-[#8C8C8C]">
                {tx(`Blocked users · ${blocked.length}`, `مستخدمون محظورون · ${blocked.length}`)}
              </h3>
              <ul className="border-t border-b border-[#1E1E1E] divide-y divide-[#1A1A1A]">
                {blocked.map((b) => (
                  <li key={b.id} className="py-3 flex items-center justify-between gap-3">
                    <span className="text-[13px] text-[#A3A3A3] truncate path-ltr">
                      @{b.username}
                    </span>
                    <button
                      type="button"
                      disabled={busyId === b.id}
                      onClick={() => void handleUnblock(b.id)}
                      className="text-[12px] font-medium text-[#FFD600] hover:underline cursor-pointer"
                    >
                      {tx('Unblock', 'إلغاء الحظر')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* Friend Profile sheet (strictly protects private email/credentials) */}
      {selectedFriend && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-6"
          onClick={() => setSelectedFriend(null)}
          role="dialog"
          aria-modal="true"
          aria-label={tx('Friend Profile', 'ملف الصديق')}
        >
          <div
            className="w-full max-w-[420px] rounded-t-3xl sm:rounded-3xl bg-[#111111] border border-[#242424] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <AvatarBadge
                  name={selectedFriend.displayName}
                  imageUrl={selectedFriend.avatarUrl}
                  style="gold"
                  size="lg"
                  shape="circle"
                />
                <div className="min-w-0">
                  <p className="font-display font-bold text-[20px] text-white truncate" dir="auto">
                    {selectedFriend.displayName}
                  </p>
                  <p className="text-[13px] text-[#8C8C8C] truncate">
                    <span className="path-ltr">@{selectedFriend.username}</span>
                    {selectedFriend.userType
                      ? ` · ${formatRoleLabel(language, selectedFriend.userType)}`
                      : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFriend(null)}
                aria-label={tx('Close', 'إغلاق')}
                className="min-w-[40px] min-h-[40px] -me-2 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="border-t border-b border-[#202020] py-3.5 flex items-center justify-between text-[14px]">
              <span className="text-[#8C8C8C]">{tx('Score', 'النقاط')}</span>
              <span className="text-white font-semibold tabular-nums">
                {selectedFriend.score !== null
                  ? selectedFriend.score.toLocaleString('en-US')
                  : tx('Not available yet', 'غير متاحة بعد')}
              </span>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                disabled={busyId === selectedFriend.id}
                onClick={() => void handleRemoveFriend(selectedFriend.id)}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#242424] border border-[#2C2C2C] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <UserMinus className="w-4 h-4" />
                <span>{tx('Remove Friend', 'إزالة الصديق')}</span>
              </button>
              <button
                type="button"
                disabled={busyId === selectedFriend.id}
                onClick={() => void handleBlock(selectedFriend.id)}
                className="w-full min-h-[48px] px-4 rounded-xl bg-transparent hover:bg-[#1E1212] border border-[#3B2020] text-[#FF8A8A] text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <Ban className="w-4 h-4" />
                <span>{tx('Block User', 'حظر المستخدم')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
