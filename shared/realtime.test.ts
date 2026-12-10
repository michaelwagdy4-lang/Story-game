import { describe, expect, it } from "vitest";
import {
  isFreshEvent,
  isRateLimited,
  mergePresence,
  parseClientMessage,
  recordMessage,
  remainingSeconds,
  roomSocketUrl,
  serverClockOffset,
  isOtherTeamUpdate,
  type PresenceEntry,
} from "./realtime";

const base = { playerId: 1, displayName: "ليلى", teamId: 2, isHost: false, connected: true, ready: false };

describe("client message validation", () => {
  it("accepts every documented client message", () => {
    for (const message of [
      { v: 2, type: "ping", at: 123 },
      { v: 2, type: "ready", ready: true },
      { v: 2, type: "start" },
      { v: 2, type: "cancel" },
      { v: 2, type: "snapshot" },
    ]) {
      const result = parseClientMessage(JSON.stringify(message));
      expect(result.ok).toBe(true);
    }
  });

  it("rejects unknown, malformed and oversized frames", () => {
    expect(parseClientMessage(JSON.stringify({ type: "ready" }))).toMatchObject({ ok: false, code: "INVALID_MESSAGE" });
    expect(parseClientMessage(JSON.stringify({ v: 2, type: "ready", ready: "yes" }))).toMatchObject({ ok: false });
    expect(parseClientMessage(JSON.stringify({ v: 2, type: "placeCard", score: 999 }))).toMatchObject({ ok: false });
    expect(parseClientMessage(JSON.stringify({ v: 99, type: "start" }))).toMatchObject({ ok: false });
    expect(parseClientMessage("{not json")).toMatchObject({ ok: false, code: "BAD_JSON" });
    expect(parseClientMessage(42)).toMatchObject({ ok: false, code: "BAD_FRAME" });
    expect(parseClientMessage("x".repeat(5000))).toMatchObject({ ok: false, code: "FRAME_TOO_LARGE" });
  });

  it("does not let a client smuggle its own player identity into an action", () => {
    const result = parseClientMessage(
      JSON.stringify({ v: 2, type: "ready", ready: true, playerId: 999 })
    );
    expect(result.ok).toBe(true);
    // Unknown keys are stripped, so the frame cannot address another player.
    if (result.ok) expect(result.message).not.toHaveProperty("playerId");
  });
});

describe("sequence handling", () => {
  it("drops duplicates and stale events", () => {
    expect(isFreshEvent(4, { seq: 5, type: "presence" })).toBe(true);
    expect(isFreshEvent(5, { seq: 5, type: "presence" })).toBe(false);
    expect(isFreshEvent(5, { seq: 3, type: "countdown" })).toBe(false);
  });

  it("always accepts hello (snapshot reset) and pong (no room state)", () => {
    expect(isFreshEvent(99, { seq: 1, type: "hello" })).toBe(true);
    expect(isFreshEvent(99, { seq: 1, type: "pong" })).toBe(true);
  });
});

describe("server-authoritative countdown", () => {
  it("derives remaining seconds from the deadline, not the local clock", () => {
    const endsAt = 1_000_000;
    // Client clock is 30s behind: offset corrects it.
    expect(remainingSeconds(endsAt, 30_000, 967_000)).toBe(3);
    expect(remainingSeconds(endsAt, 30_000, 1_030_000)).toBe(0);
    expect(remainingSeconds(endsAt, 0, 999_500)).toBe(1);
  });

  it("computes the offset from the server timestamp", () => {
    expect(serverClockOffset(5_000, 4_000)).toBe(1_000);
    expect(serverClockOffset(5_000, 7_000)).toBe(-2_000);
  });
});

describe("presence", () => {
  it("collapses duplicate player entries instead of adding a second row", () => {
    const first: PresenceEntry = { ...base, ready: false };
    const duplicate: PresenceEntry = { ...base, ready: true };
    expect(mergePresence([first], [duplicate])).toEqual([{ ...duplicate }]);
  });

  it("keeps the host first and never drops a player", () => {
    const host: PresenceEntry = { ...base, playerId: 9, displayName: "القائد", isHost: true };
    const other: PresenceEntry = { ...base, playerId: 2, displayName: "سامر" };
    const merged = mergePresence([other], [host]);
    expect(merged.map(entry => entry.playerId)).toEqual([9, 2]);
  });

  it("applies a disconnect update to the existing entry", () => {
    const merged = mergePresence([{ ...base, connected: true, ready: true }], [{ ...base, connected: false, ready: false }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ connected: false, ready: false });
    expect(JSON.stringify(merged)).not.toContain("profileId");
    expect(JSON.stringify(merged)).not.toContain("joinedAt");
  });
});

describe("rate limiting", () => {
  it("allows a burst up to the cap and rejects beyond it", () => {
    let history: number[] = [];
    for (let index = 0; index < 40; index += 1) {
      expect(isRateLimited(history, 1_000 + index)).toBe(false);
      history = recordMessage(history, 1_000 + index);
    }
    expect(isRateLimited(history, 1_100)).toBe(true);
    // After the window slides, messages are accepted again.
    expect(isRateLimited(history, 20_000)).toBe(false);
  });
});

describe("socket url", () => {
  it("keeps https on ws and routes to the room path", () => {
    expect(roomSocketUrl("https://story.example", "abc123", 7, "guest-session-1234")).toBe(
      "wss://story.example/api/ws/room/ABC123?playerId=7&guestSession=guest-session-1234"
    );
    expect(roomSocketUrl("http://localhost:3000", "abc123", 7, "guest-session-1234")).toContain(
      "ws://localhost:3000/api/ws/room/ABC123"
    );
  });
});

describe("isOtherTeamUpdate", () => {
  const presence = [
    { playerId: 1, teamId: 10 },
    { playerId: 2, teamId: 20 },
    { playerId: 3, teamId: null },
  ];
  it("is true only for a known author on a known other team", () => {
    expect(isOtherTeamUpdate(10, presence, 2)).toBe(true);
    expect(isOtherTeamUpdate(10, presence, 1)).toBe(false);
  });
  it("treats every unknown as this team's, so nothing is delayed by a guess", () => {
    expect(isOtherTeamUpdate(null, presence, 2)).toBe(false);
    expect(isOtherTeamUpdate(10, presence, 3)).toBe(false);
    expect(isOtherTeamUpdate(10, presence, 99)).toBe(false);
    expect(isOtherTeamUpdate(10, presence, undefined)).toBe(false);
  });
});
