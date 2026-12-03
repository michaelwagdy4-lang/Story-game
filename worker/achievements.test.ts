import { describe, expect, it } from "vitest";
import { buildAchievements } from "./achievements";

const at = (minute: number) => `2026-12-03T10:${String(minute).padStart(2, "0")}:00.000Z`;
const claim = (id: number, playerId: number, status: string, minute: number, teamId = 1) => ({
  id,
  teamId,
  playerId,
  status,
  resolvedAt: at(minute),
});
const wrong = (claimId: number, stageId = 10, teamId = 1) => ({
  team_id: teamId,
  player_id: null,
  stage_id: stageId,
  event_type: "wrong_card",
  idempotency_key: `wrong-card:${claimId}`,
  created_at: at(0),
});
const completion = (teamId: number, stageId: number, minute: number, playerId = 1) => ({
  team_id: teamId,
  player_id: playerId,
  stage_id: stageId,
  event_type: "stage_completion",
  idempotency_key: `stage-completion:1:${teamId}:${stageId}:player:${playerId}`,
  created_at: at(minute),
});
const earned = (list: ReturnType<typeof buildAchievements>) => list.filter(item => item.earned).map(item => item.id);

describe("buildAchievements", () => {
  it("rewards a first correct card, three in a row and five in total", () => {
    const claims = [
      claim(1, 1, "placed", 1),
      claim(2, 1, "returned", 2),
      claim(3, 1, "placed", 3),
      claim(4, 1, "placed", 4),
      claim(5, 1, "placed", 5),
      claim(6, 1, "placed", 6),
    ];
    const list = buildAchievements({ playerId: 1, teamId: 1, teamPlayerIds: [1], claims, ledger: [wrong(2)], stageCount: 2 });
    expect(earned(list)).toEqual(["first-light", "steady-hand", "explorer"]);
    expect(list.find(item => item.id === "steady-hand")?.earnedAt).toBe(at(5));
  });

  it("does not count a free return as a mistake, nor a teammate's cards as the player's", () => {
    const claims = [claim(1, 1, "placed", 1), claim(2, 1, "returned", 2), claim(3, 1, "placed", 3), claim(4, 2, "placed", 4), claim(5, 1, "placed", 5)];
    const list = buildAchievements({ playerId: 1, teamId: 1, teamPlayerIds: [1, 2], claims, ledger: [], stageCount: 1 });
    expect(earned(list)).toEqual(["first-light", "steady-hand", "whole-team"]);
  });

  it("rewards a flawless chapter, the first team to finish it and the whole journey", () => {
    const ledger = [completion(1, 10, 5), completion(1, 10, 5, 2), completion(2, 10, 7), completion(1, 11, 9), wrong(8, 11)];
    const list = buildAchievements({ playerId: 1, teamId: 1, teamPlayerIds: [1], claims: [], ledger, stageCount: 2 });
    expect(earned(list)).toEqual(["flawless-chapter", "first-to-finish", "journey-complete"]);
    const rival = buildAchievements({ playerId: 3, teamId: 2, teamPlayerIds: [3], claims: [], ledger, stageCount: 2 });
    expect(earned(rival)).toEqual(["flawless-chapter"]);
  });

  it("ignores other teams' plays and gives nothing to a player without a team", () => {
    const claims = [claim(1, 1, "placed", 1, 2)];
    expect(earned(buildAchievements({ playerId: 1, teamId: 1, teamPlayerIds: [1], claims, ledger: [], stageCount: 1 }))).toEqual([]);
    expect(earned(buildAchievements({ playerId: 1, teamId: null, teamPlayerIds: [], claims, ledger: [], stageCount: 1 }))).toEqual([]);
  });
});
