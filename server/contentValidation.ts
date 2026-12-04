import type { StagePuzzleConfig } from "../drizzle/schema";
import type { StoryWorkspace } from "./db";

export type ContentValidationIssue = {
  code: string;
  scope: "story" | "stage" | "card" | "puzzle";
  stageId?: number;
  message: string;
};

export type ContentValidationResult = {
  valid: boolean;
  issues: ContentValidationIssue[];
};

type ValidationTarget = "approved" | "published";
type Config = Pick<StagePuzzleConfig, "stageId" | "rows" | "columns" | "totalPieces">;

export function validateStoryForPublishing(
  workspace: StoryWorkspace,
  configs: readonly Config[],
  target: ValidationTarget
): ContentValidationResult {
  const issues: ContentValidationIssue[] = [];
  const configByStage = new Map(configs.map(config => [config.stageId, config]));
  const stages = [...workspace.stages].sort((a, b) => a.stageNumber - b.stageNumber);

  if (!stages.length) {
    issues.push({ code: "NO_STAGES", scope: "story", message: "أضف مرحلة واحدة على الأقل قبل اعتماد القصة." });
  }
  if (!workspace.cards.length) {
    issues.push({ code: "NO_CARDS", scope: "story", message: "أضف كارتًا واحدًا على الأقل قبل اعتماد القصة." });
  }

  stages.forEach((stage, index) => {
    const expectedNumber = index + 1;
    if (stage.stageNumber !== expectedNumber) {
      issues.push({ code: "STAGE_ORDER", scope: "stage", stageId: stage.id, message: `رقم المرحلة ${stage.stageNumber} غير متسلسل؛ المتوقع ${expectedNumber}.` });
    }
    if (!stage.imageUrl?.trim()) {
      issues.push({ code: "STAGE_ARTWORK", scope: "stage", stageId: stage.id, message: `المرحلة «${stage.title}» تحتاج صورة أصلية قبل النشر.` });
    }

    const stageCards = workspace.cards.filter(card => card.stageId === stage.id);
    const playableCards = stageCards.filter(card => card.active && !card.isDistractor);
    if (!playableCards.length) {
      issues.push({ code: "NO_PLAYABLE_CARDS", scope: "stage", stageId: stage.id, message: `المرحلة «${stage.title}» لا تحتوي كروتًا صحيحة نشطة.` });
    }

    const config = configByStage.get(stage.id);
    if (!config) {
      issues.push({ code: "NO_PUZZLE_CONFIG", scope: "puzzle", stageId: stage.id, message: `لم يتم إعداد Puzzle للمرحلة «${stage.title}».` });
    } else {
      // A synced grid may end with a shorter last row (stage_puzzle_configs_total_fits_grid).
      const validDimensions = config.rows > 0 && config.columns > 0 && config.totalPieces > 0 && config.totalPieces <= config.rows * config.columns;
      if (!validDimensions) {
        issues.push({ code: "INVALID_PUZZLE_CONFIG", scope: "puzzle", stageId: stage.id, message: `إعداد Puzzle للمرحلة «${stage.title}» غير صالح.` });
      }
      if (playableCards.length < config.totalPieces) {
        issues.push({ code: "INSUFFICIENT_CARDS", scope: "puzzle", stageId: stage.id, message: `المرحلة «${stage.title}» تحتاج ${config.totalPieces} كروت صحيحة نشطة، والمتاح ${playableCards.length}.` });
      }
    }
  });

  workspace.cards.forEach(card => {
    if (card.cardType === "distractor" && !card.isDistractor) {
      issues.push({ code: "DISTRACTOR_FLAG", scope: "card", message: `الكارت «${card.title}» نوعه مشتت لكنه غير معلّم كمشتت.` });
    }
    if (card.stageId !== null && !stages.some(stage => stage.id === card.stageId)) {
      issues.push({ code: "CARD_STAGE_REFERENCE", scope: "card", message: `الكارت «${card.title}» مرتبط بمرحلة غير موجودة.` });
    }
  });

  // Approval may expose the draft to reviewers, but publishing/launching must be fully playable.
  const blockingIssues = target === "approved"
    ? issues.filter(issue => issue.code !== "NO_PUZZLE_CONFIG" && issue.code !== "INSUFFICIENT_CARDS")
    : issues;
  return { valid: blockingIssues.length === 0, issues };
}
