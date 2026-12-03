import { tr } from "./uiText";

// Arabic counted noun: 1 → نقطة واحدة, 2 → نقطتين, 3–10 → N نقاط, 11+ → N نقطة.
// English: one point, two points, N points.

export function wrongAnswerFeedback(wrongPenalty: number): string {
  if (wrongPenalty <= 0) {
    return tr("إجابة غير صحيحة. لا تُخصم نقاط في هذه الغرفة، وتمت إعادة البطاقة إلى مجموعة البطاقات.");
  }
  const points =
    wrongPenalty === 1
      ? tr("نقطة واحدة")
      : wrongPenalty === 2
        ? tr("نقطتين")
        : wrongPenalty <= 10
          ? tr("{count} نقاط", { count: wrongPenalty })
          : tr("{count} نقطة", { count: wrongPenalty });
  return tr("إجابة غير صحيحة. عقوبة هذه الغرفة هي خصم {points}، وتمت إعادة البطاقة إلى مجموعة البطاقات.", {
    points,
  });
}
