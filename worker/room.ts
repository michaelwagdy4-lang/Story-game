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
import { adminClient } from "./supabase";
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
};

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
    const roomCode = (url.searchParams.get("code") ?? url.pathname.split("/").pop() ?? "").toUpperCase();

    if (!Number.isInteger(playerId) || playerId <= 0 || guestSession.length < 16 || !roomCode) {
      return json({ error: "playerId, guestSession and room code are required" }, 400);
    }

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
    };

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

    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.sendError(ws, parsed.code, parsed.message);
      return;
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
    if (!pending) return;

    if (pending.endsAt > Date.now()) {
      await this.ctx.storage.setAlarm(pending.endsAt);
      return;
    }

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
      await this.emit({
        type: "error",
        code: error.code ?? "ACTIVATION_FAILED",
        message: error.message ?? "Could not start the game",
      });
      await this.emit({
        type: "presence",
        presence: await this.computePresence(pending.roomCode),
      });
      return;
    }

    const sessionId = (data as { sessionId?: number } | null)?.sessionId ?? null;
    await this.emit({ type: "room:active", roomId: pending.roomId, sessionId });
    await this.emit({ type: "room:status", status: "active" });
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
    await this.ctx.storage.setAlarm(endsAt);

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
    await this.ctx.storage.deleteAlarm();
    if (pending) {
      await this.db.from("game_rooms").update({ status: "lobby" }).eq("id", pending.roomId);
    }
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
