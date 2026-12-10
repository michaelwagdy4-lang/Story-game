import { afterEach, describe, expect, it } from "vitest";
import { PLAYER_ERROR_SOURCES, errorCode, playerErrorMessage } from "./playerErrors";
import { setUiLanguage } from "./uiText";
import { UI_TEXT_EN } from "./uiTextEn";

afterEach(() => setUiLanguage("ar"));

const ARABIC = /[؀-ۿ]/;

/** Messages the worker and the SQL RPCs really send (worker/router.ts, supabase/migrations). */
const RAW_SERVER_MESSAGES = [
  { message: "The deck is empty", data: { code: "CONFLICT", appCode: "DECK_EMPTY" } },
  { message: "Return or place your team's current card first", data: { code: "CONFLICT", appCode: "CLAIM_ACTIVE" } },
  { message: "That team is full", data: { code: "CONFLICT", appCode: "TEAM_FULL" } },
  { message: "The host closed this team", data: { code: "FORBIDDEN", appCode: "TEAM_LOCKED" } },
  { message: "GAME_PAUSED: The host paused the game", data: { code: "BAD_REQUEST" } },
  { message: "GAME_NOT_ACTIVE: The game is not active", data: { code: "BAD_REQUEST" } },
  { message: "PLAYER_REMOVED: The host removed you from this room", data: { code: "FORBIDDEN" } },
  { message: "Room not found", data: { code: "NOT_FOUND" } },
  { message: "Player session is invalid", data: { code: "FORBIDDEN" } },
  { message: "The game has not started yet", data: { code: "BAD_REQUEST" } },
  { message: "This card cannot be returned by your team", data: { code: "FORBIDDEN" } },
  { message: "Too many join attempts; retry in 12s", data: { code: "TOO_MANY_REQUESTS" } },
  { message: "Could not find the 'avatar_key' column of 'room_players' in the schema cache", data: { code: "INTERNAL_SERVER_ERROR" } },
  { message: "duplicate key value violates unique constraint \"x\"", data: { code: "INTERNAL_SERVER_ERROR" } },
  { message: "Failed to fetch", data: null },
];

describe("player error messages", () => {
  it.each(["ar", "en"] as const)("never shows a raw server message (%s)", language => {
    setUiLanguage(language);
    for (const error of RAW_SERVER_MESSAGES) {
      const shown = playerErrorMessage(error);
      expect(shown).not.toBe(error.message);
      expect(shown).not.toMatch(/[A-Z]{3,}_[A-Z]+/); // no machine codes
      if (language === "ar") expect(shown).toMatch(ARABIC);
      else expect(shown).not.toMatch(ARABIC);
    }
  });

  it("maps the worker's machine code to Arabic and English", () => {
    const error = { message: "The deck is empty", data: { appCode: "DECK_EMPTY" } };
    setUiLanguage("ar");
    expect(playerErrorMessage(error)).toBe("لا توجد كروت متاحة في المجموعة الآن.");
    setUiLanguage("en");
    expect(playerErrorMessage(error)).toBe("No cards are available in the deck right now.");
  });

  it("reads a CODE: prefix when there is no appCode", () => {
    expect(errorCode({ message: "GAME_PAUSED: The host paused the game" })).toBe("GAME_PAUSED");
    expect(playerErrorMessage({ message: "GAME_PAUSED: The host paused the game" })).toBe("الجلسة متوقفة مؤقتًا");
  });

  it("speaks of stages in a stage room", () => {
    const full = { message: "That team is full", data: { appCode: "TEAM_FULL" } };
    expect(playerErrorMessage(full, { stageRoom: true })).toBe("امتلأت هذه المرحلة للتو، اختر مرحلة أخرى.");
    expect(playerErrorMessage(full)).toBe("امتلأ هذا الفريق للتو، اختر فريقًا آخر.");
  });

  it("interpolates the retry delay", () => {
    const error = { message: "Too many join attempts; retry in 12s", data: { code: "TOO_MANY_REQUESTS" } };
    expect(playerErrorMessage(error)).toBe("محاولات كثيرة. حاول مرة أخرى بعد 12 ثانية.");
    setUiLanguage("en");
    expect(playerErrorMessage(error)).toBe("Too many attempts. Try again in 12 seconds.");
  });

  it("translates the server's own Arabic messages", () => {
    const error = { message: "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.", data: { code: "CONFLICT" } };
    expect(playerErrorMessage(error)).toBe(error.message);
    setUiLanguage("en");
    expect(playerErrorMessage(error)).toBe("This category is complete; no more cards of it can be added.");
  });

  it("falls back to a generic localized message for unknown errors", () => {
    const error = { message: "relation \"x\" does not exist", data: { code: "INTERNAL_SERVER_ERROR" } };
    expect(playerErrorMessage(error)).toBe("حدث خطأ غير متوقع. حاول مرة أخرى.");
    setUiLanguage("en");
    expect(playerErrorMessage(error)).toBe("Something went wrong. Please try again.");
  });

  it("has an English translation for every message it can show", () => {
    const missing = [...new Set(PLAYER_ERROR_SOURCES)].filter(source => !(source in UI_TEXT_EN));
    expect(missing).toEqual([]);
  });
});

describe("input that breaks the server's rules", () => {
  it("says which field is wrong instead of a generic error", () => {
    const tooShort = { message: "[...zod issues...]", data: { code: "BAD_REQUEST", appCode: "INVALID_INPUT", invalidFields: ["password"] } };
    expect(playerErrorMessage(tooShort)).toBe("كلمة مرور الغرفة يجب أن تكون 4 أحرف على الأقل، أو اتركها فارغة.");
    setUiLanguage("en");
    expect(playerErrorMessage(tooShort)).toBe("The room password must be at least 4 characters, or leave it empty.");
  });

  it("falls back to a clear invalid-input message for other fields", () => {
    expect(
      playerErrorMessage({ message: "x", data: { code: "BAD_REQUEST", appCode: "INVALID_INPUT", invalidFields: ["storyId"] } })
    ).toBe("بعض البيانات غير صحيحة. راجعها وحاول مرة أخرى.");
  });
});

