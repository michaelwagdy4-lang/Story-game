import { afterEach, describe, expect, it } from "vitest";
import { wrongAnswerFeedback } from "./gameFeedback";
import { setUiLanguage } from "./uiText";

afterEach(() => setUiLanguage("ar"));

describe("wrong answer feedback", () => {
  it("shows the exact Arabic penalty message when Arabic is selected", () => {
    setUiLanguage("ar");
    expect(wrongAnswerFeedback(1)).toBe(
      "إجابة غير صحيحة. عقوبة هذه الغرفة هي خصم نقطة واحدة، وتمت إعادة البطاقة إلى مجموعة البطاقات."
    );
  });

  it("shows the English penalty message only when English is selected", () => {
    setUiLanguage("en");
    expect(wrongAnswerFeedback(1)).toBe(
      "Incorrect answer. This room's penalty is one point, and the card was returned to the deck."
    );
  });

  it.each([
    [0, "إجابة غير صحيحة. لا تُخصم نقاط في هذه الغرفة، وتمت إعادة البطاقة إلى مجموعة البطاقات."],
    [2, "إجابة غير صحيحة. عقوبة هذه الغرفة هي خصم نقطتين، وتمت إعادة البطاقة إلى مجموعة البطاقات."],
    [7, "إجابة غير صحيحة. عقوبة هذه الغرفة هي خصم 7 نقاط، وتمت إعادة البطاقة إلى مجموعة البطاقات."],
    [11, "إجابة غير صحيحة. عقوبة هذه الغرفة هي خصم 11 نقطة، وتمت إعادة البطاقة إلى مجموعة البطاقات."],
  ])("uses Arabic counted-noun grammar for a penalty of %i", (penalty, expected) => {
    setUiLanguage("ar");
    expect(wrongAnswerFeedback(penalty)).toBe(expected);
  });

  it.each([
    [0, "Incorrect answer. This room deducts no points, and the card was returned to the deck."],
    [2, "Incorrect answer. This room's penalty is two points, and the card was returned to the deck."],
    [7, "Incorrect answer. This room's penalty is 7 points, and the card was returned to the deck."],
  ])("uses English plurals for a penalty of %i", (penalty, expected) => {
    setUiLanguage("en");
    expect(wrongAnswerFeedback(penalty)).toBe(expected);
  });
});
