// Serialisers: the only place database rows become API payloads.
//
// H1 (answer leakage) is enforced here by allow-lists. A card field that is not
// named in `PUBLIC_CARD_FIELDS` cannot reach a player, even if the query selects
// it, because `publicCard` builds a brand-new object instead of spreading the
// row. The regression tests in worker/dto.test.ts fail if a hidden field shows
// up in a serialised player payload.
//
// Rows come from PostgREST in snake_case; the SPA (and the previous tRPC
// contract) uses camelCase, so every mapper renames explicitly.

export type CardRow = {
  id: number | string;
  story_id: number | string;
  stage_id: number | string | null;
  category_id?: number | string | null;
  puzzle_piece_id?: number | string | null;
  title: string;
  body: string;
  detail: string | null;
  card_type: string;
  difficulty: string;
  is_distractor: boolean;
  educational_explanation?: string | null;
  biblical_reference: string | null;
  question: string | null;
  answer?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
};

/** Fields a player is allowed to receive. */
export const PUBLIC_CARD_FIELDS = [
  "id",
  "storyId",
  "categoryId",
  "title",
  "body",
  "detail",
  "cardType",
  "difficulty",
  "biblicalReference",
  "question",
  "active",
] as const;

/**
 * Fields that must never appear in a player payload.
 * `answer` and `educationalExplanation` are the spoilers H1 is about.
 */
export const HIDDEN_CARD_FIELDS = [
  "answer",
  "educationalExplanation",
  "educational_explanation",
] as const;

export type PublicCard = {
  id: number;
  storyId: number;
  categoryId: number | null;
  title: string;
  body: string;
  detail: string | null;
  cardType: string;
  difficulty: string;
  biblicalReference: string | null;
  question: string | null;
  active: boolean;
};

