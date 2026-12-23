import { useState } from 'react';
import {
  Building2,
  Check,
  Globe,
  Megaphone,
  MoreHorizontal,
  Search,
  Smartphone,
  Users,
  Video,
} from 'lucide-react';
import { PersonalizationHeader } from './PersonalizationHeader';
import { saveDiscoverySource } from '../lib/authApi';
import type { PublicUser } from '../lib/authApi';
import { DISCOVERY_SOURCE_LABELS } from '../lib/personalization';
import type { DiscoverySourceId } from '../lib/personalization';
import { useLanguage } from '../lib/languageContext';
import { localizeDiscoverySource } from '../lib/i18n';

interface PersonalizationDiscoverySourceProps {
  initialSource?: DiscoverySourceId | null;
  progress?: number;
  onBack?: () => void;
  onComplete: (user: PublicUser) => void;
}

function InstagramGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.4" cy="6.6" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function TikTokGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M14 3v11.5a3.5 3.5 0 1 1-3-3.46" />
      <path d="M14 3c.6 2.8 2.4 4.6 5.2 5" />
    </svg>
  );
}

function YouTubeGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2.5" y="5.5" width="19" height="13" rx="4" />
      <polygon points="10.2,9.3 15.3,12 10.2,14.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

function FacebookGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M15 3.5h-2.5A3.5 3.5 0 0 0 9 7v3H6.5v3.5H9v7h3.5v-7h3l.5-3.5h-3.5V7.5c0-.6.4-1 1-1H15V3.5Z" />
    </svg>
  );
}

const SOURCE_OPTIONS: Array<{
  id: Exclude<DiscoverySourceId, 'skipped'>;
  renderIcon: (className: string) => React.ReactNode;
}> = [
  { id: 'friend_family', renderIcon: (c) => <Users className={c} strokeWidth={1.9} /> },
  { id: 'instagram', renderIcon: (c) => <InstagramGlyph className={c} /> },
  { id: 'tiktok', renderIcon: (c) => <TikTokGlyph className={c} /> },
  { id: 'youtube', renderIcon: (c) => <YouTubeGlyph className={c} /> },
  { id: 'facebook', renderIcon: (c) => <FacebookGlyph className={c} /> },
  { id: 'search_engine', renderIcon: (c) => <Search className={c} strokeWidth={1.9} /> },
  { id: 'school_work', renderIcon: (c) => <Building2 className={c} strokeWidth={1.9} /> },
  { id: 'app_store', renderIcon: (c) => <Smartphone className={c} strokeWidth={1.9} /> },
  { id: 'online_ad', renderIcon: (c) => <Megaphone className={c} strokeWidth={1.9} /> },
  { id: 'influencer', renderIcon: (c) => <Video className={c} strokeWidth={1.9} /> },
  { id: 'website_article', renderIcon: (c) => <Globe className={c} strokeWidth={1.9} /> },
  { id: 'other', renderIcon: (c) => <MoreHorizontal className={c} strokeWidth={1.9} /> },
];

export function PersonalizationDiscoverySource({
  initialSource = null,
  progress = 0.6,
  onBack,
  onComplete,
}: PersonalizationDiscoverySourceProps) {
  const { language, t, tx } = useLanguage();
  const [selected, setSelected] = useState<DiscoverySourceId | null>(() =>
    initialSource && initialSource !== 'skipped' ? initialSource : null,
  );
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const persistChoice = async (choice: DiscoverySourceId) => {
    if (isSaving) return;
    setError(null);
    setIsSaving(true);
    const result = await saveDiscoverySource(choice);
    setIsSaving(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onComplete(result.user);
  };

  return (
    <section className="animate-screen-enter min-h-[100dvh] w-full bg-[#080808] text-white flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))]">
      <PersonalizationHeader
        progress={progress}
        onBack={onBack}
        rightAction={{
          label: t('skip'),
          onClick: () => void persistChoice('skipped'),
          disabled: isSaving,
        }}
      />

      <div className="w-full max-w-[560px] flex-1 flex flex-col justify-center py-8 sm:py-10">
        <div className="text-center space-y-2.5 mb-8">
          <h1 className="font-display font-bold text-[clamp(1.65rem,5.5vw,2.1rem)] leading-[1.18] tracking-[-0.02em] text-white text-balance">
            {tx('How did you hear about us?', 'كيف سمعت عن PATH؟', 'Comment avez-vous entendu parler de nous ?')}
          </h1>
          <p className="text-[15px] leading-[1.55] text-[#A3A3A3]">
            {tx(
              "We'd love to know how you discovered PATH.",
              'يسعدنا معرفة كيف تعرّفت على PATH.',
              'Nous serions ravis de savoir comment vous avez découvert PATH.',
            )}
          </p>
        </div>

        <div
          role="radiogroup"
          aria-label={tx(
            'How did you hear about us?',
            'كيف سمعت عن PATH؟',
            'Comment avez-vous entendu parler de nous ?',
          )}
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          {SOURCE_OPTIONS.map(({ id, renderIcon }) => {
            const isSelected = selected === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => {
                  setSelected(id);
                  setError(null);
                }}
                className={`group w-full min-h-[60px] rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border-[1.5px] text-start cursor-pointer select-none transition-[transform,border-color,background-color] duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD600] ${
                  isSelected
                    ? 'bg-[#171406] border-[#FFD600]'
                    : 'bg-[#121212] border-[#242424] hover:border-[#3A3A3A] hover:bg-[#161616]'
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-180 ${
                      isSelected
                        ? 'bg-[#FFD600] text-black'
                        : 'bg-[#1C1C1C] text-[#D4D4D4] group-hover:text-white'
                    }`}
                  >
                    {renderIcon('w-[18px] h-[18px]')}
                  </div>

                  <span
                    className={`text-[14px] leading-[1.32] font-medium transition-colors duration-180 ${
                      isSelected ? 'text-white' : 'text-[#EAEAEA]'
                    }`}
                  >
                    {localizeDiscoverySource(id, DISCOVERY_SOURCE_LABELS[id], language)}
                  </span>
                </div>

                <div
                  aria-hidden="true"
                  className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-[background-color,border-color] duration-180 ${
                    isSelected
                      ? 'bg-[#FFD600] border-[#FFD600] text-black'
                      : 'border-[#333333] bg-transparent'
                  }`}
                >
                  {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                </div>
              </button>
            );
          })}
        </div>

        {error && (
          <p
            role="alert"
            className="mt-5 text-center text-[13px] leading-[1.5] text-[#FF7A7A]"
          >
            {error}
          </p>
        )}
      </div>

      <div className="w-full max-w-[560px]">
        <button
          type="button"
          onClick={() => selected && void persistChoice(selected)}
          disabled={!selected || isSaving}
          className={`w-full min-h-[56px] px-8 rounded-2xl font-display font-bold text-[16px] tracking-[0.01em] flex items-center justify-center whitespace-nowrap select-none transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] ${
            selected && !isSaving
              ? 'bg-[#FFD600] text-black hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.98] cursor-pointer'
              : 'bg-[#1F1F1F] text-[#666666] cursor-not-allowed'
          }`}
        >
          {isSaving ? t('saving') : t('continueBtn')}
        </button>
      </div>
    </section>
  );
}
