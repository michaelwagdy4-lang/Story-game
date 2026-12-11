// Arabic/English catalog for page-level UI copy.
//
// The shell and the sign-in screen use keyed dictionaries in `i18n.ts`. Page
// bodies carry a lot of copy, so they use their Arabic source string as the
// catalog key (the Arabic text inside `tr(...)`). That keeps the source readable
// in place and
// keeps English in exactly one table, which `uiText.test.ts` holds complete.
//
// `tr` reads the language that `applyLanguage` publishes, so it can be called
// from render helpers that are not themselves components. Every page that shows
// this copy calls `useLanguage()` once at its root, which re-renders the page
// (and therefore its children) when the language changes.

import type { Language } from "./i18n";
import { UI_TEXT_EN } from "./uiTextEn";

let activeLanguage: Language = "ar";

export function setUiLanguage(language: Language): void {
  activeLanguage = language;
}

export function uiLanguage(): Language {
  return activeLanguage;
}

export { UI_TEXT_EN };

/**
 * Translate Arabic UI copy to the active language.
 *
 * `vars` fills `{name}` placeholders, so word order can differ per language.
 */
export function tr(
  arabic: string,
  vars?: Record<string, string | number>
): string {
  const template = activeLanguage === "en" ? UI_TEXT_EN[arabic] ?? arabic : arabic;
  if (!vars) return template;
  let text = template;
  for (const [key, value] of Object.entries(vars)) {
    text = text.split(`{${key}}`).join(String(value));
  }
  return text;
}

/** The separator between names in a list, in the interface language. */
export function listSeparator(): string {
  return uiLanguage() === "en" ? ", " : "، ";
}

/**
 * The names the Worker gives new teams (worker/router.ts TEAM_NAMES). They are
 * stored as data, so they are translated where shown; a name a host typed is
 * shown as written.
 */
const DEFAULT_TEAM_NAMES = new Set([
  "الفريق الذهبي",
  "الفريق الفيروزي",
  "الفريق الأزرق",
  "الفريق المرجاني",
  "الفريق البنفسجي",
  "الفريق الأخضر",
  "الفريق البرتقالي",
  "الفريق الوردي",
  "الفريق النيلي",
  "الفريق الليموني",
  "الفريق السماوي",
  "الفريق الوردي الداكن",
]);

/** A team's name in the interface language. */
export function teamLabel<T extends string | null | undefined>(name: T): T {
  return (name && DEFAULT_TEAM_NAMES.has(name) ? tr(name) : name) as T;
}
