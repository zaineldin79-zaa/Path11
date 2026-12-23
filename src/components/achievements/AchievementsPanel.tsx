import { useEffect, useState } from 'react';
import { Award, BookMarked, CalendarCheck2, CheckCircle2, GraduationCap, Sparkles, Timer, Trophy, Users } from 'lucide-react';
import { fetchAchievements } from '../../lib/expansionApi';
import type { AchievementItem } from '../../lib/expansionApi';
import { playPathSound } from '../../lib/pathAudio';
import { useLanguage } from '../../lib/languageContext';

function BadgeIcon({ name, unlocked }: { name: string; unlocked: boolean }) {
  const cls = `w-5 h-5 ${unlocked ? 'text-[#FFD600]' : 'text-[#555555]'}`;
  switch (name) {
    case 'timer':
      return <Timer className={cls} />;
    case 'calendar':
      return <CalendarCheck2 className={cls} />;
    case 'check':
      return <CheckCircle2 className={cls} />;
    case 'users':
      return <Users className={cls} />;
    case 'sparkles':
      return <Sparkles className={cls} />;
    case 'graduation':
      return <GraduationCap className={cls} />;
    case 'book':
      return <BookMarked className={cls} />;
    case 'award':
      return <Award className={cls} />;
    default:
      return <Trophy className={cls} />;
  }
}

export function AchievementsPanel() {
  const { language, tx } = useLanguage();
  const [items, setItems] = useState<AchievementItem[]>([]);
  const [unlockedCount, setUnlockedCount] = useState(0);
  const [newlyUnlocked, setNewlyUnlocked] = useState<AchievementItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetchAchievements().then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) return;
      setItems(res.data.achievements);
      setUnlockedCount(res.data.unlockedCount);
      if (res.data.newlyUnlocked.length > 0) {
        setNewlyUnlocked(res.data.newlyUnlocked);
        playPathSound('ui_success');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5">
        <div className="h-20 rounded-2xl bg-[#171717] animate-pulse" />
      </section>
    );
  }

  return (
    <section className="rounded-3xl bg-[#111111] border border-[#222222] p-5 space-y-4 text-start">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
            <Trophy className="w-4 h-4 text-[#FFD600]" />
          </div>
          <div>
            <h2 className="font-display font-bold text-[16px] text-white">
              {tx('PATH Achievements', 'إنجازات PATH')}
            </h2>
            <p className="text-[12px] text-[#8C8C8C]">
              {tx(
                'Earned from genuine milestones — never alters official grades or AutoPoints',
                'تُمنح من إنجازاتك الفعلية فقط — لا تؤثر على الدرجات أو النقاط',
              )}
            </p>
          </div>
        </div>
        <span className="font-display font-bold text-[14px] text-[#FFD600] tabular-nums shrink-0">
          {unlockedCount}/{items.length}
        </span>
      </div>

      {newlyUnlocked.length > 0 && (
        <div className="rounded-2xl bg-[#191606] border border-[#FFD600]/60 px-4 py-3 text-[13px] text-[#FFE97D] animate-screen-enter">
          <span className="font-display font-bold">
            {tx('New badge unlocked! ', 'تم فتح شارة جديدة! ')}
          </span>
          {newlyUnlocked.map((b) => (language === 'ar' ? b.titleAr : b.titleEn)).join(' · ')}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {items.map((badge) => (
          <div
            key={badge.code}
            className={`rounded-2xl border p-3.5 flex items-start gap-3 transition-all ${
              badge.unlocked
                ? 'bg-[#17150B] border-[#FFD600]/35'
                : 'bg-[#151515] border-[#222222] opacity-65'
            }`}
          >
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                badge.unlocked
                  ? 'bg-[#FFD600]/12 border-[#FFD600]/40'
                  : 'bg-[#1D1D1D] border-[#2C2C2C]'
              }`}
            >
              <BadgeIcon name={badge.iconName} unlocked={badge.unlocked} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <p className="text-[13.5px] font-semibold text-white truncate">
                {language === 'ar' ? badge.titleAr : badge.titleEn}
              </p>
              <p className="text-[11.5px] text-[#9A9A9A] leading-snug">
                {language === 'ar' ? badge.descriptionAr : badge.descriptionEn}
              </p>
              {badge.unlocked && badge.unlockedAt && (
                <p className="text-[10.5px] text-[#FFD600] path-ltr">
                  {badge.unlockedAt.slice(0, 10)}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
