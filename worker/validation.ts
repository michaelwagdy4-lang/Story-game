// Port of server/contentValidation.ts for the Worker.
//
// Pure functions: no database, no platform APIs, so the same rules can be unit
// tested without a Workers runtime. Behaviour is intentionally identical to the
// legacy validator, including the approval/publish distinction.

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

export type ValidatableStage = {
  id: number;
  stageNumber: number;
  title: string;
  imageUrl: string | null;
};

export type ValidatableCard = {
  id: number;
  title: string;
  stageId: number | null;
  active: boolean;
  isDistractor: boolean;
  cardType: string;
};

export type ValidatableConfig = {
  stageId: number;
  rows: number;
  columns: number;
  totalPieces: number;
};

export function validateStoryForPublishing(
  workspace: { stages: readonly ValidatableStage[]; cards: readonly ValidatableCard[] },
  configs: readonly ValidatableConfig[],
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
      issues.push({
        code: "STAGE_ORDER",
        scope: "stage",
        stageId: stage.id,
        message: `رقم المرحلة ${stage.stageNumber} غير متسلسل؛ المتوقع ${expectedNumber}.`,
      });
    }
    if (!stage.imageUrl?.trim()) {
      issues.push({
        code: "STAGE_ARTWORK",
        scope: "stage",
        stageId: stage.id,
        message: `المرحلة «${stage.title}» تحتاج صورة أصلية قبل النشر.`,
      });
    }

    const stageCards = workspace.cards.filter(card => card.stageId === stage.id);
    const playableCards = stageCards.filter(card => card.active && !card.isDistractor);
    if (!playableCards.length) {
      issues.push({
        code: "NO_PLAYABLE_CARDS",
        scope: "stage",
        stageId: stage.id,
        message: `المرحلة «${stage.title}» لا تحتوي كروتًا صحيحة نشطة.`,
      });
    }

    const config = configByStage.get(stage.id);
    if (!config) {
      issues.push({
        code: "NO_PUZZLE_CONFIG",
        scope: "puzzle",
        stageId: stage.id,
        message: `لم يتم إعداد Puzzle للمرحلة «${stage.title}».`,
      });
    } else {
      const validDimensions =
        config.rows > 0 && config.columns > 0 && config.totalPieces === config.rows * config.columns;
      if (!validDimensions) {
        issues.push({
          code: "INVALID_PUZZLE_CONFIG",
          scope: "puzzle",
          stageId: stage.id,
          message: `إعداد Puzzle للمرحلة «${stage.title}» غير صالح.`,
        });
      }
      if (playableCards.length < config.totalPieces) {
        issues.push({
          code: "INSUFFICIENT_CARDS",
          scope: "puzzle",
          stageId: stage.id,
          message: `المرحلة «${stage.title}» تحتاج ${config.totalPieces} كروت صحيحة نشطة، والمتاح ${playableCards.length}.`,
        });
      }
    }
  });

  workspace.cards.forEach(card => {
    if (card.cardType === "distractor" && !card.isDistractor) {
      issues.push({
        code: "DISTRACTOR_FLAG",
        scope: "card",
        message: `الكارت «${card.title}» نوعه مشتت لكنه غير معلّم كمشتت.`,
      });
    }
    if (card.stageId !== null && !stages.some(stage => stage.id === card.stageId)) {
      issues.push({
        code: "CARD_STAGE_REFERENCE",
        scope: "card",
        message: `الكارت «${card.title}» مرتبط بمرحلة غير موجودة.`,
      });
    }
  });

  const blockingIssues =
    target === "approved"
      ? issues.filter(issue => issue.code !== "NO_PUZZLE_CONFIG" && issue.code !== "INSUFFICIENT_CARDS")
      : issues;
  return { valid: blockingIssues.length === 0, issues };
}

/** Grid geometry generator (port of server/puzzle.ts buildGridPuzzlePieces). */
export function buildGridPuzzlePieces(
  stageId: number,
  config: { rows: number; columns: number; totalPieces: number }
) {
  if (!Number.isInteger(stageId) || stageId < 1) throw new Error("Puzzle stageId must be a positive integer");
  if (!Number.isInteger(config.rows) || config.rows < 1) throw new Error("Puzzle rows must be a positive integer");
  if (!Number.isInteger(config.columns) || config.columns < 1) {
    throw new Error("Puzzle columns must be a positive integer");
  }
  if (config.totalPieces !== config.rows * config.columns) {
    throw new Error("Puzzle totalPieces must equal rows × columns");
  }

  const edge = (index: number, size: number) => Math.floor((100 * index) / size);

  return Array.from({ length: config.totalPieces }, (_, pieceIndex) => {
    const rowIndex = Math.floor(pieceIndex / config.columns);
    const columnIndex = pieceIndex % config.columns;
    const xPercent = edge(columnIndex, config.columns);
    const yPercent = edge(rowIndex, config.rows);
    const nextX = edge(columnIndex + 1, config.columns);
    const nextY = edge(rowIndex + 1, config.rows);
    return {
      piece_index: pieceIndex,
      row_index: rowIndex,
      column_index: columnIndex,
      x_percent: xPercent,
      y_percent: yPercent,
      width_percent: nextX - xPercent,
      height_percent: nextY - yPercent,
    };
  });
}
