export function wrongAnswerFeedback(wrongPenalty: number): string {
  if (wrongPenalty <= 0) {
    return "إجابة غير صحيحة. لا تُخصم نقاط في هذه الغرفة، وأُعيدت البطاقة.";
  }
  const points =
    wrongPenalty === 1
      ? "نقطة واحدة"
      : wrongPenalty === 2
        ? "نقطتين"
        : wrongPenalty <= 10
          ? `${wrongPenalty} نقاط`
          : `${wrongPenalty} نقطة`;
  return `إجابة غير صحيحة. عقوبة هذه الغرفة ${points}، وأُعيدت البطاقة.`;
}
