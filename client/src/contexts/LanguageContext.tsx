import {
  applyLanguage,
  LANGUAGE_STORAGE_KEY,
  directionFor,
  readStoredLanguage,
  translate,
  type Direction,
  type Language,
  type TranslationKey,
} from "@/lib/i18n";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

type LanguageContextValue = {
  language: Language;
  direction: Direction;
  setLanguage: (language: Language) => void;
  toggleLanguage: () => void;
  t: (key: TranslationKey) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

/**
 * Owns the active language for the whole app.
 *
 * `dir`/`lang` are applied to <html> in one place and restored before the first
 * paint (the initializer runs during the first render), so a refresh never
 * flashes the wrong direction and no page can disagree with the stored choice.
 */
export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const stored = readStoredLanguage();
    applyLanguage(stored);
    return stored;
  });

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    applyLanguage(next);
  }, []);

  // Derived outside the updater on purpose: the updater must stay pure (React
  // invokes it twice in StrictMode), while applying the language is a side effect.
  const toggleLanguage = useCallback(() => {
    setLanguage(language === "ar" ? "en" : "ar");
  }, [language, setLanguage]);

  // Keep the document in sync if the value is changed outside this provider.
  useEffect(() => {
    applyLanguage(language);
  }, [language]);

  // A language picked in another tab (the host console next to a player
  // screen, say) applies here too, so no tab keeps showing the other language.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LANGUAGE_STORAGE_KEY) return;
      if (event.newValue !== "ar" && event.newValue !== "en") return;
      // Apply before re-rendering, exactly as setLanguage does: `tr()` reads
      // the applied language, so rendering first painted the old language.
      applyLanguage(event.newValue);
      setLanguageState(event.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      direction: directionFor(language),
      setLanguage,
      toggleLanguage,
      t: (key: TranslationKey) => translate(language, key),
    }),
    [language, setLanguage, toggleLanguage]
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error("useLanguage must be used inside a LanguageProvider");
  }
  return context;
}
