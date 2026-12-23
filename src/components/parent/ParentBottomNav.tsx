import { Bell, Home, TrendingUp, User, Users } from 'lucide-react';
import type { ParentContentTab } from '../../lib/navPersistence';
import type { I18nKey } from '../../lib/i18n';
import { useLanguage } from '../../lib/languageContext';

interface ParentBottomNavProps {
  activeTab: ParentContentTab;
  unreadCount: number;
  onSelectTab: (tab: ParentContentTab) => void;
}

const NAV_ITEMS: Array<{
  id: ParentContentTab;
  labelKey: I18nKey;
  Icon: typeof Home;
}> = [
  { id: 'home', labelKey: 'navHome', Icon: Home },
  { id: 'children', labelKey: 'navMyChildren', Icon: Users },
  { id: 'progress', labelKey: 'navProgress', Icon: TrendingUp },
  { id: 'notifications', labelKey: 'navNotifications', Icon: Bell },
  { id: 'profile', labelKey: 'navProfile', Icon: User },
];

export function ParentBottomNav({
  activeTab,
  unreadCount,
  onSelectTab,
}: ParentBottomNavProps) {
  const { t, tx } = useLanguage();
  return (
    <nav
      aria-label={tx('Parent navigation', 'تنقل ولي الأمر', 'Navigation parent')}
      className="fixed bottom-0 left-0 right-0 z-40 bg-[#0B0B0B]/95 backdrop-blur-md border-t border-white/[0.08] pb-[env(safe-area-inset-bottom)]"
    >
      <div className="max-w-3xl mx-auto grid grid-cols-5 h-[var(--path-parent-nav-h)]">
        {NAV_ITEMS.map(({ id, labelKey, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? 'page' : undefined}
              className="relative min-h-[44px] min-w-0 w-full px-1 flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#FFD600]"
            >
              <span className="relative">
                <Icon
                  className={`w-[21px] h-[21px] transition-colors ${
                    isActive ? 'text-[#FFD600]' : 'text-[#8C8C8C]'
                  }`}
                  strokeWidth={isActive ? 2.3 : 1.85}
                />
                {id === 'notifications' && unreadCount > 0 && (
                  <span className="absolute -top-1.5 ltr:-right-2 rtl:-left-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FFD600] text-black text-[10px] font-display font-bold leading-none flex items-center justify-center tabular-nums">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </span>
              <span
                className={`text-[10px] font-medium tracking-[-0.01em] rtl:tracking-normal whitespace-nowrap truncate max-w-full ${
                  isActive ? 'text-[#FFD600]' : 'text-[#8C8C8C]'
                }`}
              >
                {t(labelKey)}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
