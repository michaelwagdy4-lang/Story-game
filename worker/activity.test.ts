import { describe, expect, it } from "vitest";
import { buildTeamActivity } from "./activity";

const players = [
  { id: 1, displayName: "Mona" },
  { id: 2, displayName: "Omar" },
  { id: 3, displayName: "Rival" },
];
const stages = [{ id: 10, stageNumber: 1 }];
const claim = (id: number, over: Partial<Parameters<typeof buildTeamActivity>[0]["claims"][number]>) => ({
  id,
  teamId: 7,
  playerId: 1,
  status: "claimed",
  claimedAt: `2026-12-03T10:00:0${id}.000Z`,
  resolvedAt: null,
  card: { title: `Card ${id}` },
  ...over,
});
const ledger = (key: string, type: string, points: number, at: string, over: Record<string, unknown> = {}) => ({
  team_id: 7,
  stage_id: 10,
  event_type: type,
  points_delta: points,
  idempotency_key: key,
  created_at: at,
  ...over,
});

describe("buildTeamActivity", () => {
  it("tells correct, wrong and returned cards apart from the ledger, newest first", () => {
    const feed = buildTeamActivity({
      teamId: 7,
      players,
      stages,
      claims: [
        claim(1, { status: "placed", resolvedAt: "2026-12-03T10:01:00.000Z" }),
        claim(2, { playerId: 2, status: "returned", resolvedAt: "2026-12-03T10:02:00.000Z" }),
        claim(3, { status: "returned", resolvedAt: "2026-12-03T10:03:00.000Z" }),
      ],
      ledger: [
        ledger("correct-card:1", "correct_card", 10, "2026-12-03T10:01:00.000Z"),
        ledger("wrong-card:2", "wrong_card", -5, "2026-12-03T10:02:00.000Z"),
      ],
    });
    expect(feed.map(event => event.kind)).toEqual(["returned", "wrong", "correct", "draw", "draw", "draw"]);
    expect(feed[1]).toMatchObject({ playerName: "Omar", cardTitle: "Card 2", points: -5 });
    expect(feed[2]).toMatchObject({ playerName: "Mona", cardTitle: "Card 1", points: 10 });
  });

  it("never shows another team's moves or the title of a card still held", () => {
    const feed = buildTeamActivity({
      teamId: 7,
      players,
      stages,
      claims: [claim(1, {}), claim(2, { teamId: 8, playerId: 3, status: "placed", resolvedAt: "2026-12-03T10:05:00.000Z" })],
      ledger: [ledger("correct-card:2", "correct_card", 10, "2026-12-03T10:05:00.000Z", { team_id: 8 })],
    });
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ kind: "draw", playerName: "Mona", cardTitle: null });
  });

  it("reports a completed chapter once, although every teammate got the bonus", () => {
    const feed = buildTeamActivity({
      teamId: 7,
      players,
      stages,
      claims: [],
      ledger: [
        ledger("stage-completion:1:7:10:player:1", "stage_completion", 50, "2026-12-03T10:09:00.000Z"),
        ledger("stage-completion:1:7:10:player:2", "stage_completion", 50, "2026-12-03T10:09:00.000Z"),
      ],
    });
    expect(feed).toEqual([expect.objectContaining({ kind: "stage", stageNumber: 1, points: 50 })]);
  });

  it("is empty for a player without a team and respects the limit", () => {
    expect(buildTeamActivity({ teamId: null, players, stages, claims: [claim(1, {})], ledger: [] })).toEqual([]);
    const many = Array.from({ length: 9 }, (_, index) => claim(index + 1, {}));
    expect(buildTeamActivity({ teamId: 7, players, stages, claims: many, ledger: [], limit: 4 })).toHaveLength(4);
  });
});
