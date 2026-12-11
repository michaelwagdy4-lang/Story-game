import { describe, expect, it } from "vitest";
import { gameUpdateSchema, isOtherTeamUpdate } from "../shared/realtime";
import { moveUpdate } from "./notify";

describe("moveUpdate: the room hears about a card move", () => {
  const presence = [
    { playerId: 5, teamId: 1 },
    { playerId: 8, teamId: 2 },
  ];

  it("names the author of an ordinary move, so other teams refresh lazily", () => {
    const update = moveUpdate("placeCard", 8, 40, { storyCompleted: false });
    expect(update).toEqual({ type: "game:update", reason: "placeCard", playerId: 8, claimId: 40 });
    expect(isOtherTeamUpdate(1, presence, update.playerId)).toBe(true);
  });

  it("sends the move that ends the game as a room status change, so nobody waits for it", () => {
    for (const reason of ["placeCard", "submitAnswer"] as const) {
      const update = moveUpdate(reason, 8, 40, { storyCompleted: true });
      expect(update).toEqual({ type: "game:update", reason: "room:status" });
      expect(gameUpdateSchema.safeParse(update).success).toBe(true);
      expect(isOtherTeamUpdate(1, presence, update.playerId)).toBe(false);
    }
  });
});
