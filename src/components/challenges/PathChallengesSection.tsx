import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Clock,
  Plus,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { AvatarBadge } from '../groups/AvatarBadge';
import { fetchFriendsData } from '../../lib/socialApi';
import type { FriendEntry } from '../../lib/socialApi';
import {
  createChallenge,
  fetchChallengeConfig,
  fetchMyChallenges,
  respondToChallenge,
} from '../../lib/challengeApi';
import type {
  ChallengeFormatId,
  ChallengeFormatRule,
  ChallengeItem,
} from '../../lib/challengeApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import { playPathSound } from '../../lib/pathAudio';

const DEFAULT_FORMATS: ChallengeFormatRule[] = [
  { format: '1v1', totalParticipants: 2, friendsRequired: 1 },
  { format: '1v1v1', totalParticipants: 3, friendsRequired: 2 },
  { format: '1v1v1v1', totalParticipants: 4, friendsRequired: 3 },
];

const DEFAULT_DURATIONS = [1, 3, 7, 14, 30];

type WizardStep = 'format' | 'friends' | 'duration' | 'review';

function formatDateShort(iso: string | null, lang: 'en' | 'ar' | 'fr'): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return formatLocalizedDate(dt, lang, {
    month: 'short',
    day: 'numeric',
  });
}

