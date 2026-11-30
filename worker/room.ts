// Authoritative per-room coordinator (Cloudflare Durable Object).
//
// The database stays the source of truth for scores, claims and puzzle pieces
// (see the sq_* functions). The Durable Object is the authority for things SQL
// cannot order safely: who is connected, who is ready, when the countdown ends,
// and which snapshot every client sees next.
//
// Design notes:
//   * One object instance per room code — `idFromName(code)` — so all sockets and
//     all transitions for a room serialise through a single execution context.
//   * Hibernation-friendly WebSocket API (`acceptWebSocket`), so idle rooms cost
//     nothing and survive redeploys. Each socket carries its identity in a
//     serialised attachment rather than in memory.
//   * Reconnection is inherent: a socket that drops is marked offline and a new
//     socket for the same player replaces it (the old one is closed).
//   * Host recovery: host privileges are derived from `game_rooms.host_id`, not
//     from "who connected first", so a host can reconnect from any device.

import type { DurableObjectState } from "@cloudflare/workers-types";
import { hashGuestSession } from "./auth";
import { adminClient } from "./supabase";
import type { Env } from "./env";

type PlayerAttachment = {
  playerId: number;
  teamId: number | null;
  displayName: string;
  roomCode: string;
  hostProfileId: string | null;
  profileId: string | null;
  joinedAt: string;
};

type IncomingMessage =
  | { type: "ping" }
  | { type: "ready"; ready: boolean }
  | { type: "start" }
  | { type: "snapshot" }
  | { type: "presence" };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export class RoomCoordinator {
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env
  ) {}

  private get db() {
    return adminClient(this.env);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "Expected a WebSocket upgrade" }, 426);
    }

    const url = new URL(request.url);
    const playerId = Number(url.searchParams.get("playerId") ?? 0);
    const guestSession = url.searchParams.get("guestSession") ?? "";
    const roomCode = (url.searchParams.get("code") ?? url.pathname.split("/").pop() ?? "").toUpperCase();

    if (!playerId || guestSession.length < 16 || !roomCode) {
      return json({ error: "playerId, guestSession and room code are required" }, 400);
    }

    // Authorise the socket exactly like an HTTP call: stored guest hash + room.
    const hash = await hashGuestSession(guestSession);
    const player = await this.db
      .from("room_players")
      .select("id, room_id, team_id, profile_id, display_name, status, guest_session_hash, joined_at")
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
      joinedAt: player.data.joined_at,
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

    await this.db
      .from("room_players")
      .update({ status: "online", last_seen_at: new Date().toISOString() })
      .eq("id", attachment.playerId);

    this.send(server, { type: "hello", you: attachment, presence: this.presence(), roomStatus: room.data.status });
    this.broadcast({ type: "presence", presence: this.presence() });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string") return;
    let message: IncomingMessage;
    try {
      message = JSON.parse(raw) as IncomingMessage;
    } catch {
      this.send(ws, { type: "error", message: "Invalid JSON" });
      return;
    }

    const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
    if (!attachment) {
      this.send(ws, { type: "error", message: "Unknown connection" });
      return;
    }

    switch (message.type) {
      case "ping":
        this.send(ws, { type: "pong", at: Date.now() });
        return;

      case "ready": {
        const ready = Boolean(message.ready);
        await this.db
          .from("room_players")
          .update({
            status: ready ? "online" : "waiting",
            last_seen_at: new Date().toISOString(),
          })
          .eq("id", attachment.playerId);
        this.broadcast({ type: "presence", presence: this.presence() });
        return;
      }

      case "start":
        await this.handleStart(ws, attachment);
        return;

      case "snapshot":
      case "presence":
        this.send(ws, { type: "presence", presence: this.presence() });
        return;

      default:
        this.send(ws, { type: "error", message: "Unsupported message type" });
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as PlayerAttachment | null;
    if (attachment) {
      await this.db
        .from("room_players")
        .update({ status: "offline", last_seen_at: new Date().toISOString() })
        .eq("id", attachment.playerId);
      this.broadcast({ type: "presence", presence: this.presence() });
    }
    try {
      ws.close(code === 4001 ? 4001 : 1000, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011, "socket-error");
  }

  /**
   * The countdown is the Durable Object's job: one alarm decides when the room
   * becomes active, and every client learns about it from the same broadcast.
   */
  async alarm(): Promise<void> {
    const pending = await this.ctx.storage.get<{ roomId: number; roomCode: string }>("pendingStart");
    if (!pending) return;
    await this.ctx.storage.delete("pendingStart");

    const room = await this.db
      .from("game_rooms")
      .select("id, status, countdown_seconds")
      .eq("id", pending.roomId)
      .maybeSingle();
    if (room.error || !room.data) {
      this.broadcast({ type: "error", message: "Room not found" });
      return;
    }
    if (!["lobby", "open", "countdown"].includes(room.data.status)) {
      this.broadcast({ type: "error", message: "Room cannot be started from its current state" });
      return;
    }

    await this.db.from("game_rooms").update({ status: "active" }).eq("id", pending.roomId);
    this.broadcast({ type: "room:active", roomId: pending.roomId, roomCode: pending.roomCode });
  }

  private async handleStart(ws: WebSocket, attachment: PlayerAttachment): Promise<void> {
    if (!attachment.profileId || attachment.profileId !== attachment.hostProfileId) {
      this.send(ws, { type: "error", message: "Only the room host can start the game" });
      return;
    }

    const room = await this.db
      .from("game_rooms")
      .select("id, code, status, countdown_seconds")
      .eq("code", attachment.roomCode)
      .maybeSingle();
    if (room.error || !room.data) {
      this.send(ws, { type: "error", message: "Room not found" });
      return;
    }
    if (!["open", "lobby"].includes(room.data.status)) {
      this.send(ws, { type: "error", message: "Room cannot be started from its current state" });
      return;
    }

    const players = await this.db
      .from("room_players")
      .select("id, status, team_id")
      .eq("room_id", room.data.id)
      .neq("status", "removed");
    if (players.error) {
      this.send(ws, { type: "error", message: "Could not read the lobby" });
      return;
    }
    const rows = players.data ?? [];
    if (!rows.length || rows.some(player => player.status !== "online")) {
      this.send(ws, { type: "error", message: "All players must be ready before starting" });
      return;
    }
    if (rows.some(player => player.team_id === null)) {
      this.send(ws, { type: "error", message: "Every player needs a team" });
      return;
    }

    const seconds = Math.max(3, Number(room.data.countdown_seconds ?? 3));
    await this.db.from("game_rooms").update({ status: "countdown" }).eq("id", room.data.id);
    await this.ctx.storage.put("pendingStart", { roomId: room.data.id, roomCode: room.data.code });
    await this.ctx.storage.setAlarm(Date.now() + seconds * 1000);

    this.broadcast({
      type: "room:countdown",
      roomId: room.data.id,
      seconds,
      endsAt: Date.now() + seconds * 1000,
    });
  }

  private presence() {
    return this.ctx
      .getWebSockets()
      .map(socket => socket.deserializeAttachment() as PlayerAttachment | null)
      .filter((attachment): attachment is PlayerAttachment => Boolean(attachment))
      .map(attachment => ({
        playerId: attachment.playerId,
        teamId: attachment.teamId,
        displayName: attachment.displayName,
        joinedAt: attachment.joinedAt,
      }));
  }

  private send(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // socket already closed; the close handler will reconcile presence
    }
  }

  private broadcast(payload: unknown): void {
    for (const ws of this.ctx.getWebSockets()) this.send(ws, payload);
  }
}
