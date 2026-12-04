// When a room closes by itself, and when it may be reopened.
//
// Pure rules plus one orchestrator with injected effects, so every case can be
// tested with a fake clock. The Durable Object (worker/room.ts) supplies the
// effects: its live sockets are the presence, its storage keeps the timers,
// and the database write is a compare-and-set on the room's status.
//
// Presence is decided by the server: a player is present while they hold an
// open socket that has spoken recently. Pings keep a socket present but are
// not activity; activity is anything a player does (joining, connecting,
// toggling ready, drawing, placing, answering). Closing a page without a clean
// close frame is caught by the stale-socket sweep, not by `beforeunload`.

/** No player activity for this long closes the room, whoever is connected. */
export const INACTIVITY_CLOSE_MS = 15 * 60_000;
/**
 * After the last player disconnects, the room waits this long before closing,
 * so a network blip or a page reload does not close it.
 */
export const EMPTY_GRACE_MS = 90_000;
/**
 * Clients ping every 20 s. Background tabs may throttle timers to about one
 * tick a minute, so a socket is only declared dead after 2.5 silent minutes.
 */
export const SOCKET_STALE_MS = 150_000;

export type LifecycleTimings = { emptyGraceMs: number; inactivityMs: number };
export const DEFAULT_TIMINGS: LifecycleTimings = { emptyGraceMs: EMPTY_GRACE_MS, inactivityMs: INACTIVITY_CLOSE_MS };

/**
 * The timers in force. Overrides only apply in the local test environment
 * (realtime:verify), never in a deployed Worker, and are never below 1 s.
 */
export function lifecycleTimings(env: {
  ENVIRONMENT?: string;
  ROOM_EMPTY_GRACE_MS?: string;
  ROOM_INACTIVITY_CLOSE_MS?: string;
}): LifecycleTimings {
  if (env.ENVIRONMENT !== "test") return DEFAULT_TIMINGS;
  const read = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : fallback;
  };
  return {
    emptyGraceMs: read(env.ROOM_EMPTY_GRACE_MS, EMPTY_GRACE_MS),
    inactivityMs: read(env.ROOM_INACTIVITY_CLOSE_MS, INACTIVITY_CLOSE_MS),
  };
}

/** Statuses an unattended room can be closed from. */
export const AUTO_CLOSABLE_STATUSES = ["open", "lobby", "countdown", "active", "paused"] as const;

export type CloseReason = "all_players_left" | "inactivity";
export type ClosedReason = CloseReason | "manual";

export type LifecycleState = {
  /** Last player activity, epoch ms. */
  lastActivityAt: number;
  /**
   * When the room last went from "someone connected" to "nobody connected".
   * Null while someone is connected, and also before anyone has connected
   * since the room was (re)opened: a room nobody has entered yet has not been
   * "left", so only the inactivity rule applies to it.
   */
  emptySince: number | null;
};

export type ClosureDecision =
  | { close: CloseReason; nextCheckAt: null }
  | { close: null; nextCheckAt: number | null };

export function canAutoClose(status: string): boolean {
  return (AUTO_CLOSABLE_STATUSES as readonly string[]).includes(status);
}

export function initialLifecycle(now: number): LifecycleState {
  return { lastActivityAt: now, emptySince: null };
}

export function recordActivity(state: LifecycleState, now: number): LifecycleState {
  return { ...state, lastActivityAt: Math.max(state.lastActivityAt, now) };
}

/**
 * Presence changed. `before`/`after` count distinct connected players, so a
 * second tab of the same player, or one of two tabs closing, changes nothing.
 */
export function recordConnections(
  state: LifecycleState,
  change: { before: number; after: number; now: number }
): LifecycleState {
  if (change.after > 0) return { ...state, emptySince: null };
  if (change.before > 0) return { ...state, emptySince: state.emptySince ?? change.now };
  return state;
}

/** After a reopen the room starts fresh: nobody has left it yet. */
export function resetAfterReopen(now: number): LifecycleState {
  return initialLifecycle(now);
}

export function decideClosure(input: {
  state: LifecycleState;
  now: number;
  status: string;
  connectedPlayers: number;
  timings?: LifecycleTimings;
}): ClosureDecision {
  const { state, now, status, connectedPlayers } = input;
  const timings = input.timings ?? DEFAULT_TIMINGS;
  if (!canAutoClose(status)) return { close: null, nextCheckAt: null };

  const emptyDeadline =
    connectedPlayers === 0 && state.emptySince !== null ? state.emptySince + timings.emptyGraceMs : null;
  if (emptyDeadline !== null && now >= emptyDeadline) return { close: "all_players_left", nextCheckAt: null };

  const inactivityDeadline = state.lastActivityAt + timings.inactivityMs;
  if (now >= inactivityDeadline) return { close: "inactivity", nextCheckAt: null };

  // While anyone is connected, wake up often enough to sweep dead sockets.
  const sweepAt = connectedPlayers > 0 ? now + SOCKET_STALE_MS : null;
  const next = [emptyDeadline, inactivityDeadline, sweepAt].filter((value): value is number => value !== null);
  return { close: null, nextCheckAt: Math.min(...next) };
}

export function isStale(lastSeenAt: number, now: number): boolean {
  return now - lastSeenAt >= SOCKET_STALE_MS;
}

/** Counts distinct players among open, non-stale sockets. */
export function countConnectedPlayers(
  sockets: readonly { playerId: number; lastSeenAt: number; open: boolean }[],
  now: number
): number {
  return new Set(sockets.filter(socket => socket.open && !isStale(socket.lastSeenAt, now)).map(socket => socket.playerId))
    .size;
}

/**
 * The status a reopen restores. A countdown cannot be resumed (its timer is
 * gone), so a room closed mid-countdown comes back to its lobby.
 */
export function reopenTarget(closedFromStatus: string | null | undefined): string | null {
  if (!closedFromStatus || closedFromStatus === "closed") return null;
  return closedFromStatus === "countdown" ? "lobby" : closedFromStatus;
}

export type ClosureEffects = {
  now(): number;
  timings?: LifecycleTimings;
  /** Runs `task` with no other room event interleaved (Durable Object input gate). */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  loadState(): Promise<LifecycleState>;
  connectedPlayers(): number;
  readRoomStatus(): Promise<string | null>;
  /** Compare-and-set: closes only if the room is still in `from`. */
  closeRoom(from: string, reason: CloseReason): Promise<boolean>;
};

export type ClosureOutcome = { closed: CloseReason | null; nextCheckAt: number | null };

/**
 * One closure check. Runs exclusively, re-reads the timers after the database
 * read, and closes with a compare-and-set, so a heartbeat, a reconnect, a
 * player's move or a host's status change racing with it either lands first
 * (and the room stays open) or finds the room already closed. Running it twice
 * closes once.
 */
export function runClosureCheck(effects: ClosureEffects): Promise<ClosureOutcome> {
  return effects.exclusive(async () => {
    const status = await effects.readRoomStatus();
    if (status === null) return { closed: null, nextCheckAt: null };
    const state = await effects.loadState();
    const decision = decideClosure({
      state,
      now: effects.now(),
      status,
      connectedPlayers: effects.connectedPlayers(),
      timings: effects.timings,
    });
    if (!decision.close) return { closed: null, nextCheckAt: decision.nextCheckAt };
    const closed = await effects.closeRoom(status, decision.close);
    return { closed: closed ? decision.close : null, nextCheckAt: null };
  });
}
