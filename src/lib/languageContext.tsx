import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { applyLanguageSettings } from './settingsApi';
import type { AppLanguage } from './settingsApi';
import { t as translateKey, tx as translatePair } from './i18n';
import type { I18nKey } from './i18n';

const UI_PREFS_CACHE_KEY = 'path_ui_prefs_v1';
const LANG_EVENT_NAME = 'path:language-change';

function readInitialLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'en';
  try {
    const raw = window.localStorage.getItem(UI_PREFS_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { language?: unknown };
      if (parsed.language === 'ar') return 'ar';
      if (parsed.language === 'fr') return 'fr';
      if (parsed.language === 'en') return 'en';
    }
  } catch {
    // Ignore restricted storage errors
  }
  return document.documentElement.lang === 'ar'
    ? 'ar'
    : document.documentElement.lang === 'fr'
      ? 'fr'
      : 'en';
}

export function emitLanguageChange(language: AppLanguage): void {
  if (typeof window === 'undefined') return;
  applyLanguageSettings(language);
  window.dispatchEvent(new CustomEvent<AppLanguage>(LANG_EVENT_NAME, { detail: language }));
}

interface LanguageContextValue {
  language: AppLanguage;
  isRtl: boolean;
  dir: 'ltr' | 'rtl';
  setLanguage: (lang: AppLanguage, persistCache?: boolean) => void;
  t: (key: I18nKey) => string;
  tx: (en: string, ar: string, fr?: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<AppLanguage>(() => readInitialLanguage());

  const applyAndSet = useCallback((next: AppLanguage, persistCache = true) => {
    const normalized: AppLanguage = next === 'ar' ? 'ar' : next === 'fr' ? 'fr' : 'en';
    setLanguageState(normalized);
    applyLanguageSettings(normalized);
    if (persistCache && typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(UI_PREFS_CACHE_KEY);
        const existing = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        window.localStorage.setItem(
          UI_PREFS_CACHE_KEY,
          JSON.stringify({ ...existing, language: normalized }),
        );
      } catch {
        // Ignore storage write errors
      }
    }
  }, []);

  useEffect(() => {
    applyLanguageSettings(language);
  }, [language]);

  useEffect(() => {
    const onLangEvent = (event: Event) => {
      const next = (event as CustomEvent<AppLanguage>).detail;
      if (next === 'ar' || next === 'fr' || next === 'en') {
        setLanguageState(next);
      }
    };
    window.addEventListener(LANG_EVENT_NAME, onLangEvent);
    return () => window.removeEventListener(LANG_EVENT_NAME, onLangEvent);
  }, []);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      isRtl: language === 'ar',
      dir: language === 'ar' ? 'rtl' : 'ltr',
      setLanguage: applyAndSet,
      t: (key: I18nKey) => translateKey(language, key),
      tx: (en: string, ar: string, fr?: string) => translatePair(language, en, ar, fr),
    }),
    [language, applyAndSet],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    const fallbackLang: AppLanguage =
      typeof document !== 'undefined' && document.documentElement.lang === 'ar'
        ? 'ar'
        : typeof document !== 'undefined' && document.documentElement.lang === 'fr'
          ? 'fr'
          : 'en';
    return {
      language: fallbackLang,
      isRtl: fallbackLang === 'ar',
      dir: fallbackLang === 'ar' ? 'rtl' : 'ltr',
      setLanguage: (next: AppLanguage) => emitLanguageChange(next),
      t: (key: I18nKey) => translateKey(fallbackLang, key),
      tx: (en: string, ar: string, fr?: string) => translatePair(fallbackLang, en, ar, fr),
    };
  }
  return ctx;
}
