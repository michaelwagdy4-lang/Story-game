/**
 * Achievements: earned from the authoritative records (card claims and the
 * score ledger), never from anything the client reports. Nothing is stored,
 * so an achievement cannot be granted twice or drift from the game itself.
 */

export type AchievementId =
  | "first-light"
  | "steady-hand"
  | "explorer"
  | "whole-team"
  | "flawless-chapter"
  | "first-to-finish"
  | "journey-complete";

export type Achievement = {
  id: AchievementId;
  scope: "player" | "team";
  earned: boolean;
  earnedAt: string | null;
};

type ClaimLike = { id: number; teamId: number; playerId: number; status: string; resolvedAt: string | null };
type LedgerLike = {
  team_id: number | null;
  player_id: number | null;
  stage_id: number | null;
  event_type: string;
  idempotency_key: string;
  created_at: string;
};

export const ACHIEVEMENT_ORDER: AchievementId[] = [
  "first-light",
  "steady-hand",
  "explorer",
  "whole-team",
  "flawless-chapter",
  "first-to-finish",
  "journey-complete",
];

const STEADY_HAND = 3;
const EXPLORER = 5;

function byTime<T>(items: T[], at: (item: T) => string) {
  return [...items].sort((a, b) => Date.parse(at(a)) - Date.parse(at(b)));
}

export function buildAchievements(input: {
  playerId: number;
  teamId: number | null;
  teamPlayerIds: number[];
  claims: ClaimLike[];
  ledger: LedgerLike[];
  stageCount: number;
}): Achievement[] {
  const { playerId, teamId } = input;
  const earned = new Map<AchievementId, string>();
  if (teamId === null) return ACHIEVEMENT_ORDER.map(id => ({ id, scope: scopeOf(id), earned: false, earnedAt: null }));

  const wrongKeys = new Set(input.ledger.filter(row => row.event_type === "wrong_card").map(row => row.idempotency_key));
  // Every resolved play of the player, in order: correct, or wrong (a return
  // without a penalty is a free choice, not a mistake).
  const plays = byTime(
    input.claims.filter(claim => claim.teamId === teamId && claim.resolvedAt && claim.status !== "claimed"),
    claim => claim.resolvedAt!
  ).flatMap(claim => {
    if (claim.status === "placed") return [{ claim, correct: true }];
    if (wrongKeys.has(`wrong-card:${claim.id}`)) return [{ claim, correct: false }];
    return [];
  });
  const mine = plays.filter(play => play.claim.playerId === playerId);

  const myCorrect = mine.filter(play => play.correct);
  if (myCorrect[0]) earned.set("first-light", myCorrect[0].claim.resolvedAt!);
  if (myCorrect[EXPLORER - 1]) earned.set("explorer", myCorrect[EXPLORER - 1].claim.resolvedAt!);
  let streak = 0;
  for (const play of mine) {
    streak = play.correct ? streak + 1 : 0;
    if (streak === STEADY_HAND) {
      earned.set("steady-hand", play.claim.resolvedAt!);
      break;
    }
  }

  // Whole team: every current teammate has placed at least one correct card.
  const firstCorrect = new Map<number, string>();
  for (const play of plays) {
    if (play.correct && !firstCorrect.has(play.claim.playerId)) firstCorrect.set(play.claim.playerId, play.claim.resolvedAt!);
  }
  if (input.teamPlayerIds.length > 1 && input.teamPlayerIds.every(id => firstCorrect.has(id))) {
    earned.set("whole-team", input.teamPlayerIds.map(id => firstCorrect.get(id)!).sort((a, b) => Date.parse(b) - Date.parse(a))[0]);
  }

  // Chapters: completion time per (team, stage), from the bonus rows.
  const completions = new Map<string, string>();
  for (const row of input.ledger) {
    if (row.event_type !== "stage_completion" || row.team_id === null || row.stage_id === null) continue;
    const key = `${row.team_id}:${row.stage_id}`;
    const current = completions.get(key);
    if (!current || Date.parse(row.created_at) < Date.parse(current)) completions.set(key, row.created_at);
  }
  const teamWrongStages = new Set(
    input.ledger.filter(row => row.event_type === "wrong_card" && row.team_id === teamId).map(row => row.stage_id)
  );
  const ownCompletions = byTime(
    [...completions].filter(([key]) => key.startsWith(`${teamId}:`)).map(([key, at]) => ({ stageId: Number(key.split(":")[1]), at })),
    item => item.at
  );
  const flawless = ownCompletions.find(item => !teamWrongStages.has(item.stageId));
  if (flawless) earned.set("flawless-chapter", flawless.at);
  const first = ownCompletions.find(item =>
    [...completions].every(([key, at]) => !key.endsWith(`:${item.stageId}`) || Date.parse(at) >= Date.parse(item.at))
  );
  if (first) earned.set("first-to-finish", first.at);
  if (input.stageCount > 0 && ownCompletions.length >= input.stageCount) {
    earned.set("journey-complete", ownCompletions[ownCompletions.length - 1].at);
  }

  return ACHIEVEMENT_ORDER.map(id => ({ id, scope: scopeOf(id), earned: earned.has(id), earnedAt: earned.get(id) ?? null }));
}

function scopeOf(id: AchievementId): "player" | "team" {
  return id === "first-light" || id === "steady-hand" || id === "explorer" ? "player" : "team";
}