function formatRemaining(remainingMs: number | null, lang: 'en' | 'ar' | 'fr'): string {
  if (remainingMs === null) return '';
  if (remainingMs <= 0) return lang === 'ar' ? 'ينتهي الآن' : 'Ending now';
  const totalMinutes = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (lang === 'ar') {
    if (days > 0) return `متبقي ${days} ي ${hours} س`;
    if (hours > 0) return `متبقي ${hours} س ${mins} د`;
    return `متبقي ${Math.max(1, mins)} د`;
  }
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

function formatPercent(val: number | null): string {
  if (typeof val !== 'number' || Number.isNaN(val)) return '—';
  return `${Number.isInteger(val) ? val : val.toFixed(1)}%`;
}

interface PathChallengesSectionProps {
  highlightedChallengeId?: string | null;
  onHighlightConsumed?: () => void;
}

export function PathChallengesSection({
  highlightedChallengeId = null,
  onHighlightConsumed,
}: PathChallengesSectionProps) {
  const { tx, language } = useLanguage();
  const [formats, setFormats] = useState<ChallengeFormatRule[]>(DEFAULT_FORMATS);
  const [durationPresets, setDurationPresets] = useState<number[]>(DEFAULT_DURATIONS);
  const [minDurationDays, setMinDurationDays] = useState(1);
  const [maxDurationDays, setMaxDurationDays] = useState(365);

  const [challenges, setChallenges] = useState<ChallengeItem[]>([]);
  const [friends, setFriends] = useState<FriendEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create-challenge modal state
  const [wizardOpen, setWizardOpen] = useState(false);
  const [step, setStep] = useState<WizardStep>('format');
  const [selectedFormat, setSelectedFormat] = useState<ChallengeFormatRule>(DEFAULT_FORMATS[0]);
  const [pickedFriendIds, setPickedFriendIds] = useState<string[]>([]);
  const [durationMode, setDurationMode] = useState<'preset' | 'custom'>('preset');
  const [presetDays, setPresetDays] = useState<number>(7);
  const [customDaysInput, setCustomDaysInput] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [respondingId, setRespondingId] = useState<string | null>(null);

  const loadAll = async () => {
    setError(null);
    const [cfgRes, chRes, frRes] = await Promise.all([
      fetchChallengeConfig(),
      fetchMyChallenges(),
      fetchFriendsData(),
    ]);
    setLoading(false);
    if (cfgRes.ok) {
      setFormats(cfgRes.formats);
      setDurationPresets(cfgRes.durationPresets);
      setMinDurationDays(cfgRes.minDurationDays);
      setMaxDurationDays(cfgRes.maxDurationDays);
    }
    if (chRes.ok) setChallenges(chRes.challenges);
    else setError(chRes.error);
    if (frRes.ok) setFriends(frRes.friends);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!highlightedChallengeId || loading) return;
    const el = document.getElementById(`challenge-card-${highlightedChallengeId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const timer = window.setTimeout(() => onHighlightConsumed?.(), 3500);
    return () => window.clearTimeout(timer);
  }, [highlightedChallengeId, loading, challenges, onHighlightConsumed]);

  const resolvedDurationDays = (() => {
    if (durationMode === 'preset') return presetDays;
    const parsed = Number(customDaysInput.trim());
    if (
      !Number.isInteger(parsed) ||
      parsed < minDurationDays ||
      parsed > maxDurationDays
    ) {
      return null;
    }
    return parsed;
  })();

  const openWizard = (initialFormat?: ChallengeFormatId) => {
    const matched = formats.find((f) => f.format === initialFormat) ?? formats[0];
    setSelectedFormat(matched);
    setPickedFriendIds([]);
    setDurationMode('preset');
    setPresetDays(durationPresets.includes(7) ? 7 : durationPresets[0] ?? 7);
    setCustomDaysInput('');
    setWizardError(null);
    setStep('format');
    setWizardOpen(true);
  };

  const handleSelectFormat = (rule: ChallengeFormatRule) => {
    setSelectedFormat(rule);
    setPickedFriendIds((prev) => prev.slice(0, rule.friendsRequired));
    setWizardError(null);
  };

  const toggleFriend = (friendId: string) => {
    setWizardError(null);
    setPickedFriendIds((prev) => {
      if (prev.includes(friendId)) return prev.filter((id) => id !== friendId);
      if (prev.length >= selectedFormat.friendsRequired) return prev;
      return [...prev, friendId];
    });
  };

  const handleSendInvites = async () => {
    if (pickedFriendIds.length !== selectedFormat.friendsRequired) {
      setWizardError(
        tx(
          `${selectedFormat.format} requires exactly ${selectedFormat.friendsRequired} accepted ${
            selectedFormat.friendsRequired === 1 ? 'friend' : 'friends'
          }.`,
          `يتطلب تحدي ${selectedFormat.format} اختيار ${selectedFormat.friendsRequired} صديق مقبول بالضبط.`,
        ),
      );
      return;
    }
    if (resolvedDurationDays === null) {
      setWizardError(
        tx(
          `Enter a whole number of days between ${minDurationDays} and ${maxDurationDays}.`,
          `أدخل عددًا صحيحًا من الأيام بين ${minDurationDays} و ${maxDurationDays}.`,
        ),
      );
      return;
    }

    setCreating(true);
    setWizardError(null);
    const res = await createChallenge(
      selectedFormat.format,
      resolvedDurationDays,
      pickedFriendIds,
    );
    setCreating(false);
    if (!res.ok) {
      setWizardError(res.error);
      return;
    }

    playPathSound('ui_success');
    setWizardOpen(false);
    setPickedFriendIds([]);
    void loadAll();
  };

  const handleRespond = async (challengeId: string, action: 'accept' | 'decline') => {
    setError(null);
    setRespondingId(challengeId);
    const res = await respondToChallenge(challengeId, action);
    setRespondingId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadAll();
  };

  const selectedFriends = pickedFriendIds
    .map((id) => friends.find((f) => f.id === id))
    .filter((f): f is FriendEntry => Boolean(f));

  if (loading) {
    return (
      <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
        {language === 'ar' ? (
          <>
            جارٍ تحميل تحديات <span className="font-brand-latin">PATH</span>…
          </>
        ) : (
          'Loading PATH Challenges…'
        )}
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {/* Header + 3 official formats only (no activity catalogue) */}
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="font-display font-bold text-[18px] text-white">
              {language === 'ar' ? (
                <>
                  تحديات <span className="font-brand-latin">PATH</span>
                </>
              ) : (
                'PATH Challenges'
              )}
            </h2>
            <p className="text-[13px] leading-[1.45] text-[#9A9A9A]">
              {tx(
                'Compare verified Daily Plan completion and schedule consistency with accepted friends. Private task details are never shared.',
                'قارن إنجاز خطتك اليومية الموثّقة وانتظام جدولك مع الأصدقاء المقبولين. لا تتم مشاركة تفاصيل المهام الخاصة أبدًا.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => openWizard()}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" strokeWidth={2.5} />
            <span>{tx('New', 'جديد')}</span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          {formats.map((rule) => (
            <button
              key={rule.format}
              type="button"
              onClick={() => openWizard(rule.format)}
              className="min-h-[72px] rounded-2xl border border-[#242424] bg-[#121212] hover:border-[#FFD600]/65 p-3 flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors"
            >
              <span className="font-display font-bold text-[16px] text-[#FFD600] leading-tight path-ltr">
                {rule.format}
              </span>
              <span className="text-[11.5px] text-[#9A9A9A]">
                {tx(`${rule.totalParticipants} participants`, `${rule.totalParticipants} مشاركين`)}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Challenge Dashboard */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display font-bold text-[18px] text-white">
            {tx('Your Challenges', 'تحدياتك')}
          </h2>
          {challenges.length > 0 && (
            <span className="text-[12px] text-[#8C8C8C] tabular-nums">
              {tx(`${challenges.length} total`, `${challenges.length} إجمالي`)}
            </span>
          )}
        </div>

        {challenges.length === 0 ? (
          <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-9 text-center space-y-3">
            <Trophy className="w-7 h-7 text-[#FFD600] mx-auto" strokeWidth={1.8} />
            <div className="space-y-1">
              <p className="font-display font-semibold text-[15px] text-white">
                {tx('No challenges yet', 'لا توجد تحديات بعد')}
              </p>
              <p className="text-[13px] text-[#9A9A9A] max-w-[34ch] mx-auto">
                {tx(
                  'Start a 1v1, 1v1v1, or 1v1v1v1 challenge with accepted friends to track your daily plan progress together.',
                  'ابدأ تحديًا مع أصدقائك المقبولين (1v1 أو 1v1v1 أو 1v1v1v1) لمتابعة تقدم خطتكم اليومية معًا.',
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openWizard()}
              className="min-h-[42px] px-5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13.5px] cursor-pointer"
            >
              {tx('Create a Challenge', 'إنشاء تحدٍ')}
            </button>
          </div>
        ) : (
          <div className="space-y-3.5">
            {challenges.map((ch) => {
              const isHighlighted = ch.id === highlightedChallengeId;
              const statusColor =
                ch.status === 'active'
                  ? 'text-[#FFD600]'
                  : ch.status === 'completed'
                    ? 'text-white'
                    : 'text-[#9A9A9A]';
              const statusLabel =
                ch.status === 'active'
                  ? tx('Active', 'نشط')
                  : ch.status === 'completed'
                    ? tx('Completed', 'مكتمل')
                    : ch.status === 'cancelled'
                      ? tx('Cancelled', 'ملغى')
                      : tx('Pending', 'معلّق');
              const hasAnyMetrics = ch.participants.some((p) => p.daysEvaluated > 0);
              const winner = ch.participants.find((p) => p.isWinner);

              return (
                <div
                  key={ch.id}
                  id={`challenge-card-${ch.id}`}
                  className={`rounded-2xl bg-[#111111] border p-4 space-y-3.5 transition-colors ${
                    isHighlighted ? 'border-[#FFD600]' : 'border-[#242424]'
                  }`}
                >
                  {/* Card header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-display font-bold text-[17px] text-white path-ltr">
                          {ch.format}
                        </span>
                        <span className="text-[12.5px] text-[#9A9A9A]">
                          {tx(
                            `${ch.durationDays} ${ch.durationDays === 1 ? 'day' : 'days'}`,
                            `${ch.durationDays} يوم`,
                          )}{' '}
                          · {tx(`${ch.participantLimit} participants`, `${ch.participantLimit} مشاركين`)}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 flex-wrap text-[12px] text-[#8C8C8C]">
                        <span className="inline-flex items-center gap-1">
                          <CalendarDays className="w-3.5 h-3.5" />
                          {ch.startedAt
                            ? `${formatDateShort(ch.startedAt, language)} – ${formatDateShort(ch.endsAt, language)}`
                            : tx('Starts when everyone accepts', 'يبدأ عند موافقة الجميع')}
                        </span>
                        {ch.status === 'active' && ch.remainingMs !== null && (
                          <span className="inline-flex items-center gap-1 text-[#FFD600]">
                            <Clock className="w-3.5 h-3.5" />
                            {formatRemaining(ch.remainingMs, language)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className={`text-[12px] font-semibold shrink-0 ${statusColor}`}>
                      {statusLabel}
                    </span>
                  </div>

                  {/* Completed winner / tie summary */}
                  {ch.status === 'completed' && (
                    <div className="rounded-xl bg-[#171306] border border-[#FFD600]/40 px-3.5 py-2.5 text-[13px] text-[#FFD600] flex items-center gap-2">
                      <Trophy className="w-4 h-4 shrink-0" />
                      <span>
                        {!hasAnyMetrics
                          ? tx(
                              'Ended — no required planner tasks were recorded.',
                              'انتهى — لم تُسجّل مهام مخطط إلزامية.',
                            )
                          : ch.isTie
                            ? tx(
                                'Finished in a tie at the top of the rankings.',
                                'انتهى بتعادل في صدارة الترتيب.',
                              )
                            : winner
                              ? tx(
                                  `${winner.displayName}${winner.isSelf ? ' (You)' : ''} finished #1.`,
                                  `أنهى ${winner.displayName}${winner.isSelf ? ' (أنت)' : ''} في المركز الأول.`,
                                )
                              : tx(
                                  'Final rankings calculated from verified planner records.',
                                  'تم حساب الترتيب النهائي من سجلات المخطط الموثّقة.',
                                )}
                      </span>
                    </div>
                  )}

                  {/* Participant rankings & verified aggregate metrics */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.05em] rtl:tracking-normal text-[#7A7A7A] px-1">
                      <span>{tx('Participant', 'المشارك')}</span>
                      <span>{tx('Completion · Consistency', 'الإنجاز · الانتظام')}</span>
                    </div>
                    <ul className="space-y-2">
                      {ch.participants.map((p) => {
                        const inviteLabel =
                          p.inviteStatus === 'invited'
                            ? tx('Pending', 'معلّق')
                            : p.inviteStatus === 'declined'
                              ? tx('Declined', 'مرفوض')
                              : tx('Accepted', 'مقبول');
                        return (
                          <li
                            key={p.userId}
                            className={`rounded-xl px-3 py-2.5 border flex items-center justify-between gap-2.5 ${
                              p.isWinner
                                ? 'bg-[#171306] border-[#FFD600]/45'
                                : 'bg-[#161616] border-[#222222]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-5 text-center text-[12px] font-bold text-[#FFD600] tabular-nums shrink-0 path-ltr">
                                {p.rank !== null ? `#${p.rank}` : '—'}
                              </span>
                              <AvatarBadge
                                name={p.displayName}
                                imageUrl={p.avatarUrl}
                                style={p.isSelf ? 'gold' : 'obsidian'}
                                size="sm"
                                shape="circle"
                              />
                              <div className="min-w-0">
                                <p className="text-[13.5px] font-medium text-white truncate">
                                  <span dir="auto">{p.displayName}</span>
                                  {p.isSelf ? ` ${tx('(You)', '(أنت)')}` : ''}
                                </p>
                                <p className="text-[11px] text-[#8C8C8C] truncate">
                                  {ch.status === 'pending' || ch.status === 'cancelled'
                                    ? inviteLabel
                                    : p.daysEvaluated > 0
                                      ? tx(
                                          `${p.daysEvaluated} ${p.daysEvaluated === 1 ? 'day' : 'days'} tracked`,
                                          `تمت متابعة ${p.daysEvaluated} يوم`,
                                        )
                                      : tx('No required tasks yet', 'لا توجد مهام إلزامية بعد')}
                                </p>
                              </div>
                            </div>

                            {ch.status === 'pending' || ch.status === 'cancelled' ? (
                              <span
                                className={`text-[12px] font-medium shrink-0 ${
                                  p.inviteStatus === 'accepted'
                                    ? 'text-[#FFD600]'
                                    : p.inviteStatus === 'declined'
                                      ? 'text-[#FF7A7A]'
                                      : 'text-[#9A9A9A]'
                                }`}
                              >
                                {inviteLabel}
                              </span>
                            ) : (
                              <div className="text-end shrink-0 tabular-nums path-ltr">
                                <p className="text-[13px] font-semibold text-white">
                                  {formatPercent(p.completionPercent)}
                                  <span className="text-[#666666] mx-1">·</span>
                                  <span className="text-[#FFD600]">
                                    {formatPercent(p.consistencyPercent)}
                                  </span>
                                </p>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* Subtle note for transparency */}
                  {(ch.status === 'active' || ch.status === 'completed') && (
                    <p className="text-[11px] leading-[1.4] text-[#7A7A7A] px-0.5">
                      {tx(
                        'Rankings provisionally order verified required-task completion and schedule consistency. Optional tasks and private task details are excluded.',
                        'ترتّب التصنيفات إنجاز المهام الإلزامية الموثّقة وانتظام الجدول. تُستثنى المهام الاختيارية وتفاصيل المهام الخاصة.',
                      )}
                    </p>
                  )}

                  {/* Invite response controls */}
                  {ch.status === 'pending' && ch.myInviteStatus === 'invited' && (
                    <div className="flex gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={respondingId === ch.id}
                        onClick={() => void handleRespond(ch.id, 'accept')}
                        className="flex-1 min-h-[42px] rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13.5px] cursor-pointer disabled:opacity-50"
                      >
                        {tx('Accept Invite', 'قبول الدعوة')}
                      </button>
                      <button
                        type="button"
                        disabled={respondingId === ch.id}
                        onClick={() => void handleRespond(ch.id, 'decline')}
                        className="min-h-[42px] px-4 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[13.5px] text-[#CFCFCF] cursor-pointer disabled:opacity-50"
                      >
                        {tx('Decline', 'رفض')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Create a Challenge Step-by-Step Modal */}
      {wizardOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-5"
          role="dialog"
          aria-modal="true"
          aria-label={tx('Create a PATH Challenge', 'إنشاء تحدي PATH')}
        >
          <div className="w-full max-w-[430px] rounded-3xl bg-[#111111] border border-[#2A2A2A] p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {step !== 'format' && (
                  <button
                    type="button"
                    aria-label={tx('Previous step', 'الخطوة السابقة')}
                    onClick={() => {
                      setWizardError(null);
                      setStep(
                        step === 'review'
                          ? 'duration'
                          : step === 'duration'
                            ? 'friends'
                            : 'format',
                      );
                    }}
                    className="w-8 h-8 rounded-xl flex items-center justify-center text-[#A3A3A3] hover:text-white cursor-pointer shrink-0 -ms-1"
                  >
                    <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
                  </button>
                )}
                <div>
                  <h3 className="font-display font-bold text-[19px] text-white leading-tight">
                    {step === 'format'
                      ? tx('Select Format', 'اختر الصيغة')
                      : step === 'friends'
                        ? tx('Invite Friends', 'دعوة الأصدقاء')
                        : step === 'duration'
                          ? tx('Choose Duration', 'اختر المدة')
                          : tx('Review Challenge', 'مراجعة التحدي')}
                  </h3>
                  <p className="text-[12px] text-[#8C8C8C]">
                    {tx(
                      `Step ${
                        step === 'format' ? '1' : step === 'friends' ? '2' : step === 'duration' ? '3' : '4'
                      } of 4`,
                      `الخطوة ${
                        step === 'format' ? '1' : step === 'friends' ? '2' : step === 'duration' ? '3' : '4'
                      } من 4`,
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWizardOpen(false)}
                className="w-9 h-9 rounded-xl flex items-center justify-center text-[#9A9A9A] hover:text-white cursor-pointer shrink-0"
                aria-label={tx('Close', 'إغلاق')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {wizardError && (
              <p role="alert" className="text-[13px] text-[#FF7A7A]">
                {wizardError}
              </p>
            )}

            {/* Step 1: Select Format */}
            {step === 'format' && (
              <div className="space-y-4">
                <p className="text-[13px] leading-[1.5] text-[#9A9A9A]">
                  {language === 'ar' ? (
                    <>
                      اختر إحدى صيغ تحديات <span className="font-brand-latin">PATH</span> الرسمية الثلاث. تقارن التحديات إنجاز الخطة اليومية الموثّق وانتظام الجدول.
                    </>
                  ) : (
                    'Choose one of the three official PATH Challenge formats. Challenges compare verified daily-plan completion and schedule consistency.'
                  )}
                </p>
                <div className="space-y-2.5">
                  {formats.map((rule) => {
                    const active = selectedFormat.format === rule.format;
                    return (
                      <button
                        key={rule.format}
                        type="button"
                        onClick={() => handleSelectFormat(rule)}
                        className={`w-full rounded-2xl border p-4 flex items-center justify-between cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#1B1606] border-[#FFD600]'
                            : 'bg-[#161616] border-[#262626] hover:border-[#3A3A3A]'
                        }`}
                      >
                        <div className="text-start">
                          <p
                            className={`font-display font-bold text-[17px] path-ltr ${
                              active ? 'text-[#FFD600]' : 'text-white'
                            }`}
                          >
                            {rule.format}
                          </p>
                          <p className="text-[12.5px] text-[#9A9A9A]">
                            {tx(
                              `${rule.totalParticipants} participants total · invite ${rule.friendsRequired} ${
                                rule.friendsRequired === 1 ? 'friend' : 'friends'
                              }`,
                              `${rule.totalParticipants} مشاركين إجمالًا · ادعُ ${rule.friendsRequired} صديق`,
                            )}
                          </p>
                        </div>
                        {active && <Check className="w-5 h-5 text-[#FFD600]" />}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setStep('friends')}
                  className="w-full min-h-[48px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[14.5px] cursor-pointer"
                >
                  {tx('Continue', 'متابعة')}
                </button>
              </div>
            )}

            {/* Step 2: Select Accepted Friends */}
            {step === 'friends' && (
              <div className="space-y-4">
                <p className="text-[13px] text-[#9A9A9A]">
                  {language === 'ar' ? (
                    <>
                      اختر {selectedFormat.friendsRequired} صديق مقبول بالضبط لتحدي{' '}
                      <span className="text-white font-semibold path-ltr">{selectedFormat.format}</span>{' '}
                      <span className="path-ltr">({1 + pickedFriendIds.length}/{selectedFormat.totalParticipants})</span>.
                    </>
                  ) : (
                    <>
                      Select exactly {selectedFormat.friendsRequired} accepted{' '}
                      {selectedFormat.friendsRequired === 1 ? 'friend' : 'friends'} for{' '}
                      <span className="text-white font-semibold">{selectedFormat.format}</span> (
                      {1 + pickedFriendIds.length}/{selectedFormat.totalParticipants} participants).
                    </>
                  )}
                </p>

                {friends.length === 0 ? (
                  <div className="rounded-2xl bg-[#171717] p-5 text-center space-y-2">
                    <Users className="w-6 h-6 text-[#FFD600] mx-auto" />
                    <p className="text-[13.5px] text-[#CFCFCF]">
                      {tx(
                        'Add and confirm friends in the Friends tab before sending challenge invites.',
                        'أضف وأكّد أصدقاء في تبويب الأصدقاء قبل إرسال دعوات التحدي.',
                      )}
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2 max-h-[260px] overflow-y-auto">
                    {friends.map((fr) => {
                      const selected = pickedFriendIds.includes(fr.id);
                      const disabled =
                        !selected && pickedFriendIds.length >= selectedFormat.friendsRequired;
                      return (
                        <li key={fr.id}>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => toggleFriend(fr.id)}
                            className={`w-full rounded-xl p-3 border flex items-center justify-between gap-3 cursor-pointer disabled:opacity-45 ${
                              selected
                                ? 'bg-[#1B1606] border-[#FFD600]'
                                : 'bg-[#171717] border-[#262626]'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <AvatarBadge
                                name={fr.displayName}
                                imageUrl={fr.avatarUrl}
                                style={selected ? 'gold' : 'obsidian'}
                                size="sm"
                                shape="circle"
                              />
                              <div className="min-w-0 text-start">
                                <p className="text-[14px] font-medium text-white truncate" dir="auto">
                                  {fr.displayName}
                                </p>
                                <p className="text-[11.5px] text-[#8C8C8C] truncate">
                                  <span className="path-ltr">@{fr.username}</span>
                                </p>
                              </div>
                            </div>
                            {selected && <Check className="w-4 h-4 text-[#FFD600] shrink-0" />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                <button
                  type="button"
                  disabled={pickedFriendIds.length !== selectedFormat.friendsRequired}
                  onClick={() => setStep('duration')}
                  className="w-full min-h-[48px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[14.5px] cursor-pointer disabled:opacity-45"
                >
                  {tx('Continue', 'متابعة')}
                </button>
              </div>
            )}

            {/* Step 3: Duration */}
            {step === 'duration' && (
              <div className="space-y-4">
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    'The challenge clock starts only after every participant accepts.',
                    'يبدأ مؤقت التحدي فقط بعد موافقة جميع المشاركين.',
                  )}
                </p>

                <div className="grid grid-cols-3 gap-2">
                  {durationPresets.map((days) => {
                    const active = durationMode === 'preset' && presetDays === days;
                    return (
                      <button
                        key={days}
                        type="button"
                        onClick={() => {
                          setDurationMode('preset');
                          setPresetDays(days);
                          setWizardError(null);
                        }}
                        className={`min-h-[48px] rounded-xl border text-[13.5px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#FFD600] border-[#FFD600] text-black'
                            : 'bg-[#171717] border-[#262626] text-white'
                        }`}
                      >
                        {tx(`${days} ${days === 1 ? 'day' : 'days'}`, `${days} يوم`)}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setDurationMode('custom');
                      setWizardError(null);
                    }}
                    className={`min-h-[48px] rounded-xl border text-[13.5px] font-semibold cursor-pointer transition-colors ${
                      durationMode === 'custom'
                        ? 'bg-[#FFD600] border-[#FFD600] text-black'
                        : 'bg-[#171717] border-[#262626] text-white'
                    }`}
                  >
                    {tx('Custom', 'مخصص')}
                  </button>
                </div>

                {durationMode === 'custom' && (
                  <label className="block space-y-1.5">
                    <span className="text-[12.5px] text-[#A3A3A3]">
                      {tx(
                        `Number of days (${minDurationDays}–${maxDurationDays})`,
                        `عدد الأيام (${minDurationDays}–${maxDurationDays})`,
                      )}
                    </span>
                    <input
                      type="number"
                      dir="ltr"
                      min={minDurationDays}
                      max={maxDurationDays}
                      step={1}
                      inputMode="numeric"
                      value={customDaysInput}
                      onChange={(e) => {
                        setCustomDaysInput(e.target.value);
                        setWizardError(null);
                      }}
                      placeholder={tx('e.g. 10', 'مثال: 10')}
                      className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0B0B] border border-[#2C2C2C] text-white text-[14.5px] focus:outline-none focus:border-[#FFD600]"
                    />
                  </label>
                )}

                <button
                  type="button"
                  disabled={resolvedDurationDays === null}
                  onClick={() => setStep('review')}
                  className="w-full min-h-[48px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[14.5px] cursor-pointer disabled:opacity-45"
                >
                  {tx('Review Details', 'مراجعة التفاصيل')}
                </button>
              </div>
            )}

            {/* Step 4: Review & Send */}
            {step === 'review' && (
              <div className="space-y-4">
                <div className="rounded-2xl bg-[#161616] border border-[#262626] divide-y divide-[#222222] text-[13.5px]">
                  <div className="px-4 py-3 flex items-center justify-between">
                    <span className="text-[#8C8C8C]">{tx('Format', 'الصيغة')}</span>
                    <span className="font-display font-bold text-[#FFD600]">
                      <span className="path-ltr">{selectedFormat.format}</span> (
                      {tx(`${selectedFormat.totalParticipants} participants`, `${selectedFormat.totalParticipants} مشاركين`)})
                    </span>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between">
                    <span className="text-[#8C8C8C]">{tx('Duration', 'المدة')}</span>
                    <span className="font-semibold text-white">
                      {tx(
                        `${resolvedDurationDays} ${resolvedDurationDays === 1 ? 'day' : 'days'}`,
                        `${resolvedDurationDays} يوم`,
                      )}
                    </span>
                  </div>
                  <div className="px-4 py-3 space-y-2">
                    <span className="text-[#8C8C8C] block">{tx('Invited friends', 'الأصدقاء المدعوون')}</span>
                    <div className="space-y-1.5">
                      {selectedFriends.map((fr) => (
                        <div key={fr.id} className="flex items-center gap-2">
                          <AvatarBadge
                            name={fr.displayName}
                            imageUrl={fr.avatarUrl}
                            style="obsidian"
                            size="sm"
                            shape="circle"
                          />
                          <span className="text-white font-medium" dir="auto">{fr.displayName}</span>
                          <span className="text-[12px] text-[#8C8C8C] path-ltr">@{fr.username}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <p className="text-[12px] leading-[1.45] text-[#8C8C8C]">
                  {tx(
                    'The challenge begins only when every invited participant accepts. Results compare verified required Daily Planner completion and schedule consistency—private task descriptions stay hidden.',
                    'يبدأ التحدي فقط عند موافقة كل مشارك مدعو. تقارن النتائج إنجاز مهام المخطط اليومي الإلزامية الموثّقة وانتظام الجدول — وتظل أوصاف المهام الخاصة مخفية.',
                  )}
                </p>

                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleSendInvites()}
                  className="w-full min-h-[50px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-45"
                >
                  {creating ? tx('Sending invites…', 'جارٍ إرسال الدعوات…') : tx('Send Invitations', 'إرسال الدعوات')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
