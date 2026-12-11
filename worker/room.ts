// Authoritative per-room coordinator (Cloudflare Durable Object).
//
// The database stays the source of truth for scores, claims and puzzle pieces
// (see the sq_* functions). The Durable Object is the authority for things SQL
// cannot order safely: who is connected, who is ready, when the countdown ends,
// and which snapshot every client sees next.
//
// Protocol: `shared/realtime.ts` (validated on both ends, versioned, sequenced).
//
// Security posture:
//   * a socket is authorised against the stored guest-session hash and the room
//     code before it is accepted;
//   * `ready` only ever applies to the socket's own player;
//   * `start` / `cancel` require the room host's profile id, not a client flag;
//   * frames are schema-validated, size-capped and rate-limited per socket;
//   * the room's authoritative transition happens in `alarm()` exactly once —
//     never because a client said "countdown finished".

import type { DurableObjectState } from "@cloudflare/workers-types";
import { hashGuestSession } from "./auth";
import { closeRoomRecorded, recordAuditEvent } from "./repo";
import {
  SOCKET_STALE_MS,
  decideClosure,
  initialLifecycle,
  isStale,
  lifecycleTimings,
  recordActivity,
  recordConnections,
  resetAfterReopen,
  runClosureCheck,
  type CloseReason,
  type LifecycleState,
} from "./roomLifecycle";
import { adminClient, appErrorOf } from "./supabase";
import type { Env } from "./env";
import {
  PROTOCOL_VERSION,
  gameUpdateSchema,
  isRateLimited,
  parseClientMessage,
  recordMessage,
  type CountdownState,
  type PresenceEntry,
  type ServerEvent,
  type ServerEventInput,
} from "../shared/realtime";

type PlayerAttachment = {
  playerId: number;
  teamId: number | null;
  displayName: string;
  roomCode: string;
  hostProfileId: string | null;
  profileId: string | null;
  joinedAt: string | null;
  ready: boolean;
  /** Last frame from this socket (pings included), epoch ms. */
  lastSeenAt?: number;
};

/** The room this object coordinates, learnt from the first socket. */
type RoomRef = { roomId: number; roomCode: string };

/** After a failed close attempt, wait this long before trying again. */
const CLOSE_RETRY_MS = 5 * 60_000;

