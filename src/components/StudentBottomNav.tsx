import { BarChart3, Home, User, Users } from 'lucide-react';
import { PathLockButton } from './PathLockButton';
import { useLanguage } from '../lib/languageContext';

export type StudentNavTab = 'home' | 'insights' | 'lock' | 'groups' | 'profile';

interface StudentBottomNavProps {
  activeTab: StudentNavTab;
  onSelectTab: (tab: StudentNavTab) => void;
}

export function StudentBottomNav({
  activeTab,
  onSelectTab,
}: StudentBottomNavProps) {
  const { t, tx } = useLanguage();
  const renderNavItem = (
    tab: Exclude<StudentNavTab, 'lock'>,
    label: string,
    Icon: typeof Home,
  ) => {
    const isActive = activeTab === tab;
    return (
      <button
        key={tab}
        type="button"
        onClick={() => onSelectTab(tab)}
        aria-current={isActive ? 'page' : undefined}
        className={`flex flex-col items-center justify-center gap-1 min-h-[54px] min-w-0 w-full px-1 bg-transparent border-0 cursor-pointer select-none transition-[color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] rounded-xl ${
          isActive ? 'text-[#FFD600]' : 'text-[#8C8C8C] hover:text-[#D4D4D4]'
        }`}
      >
        <Icon className="w-[22px] h-[22px]" strokeWidth={isActive ? 2.2 : 1.75} />
        <span
          className={`text-[10.5px] leading-none tracking-[0.01em] rtl:tracking-normal whitespace-nowrap truncate max-w-full ${
            isActive ? 'font-semibold text-[#FFD600]' : 'font-medium'
          }`}
        >
          {label}
        </span>
      </button>
    );
  };

  return (
    <nav
      aria-label={tx('Primary navigation', 'التنقل الرئيسي', 'Navigation principale')}
      className="fixed bottom-0 left-0 right-0 z-40 w-full"
    >
      {/* Subtle dark top fade backdrop blending seamlessly over scrolled content */}
      <div className="relative bg-[#0B0B0B]/95 backdrop-blur-md border-t border-[#1D1D1D] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-[640px] mx-auto grid grid-cols-5 items-end px-1.5 sm:px-4 h-[var(--path-student-nav-h)]">
          <div className="flex items-center justify-center h-full min-w-0">
            {renderNavItem('home', t('navHome'), Home)}
          </div>

          <div className="flex items-center justify-center h-full min-w-0">
            {renderNavItem('insights', t('navInsights'), BarChart3)}
          </div>

          {/* Exact horizontal center slot dedicated to PATH Lock */}
          <div className="flex flex-col items-center justify-end h-full min-w-0 pb-1 overflow-visible">
            <PathLockButton
              selected={activeTab === 'lock'}
              onClick={() => onSelectTab('lock')}
            />
          </div>

          <div className="flex items-center justify-center h-full min-w-0">
            {renderNavItem('groups', t('navCommunity'), Users)}
          </div>

          <div className="flex items-center justify-center h-full min-w-0">
            {renderNavItem('profile', t('navProfile'), User)}
          </div>
        </div>
      </div>
    </nav>
  );
}
