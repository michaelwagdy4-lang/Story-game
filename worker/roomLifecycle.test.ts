import { describe, expect, it } from "vitest";
import {
  EMPTY_GRACE_MS,
  INACTIVITY_CLOSE_MS,
  SOCKET_STALE_MS,
  countConnectedPlayers,
  decideClosure,
  initialLifecycle,
  recordActivity,
  recordConnections,
  reopenTarget,
  resetAfterReopen,
  runClosureCheck,
  type CloseReason,
  type LifecycleState,
} from "./roomLifecycle";

/**
 * A room as the Durable Object sees it: sockets with their last frame, the
 * timers in storage, and a database row closed by compare-and-set. Each method
 * mirrors one handler in worker/room.ts.
 */
class SimRoom {
  now = 1_000_000;
  status = "active";
  closedFrom: string | null = null;
  closeWrites = 0;
  state: LifecycleState;
  sockets: { id: number; playerId: number; lastSeenAt: number; open: boolean }[] = [];
  private nextSocket = 1;
  private queue: Promise<unknown> = Promise.resolve();
  /** Runs while a closure check is between its database read and its write. */
  duringCheck: (() => void) | null = null;

  constructor() {
    this.state = initialLifecycle(this.now);
  }

  private connected() {
    return countConnectedPlayers(this.sockets, this.now);
  }

  /** Serialises like the Durable Object's input gate. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  connect(playerId: number) {
    return this.exclusive(async () => {
      const before = this.connected();
      const socket = { id: this.nextSocket++, playerId, lastSeenAt: this.now, open: true };
      this.sockets.push(socket);
      this.state = recordConnections(recordActivity(this.state, this.now), { before, after: this.connected(), now: this.now });
      return socket.id;
    });
  }

  disconnect(socketId: number) {
    // Mirrors RoomCoordinator.handleDisconnect: the leaving player counts as
    // present "before", even if the sweep already considers their socket stale.
    return this.exclusive(async () => {
      const socket = this.sockets.find(item => item.id === socketId);
      if (!socket) return;
      socket.open = false;
      const remaining = new Set(
        this.sockets.filter(item => item.open && this.now - item.lastSeenAt < SOCKET_STALE_MS).map(item => item.playerId)
      );
      const before = new Set(remaining).add(socket.playerId).size;
      this.state = recordConnections(this.state, { before, after: remaining.size, now: this.now });
    });
  }

  ping(socketId: number) {
    const socket = this.sockets.find(item => item.id === socketId);
    if (socket?.open) socket.lastSeenAt = this.now;
  }

  act() {
    this.state = recordActivity(this.state, this.now);
  }

  /** The alarm's stale sweep, then the closure check. */
  async alarm(): Promise<CloseReason | null> {
    for (const socket of this.sockets) {
      if (socket.open && this.now - socket.lastSeenAt >= SOCKET_STALE_MS) await this.disconnect(socket.id);
    }
    const outcome = await runClosureCheck({
      now: () => this.now,
      exclusive: task => this.exclusive(task),
      loadState: async () => this.state,
      connectedPlayers: () => this.connected(),
      readRoomStatus: async () => {
        const status = this.status;
        this.duringCheck?.();
        return status;
      },
      closeRoom: async (from, _reason) => {
        if (this.status !== from) return false;
        this.closeWrites += 1;
        this.closedFrom = from;
        this.status = "closed";
        return true;
      },
    });
    return outcome.closed;
  }

  /** The admin reopen route plus the Durable Object's reset. */
  reopen() {
    const target = reopenTarget(this.closedFrom);
    if (this.status !== "closed" || !target) return false;
    this.status = target;
    this.state = resetAfterReopen(this.now);
    return true;
  }

  advance(ms: number) {
    this.now += ms;
  }
}

