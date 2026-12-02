import {
  applyLanguage,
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

  const toggleLanguage = useCallback(() => {
    setLanguageState(current => {
      const next: Language = current === "ar" ? "en" : "ar";
      applyLanguage(next);
      return next;
    });
  }, []);

  // Keep the document in sync if the value is changed outside this provider.
  useEffect(() => {
    applyLanguage(language);
  }, [language]);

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