type PendingStart = {
  roomId: number;
  roomCode: string;
  endsAt: number;
  seconds: number;
  startedBy: number | null;
  hostProfileId: string | null;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const PLAYER_COLUMNS = "id, room_id, team_id, profile_id, display_name, status, guest_session_hash, joined_at";

export class RoomCoordinator {
  /** In-memory only: a hibernation wake starts with an empty window. */
  private messageHistory = new Map<number, number[]>();
  /** Sockets being authorised right now: a closure check counts them as present. */
  private connecting = 0;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env
  ) {}

  private get db() {
    return adminClient(this.env);
  }

  async fetch(request: Request): Promise<Response> {
    // Internal notification path (Worker → Durable Object only; the public
    // router never forwards non-upgrade requests here, so clients cannot reach it).
    if (request.method === "POST" && new URL(request.url).pathname === "/broadcast") {
      return this.handleInternalBroadcast(request);
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/start") {
      return this.handleInternalStart(request);
    }

    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "Expected a WebSocket upgrade" }, 426);
    }

    const url = new URL(request.url);
    const playerId = Number(url.searchParams.get("playerId") ?? 0);
    const guestSession = url.searchParams.get("guestSession") ?? "";
    // The room code comes from the path only: the Worker picks this Durable
    // Object by the path, so a different code in the query string would let a
    // seat in one room join another room's channel.
    const roomCode = (url.pathname.split("/").pop() ?? "").toUpperCase();

    if (!Number.isInteger(playerId) || playerId <= 0 || guestSession.length < 16 || !roomCode) {
      return json({ error: "playerId, guestSession and room code are required" }, 400);
    }

    this.connecting += 1;
    try {
      return await this.acceptPlayerSocket(playerId, guestSession, roomCode);
    } finally {
      this.connecting -= 1;
    }
  }

  private async acceptPlayerSocket(playerId: number, guestSession: string, roomCode: string): Promise<Response> {

    // Authorise the socket exactly like an HTTP call: stored guest hash + room.
    const hash = await hashGuestSession(guestSession);
    const player = await this.db
      .from("room_players")
      .select(PLAYER_COLUMNS)
      .eq("id", playerId)
      .maybeSingle();

    if (player.error || !player.data) return json({ error: "Player session is invalid" }, 403);
    if (player.data.guest_session_hash !== hash || player.data.status === "removed") {
      return json({ error: "Player session is invalid" }, 403);
    }

    const room = await this.db
      .from("game_rooms")
      .select("id, code, host_id, status")
      .eq("id", player.data.room_id)
      .maybeSingle();
    if (room.error || !room.data || room.data.code !== roomCode) {
      return json({ error: "Room not found" }, 404);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    const attachment: PlayerAttachment = {
      playerId: Number(player.data.id),
      teamId: player.data.team_id === null ? null : Number(player.data.team_id),
      displayName: player.data.display_name,
      roomCode,
      hostProfileId: room.data.host_id ?? null,
      profileId: player.data.profile_id ?? null,
      joinedAt: player.data.joined_at ?? null,
      ready: player.data.status === "online",
      lastSeenAt: Date.now(),
    };
    const connectedBefore = this.connectedPlayerIds().size;

    // One live socket per player: a reconnect replaces the previous one.
    for (const existing of this.ctx.getWebSockets(`player:${attachment.playerId}`)) {
      try {
        existing.close(4001, "replaced-by-new-connection");
      } catch {
        // already closed
      }
    }

    this.ctx.acceptWebSocket(server, [`player:${attachment.playerId}`, `room:${roomCode}`]);
    server.serializeAttachment(attachment);

    // Connecting (or reconnecting) is activity and cancels a pending
    // "everyone left" closure. It never reopens a closed room.
    await this.ctx.storage.put("roomRef", { roomId: Number(room.data.id), roomCode } satisfies RoomRef);
    await this.ctx.storage.put("roomStatus", room.data.status);
    const now = Date.now();
    await this.updateLifecycle(state =>
      recordConnections(recordActivity(state, now), {
        before: connectedBefore,
        after: this.connectedPlayerIds().size,
        now,
      })
    );

    // Connecting is presence, not consent: the player is present but not ready
    // until they explicitly toggle it.
    await this.db
      .from("room_players")
      .update({ last_seen_at: new Date().toISOString() })
      .eq("id", attachment.playerId);
    // Back in a running game: the player is playing again, so the card they
    // hold is no longer treated as abandoned (see sq_draw_card).
    if (room.data.status === "active" || room.data.status === "paused") {
      await this.db
        .from("room_players")
        .update({ status: "playing" })
        .eq("id", attachment.playerId)
        .eq("status", "offline");
    }

    const presence = await this.computePresence(roomCode);
    const seq = await this.bumpSeq();
    this.sendTo(server, {
      v: PROTOCOL_VERSION,
      seq,
      serverTime: Date.now(),
      type: "hello",
      you: {
        playerId: attachment.playerId,
        isHost: this.isHost(attachment),
        teamId: attachment.teamId,
        displayName: attachment.displayName,
      },
      room: { code: roomCode, status: room.data.status },
      presence,
      countdown: await this.currentCountdown(),
      protocolVersion: PROTOCOL_VERSION,
    });
    await this.emit({ type: "presence", presence });
    await this.scheduleAlarm();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
    if (!attachment) {
      this.sendError(ws, "UNKNOWN_CONNECTION", "Unknown connection");
      return;
    }

    const now = Date.now();
    const history = this.messageHistory.get(attachment.playerId) ?? [];
    if (isRateLimited(history, now)) {
      this.sendError(ws, "RATE_LIMITED", "Too many messages; slow down");
      return;
    }
    this.messageHistory.set(attachment.playerId, recordMessage(history, now));
    // Any frame proves the client is alive (presence); only real actions
    // below count as activity for the inactivity timer.
    ws.serializeAttachment({ ...attachment, lastSeenAt: now });

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.sendError(ws, parsed.code, parsed.message);
      return;
    }
    if (parsed.message.type !== "ping" && parsed.message.type !== "snapshot") {
      await this.updateLifecycle(state => recordActivity(state, now));
      await this.scheduleAlarm();
    }

    switch (parsed.message.type) {
      case "ping":
        this.sendTo(ws, {
          v: PROTOCOL_VERSION,
          seq: await this.bumpSeq(),
          serverTime: Date.now(),
          type: "pong",
          at: parsed.message.at,
        });
        return;

      case "ready":
        await this.handleReady(ws, attachment, parsed.message.ready);
        return;

      case "start":
        await this.handleStart(ws, attachment);
        return;

      case "cancel":
        await this.handleCancel(ws, attachment);
        return;

      case "snapshot":
        this.sendTo(ws, {
          v: PROTOCOL_VERSION,
          seq: await this.bumpSeq(),
          serverTime: Date.now(),
          type: "presence",
          presence: await this.computePresence(attachment.roomCode),
        });
        return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
    try {
      ws.close(code === 4001 ? 4001 : 1000, reason);
    } catch {
      // already closed
    }
    if (!attachment) return;
    await this.handleDisconnect(ws, attachment);
  }

  /**
   * One socket is gone (clean close, error, or found dead by the sweep).
   * The player is offline only if no other tab or device of theirs is still
   * connected; the room is "empty" only when no player is.
   */
  private async handleDisconnect(ws: WebSocket, attachment: PlayerAttachment): Promise<void> {
    const remaining = this.connectedPlayerIds(ws);
    const before = new Set(remaining).add(attachment.playerId).size;
    const now = Date.now();
    await this.updateLifecycle(state => recordConnections(state, { before, after: remaining.size, now }));

    if (remaining.has(attachment.playerId)) {
      // Another tab of this player is still here: nothing changed for the room.
      await this.scheduleAlarm();
      return;
    }

    this.messageHistory.delete(attachment.playerId);
    await this.db
      .from("room_players")
      .update({ status: "offline", last_seen_at: new Date().toISOString() })
      .eq("id", attachment.playerId)
      // A removed player stays removed (the database enforces this too).
      .neq("status", "removed");

    // A countdown is only valid while the room is actually ready. If the host
    // or any player drops, cancel it instead of starting a broken game.
    const pending = await this.getPendingStart();
    if (pending) {
      await this.cancelCountdown(
        this.isHost(attachment) ? "host-disconnected" : "player-disconnected"
      );
    }

    await this.emit({
      type: "presence",
      presence: await this.computePresence(attachment.roomCode),
    });
    await this.scheduleAlarm();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011, "socket-error");
  }

  /**
   * Countdown expiry. There is exactly one alarm per room, so the transition to
   * the game can only happen once even if every client's timer fires.
   */
  async alarm(): Promise<void> {
    const pending = await this.getPendingStart();
    if (pending && pending.endsAt <= Date.now()) await this.finishCountdown(pending);
    await this.sweepStaleSockets();
    await this.checkClosure();
    await this.scheduleAlarm();
  }

  private async finishCountdown(pending: PendingStart): Promise<void> {
    await this.ctx.storage.delete("pendingStart");

    const room = await this.db
      .from("game_rooms")
      .select("id, code, status, host_id")
      .eq("id", pending.roomId)
      .maybeSingle();
    if (room.error || !room.data) {
      await this.emit({ type: "error", code: "ROOM_NOT_FOUND", message: "Room not found" });
      return;
    }
    if (!["lobby", "open", "countdown"].includes(room.data.status)) {
      await this.emit({
        type: "error",
        code: "ROOM_NOT_STARTABLE",
        message: "Room cannot be started from its current state",
      });
      return;
    }

    // Authoritative activation: the same atomic function the HTTP API uses.
    const hostId = pending.hostProfileId ?? room.data.host_id;
    const { data, error } = await this.db.rpc("sq_activate_room", {
      p_room_id: pending.roomId,
      p_actor: hostId,
    });

    if (error) {
      await this.db.from("game_rooms").update({ status: "lobby" }).eq("id", pending.roomId);
      // Every player gets this frame: pass on the game's own reason (e.g. no
      // players yet), never the database's text, which stays in the log.
      const appError = appErrorOf(error);
      if (!appError) console.error("[room] activation failed", { room: pending.roomCode, code: error.code ?? null });
      await this.emit({
        type: "error",
        code: appError?.code ?? "ACTIVATION_FAILED",
        message: appError?.message ?? "Could not start the game",
      });
      await this.emit({
        type: "presence",
        presence: await this.computePresence(pending.roomCode),
      });
      return;
    }

    const sessionId = (data as { sessionId?: number } | null)?.sessionId ?? null;
    await this.ctx.storage.put("roomStatus", "active");
    await this.emit({ type: "room:active", roomId: pending.roomId, sessionId });
    await this.emit({ type: "room:status", status: "active" });
  }

  // -------------------------------------------------------------------------
  // Presence and automatic closure (rules: worker/roomLifecycle.ts)
  // -------------------------------------------------------------------------

  /** Distinct players with an open socket that has spoken recently. */
  private connectedPlayerIds(exclude?: WebSocket): Set<number> {
    const now = Date.now();
    const ids = new Set<number>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude || ws.readyState !== 1) continue;
      const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
      if (!attachment) continue;
      if (isStale(attachment.lastSeenAt ?? now, now)) continue;
      ids.add(attachment.playerId);
    }
    return ids;
  }

  private async loadLifecycle(): Promise<LifecycleState> {
    return (await this.ctx.storage.get<LifecycleState>("lifecycle")) ?? initialLifecycle(Date.now());
  }

  private async updateLifecycle(change: (state: LifecycleState) => LifecycleState): Promise<void> {
    await this.ctx.storage.put("lifecycle", change(await this.loadLifecycle()));
  }

  /**
   * A crashed browser, a phone that lost its network or a tab killed without a
   * close frame leaves a socket that never speaks again. The sweep ends it and
   * handles it like any other disconnect.
   */
  private async sweepStaleSockets(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
      if (!attachment || ws.readyState !== 1) continue;
      if (!isStale(attachment.lastSeenAt ?? now, now)) continue;
      try {
        ws.close(4000, "heartbeat-timeout");
      } catch {
        // already closed
      }
      await this.handleDisconnect(ws, attachment);
    }
  }

  private async checkClosure(): Promise<void> {
    const ref = await this.ctx.storage.get<RoomRef>("roomRef");
    if (!ref) return;
    const retryAt = (await this.ctx.storage.get<number>("closeRetryAt")) ?? 0;
    if (retryAt > Date.now()) return;

    const outcome = await runClosureCheck({
      now: () => Date.now(),
      timings: lifecycleTimings(this.env),
      exclusive: task => this.ctx.blockConcurrencyWhile(task),
      loadState: () => this.loadLifecycle(),
      // A socket still being authorised counts as present.
      connectedPlayers: () => this.connectedPlayerIds().size + this.connecting,
      readRoomStatus: async () => {
        // Id and code together: a room object only ever acts on its own room.
        const room = await this.db
          .from("game_rooms")
          .select("status")
          .eq("id", ref.roomId)
          .eq("code", ref.roomCode)
          .maybeSingle();
        if (room.error) return null;
        if (!room.data) {
          // The room is gone (or this object outlived it): stop watching it.
          await this.ctx.storage.delete(["roomRef", "roomStatus", "lifecycle", "closeRetryAt"]);
          return null;
        }
        await this.ctx.storage.put("roomStatus", room.data.status);
        return room.data.status as string;
      },
      closeRoom: (from, reason) => this.closeRoom(ref, from, reason),
    });
    if (outcome.closed) {
      await this.ctx.storage.delete("closeRetryAt");
    }
  }

  private async closeRoom(ref: RoomRef, from: string, reason: CloseReason): Promise<boolean> {
    console.info("[room] closing automatically", ref.roomCode, reason, "from", from);
    let closed = false;
    try {
      closed = await closeRoomRecorded(this.db, ref.roomId, from, reason, null, ref.roomCode);
    } catch (error) {
      console.warn("[room] automatic close failed", ref.roomCode, (error as Error)?.message);
    }
    if (!closed) {
      // The room changed meanwhile, or the database cannot record a closure
      // yet: re-read it on the next check, and do not retry in a tight loop.
      await this.ctx.storage.put("closeRetryAt", Date.now() + CLOSE_RETRY_MS);
      return false;
    }
    // A countdown cannot outlive its room.
    await this.ctx.storage.delete("pendingStart");
    await this.ctx.storage.put("roomStatus", "closed");
    await recordAuditEvent(this.db, {
      actorId: null,
      action: "room.auto_closed",
      entityType: "room",
      entityId: String(ref.roomId),
      metadata: { from, reason },
    });
    await this.emit({ type: "room:status", status: "closed", reason });
    return true;
  }

  /** One alarm per object: the earliest of the countdown, closure and sweep. */
  private async scheduleAlarm(): Promise<void> {
    const now = Date.now();
    const candidates: number[] = [];
    const pending = await this.getPendingStart();
    if (pending) candidates.push(pending.endsAt);

    const connected = this.connectedPlayerIds().size;
    if (connected > 0) candidates.push(now + SOCKET_STALE_MS);

    const status = await this.ctx.storage.get<string>("roomStatus");
    if (status && (await this.ctx.storage.get<RoomRef>("roomRef"))) {
      const decision = decideClosure({
        state: await this.loadLifecycle(),
        now,
        status,
        connectedPlayers: connected,
        timings: lifecycleTimings(this.env),
      });
      const retryAt = (await this.ctx.storage.get<number>("closeRetryAt")) ?? 0;
      const at = decision.close ? now : decision.nextCheckAt;
      if (at !== null) candidates.push(Math.max(at, retryAt));
    }

    if (!candidates.length) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.max(Math.min(...candidates), now + 1_000));
  }

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  private async handleReady(ws: WebSocket, attachment: PlayerAttachment, ready: boolean): Promise<void> {
    // Authorisation: the attachment is the only identity this frame can touch.
    await this.db
      .from("room_players")
      .update({ status: ready ? "online" : "waiting", last_seen_at: new Date().toISOString() })
      .eq("id", attachment.playerId)
      .neq("status", "removed");

    const updated: PlayerAttachment = { ...attachment, ready };
    ws.serializeAttachment(updated);

    await this.emit({
      type: "presence",
      presence: await this.computePresence(attachment.roomCode),
    });

    // Un-readying during a countdown breaks the start contract.
    if (!ready && (await this.getPendingStart())) {
      await this.cancelCountdown("player-unready");
    }
  }

  private isHost(attachment: PlayerAttachment): boolean {
    return Boolean(attachment.profileId) && attachment.profileId === attachment.hostProfileId;
  }

  private async handleStart(ws: WebSocket, attachment: PlayerAttachment): Promise<void> {
    if (!this.isHost(attachment)) {
      this.sendError(ws, "FORBIDDEN", "Only the room host can start the game");
      return;
    }
    await this.beginCountdown({
      roomCode: attachment.roomCode,
      startedBy: attachment.playerId,
      hostProfileId: attachment.hostProfileId,
      fail: (code, message) => this.sendError(ws, code, message),
    });
  }

  /**
   * HTTP host console entry point (`rooms.start`). The Worker proves the caller
   * is the host before calling; the Durable Object re-checks against the room
   * row so a stale or spoofed profile id cannot start someone else's room.
   */
  private async handleInternalStart(request: Request): Promise<Response> {
    let body: { roomCode?: string; hostProfileId?: string; allowUnready?: boolean };
    try {
      body = (await request.json()) as { roomCode?: string; hostProfileId?: string; allowUnready?: boolean };
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    if (!body.roomCode || !body.hostProfileId) return json({ error: "roomCode and hostProfileId are required" }, 400);

    let failure: { code: string; message: string } | null = null;
    const result = await this.beginCountdown({
      roomCode: body.roomCode.toUpperCase(),
      startedBy: null,
      hostProfileId: body.hostProfileId,
      // The Worker's own start paths: the host confirmed starting anyway, or
      // a stage room started by itself once its groups were full.
      requireReady: body.allowUnready !== true,
      fail: (code, message) => {
        failure = { code, message };
      },
    });
    if (failure) return json({ error: (failure as { message: string }).message }, 409);
    return json(result ?? { ok: true });
  }

  /**
   * The single countdown entry point used by the socket and the HTTP console.
   * Duplicate requests replay the existing deadline instead of starting a
   * second timer, so two hosts (or one double-click) cannot race.
   */
  private async beginCountdown(options: {
    roomCode: string;
    startedBy: number | null;
    hostProfileId: string | null;
    /** Every player must have pressed "ready" (the default). */
    requireReady?: boolean;
    fail: (code: string, message: string) => void;
  }): Promise<{ ok: true; endsAt: number; seconds: number } | null> {
    const existing = await this.getPendingStart();
    if (existing) {
      await this.emit({
        type: "countdown",
        endsAt: existing.endsAt,
        seconds: existing.seconds,
        startedBy: existing.startedBy,
      });
      return { ok: true, endsAt: existing.endsAt, seconds: existing.seconds };
    }

    const room = await this.db
      .from("game_rooms")
      .select("id, code, status, countdown_seconds, host_id")
      .eq("code", options.roomCode)
      .maybeSingle();
    if (room.error || !room.data) {
      options.fail("ROOM_NOT_FOUND", "Room not found");
      return null;
    }
    if (!["open", "lobby"].includes(room.data.status)) {
      options.fail("ROOM_NOT_STARTABLE", "Room cannot be started from its current state");
      return null;
    }
    if (options.hostProfileId !== room.data.host_id) {
      options.fail("FORBIDDEN", "Only the room host can start the game");
      return null;
    }

    const players = await this.db
      .from("room_players")
      .select("id, status, team_id")
      .eq("room_id", room.data.id)
      .neq("status", "removed");
    if (players.error) {
      options.fail("LOBBY_UNAVAILABLE", "Could not read the lobby");
      return null;
    }
    const rows = players.data ?? [];
    if (!rows.length || (options.requireReady !== false && rows.some(player => player.status !== "online"))) {
      options.fail("PLAYERS_NOT_READY", "All players must be ready before starting");
      return null;
    }
    if (rows.some(player => player.team_id === null)) {
      options.fail("TEAM_MISSING", "Every player needs a team");
      return null;
    }

    const seconds = Math.max(3, Number(room.data.countdown_seconds ?? 3));
    const endsAt = Date.now() + seconds * 1000;
    const pending: PendingStart = {
      roomId: room.data.id,
      roomCode: room.data.code,
      endsAt,
      seconds,
      startedBy: options.startedBy,
      hostProfileId: room.data.host_id,
    };

    await this.db.from("game_rooms").update({ status: "countdown" }).eq("id", room.data.id);
    await this.ctx.storage.put("pendingStart", pending);
    await this.ctx.storage.put("roomStatus", "countdown");
    await this.scheduleAlarm();

    await this.emit({ type: "countdown", endsAt, seconds, startedBy: options.startedBy });
    await this.emit({ type: "room:status", status: "countdown" });
    return { ok: true, endsAt, seconds };
  }

  private async handleCancel(ws: WebSocket, attachment: PlayerAttachment): Promise<void> {
    if (!this.isHost(attachment)) {
      this.sendError(ws, "FORBIDDEN", "Only the room host can cancel the countdown");
      return;
    }
    if (!(await this.getPendingStart())) {
      this.sendError(ws, "NO_COUNTDOWN", "There is no countdown to cancel");
      return;
    }
    await this.cancelCountdown("host-cancelled");
  }

  /** Clears the countdown, restores the lobby and tells every client why. */
  private async cancelCountdown(reason: string): Promise<void> {
    const pending = await this.getPendingStart();
    await this.ctx.storage.delete("pendingStart");
    if (pending) {
      await this.db.from("game_rooms").update({ status: "lobby" }).eq("id", pending.roomId);
      await this.ctx.storage.put("roomStatus", "lobby");
    }
    await this.scheduleAlarm();
    await this.emit({ type: "countdown:cancelled", reason });
    if (pending) await this.emit({ type: "room:status", status: "lobby" });
  }

  private async handleInternalBroadcast(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    const parsed = gameUpdateSchema.safeParse(body);
    if (!parsed.success) return json({ error: "Invalid event" }, 400);

    // Every game mutation is a player's (or the host's) activity. A status
    // change or a reopen re-reads the room; a reopen starts the timers afresh.
    const now = Date.now();
    const ref = await this.ctx.storage.get<RoomRef>("roomRef");
    if (parsed.data.reason === "room:reopen") {
      await this.ctx.storage.put("lifecycle", resetAfterReopen(now));
      await this.ctx.storage.delete("closeRetryAt");
    } else {
      await this.updateLifecycle(state => recordActivity(state, now));
    }
    let reopenedStatus: string | null = null;
    if (ref && (parsed.data.reason === "room:status" || parsed.data.reason === "room:reopen")) {
      const room = await this.db
        .from("game_rooms")
        .select("status")
        .eq("id", ref.roomId)
        .eq("code", ref.roomCode)
        .maybeSingle();
      if (!room.error && room.data) {
        await this.ctx.storage.put("roomStatus", room.data.status);
        if (parsed.data.reason === "room:reopen") reopenedStatus = room.data.status as string;
      }
    }
    await this.scheduleAlarm();
    if (reopenedStatus) await this.emit({ type: "room:status", status: reopenedStatus });

    // The host removed a player: end their live connection now, so they stop
    // receiving the room's events and drop out of everyone's presence list.
    if (parsed.data.reason === "player:remove" && parsed.data.playerId) {
      for (const socket of this.ctx.getWebSockets(`player:${parsed.data.playerId}`)) {
        try {
          socket.close(4003, "removed-by-host");
        } catch {
          // already closed
        }
      }
    }

    // Ready set over HTTP (the player tapped before their socket was up):
    // their socket, if it connected meanwhile, still holds the old flag, and
    // nobody else heard about it. Refresh the attachment and push presence.
    if (parsed.data.reason === "player:ready") {
      if (parsed.data.playerId) {
        const row = await this.db.from("room_players").select("status").eq("id", parsed.data.playerId).maybeSingle();
        if (!row.error && row.data) {
          for (const socket of this.ctx.getWebSockets(`player:${parsed.data.playerId}`)) {
            const attachment = socket.deserializeAttachment() as PlayerAttachment | null;
            if (attachment) socket.serializeAttachment({ ...attachment, ready: row.data.status === "online" });
          }
        }
      }
      const roomCode = this.anyRoomCode();
      if (roomCode) await this.emit({ type: "presence", presence: await this.computePresence(roomCode) });
    }

    // A team change: refresh the moved player's socket attachment so later
    // presence built from sockets alone is right, then push fresh presence.
    if (parsed.data.reason === "player:team") {
      if (parsed.data.playerId) {
        const row = await this.db.from("room_players").select("team_id").eq("id", parsed.data.playerId).maybeSingle();
        if (!row.error && row.data) {
          for (const socket of this.ctx.getWebSockets(`player:${parsed.data.playerId}`)) {
            const attachment = socket.deserializeAttachment() as PlayerAttachment | null;
            if (attachment) {
              socket.serializeAttachment({
                ...attachment,
                teamId: row.data.team_id === null ? null : Number(row.data.team_id),
              });
            }
          }
        }
      }
      const roomCode = this.anyRoomCode();
      if (roomCode) await this.emit({ type: "presence", presence: await this.computePresence(roomCode) });
    }

    await this.emit({
      type: "game:update",
      reason: parsed.data.reason,
      playerId: parsed.data.playerId,
      claimId: parsed.data.claimId,
    });
    return json({ ok: true });
  }

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  /** The room code, read from any live socket (every socket here shares it). */
  private anyRoomCode(): string | null {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
      if (attachment?.roomCode) return attachment.roomCode;
    }
    return null;
  }

  private async bumpSeq(): Promise<number> {
    const current = (await this.ctx.storage.get<number>("seq")) ?? 0;
    const next = current + 1;
    await this.ctx.storage.put("seq", next);
    return next;
  }

  private async emit(event: ServerEventInput): Promise<void> {
    const payload = {
      v: PROTOCOL_VERSION,
      seq: await this.bumpSeq(),
      serverTime: Date.now(),
      ...event,
    } as ServerEvent;
    for (const ws of this.ctx.getWebSockets()) this.sendTo(ws, payload);
  }

  private async getPendingStart(): Promise<PendingStart | null> {
    return (await this.ctx.storage.get<PendingStart>("pendingStart")) ?? null;
  }

  private async currentCountdown(): Promise<CountdownState | null> {
    const pending = await this.getPendingStart();
    if (!pending) return null;
    return { endsAt: pending.endsAt, seconds: pending.seconds, startedBy: pending.startedBy };
  }

  /**
   * Presence is the union of the authoritative player rows and the live sockets,
   * keyed by playerId: a reconnecting player updates one entry rather than
   * creating a second one, and a player who left the room cannot linger.
   */
  private async computePresence(roomCode: string): Promise<PresenceEntry[]> {
    const sockets = new Map<number, PlayerAttachment>();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
      if (attachment) sockets.set(attachment.playerId, attachment);
    }

    const room = await this.db
      .from("game_rooms")
      .select("id, host_id")
      .eq("code", roomCode)
      .maybeSingle();
    if (room.error || !room.data) return this.presenceFromSockets(sockets);
    const roomRow = room.data;

    const players = await this.db
      .from("room_players")
      .select("id, display_name, team_id, profile_id, status, joined_at")
      .eq("room_id", roomRow.id)
      .neq("status", "removed")
      .order("joined_at");
    if (players.error) return this.presenceFromSockets(sockets);

    return (players.data ?? []).map(row => {
      const playerId = Number(row.id);
      return {
        playerId,
        displayName: row.display_name,
        teamId: row.team_id === null ? null : Number(row.team_id),
        isHost: Boolean(row.profile_id) && row.profile_id === roomRow.host_id,
        connected: sockets.has(playerId),
        ready: row.status === "online",
      };
    });
  }

  private presenceFromSockets(sockets: Map<number, PlayerAttachment>): PresenceEntry[] {
    return [...sockets.values()].map(attachment => ({
      playerId: attachment.playerId,
      displayName: attachment.displayName,
      teamId: attachment.teamId,
      isHost: this.isHost(attachment),
      connected: true,
      ready: attachment.ready,
    }));
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    this.sendTo(ws, {
      v: PROTOCOL_VERSION,
      seq: Date.now(),
      serverTime: Date.now(),
      type: "error",
      code,
      message,
    });
  }

  private sendTo(ws: WebSocket, payload: ServerEvent): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // socket already closed; the close handler reconciles presence
    }
  }
}
