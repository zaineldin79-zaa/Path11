import { ClipboardList, GraduationCap, Home, User } from 'lucide-react';
import { useLanguage } from '../../lib/languageContext';
import type { I18nKey } from '../../lib/i18n';

export type TeacherNavTab = 'home' | 'classes' | 'assignments' | 'profile';

interface TeacherBottomNavProps {
  activeTab: TeacherNavTab;
  onSelectTab: (tab: TeacherNavTab) => void;
}

const ITEMS: Array<{ id: TeacherNavTab; labelKey: I18nKey; Icon: typeof Home }> = [
  { id: 'home', labelKey: 'navHome', Icon: Home },
  { id: 'classes', labelKey: 'navClasses', Icon: GraduationCap },
  { id: 'assignments', labelKey: 'navAssignments', Icon: ClipboardList },
  { id: 'profile', labelKey: 'navProfile', Icon: User },
];

export function TeacherBottomNav({ activeTab, onSelectTab }: TeacherBottomNavProps) {
  const { t, tx } = useLanguage();
  return (
    <nav
      aria-label={tx('Teacher navigation', 'تنقل المعلم', 'Navigation enseignant')}
      className="fixed bottom-0 left-0 right-0 z-40 w-full"
    >
      <div className="relative bg-[#0B0B0B]/95 backdrop-blur-md border-t border-[#1D1D1D] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-[640px] mx-auto grid grid-cols-4 items-center px-2 sm:px-4 h-[var(--path-teacher-nav-h)]">
          {ITEMS.map(({ id, labelKey, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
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
                  {t(labelKey)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
