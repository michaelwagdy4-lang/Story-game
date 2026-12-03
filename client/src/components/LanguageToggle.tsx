import { useLanguage } from "@/contexts/LanguageContext";
import { tr } from "@/lib/uiText";

/**
 * Switches the interface between Arabic (RTL) and English (LTR). Shown on the
 * player screens too, so a player always sees — and can change — the language
 * every message, toast and dialog uses.
 */
export function LanguageToggle({ className = "control-button" }: { className?: string }) {
  const { language, toggleLanguage } = useLanguage();
  return (
    <button
      className={className}
      type="button"
      onClick={toggleLanguage}
      aria-label={language === "ar" ? "Switch to English layout" : tr("التبديل إلى العربية")}
      title={language === "ar" ? "English" : tr("العربية")}
      lang={language === "ar" ? "en" : "ar"}
      data-testid="language-toggle"
    >
      {language === "ar" ? "EN" : tr("ع")}
    </button>
  );
}
