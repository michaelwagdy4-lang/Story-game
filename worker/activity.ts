/**
 * The team activity feed: what happened in the player's own team, newest
 * first, built from the authoritative records (card claims and the score
 * ledger). Nothing here is stored separately, so the feed cannot drift from
 * the game itself, and it never includes another team's moves.
 */

export type ActivityKind = "draw" | "correct" | "wrong" | "returned" | "stage";

export type TeamActivity = {
  id: string;
  kind: ActivityKind;
  at: string;
  playerId: number | null;
  playerName: string | null;
  cardTitle: string | null;
  points: number | null;
  stageNumber: number | null;
};

type ClaimLike = {
  id: number;
  teamId: number;
  playerId: number;
  status: string;
  claimedAt: string;
  resolvedAt: string | null;
  card: { title: string } | null;
};

type LedgerLike = {
  team_id: number | null;
  stage_id: number | null;
  event_type: string;
  points_delta: number;
  idempotency_key: string;
  created_at: string;
};

export function buildTeamActivity(input: {
  teamId: number | null;
  claims: ClaimLike[];
  ledger: LedgerLike[];
  players: { id: number; displayName: string }[];
  stages: { id: number; stageNumber: number }[];
  limit?: number;
}): TeamActivity[] {
  const { teamId } = input;
  if (teamId === null) return [];
  const names = new Map(input.players.map(player => [player.id, player.displayName]));
  const stageNumbers = new Map(input.stages.map(stage => [stage.id, stage.stageNumber]));
  const teamLedger = input.ledger.filter(row => row.team_id === teamId);
  const ledgerByKey = new Map(teamLedger.map(row => [row.idempotency_key, row]));

  const events: TeamActivity[] = [];
  for (const claim of input.claims) {
    if (claim.teamId !== teamId) continue;
    const base = {
      playerId: claim.playerId,
      playerName: names.get(claim.playerId) ?? null,
      stageNumber: null,
    };
    // A card is shown face up only once it was played; a draw stays anonymous
    // so the feed never reveals what a teammate is still holding.
    events.push({ ...base, id: `draw:${claim.id}`, kind: "draw", at: claim.claimedAt, cardTitle: null, points: null });
    if (!claim.resolvedAt) continue;
    const title = claim.card?.title ?? null;
    if (claim.status === "placed") {
      const ledger = ledgerByKey.get(`correct-card:${claim.id}`);
      events.push({ ...base, id: `correct:${claim.id}`, kind: "correct", at: claim.resolvedAt, cardTitle: title, points: ledger?.points_delta ?? null });
    } else if (claim.status === "returned") {
      const wrong = ledgerByKey.get(`wrong-card:${claim.id}`);
      events.push(
        wrong
          ? { ...base, id: `wrong:${claim.id}`, kind: "wrong", at: claim.resolvedAt, cardTitle: title, points: wrong.points_delta }
          : { ...base, id: `returned:${claim.id}`, kind: "returned", at: claim.resolvedAt, cardTitle: title, points: null }
      );
    }
  }

  // The completion bonus is one ledger row per teammate: one event per stage.
  const completedStages = new Set<number>();
  for (const row of teamLedger) {
    if (row.event_type !== "stage_completion" || row.stage_id === null || completedStages.has(row.stage_id)) continue;
    completedStages.add(row.stage_id);
    events.push({
      id: `stage:${row.stage_id}`,
      kind: "stage",
      at: row.created_at,
      playerId: null,
      playerName: null,
      cardTitle: null,
      points: row.points_delta,
      stageNumber: stageNumbers.get(row.stage_id) ?? null,
    });
  }

  // Newest first; on the same instant, the outcome after the draw.
  const order: Record<ActivityKind, number> = { draw: 0, returned: 1, wrong: 1, correct: 1, stage: 2 };
  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || order[b.kind] - order[a.kind]);
  return events.slice(0, input.limit ?? 20);
}
