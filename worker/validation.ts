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
  categoryId?: number | null;
};

export type ValidatableCategoryLimit = {
  stageId: number;
  categoryId: number;
  requiredCount: number;
  maxCount: number;
};

export type ValidatableCategory = { id: number; nameAr: string };

export type CategoryValidationContext = {
  categories?: readonly ValidatableCategory[];
  limits?: readonly ValidatableCategoryLimit[];
};

export type ValidatableConfig = {
  stageId: number;
  rows: number;
  columns: number;
  totalPieces: number;
};

// Mirrors the database check stage_puzzle_configs_total_fits_grid
// (20261208120000_shared_story_deck): sq_sync_stage_puzzle sizes a stage's
// picture to its card count, so a grid may end with a shorter last row
// (7 cards → 3 × 3 grid holding 7 pieces). Requiring a full grid here made
// every synced stage fail the publish check.
export function isValidPuzzleGeometry(config: Pick<ValidatableConfig, "rows" | "columns" | "totalPieces">): boolean {
  const { rows, columns, totalPieces } = config;
  return (
    Number.isInteger(rows) &&
    Number.isInteger(columns) &&
    Number.isInteger(totalPieces) &&
    rows > 0 &&
    columns > 0 &&
    totalPieces > 0 &&
    totalPieces <= rows * columns
  );
}

export function validateStoryForPublishing(
  workspace: { stages: readonly ValidatableStage[]; cards: readonly ValidatableCard[] },
  configs: readonly ValidatableConfig[],
  target: ValidationTarget,
  categoryContext: CategoryValidationContext = {}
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

    // Category configuration: every stage that declares limits must have enough
    // eligible cards to satisfy its required counts.
    const categoryNames = new Map((categoryContext.categories ?? []).map(category => [category.id, category.nameAr]));
    const stageLimits = (categoryContext.limits ?? []).filter(limit => limit.stageId === stage.id);
    for (const limit of stageLimits) {
      if (!Number.isInteger(limit.requiredCount) || !Number.isInteger(limit.maxCount)) {
        issues.push({
          code: "CATEGORY_LIMIT_INVALID",
          scope: "stage",
          stageId: stage.id,
          message: `حدود فئة «${categoryNames.get(limit.categoryId) ?? limit.categoryId}» في المرحلة «${stage.title}» غير صالحة.`,
        });
        continue;
      }
      if (limit.requiredCount < 0 || limit.maxCount < limit.requiredCount) {
        issues.push({
          code: "CATEGORY_LIMIT_INVALID",
          scope: "stage",
          stageId: stage.id,
          message: `الحد الأقصى لفئة «${categoryNames.get(limit.categoryId) ?? limit.categoryId}» يجب أن يكون أكبر من أو يساوي المطلوب.`,
        });
      }
      // Only this stage's own cards can be accepted on it: sq_place_card and
      // sq_submit_answer judge a story-wide card (no stage) as not a match, so
      // counting those here let a stage pass that could never be finished.
      const eligible = stageCards.filter(
        card => card.active && !card.isDistractor && card.categoryId === limit.categoryId
      ).length;
      if (eligible < limit.requiredCount) {
        issues.push({
          code: "INSUFFICIENT_CATEGORY_CARDS",
          scope: "stage",
          stageId: stage.id,
          message: `المرحلة «${stage.title}» تحتاج ${limit.requiredCount} كروت من فئة «${categoryNames.get(limit.categoryId) ?? limit.categoryId}»، والمتاح ${eligible}.`,
        });
      }
    }
    if (stageLimits.length) {
      const totalRequired = stageLimits.reduce((sum, limit) => sum + Math.max(0, limit.requiredCount), 0);
      if (totalRequired <= 0) {
        issues.push({
          code: "CATEGORY_LIMITS_EMPTY",
          scope: "stage",
          stageId: stage.id,
          message: `المرحلة «${stage.title}» تحتاج حدًا واحدًا على الأقل أكبر من صفر.`,
        });
      }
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
      if (!isValidPuzzleGeometry(config)) {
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
    if (!card.categoryId) {
      issues.push({
        code: "CARD_CATEGORY_MISSING",
        scope: "card",
        message: `الكارت «${card.title}» يحتاج فئة (صلاة / موقف / استجابة / حاضرا).`,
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
