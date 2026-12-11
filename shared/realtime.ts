// Shared realtime protocol for the Durable Object room channel.
//
// Imported by BOTH sides: `worker/room.ts` (server authority) and the React
// components through `client/src/lib/roomChannel.ts`. Keeping the schema in one
// place means a malformed or version-skewed message is rejected identically on
// either end instead of drifting.
//
// Rules encoded here:
//   * every server event carries a monotonic `seq` and a `serverTime`;
//   * clients apply an event only when `seq` is newer than the last one seen;
//   * countdowns are deadlines (`endsAt`) in server time, never "N seconds from
//     now" on the client clock;
//   * presence is keyed by playerId, so duplicates collapse instead of piling up.

import { z } from "zod";

export const PROTOCOL_VERSION = 2;

export const CLIENT_MESSAGE_TYPES = ["ping", "ready", "start", "cancel", "snapshot"] as const;

/**
 * Client → server. Strict: unknown keys are stripped, missing/incorrect fields
 * are rejected, and `v` must match the protocol version.
 */
export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    v: z.number().int().min(1).max(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
    type: z.literal("ping"),
    at: z.number().int().optional(),
  }),
  z.object({
    v: z.number().int().min(1).max(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
    type: z.literal("ready"),
    ready: z.boolean(),
  }),
  z.object({
    v: z.number().int().min(1).max(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
    type: z.literal("start"),
  }),
  z.object({
    v: z.number().int().min(1).max(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
    type: z.literal("cancel"),
  }),
  z.object({
    v: z.number().int().min(1).max(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
    type: z.literal("snapshot"),
  }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** Internal Worker → Durable Object notification after a game mutation. */
export const gameUpdateSchema = z.object({
  type: z.literal("game:update"),
  reason: z.enum([
    "drawCard",
    "returnCard",
    "placeCard",
    "submitAnswer",
    "room:start",
    "room:activate",
    "room:status",
    "room:reopen",
    "player:join",
    "player:remove",
    "player:team",
    "player:ready",
  ]),
  playerId: z.number().int().positive().optional(),
  claimId: z.number().int().positive().optional(),
});

export type GameUpdate = z.infer<typeof gameUpdateSchema>;

export type PresenceEntry = {
  playerId: number;
  displayName: string;
  teamId: number | null;
  isHost: boolean;
  connected: boolean;
  ready: boolean;
};

export type CountdownState = {
  endsAt: number;
  seconds: number;
  startedBy: number | null;
};

export type ServerEvent =
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "hello";
      you: { playerId: number; isHost: boolean; teamId: number | null; displayName: string };
      room: { code: string; status: string };
      presence: PresenceEntry[];
      countdown: CountdownState | null;
      protocolVersion: number;
    }
  | { v: typeof PROTOCOL_VERSION; seq: number; serverTime: number; type: "presence"; presence: PresenceEntry[] }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "countdown";
      endsAt: number;
      seconds: number;
      startedBy: number | null;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "countdown:cancelled";
      reason: string;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "room:active";
      roomId: number;
      sessionId: number | null;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "room:status";
      status: string;
      /** Set when the room closed by itself: "all_players_left" | "inactivity". */
      reason?: string;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "game:update";
      reason: string;
      playerId?: number;
      claimId?: number;
    }
  | { v: typeof PROTOCOL_VERSION; seq: number; serverTime: number; type: "pong"; at?: number }
  | {
      v: typeof PROTOCOL_VERSION;
      seq: number;
      serverTime: number;
      type: "error";
      code: string;
      message: string;
    };

export type ServerEventType = ServerEvent["type"];

/** Omit that distributes over a union (plain `Omit` would collapse it). */
export type ServerEventInput = ServerEvent extends infer Event
  ? Event extends ServerEvent
    ? Omit<Event, "v" | "seq" | "serverTime">
    : never
  : never;

export const RATE_LIMIT_WINDOW_MS = 10_000;
export const RATE_LIMIT_MAX_MESSAGES = 40;

export type ParseResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; code: string; message: string };

/** Validates a raw WebSocket frame. Never trusts the payload's shape. */
export function parseClientMessage(raw: unknown): ParseResult {
  if (typeof raw !== "string") {
    return { ok: false, code: "BAD_FRAME", message: "Only text frames are supported" };
  }
  if (raw.length > 4_096) {
    return { ok: false, code: "FRAME_TOO_LARGE", message: "Message is too large" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "BAD_JSON", message: "Invalid JSON" };
  }
  const result = clientMessageSchema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, code: "INVALID_MESSAGE", message: "Message failed schema validation" };
  }
  return { ok: true, message: result.data };
}

/**
 * A message is applied only if it is newer than the last one applied. `pong`
 * and `hello` are exempt: `hello` resets the baseline after a reconnect and
 * `pong` carries no room state.
 */
export function isFreshEvent(lastSeq: number, event: { seq: number; type: ServerEventType }): boolean {
  if (event.type === "pong" || event.type === "hello") return true;
  return Number.isFinite(event.seq) && event.seq > lastSeq;
}

/**
 * Offset between the server clock and this device: add it to `Date.now()` to
 * read server time. Derived from the event's `serverTime`, which is why a
 * countdown deadline never depends on the client's own clock being right.
 */
export function serverClockOffset(serverTime: number, receivedAt = Date.now()): number {
  return serverTime - receivedAt;
}

/** Whole seconds left on an authoritative deadline, or 0 when elapsed. */
export function remainingSeconds(
  endsAt: number,
  offset: number,
  now = Date.now()
): number {
  const remainingMs = endsAt - (now + offset);
  return remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 1000);
}

/** Collapses presence entries by playerId, last entry winning. */
export function mergePresence(
  current: readonly PresenceEntry[],
  incoming: readonly PresenceEntry[]
): PresenceEntry[] {
  const byPlayer = new Map<number, PresenceEntry>();
  for (const entry of current) byPlayer.set(entry.playerId, entry);
  for (const entry of incoming) byPlayer.set(entry.playerId, entry);
  return [...byPlayer.values()].sort((a, b) => {
    if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
    return a.playerId - b.playerId;
  });
}

/** Sliding-window rate limiter used by the Durable Object per socket. */
export function isRateLimited(
  history: readonly number[],
  now: number,
  windowMs = RATE_LIMIT_WINDOW_MS,
  max = RATE_LIMIT_MAX_MESSAGES
): boolean {
  const recent = history.filter(timestamp => now - timestamp < windowMs);
  return recent.length >= max;
}

export function recordMessage(history: readonly number[], now: number, windowMs = RATE_LIMIT_WINDOW_MS): number[] {
  return [...history.filter(timestamp => now - timestamp < windowMs), now];
}

/** Builds the public WebSocket URL for a room, keeping the page's protocol. */
export function roomSocketUrl(
  origin: string,
  code: string,
  playerId: number,
  guestSession: string
): string {
  const url = new URL(`/api/ws/room/${code.toUpperCase()}`, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("playerId", String(playerId));
  url.searchParams.set("guestSession", guestSession);
  return url.toString();
}

/**
 * True when a `game:update` was caused by a player of another team than
 * `myTeamId`. Unknown teams (not yet assigned, author not in presence) count
 * as this team's, so an update is never delayed by a guess.
 */
export function isOtherTeamUpdate(
  myTeamId: number | null | undefined,
  presence: readonly Pick<PresenceEntry, "playerId" | "teamId">[],
  authorId: number | null | undefined
): boolean {
  if (myTeamId == null || typeof authorId !== "number") return false;
  const author = presence.find(entry => entry.playerId === authorId);
  return author?.teamId != null && author.teamId !== myTeamId;
}