export const toNumber = (value: number | string | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);
export const toNullableNumber = (value: number | string | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/**
 * A decoy must look like any other card: its "distractor" type is shown to
 * players as a plain information card.
 */
export function playerCardType(cardType: string | null | undefined): string {
  return !cardType || cardType === "distractor" ? "information" : cardType;
}

/**
 * Player-facing card. Never includes answers or explanations, nor the stage
 * or the decoy flag: the deck mixes every stage, and those would give the
 * answer away.
 *
 * Accepts both shapes it is fed in practice: PostgREST rows (snake_case) and the
 * camelCase JSON returned by the `sq_public_card` SQL projection.
 */
export function publicCard(row: CardRow): PublicCard {
  const source = row as CardRow & Record<string, unknown>;
  return {
    id: toNumber(row.id),
    storyId: toNumber((source.story_id ?? source.storyId) as number),
    categoryId: toNullableNumber((source.category_id ?? source.categoryId) as number | null),
    title: row.title,
    body: row.body,
    detail: row.detail ?? null,
    cardType: playerCardType((source.card_type ?? source.cardType) as string),
    difficulty: row.difficulty,
    biblicalReference: row.biblical_reference ?? null,
    question: row.question ?? null,
    active: row.active,
  };
}

/** Content-admin card, including the answer. Only reachable through adminProcedure. */
export function adminCard(row: CardRow) {
  return {
    ...publicCard(row),
    stageId: toNullableNumber(row.stage_id),
    isDistractor: row.is_distractor,
    puzzlePieceId: toNullableNumber(row.puzzle_piece_id),
    educationalExplanation: row.educational_explanation ?? null,
    answer: row.answer ?? null,
    // Always a valid timestamp string: the SPA feeds these straight to `new Date`.
    createdAt: row.created_at ?? new Date(0).toISOString(),
    updatedAt: row.updated_at ?? new Date(0).toISOString(),
  };
}

export type StageRow = {
  id: number | string;
  story_id: number | string;
  stage_number: number;
  completion_mode?: string | null;
  title: string;
  subtitle: string | null;
  description: string | null;
  hint: string | null;
  educational_explanation?: string | null;
  learning_objective?: string | null;
  chapter_intro?: string | null;
  objective?: string | null;
  discovery_title?: string | null;
  discovery_text?: string | null;
  image_path?: string | null;
  blurred_image_path?: string | null;
};

/**
 * Player-facing stage. `educational_explanation` is withheld from players; it
 * is the same spoiler class as a card explanation and only admins need it.
 */
export function publicStage(row: StageRow) {
  return {
    id: toNumber(row.id),
    storyId: toNumber(row.story_id),
    completionMode: row.completion_mode === "maximum" ? "maximum" : "exact",
    stageNumber: row.stage_number,
    title: row.title,
    subtitle: row.subtitle ?? null,
    description: row.description ?? null,
    hint: row.hint ?? null,
    chapterIntro: row.chapter_intro ?? null,
    objective: row.objective ?? null,
    // Whether completing the chapter uncovers something. The discovery itself
    // stays server-side until the team earns it (see stageDiscovery).
    hasDiscovery: Boolean(row.discovery_title || row.discovery_text),
    imageUrl: row.image_path ?? null,
    blurredImageUrl: row.blurred_image_path ?? null,
  };
}

/**
 * A stage's original picture is the puzzle's answer. Players get it only for
 * a stage they are playing or have finished (or every stage once the story is
 * over); every other stage keeps only its blurred picture, so the original
 * cannot be opened from the payload before that stage's gameplay starts.
 */
export function maskUnrevealedStageImages<T extends { id: number; imageUrl: string | null }>(
  stages: T[],
  revealedStageIds: Iterable<number>,
  revealAll = false
): T[] {
  if (revealAll) return stages;
  const revealed = new Set(revealedStageIds);
  return stages.map(stage => (revealed.has(stage.id) ? stage : { ...stage, imageUrl: null }));
}

export function adminStage(row: StageRow) {
  return {
    ...publicStage(row),
    completionMode: row.completion_mode === "maximum" ? "maximum" : "exact",
    educationalExplanation: row.educational_explanation ?? null,
    learningObjective: row.learning_objective ?? null,
    discoveryTitle: row.discovery_title ?? null,
    discoveryText: row.discovery_text ?? null,
  };
}

/** What a chapter reveals, sent only to a team that completed it. */
export function stageDiscovery(row: StageRow) {
  return {
    stageId: toNumber(row.id),
    stageNumber: row.stage_number,
    title: row.discovery_title || row.title,
    text: row.discovery_text ?? null,
    learningObjective: row.learning_objective ?? null,
  };
}

export type StoryRow = {
  id: number | string;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  category: string | null;
  educational_objective?: string | null;
  mission_brief?: string | null;
  final_objective?: string | null;
  conclusion_text?: string | null;
  learning_summary?: string | null;
  /** Added by 20261209120000. */
  auto_start?: boolean | null;
  story_language: string;
  cover_image_path: string | null;
  status: string;
  version: number;
  created_by: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export function publicStory(row: StoryRow) {
  return {
    id: toNumber(row.id),
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle ?? null,
    description: row.description ?? null,
    category: row.category ?? null,
    missionBrief: row.mission_brief ?? null,
    finalObjective: row.final_objective ?? null,
    storyLanguage: row.story_language,
    coverImageUrl: row.cover_image_path ?? null,
    status: row.status,
    version: row.version,
  };
}

export function adminStory(row: StoryRow) {
  return {
    ...publicStory(row),
    educationalObjective: row.educational_objective ?? null,
    conclusionText: row.conclusion_text ?? null,
    learningSummary: row.learning_summary ?? null,
    autoStart: row.auto_start === true,
    createdBy: row.created_by,
    createdAt: row.created_at ?? new Date(0).toISOString(),
    updatedAt: row.updated_at ?? new Date(0).toISOString(),
  };
}

export type PuzzlePieceRow = {
  id: number | string;
  stage_id: number | string;
  piece_index: number;
  row_index: number;
  column_index: number;
  x_percent: number | string;
  y_percent: number | string;
  width_percent: number | string;
  height_percent: number | string;
};

export function puzzlePiece(row: PuzzlePieceRow) {
  return {
    id: toNumber(row.id),
    stageId: toNumber(row.stage_id),
    pieceIndex: row.piece_index,
    rowIndex: row.row_index,
    columnIndex: row.column_index,
    xPercent: Number(row.x_percent),
    yPercent: Number(row.y_percent),
    widthPercent: Number(row.width_percent),
    heightPercent: Number(row.height_percent),
  };
}

export type ClaimRow = {
  id: number | string;
  session_id: number | string;
  card_id: number | string;
  team_id: number | string;
  player_id: number | string;
  status: string;
  claimed_at: string;
  resolved_at: string | null;
  cards?: CardRow | null;
};

/**
 * An active team claim. The embedded card goes through `publicCard`, so even a
 * `select=*,cards(*)` that pulls `answer` out of Postgres cannot leak it.
 */
export function claimWithCard(row: ClaimRow) {
  return {
    id: toNumber(row.id),
    sessionId: toNumber(row.session_id),
    cardId: toNumber(row.card_id),
    teamId: toNumber(row.team_id),
    playerId: toNumber(row.player_id),
    status: row.status,
    claimedAt: row.claimed_at,
    resolvedAt: row.resolved_at ?? null,
    card: row.cards ? publicCard(row.cards) : null,
  };
}

/** Shape returned by the SQL RPCs (already camelCase and already filtered). */
export function rpcCard(value: unknown): PublicCard {
  return publicCard(value as CardRow);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
