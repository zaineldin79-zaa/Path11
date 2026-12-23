import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crown, Sparkles, X, Zap } from 'lucide-react';
import {
  ackClassroomRankEvents,
  fetchClassroomLeaderboard,
} from '../../lib/classroomApi';
import type {
  ClassroomLeaderboardEntry,
  SummitRankEvent,
} from '../../lib/classroomApi';
import { useLanguage } from '../../lib/languageContext';
import {
  hasPlayedAudioEvent,
  markAudioEventPlayed,
  playPathSound,
  triggerPathHaptic,
} from '../../lib/pathAudio';

interface SlotCoord {
  xPct: number;
  yPct: number;
  circlePx: number;
}

// Five ascending positions aligned directly along the glowing yellow stairs to the summit.
// Rank 1 sits at the summit; Ranks 2–5 descend progressively.
const SUMMIT_SLOTS: Record<number, SlotCoord> = {
  1: { xPct: 50, yPct: 19, circlePx: 64 },
  2: { xPct: 68, yPct: 35, circlePx: 54 },
  3: { xPct: 33, yPct: 50, circlePx: 52 },
  4: { xPct: 65, yPct: 66, circlePx: 50 },
  5: { xPct: 31, yPct: 80, circlePx: 48 },
};

// Glowing ascending yellow stair tread coordinates inside the 600x480 SVG viewBox
const STAIR_STEPS: Array<{ x: number; y: number; w: number }> = [
  { x: 158, y: 432, w: 34 },
  { x: 174, y: 410, w: 36 },
  { x: 214, y: 392, w: 34 },
  { x: 256, y: 374, w: 34 },
  { x: 298, y: 358, w: 34 },
  { x: 342, y: 340, w: 36 },
  { x: 368, y: 318, w: 34 },
  { x: 338, y: 298, w: 34 },
  { x: 292, y: 280, w: 34 },
  { x: 244, y: 266, w: 34 },
  { x: 214, y: 248, w: 36 },
  { x: 252, y: 230, w: 34 },
  { x: 298, y: 214, w: 34 },
  { x: 344, y: 198, w: 34 },
  { x: 382, y: 180, w: 36 },
  { x: 360, y: 160, w: 34 },
  { x: 326, y: 140, w: 34 },
  { x: 298, y: 120, w: 34 },
  { x: 284, y: 100, w: 32 },
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatPoints(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatOrdinal(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}

export function ClassroomLeaderboardPanel({
  classroomId,
}: {
  classroomId: string;
}) {
  const { tx, language } = useLanguage();
  const [entries, setEntries] = useState<ClassroomLeaderboardEntry[]>([]);
  const [scoringConfigured, setScoringConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);

  // One-time rank-change animation state
  const [overrideSlotByUser, setOverrideSlotByUser] = useState<Record<string, number>>({});
  const [climbingIds, setClimbingIds] = useState<Set<string>>(new Set());
  const [overtakeIds, setOvertakeIds] = useState<Set<string>>(new Set());
  const [summitBurst, setSummitBurst] = useState(false);
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>(new Set());
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const handledEventIdsRef = useRef<Set<string>>(new Set());
  const animTimerRef = useRef<number | null>(null);
  const overtakeAudioTimerRef = useRef<number | null>(null);

  const playOneTimeRankEvents = useCallback(
    (events: SummitRankEvent[], latestEntries: ClassroomLeaderboardEntry[]) => {
      const fresh = events.filter(
        (e) =>
          !handledEventIdsRef.current.has(e.id) &&
          !hasPlayedAudioEvent(`summit:${classroomId}:${e.id}`),
      );
      if (fresh.length === 0) return;

      fresh.forEach((e) => {
        handledEventIdsRef.current.add(e.id);
        markAudioEventPlayed(`summit:${classroomId}:${e.id}`);
      });
      const idsToAck = fresh.map((e) => e.id);

      // Acknowledge immediately so refreshing or reopening NEVER replays these animations or sounds
      void ackClassroomRankEvents(classroomId, idsToAck);

      // Latest event per affected user drives their from -> to climb animation
      const latestByUser = new Map<string, SummitRankEvent>();
      let hasOvertakenEvent = false;
      for (const ev of fresh) {
        latestByUser.set(ev.userId, ev);
        if (ev.eventType === 'overtaken') hasOvertakenEvent = true;
      }

      const startOverrides: Record<string, number> = {};
      const climbers = new Set<string>();
      const overtakers = new Set<string>();
      const highlights = new Set<string>();
      let newSummitLeader = false;
      let hasDescendedOnly = false;
      let noticeText: string | null = null;

      latestByUser.forEach((ev, uid) => {
        if (ev.fromRank !== null && ev.fromRank >= 1 && ev.fromRank <= 5) {
          startOverrides[uid] = ev.fromRank;
        } else if (ev.eventType === 'climbed' || ev.eventType === 'summit') {
          startOverrides[uid] = 5;
        }
        highlights.add(uid);
        if (ev.eventType === 'climbed' || ev.eventType === 'summit') {
          climbers.add(uid);
          if (hasOvertakenEvent || (ev.fromRank !== null && ev.fromRank > ev.toRank)) {
            overtakers.add(uid);
          }
          const student = latestEntries.find((x) => x.userId === uid);
          if (ev.eventType === 'summit') {
            newSummitLeader = true;
            if (student) {
              noticeText =
                language === 'ar'
                  ? `وصل ${student.displayName} إلى القمة!`
                  : `${student.displayName} reached the summit!`;
            }
          } else if (student && !noticeText) {
            noticeText =
              language === 'ar'
                ? `صعد ${student.displayName} إلى المركز ${ev.toRank}!`
                : `${student.displayName} climbed to ${formatOrdinal(ev.toRank)} place!`;
          }
        } else if (ev.eventType === 'overtaken') {
          hasDescendedOnly = true;
        }
      });

      setOverrideSlotByUser(startOverrides);
      setClimbingIds(climbers);
      setOvertakeIds(overtakers);
      setHighlightedIds(highlights);
      setSummitBurst(newSummitLeader);
      if (noticeText) setLiveNotice(noticeText);

      // Synchronized Classroom Summit audio cues (once per genuine event batch)
      if (overtakeAudioTimerRef.current) {
        window.clearTimeout(overtakeAudioTimerRef.current);
        overtakeAudioTimerRef.current = null;
      }
      if (newSummitLeader) {
        playPathSound('summit_victory', { ignoreCooldown: true });
        triggerPathHaptic([20, 40, 35]);
      } else if (climbers.size > 0) {
        playPathSound('summit_climb');
        if (hasOvertakenEvent || overtakers.size > 0) {
          overtakeAudioTimerRef.current = window.setTimeout(() => {
            playPathSound('summit_overtake');
            triggerPathHaptic(18);
          }, 240);
        }
      } else if (hasDescendedOnly) {
        playPathSound('summit_descend');
      }

      // Release overrides on next paint so CSS transitions smoothly climb/descend profiles
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          setOverrideSlotByUser({});
        });
      });

      if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
      animTimerRef.current = window.setTimeout(() => {
        setClimbingIds(new Set());
        setOvertakeIds(new Set());
        setHighlightedIds(new Set());
        setSummitBurst(false);
        setLiveNotice(null);
      }, 3200);
    },
    [classroomId, language],
  );

  const loadLeaderboard = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      const res = await fetchClassroomLeaderboard(classroomId);
      if (!silent) setLoading(false);
      if (!res.ok) {
        if (!silent) setError(res.error);
        return;
      }
      setEntries(res.entries);
      setScoringConfigured(res.scoringConfigured);
      if (res.unseenEvents && res.unseenEvents.length > 0) {
        playOneTimeRankEvents(res.unseenEvents, res.entries);
      }
    },
    [classroomId, playOneTimeRankEvents],
  );

  useEffect(() => {
    handledEventIdsRef.current = new Set();
    setSelectedUserId(null);
    void loadLeaderboard(false);

    // Subtle live refresh without reloading the screen
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadLeaderboard(true);
      }
    }, 15_000);

    return () => {
      window.clearInterval(poll);
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
      if (overtakeAudioTimerRef.current) window.clearTimeout(overtakeAudioTimerRef.current);
    };
  }, [classroomId, loadLeaderboard]);

  // Display strictly the top five real students on the mountain (no invented entries!)
  const topFive = useMemo(() => {
    const scored = entries.filter((e) => e.hasMarks);
    const source = scored.length > 0 ? scored : entries;
    return source.slice(0, 5);
  }, [entries]);

  const selfOutsideTopFive = useMemo(() => {
    const selfEntry = entries.find((e) => e.isSelf);
    if (!selfEntry) return null;
    if (topFive.some((t) => t.userId === selfEntry.userId)) return null;
    return selfEntry;
  }, [entries, topFive]);

  const selectedStudent = useMemo(
    () => (selectedUserId ? entries.find((e) => e.userId === selectedUserId) ?? null : null),
    [entries, selectedUserId],
  );

  if (loading) {
    return (
      <div className="rounded-3xl bg-[#070B14] border border-[#1B253A] aspect-[4/5] sm:aspect-[5/4] flex items-center justify-center">
        <p className="text-[13.5px] text-[#8E9CB8]">
          {tx('Loading Classroom Summit…', 'جارٍ تحميل قمة الفصل…')}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <p role="alert" className="rounded-2xl bg-[#261414] border border-[#4D2424] px-4 py-3 text-[13px] text-[#FF9B92]">
        {error}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {/* Live Minimalist Mountain Leaderboard — keep LTR so summit stair coordinates align accurately */}
      <div
        dir="ltr"
        className="relative w-full aspect-[4/5] sm:aspect-[5/4] max-h-[600px] rounded-3xl overflow-hidden border border-[#1E2A42] bg-[#060911] select-none shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
      >
        {/* Dynamic SVG Mountain Silhouette with dark-to-blue gradient & ascending glowing yellow stairs */}
        <svg
          viewBox="0 0 600 480"
          preserveAspectRatio="xMidYMid slice"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="summitSky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#05070D" />
              <stop offset="52%" stopColor="#0A1429" />
              <stop offset="100%" stopColor="#122447" />
            </linearGradient>

            <linearGradient id="summitMountainBack" x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" stopColor="#132544" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#070D19" stopOpacity="1" />
            </linearGradient>

            <linearGradient id="summitMountainFront" x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" stopColor="#182E54" />
              <stop offset="45%" stopColor="#0E1C36" />
              <stop offset="100%" stopColor="#060A13" />
            </linearGradient>

            <linearGradient id="summitRidgeLight" x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" stopColor="#FFD600" stopOpacity="0.45" />
              <stop offset="55%" stopColor="#4F7BC4" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#0D1930" stopOpacity="0" />
            </linearGradient>

            <radialGradient id="summitPeakGlow" cx="50%" cy="19%" r="36%">
              <stop offset="0%" stopColor="#FFD600" stopOpacity={summitBurst ? '0.48' : '0.24'} />
              <stop offset="45%" stopColor="#FFD600" stopOpacity={summitBurst ? '0.16' : '0.07'} />
              <stop offset="100%" stopColor="#0A1429" stopOpacity="0" />
            </radialGradient>

            <filter id="yellowStepGlow" x="-40%" y="-60%" width="180%" height="220%">
              <feGaussianBlur stdDeviation="3.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Dark-to-blue gradient sky */}
          <rect width="600" height="480" fill="url(#summitSky)" />

          {/* Subtle summit light halo */}
          <rect width="600" height="480" fill="url(#summitPeakGlow)" />

          {/* Soft secondary back peak silhouette */}
          <path
            d="M-40,480 L140,210 Q168,176 196,214 L298,350 L435,198 Q462,170 492,204 L660,480 Z"
            fill="url(#summitMountainBack)"
            opacity="0.58"
          />

          {/* Main smooth minimalist mountain silhouette */}
          <path
            d="M-30,480 L256,98 Q300,48 344,98 L630,480 Z"
            fill="url(#summitMountainFront)"
          />

          {/* Subtle lit left facet for clean depth (no rocks/scenery) */}
          <path
            d="M300,72 Q280,80 256,98 L-30,480 L300,480 Z"
            fill="#1D3663"
            opacity="0.28"
          />

          {/* Smooth ridge rim highlight */}
          <path
            d="M110,480 L256,98 Q300,48 344,98 L490,480"
            fill="none"
            stroke="url(#summitRidgeLight)"
            strokeWidth="2"
          />

          {/* Soft glowing guide path connecting ascending stairs */}
          <path
            d="M174,432 C220,398 355,365 384,318 C365,280 218,268 232,248 C258,214 398,196 396,178 C372,148 318,128 300,96"
            fill="none"
            stroke="#FFD600"
            strokeWidth="12"
            strokeLinecap="round"
            opacity="0.09"
          />
          <path
            d="M174,432 C220,398 355,365 384,318 C365,280 218,268 232,248 C258,214 398,196 396,178 C372,148 318,128 300,96"
            fill="none"
            stroke="#FFD600"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="6 10"
            opacity="0.32"
          />

          {/* Ascending glowing yellow steps */}
          <g filter="url(#yellowStepGlow)">
            {STAIR_STEPS.map((step, i) => {
              const progress = i / Math.max(1, STAIR_STEPS.length - 1);
              return (
                <rect
                  key={i}
                  x={step.x}
                  y={step.y}
                  width={step.w}
                  height={4.5}
                  rx={2.25}
                  fill="#FFD600"
                  opacity={0.42 + progress * 0.56}
                />
              );
            })}
          </g>

          {/* Summit pedestal beacon with brief golden glow on #1 victory */}
          <circle
            cx="300"
            cy="92"
            r={summitBurst ? '76' : '38'}
            fill="#FFD600"
            className={summitBurst ? 'summit-golden-glow' : undefined}
            opacity={summitBurst ? '0.28' : '0.1'}
          />
          <circle
            cx="300"
            cy="92"
            r="22"
            fill="none"
            stroke="#FFD600"
            strokeWidth={summitBurst ? '2.4' : '1.5'}
            className={summitBurst ? 'summit-electric-ring' : undefined}
            opacity={summitBurst ? '0.85' : '0.32'}
          />
        </svg>

        {/* Minimal corner header */}
        <div
          dir={language === 'ar' ? 'rtl' : 'ltr'}
          className="absolute top-3.5 left-4 right-4 flex items-center justify-between gap-2 z-20 pointer-events-none"
        >
          <div className="flex items-center gap-1.5">
            <Zap className="w-4 h-4 text-[#FFD600] fill-[#FFD600]" />
            <span className="font-display font-bold text-[12.5px] tracking-[0.12em] rtl:tracking-normal uppercase text-white/95">
              {tx('Classroom Summit', 'قمة الفصل')}
            </span>
          </div>
          {liveNotice && (
            <span className="rounded-full bg-[#FFD600] text-black px-3 py-1 text-[11px] font-display font-bold shadow-[0_0_20px_rgba(255,214,0,0.45)] animate-pulse truncate max-w-[60%]">
              {liveNotice}
            </span>
          )}
        </div>

        {/* Empty classroom or awaiting marks state */}
        {topFive.length === 0 ? (
          <div dir={language === 'ar' ? 'rtl' : 'ltr'} className="absolute inset-0 flex items-center justify-center p-6 z-10">
            <div className="rounded-2xl bg-black/65 backdrop-blur-xs border border-[#22304C] px-5 py-4 text-center max-w-[260px]">
              <p className="font-display font-bold text-[15px] text-white">
                {tx('The summit is ready', 'القمة جاهزة')}
              </p>
              <p className="mt-1 text-[12.5px] text-[#A2B1CC]">
                {tx('No students are enrolled in this classroom yet.', 'لا يوجد طلاب مسجّلون في هذا الفصل بعد.')}
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Top Five Students Positioned Directly ON the Mountain */}
            {topFive.map((student, idx) => {
              const displayRank = student.rank ?? idx + 1;
              const slotNum = overrideSlotByUser[student.userId] ?? Math.min(5, idx + 1);
              const slot = SUMMIT_SLOTS[slotNum] ?? SUMMIT_SLOTS[5];
              const isLeader = idx === 0 && student.hasMarks;
              const isClimbing = climbingIds.has(student.userId);
              const isOvertaking = overtakeIds.has(student.userId);
              const isHighlighted = highlightedIds.has(student.userId);
              const isSelected = selectedUserId === student.userId;

              return (
                <button
                  key={student.userId}
                  type="button"
                  onClick={() =>
                    setSelectedUserId((prev) =>
                      prev === student.userId ? null : student.userId,
                    )
                  }
                  style={{
                    left: `${slot.xPct}%`,
                    top: `${slot.yPct}%`,
                    transform: 'translate(-50%, -50%)',
                    transition:
                      'left 1100ms cubic-bezier(0.22, 1, 0.36, 1), top 1100ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                  aria-label={`Rank ${displayRank}: ${student.displayName}, ${
                    student.hasMarks ? `${formatPoints(student.totalPoints)} points` : 'No points yet'
                  }`}
                  className="absolute z-20 flex flex-col items-center cursor-pointer group focus:outline-none"
                >
                  {/* Total Classroom Points ABOVE the profile circle */}
                  <span
                    className={`mb-1 px-2 py-0.5 rounded-full text-[11px] sm:text-[12px] font-display font-bold tabular-nums leading-none whitespace-nowrap transition-transform ${
                      isLeader || isHighlighted
                        ? 'bg-[#FFD600] text-black shadow-[0_0_14px_rgba(255,214,0,0.55)]'
                        : 'bg-[#090E1A]/90 border border-[#FFD600]/45 text-[#FFD600]'
                    }`}
                  >
                    {student.hasMarks ? `${formatPoints(student.totalPoints)} ${tx('pts', 'نقطة')}` : '—'}
                  </span>

                  {/* Circular Profile Picture with Summit / Electric Climb Animation */}
                  <div className="relative flex items-center justify-center">
                    {isLeader && (
                      <Crown
                        className={`w-4 h-4 text-[#FFD600] fill-[#FFD600] absolute -top-3.5 left-1/2 -translate-x-1/2 drop-shadow-[0_0_8px_rgba(255,214,0,0.85)] ${
                          summitBurst ? 'animate-bounce' : ''
                        }`}
                      />
                    )}

                    {/* Brief yellow electric pulse ring around climbing/overtaking/summit student */}
                    {(isClimbing || (isLeader && summitBurst)) && (
                      <span
                        className={`absolute inset-[-8px] rounded-full border-2 border-[#FFD600] pointer-events-none ${
                          isOvertaking || (isLeader && summitBurst)
                            ? 'summit-electric-overtake'
                            : 'animate-ping'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    {isLeader && summitBurst && (
                      <span
                        className="absolute inset-[-18px] rounded-full border border-[#FFE875]/70 summit-golden-glow pointer-events-none"
                        aria-hidden="true"
                      />
                    )}

                    <div
                      style={{
                        width: `${slot.circlePx}px`,
                        height: `${slot.circlePx}px`,
                      }}
                      className={`rounded-full overflow-hidden flex items-center justify-center bg-[#0F172A] transition-[box-shadow,transform,border-color] duration-300 group-hover:scale-105 ${
                        isLeader
                          ? summitBurst
                            ? 'border-[3px] border-[#FFD600] shadow-[0_0_32px_rgba(255,214,0,0.85)] scale-105'
                            : 'border-[2.5px] border-[#FFD600] shadow-[0_0_22px_rgba(255,214,0,0.45)]'
                          : student.isSelf || isHighlighted
                            ? 'border-[2.5px] border-[#FFD600] shadow-[0_0_18px_rgba(255,214,0,0.4)]'
                            : isSelected
                              ? 'border-2 border-[#FFD600]'
                              : 'border-2 border-[#4B638E] shadow-[0_8px_20px_rgba(0,0,0,0.55)]'
                      }`}
                    >
                      {student.avatarUrl ? (
                        <img
                          src={student.avatarUrl}
                          alt={student.displayName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="font-display font-bold text-[15px] text-[#FFD600]">
                          {getInitials(student.displayName)}
                        </span>
                      )}
                    </div>

                    {/* Rank number badge */}
                    <span
                      className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-full flex items-center justify-center text-[10.5px] font-display font-bold border border-[#060911] tabular-nums ${
                        isLeader
                          ? 'bg-[#FFD600] text-black'
                          : 'bg-[#17233B] text-[#E6EEFF]'
                      }`}
                    >
                      {student.rank ?? idx + 1}
                    </span>
                  </div>

                  {/* Student Name BELOW the profile circle */}
                  <span
                    className={`mt-1.5 max-w-[96px] sm:max-w-[116px] px-1.5 py-0.5 rounded-md text-[11px] sm:text-[12px] font-semibold leading-tight text-center truncate ${
                      student.isSelf
                        ? 'bg-[#1C1808]/90 text-[#FFD600]'
                        : 'bg-[#060911]/75 text-white'
                    }`}
                  >
                    {student.displayName}
                  </span>
                </button>
              );
            })}

            {/* Honest subtle status when no teacher points have been awarded yet */}
            {!scoringConfigured && (
              <div
                dir={language === 'ar' ? 'rtl' : 'ltr'}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 rounded-full bg-black/75 border border-[#24324D] px-3.5 py-1.5 text-[11.5px] text-[#B7C4DD] whitespace-nowrap"
              >
                {tx('Rankings update automatically when marks are awarded', 'تتحدث الترتيبات تلقائيًا عند منح الدرجات')}
              </div>
            )}
          </>
        )}

        {/* Interactive detail popover when a student circle is clicked */}
        {selectedStudent && (
          <div
            role="dialog"
            dir={language === 'ar' ? 'rtl' : 'ltr'}
            aria-label={tx(
              `${selectedStudent.displayName} classroom score breakdown`,
              `تفاصيل درجات ${selectedStudent.displayName}`,
            )}
            className="absolute bottom-3 left-3 right-3 z-30 rounded-2xl bg-[#0B0E17]/95 backdrop-blur-md border border-[#FFD600]/45 px-4 py-3 flex items-center justify-between gap-3 shadow-[0_12px_40px_rgba(0,0,0,0.75)]"
          >
            <div className="min-w-0">
              <p className="font-display font-bold text-[14px] text-white truncate">
                <span className="path-ltr">#{selectedStudent.rank ?? '—'}</span>{' '}
                <span dir="auto">{selectedStudent.displayName}</span>
                {selectedStudent.isSelf ? ` ${tx('(You)', '(أنت)')}` : ''}
              </p>
              <p className="text-[11.5px] text-[#A2B1CC] tabular-nums mt-0.5">
                {tx('HW', 'واجبات')}: {formatPoints(selectedStudent.homeworkMarks)}
                {' · '}
                {tx('Exams', 'امتحانات')}: {formatPoints(selectedStudent.examMarks)}
                {(selectedStudent.smartmarkMarks ?? 0) > 0
                  ? ` · SmartMark: ${formatPoints(selectedStudent.smartmarkMarks ?? 0)}`
                  : ''}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-display font-bold text-[15px] text-[#FFD600] tabular-nums">
                {selectedStudent.hasMarks ? `${formatPoints(selectedStudent.totalPoints)} ${tx('pts', 'نقطة')}` : '—'}
              </span>
              <button
                type="button"
                onClick={() => setSelectedUserId(null)}
                aria-label={tx('Close score details', 'إغلاق تفاصيل الدرجة')}
                className="w-7 h-7 rounded-lg bg-[#1A2233] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Compact single-line standing indicator ONLY when the current student is outside the top 5 */}
      {selfOutsideTopFive && (
        <div className="rounded-2xl bg-[#111111] border border-[#FFD600]/35 px-4 py-2.5 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-white min-w-0">
            <Sparkles className="w-4 h-4 text-[#FFD600] shrink-0" />
            <span className="truncate">
              {tx('Your position:', 'ترتيبك:')}{' '}
              <span className="text-[#FFD600] tabular-nums path-ltr">
                #{selfOutsideTopFive.rank ?? '—'}
              </span>
            </span>
          </span>
          <span className="font-display font-bold text-[13px] text-[#FFD600] tabular-nums shrink-0">
            {selfOutsideTopFive.hasMarks
              ? `${formatPoints(selfOutsideTopFive.totalPoints)} ${tx('pts', 'نقطة')}`
              : tx('No marks yet', 'لا توجد درجات بعد')}
          </span>
        </div>
      )}
    </div>
  );
}
