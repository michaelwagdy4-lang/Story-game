import { tr } from "./uiText";

export function wrongAnswerFeedback(wrongPenalty: number): string {
  if (wrongPenalty <= 0) {
    return tr("إجابة غير صحيحة. لا تُخصم نقاط في هذه الغرفة، وأُعيدت البطاقة.");
  }
  const points =
    wrongPenalty === 1
      ? tr("نقطة واحدة")
      : wrongPenalty === 2
        ? tr("نقطتين")
        : wrongPenalty <= 10
          ? tr("{count} نقاط", { count: wrongPenalty })
          : tr("{count} نقطة", { count: wrongPenalty });
  return tr("إجابة غير صحيحة. عقوبة هذه الغرفة {points}، وأُعيدت البطاقة.", {
    points,
  });
}
