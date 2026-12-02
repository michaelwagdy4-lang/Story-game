import { describe, expect, it } from "vitest";
import { wrongAnswerFeedback } from "./gameFeedback";

describe("wrong answer feedback", () => {
  it.each([
    [1, "إجابة غير صحيحة. عقوبة هذه الغرفة نقطة واحدة، وأُعيدت البطاقة."],
    [0, "إجابة غير صحيحة. لا تُخصم نقاط في هذه الغرفة، وأُعيدت البطاقة."],
    [7, "إجابة غير صحيحة. عقوبة هذه الغرفة 7 نقاط، وأُعيدت البطاقة."],
  ])("uses the configured penalty %i", (penalty, expected) => {
    expect(wrongAnswerFeedback(penalty)).toBe(expected);
  });
});