describe("automatic room closure", () => {
  it("1. closes when every player has left (after the reconnect grace)", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    const b = await room.connect(2);
    await room.disconnect(a);
    await room.disconnect(b);
    room.advance(EMPTY_GRACE_MS);
    expect(await room.alarm()).toBe("all_players_left");
    expect(room.status).toBe("closed");
    expect(room.closedFrom).toBe("active");
  });

  it("2. stays open while one player is still connected", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    const b = await room.connect(2);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS * 3);
    room.ping(b);
    room.act();
    expect(await room.alarm()).toBeNull();
    expect(room.status).toBe("active");
  });

  it("3. stays open when the room has been idle for less than 15 minutes", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    for (let elapsed = 0; elapsed < INACTIVITY_CLOSE_MS - 60_000; elapsed += 20_000) {
      room.advance(20_000);
      room.ping(a); // heartbeats keep the socket present but are not activity
    }
    expect(await room.alarm()).toBeNull();
    expect(room.status).toBe("active");
  });

  it("4. closes after 15 consecutive minutes without activity, even with idle players connected", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    for (let elapsed = 0; elapsed < INACTIVITY_CLOSE_MS; elapsed += 20_000) {
      room.advance(20_000);
      room.ping(a);
    }
    expect(await room.alarm()).toBe("inactivity");
    expect(room.status).toBe("closed");
  });

  it("5. activity before the threshold restarts the 15 minutes", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    room.advance(INACTIVITY_CLOSE_MS - 1_000);
    room.ping(a);
    room.act(); // a card drawn by any player
    room.advance(INACTIVITY_CLOSE_MS - 1_000);
    room.ping(a);
    expect(await room.alarm()).toBeNull();
    room.advance(1_000);
    room.ping(a);
    expect(await room.alarm()).toBe("inactivity");
  });

  it("6. a short network interruption does not close the room", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    await room.disconnect(a); // the only player drops
    room.advance(5_000);
    const again = await room.connect(1); // and reconnects
    room.advance(EMPTY_GRACE_MS * 2);
    room.ping(again);
    expect(await room.alarm()).toBeNull();
    expect(room.status).toBe("active");
  });

  it("7. a crashed client without a close frame is eventually detected and the room closes", async () => {
    const room = new SimRoom();
    await room.connect(1); // never pings again, never closes
    room.advance(SOCKET_STALE_MS - 1);
    expect(await room.alarm()).toBeNull();
    room.advance(1);
    expect(await room.alarm()).toBeNull(); // swept now: the grace period starts
    room.advance(EMPTY_GRACE_MS);
    expect(await room.alarm()).toBe("all_players_left");
  });

  it("8. two tabs of the same player count once, and closing one keeps the player present", async () => {
    const room = new SimRoom();
    const tab1 = await room.connect(1);
    const tab2 = await room.connect(1);
    expect(countConnectedPlayers(room.sockets, room.now)).toBe(1);
    await room.disconnect(tab1);
    expect(room.state.emptySince).toBeNull();
    room.advance(EMPTY_GRACE_MS * 2);
    room.ping(tab2);
    room.act();
    expect(await room.alarm()).toBeNull();
    await room.disconnect(tab2);
    room.advance(EMPTY_GRACE_MS);
    expect(await room.alarm()).toBe("all_players_left");
  });

  it("9. closing keeps the room's progress: only the status changes, and the previous one is kept", async () => {
    const room = new SimRoom();
    room.status = "paused";
    const a = await room.connect(1);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS);
    await room.alarm();
    expect(room.status).toBe("closed");
    expect(room.closedFrom).toBe("paused");
    expect(room.closeWrites).toBe(1);
  });

  it("10. a reconnect never reopens a closed room", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS);
    await room.alarm();
    await room.connect(1);
    expect(room.status).toBe("closed");
    expect(await room.alarm()).toBeNull();
    expect(room.status).toBe("closed");
  });

  it("12. reopening restores the previous status and starts the timers afresh", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS);
    await room.alarm();
    expect(room.reopen()).toBe(true);
    expect(room.status).toBe("active");
    // Nobody has come back yet: a reopened room is not "left" until someone
    // joins and leaves again; only the inactivity rule applies.
    room.advance(EMPTY_GRACE_MS * 2);
    expect(await room.alarm()).toBeNull();
    room.advance(INACTIVITY_CLOSE_MS);
    expect(await room.alarm()).toBe("inactivity");
  });

  it("13. a heartbeat or reconnect racing with the closure check is safe, and closure happens once", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS);
    // A player reconnects while the check is reading the room: the input gate
    // queues the connect behind the check, so either the check ran on the old
    // state (room closes, player then sees it closed) or after it (room stays
    // open). It never closes a room with someone counted as connected.
    let reconnect: Promise<number> | null = null;
    room.duringCheck = () => {
      reconnect = room.connect(1);
    };
    const first = room.alarm();
    const second = room.alarm();
    const results = await Promise.all([first, second]);
    await reconnect;
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(room.closeWrites).toBe(1);
    expect(room.status).toBe("closed");
  });

  it("13b. a host's status change during the check wins the compare-and-set", async () => {
    const room = new SimRoom();
    const a = await room.connect(1);
    await room.disconnect(a);
    room.advance(EMPTY_GRACE_MS);
    room.duringCheck = () => {
      room.status = "completed";
    };
    expect(await room.alarm()).toBeNull();
    expect(room.status).toBe("completed");
    expect(room.closeWrites).toBe(0);
  });
});

describe("closure rules", () => {
  it("never closes rooms that are drafts, completed or already closed", () => {
    const state: LifecycleState = { lastActivityAt: 0, emptySince: 0 };
    for (const status of ["draft", "completed", "closed"]) {
      expect(decideClosure({ state, now: INACTIVITY_CLOSE_MS * 10, status, connectedPlayers: 0 })).toEqual({
        close: null,
        nextCheckAt: null,
      });
    }
  });

  it("schedules the next check at the earliest deadline", () => {
    const state: LifecycleState = { lastActivityAt: 0, emptySince: 10_000 };
    expect(decideClosure({ state, now: 20_000, status: "lobby", connectedPlayers: 0 }).nextCheckAt).toBe(10_000 + EMPTY_GRACE_MS);
    expect(decideClosure({ state: { ...state, emptySince: null }, now: 20_000, status: "lobby", connectedPlayers: 1 }).nextCheckAt).toBe(
      20_000 + SOCKET_STALE_MS
    );
  });

  it("a room nobody has entered yet is only closed by inactivity", () => {
    const state = initialLifecycle(0);
    expect(decideClosure({ state, now: EMPTY_GRACE_MS * 2, status: "open", connectedPlayers: 0 }).close).toBeNull();
    expect(decideClosure({ state, now: INACTIVITY_CLOSE_MS, status: "open", connectedPlayers: 0 }).close).toBe("inactivity");
  });

  it("reopens to the stored status; a countdown comes back as the lobby; legacy rooms are not reopenable", () => {
    expect(reopenTarget("active")).toBe("active");
    expect(reopenTarget("paused")).toBe("paused");
    expect(reopenTarget("countdown")).toBe("lobby");
    expect(reopenTarget(null)).toBeNull();
    expect(reopenTarget("closed")).toBeNull();
  });
});
