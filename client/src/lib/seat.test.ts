import { describe, expect, it } from "vitest";
import { SEAT_MAX_AGE_MS, parseSeat, seatDestination } from "./seat";

describe("remembered seat", () => {
  const now = 1_800_000_000_000;

  it("reads a fresh seat", () => {
    expect(parseSeat(JSON.stringify({ code: "ABC123", playerId: 7, savedAt: now - 1000 }), now)).toEqual({
      code: "ABC123",
      playerId: 7,
      savedAt: now - 1000,
    });
  });

  it("forgets an old, malformed or tampered seat", () => {
    expect(parseSeat(JSON.stringify({ code: "ABC123", playerId: 7, savedAt: now - SEAT_MAX_AGE_MS - 1 }), now)).toBeNull();
    expect(parseSeat("not json", now)).toBeNull();
    expect(parseSeat(null, now)).toBeNull();
    expect(parseSeat(JSON.stringify({ code: "../x", playerId: 7, savedAt: now }), now)).toBeNull();
    expect(parseSeat(JSON.stringify({ code: "ABC123", playerId: -1, savedAt: now }), now)).toBeNull();
    expect(parseSeat(JSON.stringify({ code: "ABC123", playerId: 7, savedAt: now + 3_600_000 }), now)).toBeNull();
  });

  it("sends a player to the game once it started, otherwise to the lobby", () => {
    expect(seatDestination("ABC123", 7, "active")).toBe("/play/ABC123/7");
    expect(seatDestination("ABC123", 7, "paused")).toBe("/play/ABC123/7");
    expect(seatDestination("ABC123", 7, "countdown")).toBe("/play/ABC123/7");
    expect(seatDestination("ABC123", 7, "lobby")).toBe("/join/ABC123");
  });
});
