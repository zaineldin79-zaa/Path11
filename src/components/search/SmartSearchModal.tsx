import { useEffect, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { fetchSmartSearch } from '../../lib/expansionApi';
import type { SmartSearchResult } from '../../lib/expansionApi';
import { useLanguage } from '../../lib/languageContext';

interface SmartSearchModalProps {
  onClose: () => void;
  onNavigate: (target: SmartSearchResult['navTarget']) => void;
}

export function SmartSearchModal({ onClose, onNavigate }: SmartSearchModalProps) {
  const { language, tx } = useLanguage();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SmartSearchResult[]>([]);
  const [suggestions, setSuggestions] = useState<SmartSearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void fetchSmartSearch(query).then((res) => {
        if (!active) return;
        setLoading(false);
        if (res.ok) {
          setResults(res.data.results);
          setSuggestions(res.data.suggestions);
        }
      });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const list = query.trim() ? results : suggestions;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tx('PATH Smart Search', 'البحث الذكي في PATH')}
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-xs flex items-start justify-center p-4 pt-[max(3.5rem,env(safe-area-inset-top))]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] rounded-3xl bg-[#111111] border border-[#282828] overflow-hidden shadow-2xl"
      >
        <div className="px-4 py-3 border-b border-[#222222] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[#FFD600] shrink-0" />
          <input
            autoFocus
            type="text"
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx(
              'Search classrooms, assignments, tasks, settings…',
              'ابحث في الفصول، الواجبات، المهام، الإعدادات…',
            )}
            className="flex-1 bg-transparent text-[14.5px] text-white placeholder-[#7A7A7A] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('Close search', 'إغلاق البحث')}
            className="w-8 h-8 rounded-lg hover:bg-[#1F1F1F] flex items-center justify-center text-[#A3A3A3] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-3 space-y-1.5 text-start">
          {!query.trim() && (
            <p className="px-2 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-[#8C8C8C]">
              {tx('Quick Suggestions', 'اقتراحات سريعة')}
            </p>
          )}
          {loading ? (
            <p className="px-3 py-6 text-center text-[13px] text-[#8C8C8C]">
              {tx('Searching…', 'جارٍ البحث…')}
            </p>
          ) : list.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-[#8C8C8C]">
              {tx('No matching results found for your account.', 'لم يتم العثور على نتائج مطابقة لحسابك.')}
            </p>
          ) : (
            list.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.navTarget);
                  onClose();
                }}
                className="w-full rounded-2xl bg-[#161616] hover:bg-[#1D1D1D] border border-[#242424] px-3.5 py-2.5 flex items-center justify-between gap-3 text-start cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold text-white truncate" dir="auto">
                    {language === 'ar' && item.titleAr ? item.titleAr : item.title}
                  </p>
                  <p className="text-[11.5px] text-[#8C8C8C] truncate" dir="auto">
                    {item.category} · {item.subtitle}
                  </p>
                </div>
                <ArrowRight className="w-4 h-4 text-[#737373] shrink-0 rtl:rotate-180" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
