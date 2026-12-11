import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listSeparator, teamLabel, tr, uiLanguage, setUiLanguage } from "./uiText";
import { UI_TEXT_EN } from "./uiTextEn";

const CLIENT_ROOT = path.resolve(import.meta.dirname, "..");
const ARABIC = /[\u0600-\u06FF]/;

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(tsx?|ts)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [full]
      : [];
  });
}

/** Every `tr("…")` key used by the client, with the file that uses it. */
function usedKeys(): Array<{ key: string; file: string }> {
  const keys: Array<{ key: string; file: string }> = [];
  for (const file of sourceFiles(CLIENT_ROOT)) {
    if (file.endsWith(path.join("lib", "uiTextEn.ts"))) continue;
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
      keys.push({
        key: JSON.parse(match[1]) as string,
        file: path.relative(CLIENT_ROOT, file),
      });
    }
  }
  return keys;
}

describe("UI copy catalog", () => {
  it("translates every Arabic string used with tr()", () => {
    const missing = usedKeys()
      .filter(({ key }) => ARABIC.test(key) && !(key in UI_TEXT_EN))
      .map(({ key, file }) => `${file}: ${key}`);
    expect(missing).toEqual([]);
  });

  it("has no Arabic left in the English catalog", () => {
    const arabicValues = Object.entries(UI_TEXT_EN)
      .filter(([, value]) => ARABIC.test(value))
      .map(([key]) => key);
    // The language-toggle glyph is the one intentional exception.
    expect(arabicValues).toEqual(["ع"]);
  });

  it("keeps placeholders identical in both languages", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
    const mismatched = Object.entries(UI_TEXT_EN)
      .filter(([arabic, english]) => placeholders(arabic).join() !== placeholders(english).join())
      .map(([arabic]) => arabic);
    expect(mismatched).toEqual([]);
  });

  // The bug this guards: `tr("الأقصى")` followed by `{limit.maxCount}` renders
  // "Maximum5" in English, because concatenating a translated word and a number
  // in JSX has no separator. Numbers must travel inside the catalogue entry as a
  // placeholder, so a placeholder string always needs its variables.
  it("always passes variables for a string that has placeholders", () => {
    const stateless = sourceFiles(CLIENT_ROOT).flatMap(file => {
      if (file.endsWith(path.join("lib", "uiTextEn.ts"))) return [];
      const source = fs.readFileSync(file, "utf8");
      return [...source.matchAll(/\btr\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)]
        .map(match => ({ key: JSON.parse(`"${match[1]}"`) as string, file }))
        .filter(({ key }) => /\{\w+\}/.test(key))
        .map(({ key, file }) => `${path.relative(CLIENT_ROOT, file)}: ${key}`);
    });
    expect(stateless).toEqual([]);
  });

  it("has no English entry with stray edge whitespace", () => {
    const padded = Object.entries(UI_TEXT_EN)
      .filter(([, value]) => value !== value.trim())
      .map(([arabic]) => arabic);
    expect(padded).toEqual([]);
  });

  it("falls back to Arabic outside English and interpolates", () => {
    setUiLanguage("ar");
    expect(uiLanguage()).toBe("ar");
    expect(tr("مسودة")).toBe("مسودة");
    expect(tr("تم سحب: {title}", { title: "نحميا" })).toBe("تم سحب: نحميا");

    setUiLanguage("en");
    expect(tr("مسودة")).toBe("Draft");
    expect(tr("تم سحب: {title}", { title: "Nehemiah" })).toBe("Drew: Nehemiah");
    // Unknown keys stay readable rather than rendering a key name.
    expect(tr("نص غير مترجم")).toBe("نص غير مترجم");

    // Values travel through the catalogue so a number can never glue onto a word.
    expect(tr("الأقصى {count}", { count: 5 })).toBe("Max 5");
    expect(tr("الغرفة {code}", { code: "NKH0YR" })).toBe("Room NKH0YR");
    expect(tr("الفريق #{id}", { id: 3 })).toBe("Team #3");
    expect(tr("المرحلة {n}", { n: 2 })).toBe("Stage 2");
    expect(tr("أحسنتم يا {name}!", { name: "Sara" })).toBe("Well done, Sara!");
    setUiLanguage("ar");
  });
});

describe("listSeparator", () => {
  it("uses the Arabic comma in Arabic and a Latin comma in English", () => {
    const before = uiLanguage();
    setUiLanguage("ar");
    expect(["أ", "ب"].join(listSeparator())).toBe("أ، ب");
    setUiLanguage("en");
    expect(["A", "B"].join(listSeparator())).toBe("A, B");
    setUiLanguage(before);
  });
});

describe("teamLabel", () => {
  // The names the Worker gives new teams, read from its source so the two lists
  // cannot drift apart.
  const workerNames = [
    ...fs
      .readFileSync(path.resolve(CLIENT_ROOT, "../../worker/router.ts"), "utf8")
      .split("const TEAM_NAMES = [")[1]
      .split("];")[0]
      .matchAll(/"([^"]+)"/g),
  ].map(match => match[1]);

  it("translates every default team name in English and keeps it in Arabic", () => {
    const before = uiLanguage();
    expect(workerNames).toHaveLength(12);
    setUiLanguage("en");
    for (const name of workerNames) {
      expect(teamLabel(name)).not.toMatch(ARABIC);
    }
    expect(new Set(workerNames.map(name => teamLabel(name))).size).toBe(workerNames.length);
    setUiLanguage("ar");
    for (const name of workerNames) expect(teamLabel(name)).toBe(name);
    setUiLanguage(before);
  });

  it("shows a name the host typed as written, and passes empty values through", () => {
    const before = uiLanguage();
    setUiLanguage("en");
    expect(teamLabel("فريق النسور")).toBe("فريق النسور");
    expect(teamLabel(null)).toBeNull();
    expect(teamLabel(undefined)).toBeUndefined();
    setUiLanguage(before);
  });
});
