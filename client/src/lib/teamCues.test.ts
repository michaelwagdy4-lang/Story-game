import { describe, expect, it } from "vitest";
import type { TeamActivityItem } from "@/components/game/TeamActivityFeed";
import { freshTeammateEvents } from "./teamCues";

const item = (id: string, kind: TeamActivityItem["kind"], playerId: number | null): TeamActivityItem => ({
  id,
  kind,
  at: "2026-12-03T20:00:00Z",
  playerId,
  playerName: playerId ? `P${playerId}` : null,
  cardTitle: "Card",
  points: null,
  stageNumber: kind === "stage" ? 1 : null,
});

describe("freshTeammateEvents", () => {
  it("treats the first snapshot as history", () => {
    expect(freshTeammateEvents(null, [item("correct:1", "correct", 2)], 1)).toEqual([]);
  });

  it("returns a teammate's new correct placement and a new stage", () => {
    const known = new Set(["correct:1"]);
    const items = [item("stage:5", "stage", null), item("correct:2", "correct", 2), item("correct:1", "correct", 2)];
    expect(freshTeammateEvents(known, items, 1).map(entry => entry.id)).toEqual(["stage:5", "correct:2"]);
  });

  it("leaves out the player's own moves and draws, returns and wrong answers", () => {
    const known = new Set<string>();
    const items = [
      item("correct:3", "correct", 1),
      item("draw:4", "draw", 2),
      item("returned:5", "returned", 2),
      item("wrong:6", "wrong", 2),
    ];
    expect(freshTeammateEvents(known, items, 1)).toEqual([]);
  });
});
