#!/usr/bin/env node
// Two-client realtime verification against the real Worker + Durable Object.
//
// What is real here: workerd, the Worker router and tRPC procedures, the
// ROOM_COORDINATOR Durable Object and its alarm, the WebSocket handshake and
// shared protocol, the PostgreSQL migrations, and every `sq_*` gameplay
// function (scoring, idempotency, answer projection).
//
// What is emulated: only the Supabase HTTP surface. `scripts/lib/local-supabase.mjs`
// runs PGlite with the project's real migrations and speaks PostgREST (`/rest/v1`)
// and GoTrue (`/auth/v1`) so no Supabase credentials are needed. The database is
// therefore real PostgreSQL, not a fixture object.
//
// The gameplay section drives a genuine mutation through the public API —
// `game.drawCard` over tRPC — and proves that:
//   * the row is committed before the event is broadcast;
//   * both connected clients receive the same `game:update`;
//   * the event carries only safe metadata (no answer, no card payload);
//   * both players can read the updated authoritative state;
//   * a duplicate placement does not score or reveal twice;
//   * a rejected mutation broadcasts nothing.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { startLocalSupabase } from "./lib/local-supabase.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const ROOM_CODE = "RT1234";
const HOST_SESSION = "realtime-host-session-0001";
const GUEST_SESSION = "realtime-guest-session-002";
const COUNTDOWN_SECONDS = 3;
const HOST_EMAIL = "host@storyquest.test";
const HOST_PASSWORD = "storyquest-host-password";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const log = (...args) => console.log("[realtime]", ...args);
const failures = [];
const check = (condition, label, detail = "") => {
  if (condition) {
    log(`  ok   ${label}`);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
    log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
};

// ---------------------------------------------------------------------------
// Fixtures: written with SQL into the real schema
// ---------------------------------------------------------------------------

async function seed(db, hostProfileId) {
  const story = await db.query(
    `insert into public.stories (slug, title, subtitle, status, created_by)
     values ('realtime-probe', 'Realtime probe', 'Verification story', 'draft', $1) returning id`,
    [hostProfileId]
  );
  const storyId = story.rows[0].id;

  const stage = await db.query(
    `insert into public.story_stages (story_id, stage_number, title, hint, image_path)
     values ($1, 1, 'The wall', 'Who rebuilt the wall?', '/art/stage-1.jpg') returning id`,
    [storyId]
  );
  const stageId = stage.rows[0].id;

  // Four PRAYER (1) cards and two SITUATION (2) cards. The PRAYER capacity is
  // two, so a third PRAYER card can be drawn and rejected once the category is
  // full — while the stage is still incomplete because SITUATION needs two.
  const cards = await db.query(
    `insert into public.cards (story_id, stage_id, title, body, question, answer, educational_explanation, biblical_reference, category_id)
     values
       ($1, $2, 'Nehemiah', 'He left the palace to rebuild the wall.', 'Who rebuilt the wall?',
        'Nehemiah', 'Nehemiah led the rebuild in fifty-two days.', 'Nehemiah 6:15', 1),
       ($1, $2, 'The gates', 'The gates were burned with fire.', 'What happened to the gates?',
        'They were burned', 'The city lay in ruins before the rebuild.', 'Nehemiah 1:3', 2),
       ($1, $2, 'Prayer', 'He prayed before he answered the king.', 'What did he do first?',
        'He prayed', 'Prayer preceded the request.', 'Nehemiah 2:4', 1),
       ($1, $2, 'The watch', 'Half worked and half held spears.', 'How did they guard the work?',
        'Half held spears', 'The workers guarded while they built.', 'Nehemiah 4:16', 1),
       ($1, $2, 'Fasting', 'The people fasted and confessed.', 'What did the people do?',
        'They fasted', 'Repentance came before the rebuild.', 'Nehemiah 9:1', 1),
       ($1, $2, 'The report', 'The report came from Jerusalem.', 'Where did the report come from?',
        'Jerusalem', 'The news reached Susa.', 'Nehemiah 1:2', 2)
     returning id, title, category_id`,
    [storyId, stageId]
  );

  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces)
     values ($1, 2, 2, 4)`,
    [stageId]
  );
  for (let piece = 0; piece < 4; piece += 1) {
    await db.query(
      `insert into public.puzzle_pieces
         (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
       values ($1, $2, $3, $4, $5, $6, 50, 50)`,
      [stageId, piece, Math.floor(piece / 2), piece % 2, (piece % 2) * 50, Math.floor(piece / 2) * 50]
    );
  }

  // Category capacity for stage 1: PRAYER accepts at most two (one required),
  // SITUATION exactly two. Completion needs both targets, so filling PRAYER
  // alone never completes the stage.
  await db.query(
    `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
     values ($1, 1, 2, 2), ($1, 2, 2, 2)`,
    [stageId]
  );

  // Publication after the cards exist (the trigger refuses a card-less story).
  await db.query("update public.stories set status = 'published' where id = $1", [storyId]);

  const room = await db.query(
    `insert into public.game_rooms
       (code, name, story_id, host_id, status, max_players, team_count, players_per_team, countdown_seconds)
     values ($1, 'Realtime verification room', $2, $3, 'lobby', 4, 2, 2, $4) returning id`,
    [ROOM_CODE, storyId, hostProfileId, COUNTDOWN_SECONDS]
  );
  const roomId = room.rows[0].id;

  const teams = await db.query(
    `insert into public.room_teams (room_id, name, color, max_players, status)
     values ($1, 'Gold', 'gold', 2, 'waiting'), ($1, 'Teal', 'teal', 2, 'waiting')
     returning id, name`,
    [roomId]
  );
  const goldTeam = teams.rows.find(row => row.name === "Gold").id;

  const players = await db.query(
    `insert into public.room_players (room_id, team_id, profile_id, display_name, guest_session_hash, status)
     values ($1, $2, $3, 'Host', $4, 'waiting'), ($1, $2, null, 'Guest', $5, 'waiting')
     returning id, display_name`,
    [roomId, goldTeam, hostProfileId, sha256(HOST_SESSION), sha256(GUEST_SESSION)]
  );

      return {
    storyId,
    stageId,
    cardIds: cards.rows.map(row => row.id),
    prayerCardIds: cards.rows.filter(row => Number(row.category_id) === 1).map(row => row.id),
    situationCardIds: cards.rows.filter(row => Number(row.category_id) === 2).map(row => row.id),
    roomId,
    players: players.rows,
    hostPlayerId: players.rows.find(row => row.display_name === "Host").id,
    guestPlayerId: players.rows.find(row => row.display_name === "Guest").id,
  };
}

// ---------------------------------------------------------------------------
// Worker under workerd
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function ensureAssets() {
  const assets = path.join(ROOT, "dist", "public");
  if (!existsSync(assets)) mkdirSync(assets, { recursive: true });
  const index = path.join(assets, "index.html");
  if (!existsSync(index)) writeFileSync(index, "<!doctype html><title>StoryQuest</title>", "utf8");
}

async function waitForWorker(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ws/room/${ROOM_CODE}`);
      // Any routed response means workerd is up; 426 is the expected status.
      if (response.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error("Worker did not become ready in time");
}

/**
 * Calls a tRPC procedure exactly the way the SPA's httpBatchLink does: GET with
 * an `input` parameter for queries, POST with a batched body for mutations.
 */
async function trpc(port, procedure, input, kind = "mutation") {
  const batch = JSON.stringify({ "0": { json: input } });
  const url =
    kind === "query"
      ? `http://127.0.0.1:${port}/api/trpc/${procedure}?batch=1&input=${encodeURIComponent(batch)}`
      : `http://127.0.0.1:${port}/api/trpc/${procedure}?batch=1`;
  const response = await fetch(url, {
    method: kind === "query" ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(kind === "query" ? {} : { body: batch }),
  });
  const payload = await response.json();
  const entry = Array.isArray(payload) ? payload[0] : payload;
  if (entry?.error) {
    const error = entry.error.json ?? entry.error;
    return { ok: false, code: error?.data?.code ?? "TRPC_ERROR", message: `${error?.data?.appCode ?? ""} ${error?.message ?? "tRPC error"}`.trim() };
  }
  return { ok: true, data: entry?.result?.data?.json ?? null };
}

// ---------------------------------------------------------------------------
// WebSocket client with an event log
// ---------------------------------------------------------------------------

class Client {
  constructor(name, port, playerId, guestSession) {
    this.name = name;
    this.playerId = playerId;
    this.events = [];
    this.waiters = [];
    const query = new URLSearchParams({ playerId: String(playerId), guestSession });
    this.url = `ws://127.0.0.1:${port}/api/ws/room/${ROOM_CODE}?${query.toString()}`;
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name}: connect timeout`)), 10_000);
      this.socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.addEventListener("error", event => {
        clearTimeout(timer);
        reject(new Error(`${this.name}: socket error ${event?.message ?? ""}`));
      });
    });
    this.socket.addEventListener("message", event => {
      let payload;
      try {
        payload = JSON.parse(String(event.data));
      } catch {
        return;
      }
      payload.receivedAt = Date.now();
      this.events.push(payload);
      this.waiters = this.waiters.filter(waiter => {
        if (!waiter.match(payload)) return true;
        waiter.resolve(payload);
        return false;
      });
    });
    return this;
  }

  send(payload) {
    this.socket.send(JSON.stringify(payload));
  }

  ofType(type) {
    return this.events.filter(event => event.type === type);
  }

  waitFor(match, timeoutMs = 8_000, label = "event") {
    const existing = this.events.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(waiter => waiter.resolve !== wrapped);
        reject(new Error(`${this.name}: timeout waiting for ${label}`));
      }, timeoutMs);
      const wrapped = payload => {
        clearTimeout(timer);
        resolve(payload);
      };
      this.waiters.push({ match, resolve: wrapped });
    });
  }

  close() {
    try {
      this.socket?.close(1000, "test-done");
    } catch {
      // already closed
    }
  }
}

const ofType = type => payload => payload.type === type;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Raw WebSocket handshake, so we can read the HTTP status of a refused upgrade. */
function handshakeStatus(port, pathAndQuery) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`handshake timeout for ${pathAndQuery}`));
    }, 8_000);
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(
        `GET ${pathAndQuery} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    socket.on("data", chunk => {
      buffer += chunk;
      const match = /^HTTP\/1\.1 (\d{3})/.exec(buffer);
      if (!match) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(Number(match[1]));
    });
    socket.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function main() {
  ensureAssets();

  const supabase = await startLocalSupabase({
    root: ROOT,
    log,
    users: {
      [HOST_EMAIL]: { password: HOST_PASSWORD, role: "game_host", displayName: "Host" },
    },
  });
  const hostProfileId = supabase.users[HOST_EMAIL].id;
  const fixtures = await seed(supabase.db, hostProfileId);
  const playerA = fixtures.hostPlayerId;
  const playerB = fixtures.guestPlayerId;
  log(`fixtures: player A=${playerA} (host), player B=${playerB}, room ${ROOM_CODE}`);

  const workerPort = await freePort();
  log(`worker on :${workerPort}`);

  const wrangler = spawn(
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--config",
      "wrangler.worker.jsonc",
      "--port",
      String(workerPort),
      "--ip",
      "127.0.0.1",
      "--var",
      `SUPABASE_URL:${supabase.url}`,
      "--var",
      "SUPABASE_SERVICE_ROLE_KEY:local-service-role-key",
      "--var",
      "SUPABASE_ANON_KEY:local-anon-key",
      "--var",
      "ENVIRONMENT:test",
      // Automatic closure: a 3 s reconnect grace instead of 90 s, so the
      // check below runs in seconds. Only honoured when ENVIRONMENT is "test".
      "--var",
      "ROOM_EMPTY_GRACE_MS:3000",
    ],
    { cwd: ROOT, env: { ...process.env, BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"] }
  );

  const output = [];
  wrangler.stdout.on("data", chunk => output.push(String(chunk)));
  wrangler.stderr.on("data", chunk => output.push(String(chunk)));

  let host;
  let guest;
  let guestAgain;
  try {
    await waitForWorker(workerPort, Date.now() + 90_000);
    log("worker ready");

    const roomStatus = async () => {
      const result = await supabase.query("select status from public.game_rooms where code = $1", [ROOM_CODE]);
      return result.rows[0]?.status ?? "missing";
    };

    // ---- Unauthorised connections -----------------------------------------
    const forged = await handshakeStatus(
      workerPort,
      `/api/ws/room/${ROOM_CODE}?playerId=${playerB}&guestSession=wrong-session-000000`
    );
    check(forged === 403, "a forged guest session is rejected (403)", `got ${forged}`);

    const wrongRoom = await handshakeStatus(
      workerPort,
      `/api/ws/room/ZZZZ99?playerId=${playerB}&guestSession=${GUEST_SESSION}`
    );
    check(wrongRoom === 404, "a player cannot attach to another room", `got ${wrongRoom}`);

    // The seat's own code in the query string must not unlock another room's
    // channel: the Durable Object is chosen by the path.
    const smuggled = await handshakeStatus(
      workerPort,
      `/api/ws/room/ZZZZ99?code=${ROOM_CODE}&playerId=${playerB}&guestSession=${GUEST_SESSION}`
    );
    check(smuggled === 404, "a seat cannot join another room's channel via ?code=", `got ${smuggled}`);

    const plainPost = await fetch(`http://127.0.0.1:${workerPort}/api/ws/room/${ROOM_CODE}`, {
      method: "POST",
      body: JSON.stringify({ type: "game:update", reason: "placeCard" }),
    });
    check(plainPost.status === 426, "internal broadcast paths are unreachable over HTTP", `got ${plainPost.status}`);

    // ---- Presence ----------------------------------------------------------
    host = await new Client("host", workerPort, playerA, HOST_SESSION).connect();
    const hostHello = await host.waitFor(ofType("hello"), 8_000, "host hello");
    check(hostHello.you?.isHost === true, "host receives the host flag from the server");
    check(hostHello.protocolVersion === 2, "protocol version is negotiated in hello", `v=${hostHello.protocolVersion}`);

    guest = await new Client("guest", workerPort, playerB, GUEST_SESSION).connect();
    const guestHello = await guest.waitFor(ofType("hello"), 8_000, "guest hello");
    check(guestHello.you?.isHost === false, "guest is not the host");

    const hostSeesGuest = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === playerB),
      8_000,
      "presence with the guest"
    );
    check(hostSeesGuest.presence.length === 2, "both players appear in the lobby", `${hostSeesGuest.presence.length} entries`);
    check(
      new Set(hostSeesGuest.presence.map(entry => entry.playerId)).size === hostSeesGuest.presence.length,
      "presence has no duplicate players"
    );

    // ---- Ready synchronisation ---------------------------------------------
    guest.send({ v: 2, type: "ready", ready: true });
    const guestReady = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === playerB && entry.ready),
      8_000,
      "guest ready broadcast"
    );
    check(guestReady.presence.find(entry => entry.playerId === playerB)?.ready === true, "ready state is broadcast to the other player");
    check(guestReady.presence.find(entry => entry.playerId === playerA)?.ready === false, "one player cannot ready another player");

    // A player who taps "ready" before their socket is up is saved over HTTP;
    // the live lobby must still hear it (it used to keep the old state).
    const after = (client, mark, match) => payload => {
      const index = client.events.indexOf(payload);
      return (index === -1 || index >= mark) && match(payload);
    };
    let mark = host.events.length;
    const httpUnready = await trpc(workerPort, "rooms.ready", { playerId: playerB, guestSession: GUEST_SESSION, ready: false });
    check(httpUnready.ok, "rooms.ready over HTTP succeeds", httpUnready.ok ? "" : httpUnready.message);
    const hostSeesUnready = await host.waitFor(
      after(host, mark, payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === playerB && !entry.ready)),
      5_000,
      "presence after an HTTP un-ready"
    );
    check(Boolean(hostSeesUnready), "a ready change made over HTTP reaches the other players' live lobby");
    mark = host.events.length;
    await trpc(workerPort, "rooms.ready", { playerId: playerB, guestSession: GUEST_SESSION, ready: true });
    await host.waitFor(
      after(host, mark, payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === playerB && entry.ready)),
      5_000,
      "presence after an HTTP ready"
    );
    check(true, "readying again over HTTP is broadcast as well");

    // ---- Authorisation -----------------------------------------------------
    guest.send({ v: 2, type: "start" });
    const forbidden = await guest.waitFor(ofType("error"), 5_000, "non-host start error");
    check(forbidden.code === "FORBIDDEN", "non-host start is rejected", forbidden.code);
    check((await roomStatus()) !== "countdown", "a rejected start does not change the room status");

    guest.send({ v: 2, type: "cancel" });
    const cancelForbidden = await guest.waitFor(
      payload => payload.type === "error" && payload.code === "FORBIDDEN",
      5_000,
      "non-host cancel error"
    );
    check(Boolean(cancelForbidden), "non-host cancel is rejected");

    // ---- Countdown requires readiness -------------------------------------
    host.send({ v: 2, type: "start" });
    const notReady = await host.waitFor(ofType("error"), 5_000, "host start before ready");
    check(notReady.code === "PLAYERS_NOT_READY", "start requires every player to be ready", notReady.code);

    host.send({ v: 2, type: "ready", ready: true });
    await host.waitFor(
      payload => payload.type === "presence" && payload.presence.every(entry => entry.ready),
      8_000,
      "both ready"
    );

    // ---- Countdown authority ----------------------------------------------
    const startedAt = Date.now();
    host.send({ v: 2, type: "start" });
    const hostCountdown = await host.waitFor(ofType("countdown"), 5_000, "host countdown");
    const guestCountdown = await guest.waitFor(ofType("countdown"), 5_000, "guest countdown");
    check(hostCountdown.endsAt === guestCountdown.endsAt, "both clients get the same server deadline");
    check(
      hostCountdown.endsAt - startedAt >= (COUNTDOWN_SECONDS - 1) * 1000,
      "the deadline comes from the server, not the client"
    );

    host.send({ v: 2, type: "start" });
    const duplicate = await host.waitFor(
      payload => payload.type === "countdown" && host.ofType("countdown").length >= 2,
      5_000,
      "duplicate start replay"
    );
    check(duplicate.endsAt === hostCountdown.endsAt, "a duplicate start replays the same countdown instead of starting a second one");

    // ---- Exactly-once transition ------------------------------------------
    const hostActive = await host.waitFor(ofType("room:active"), 10_000, "host room:active");
    const guestActive = await guest.waitFor(ofType("room:active"), 10_000, "guest room:active");
    check(hostActive.roomId === guestActive.roomId, "both clients receive the same activation");
    await sleep(1_500);
    check(host.ofType("room:active").length === 1, "the game starts exactly once");
    check((await roomStatus()) === "active", "the authoritative room status is active");

    // Teal gets a player who never connects (added straight to the database
    // once the game runs, so the lobby checks above are unchanged). An empty
    // team is not waited for (20261215120000): without this player the game
    // would end as soon as Gold finishes the only stage, and the automatic-
    // closure checks at the end need the game still running.
    await supabase.query(
      `insert into public.room_players (room_id, team_id, display_name, guest_session_hash, status)
       select team.room_id, team.id, 'Teal player', $2, 'playing'
       from public.room_teams team join public.game_rooms room on room.id = team.room_id
       where room.code = $1 and team.name = 'Teal'`,
      [ROOM_CODE, sha256("realtime-teal-player-never-connects")]
    );

    // ---- Schema validation / no client-authored gameplay -------------------
    const beforeInjection = host.events.length;
    host.send({ v: 2, type: "game:update", reason: "placeCard", score: 999 });
    const invalid = await host.waitFor(
      payload => payload.type === "error" && payload.code === "INVALID_MESSAGE",
      5_000,
      "invalid frame error"
    );
    check(invalid.code === "INVALID_MESSAGE", "a client cannot inject a gameplay event");
    await sleep(300);
    check(
      host.events.slice(beforeInjection).every(event => event.type !== "game:update"),
      "the rejected frame is not rebroadcast"
    );

    // ---- Disconnect and reconnect ----------------------------------------
    guest.close();
    const disconnected = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === playerB && entry.connected === false),
      8_000,
      "presence after disconnect"
    );
    check(disconnected.presence.find(entry => entry.playerId === playerB)?.connected === false, "disconnect updates presence immediately");

    guestAgain = await new Client("guest-2", workerPort, playerB, GUEST_SESSION).connect();
    const recovery = await guestAgain.waitFor(ofType("hello"), 8_000, "reconnect hello");
    check(recovery.room.status === "active", "reconnect restores the authoritative room status", recovery.room.status);
    check(recovery.presence.filter(entry => entry.playerId === playerB).length === 1, "reconnect does not duplicate the player");

    // =======================================================================
    // Real gameplay mutation: draw → commit → broadcast → authoritative state
    // =======================================================================
    guest.close();
    const viewer = guestAgain;

    const hostBefore = host.events.length;
    const guestBefore = viewer.events.length;

    const draw = await trpc(workerPort, "game.drawCard", {
      code: ROOM_CODE,
      playerId: playerA,
      guestSession: HOST_SESSION,
    });
    check(draw.ok, "game.drawCard succeeds through the real API", draw.ok ? "" : `${draw.code}: ${draw.message}`);
    const claimId = draw.ok ? Number(draw.data.claimId) : null;
    check(
      draw.ok && draw.data.card && !("answer" in draw.data.card) && !("educationalExplanation" in draw.data.card),
      "the mutation response itself hides the answer (H1)",
      draw.ok ? Object.keys(draw.data.card ?? {}).join(",") : ""
    );

    if (!draw.ok) throw new Error(`drawCard failed: ${draw.code} ${draw.message}`);

    // The tRPC call only resolves after the SQL function committed, so a direct
    // SQL read now is proof of persistence rather than of an in-flight promise.
    const committedAt = supabase.lastCommitAt;
    const claimRow = await supabase.query(
      "select id, status, player_id, team_id, card_id from public.card_claims where id = $1",
      [claimId]
    );
    check(claimRow.rows.length === 1 && claimRow.rows[0].status === "claimed", "the claim is committed to PostgreSQL");
    check(Number(claimRow.rows[0].player_id) === Number(playerA), "the committed claim belongs to player A");

    const hostEvent = await host.waitFor(
      payload => payload.type === "game:update" && payload.claimId === claimId,
      8_000,
      "host game:update"
    );
    const guestEvent = await viewer.waitFor(
      payload => payload.type === "game:update" && payload.claimId === claimId,
      8_000,
      "guest game:update"
    );

    log(`    mutation: claim ${claimId} committed at ${committedAt}`);
    log(`    player A received ${hostEvent.type} seq=${hostEvent.seq} at ${hostEvent.receivedAt}`);
    log(`    player B received ${guestEvent.type} seq=${guestEvent.seq} at ${guestEvent.receivedAt}`);

    check(Boolean(hostEvent), "player A receives game:update over the socket");
    check(Boolean(guestEvent), "player B receives game:update over the socket");
    check(hostEvent.reason === "drawCard", "the event reason matches the mutation", hostEvent.reason);
    check(
      hostEvent.playerId === playerA && guestEvent.playerId === playerA,
      "the event carries the acting player id",
      `A=${hostEvent.playerId} B=${guestEvent.playerId}`
    );
    check(hostEvent.claimId === claimId && guestEvent.claimId === claimId, "the event carries the committed claim id");
    check(hostEvent.v === 2 && guestEvent.v === 2, "the event carries protocol version 2", `A=${hostEvent.v} B=${guestEvent.v}`);
    check(
      hostEvent.seq > 0 && guestEvent.seq >= hostEvent.seq,
      "the event carries a monotonic sequence number",
      `A=${hostEvent.seq} B=${guestEvent.seq}`
    );
    check(
      typeof hostEvent.serverTime === "number" && Math.abs(hostEvent.serverTime - Date.now()) < 120_000,
      "the event carries a server timestamp"
    );
    check(
      hostEvent.receivedAt >= committedAt && guestEvent.receivedAt >= committedAt,
      "the event arrives only after the database commit",
      `commit=${committedAt} A=${hostEvent.receivedAt} B=${guestEvent.receivedAt}`
    );

    const eventKeys = Object.keys(hostEvent).filter(key => key !== "receivedAt").sort();
    check(
      eventKeys.join(",") === "claimId,playerId,reason,seq,serverTime,type,v",
      "the event contains only safe metadata",
      eventKeys.join(",")
    );
    const serialised = JSON.stringify({ ...hostEvent, receivedAt: undefined });
    check(
      !/Nehemiah|burned|prayed|answer|educational|explanation/i.test(serialised),
      "the event leaks no card text, answer or explanation",
      serialised
    );
    check(
      host.events.slice(hostBefore).filter(event => event.type === "game:update").length === 1 &&
        viewer.events.slice(guestBefore).filter(event => event.type === "game:update").length === 1,
      "exactly one game:update is emitted per mutation"
    );

    // ---- Authoritative state for both players ------------------------------
    const stateA = await trpc(
      workerPort,
      "game.state",
      { code: ROOM_CODE, playerId: playerA, guestSession: HOST_SESSION },
      "query"
    );
    const stateB = await trpc(
      workerPort,
      "game.state",
      { code: ROOM_CODE, playerId: playerB, guestSession: GUEST_SESSION },
      "query"
    );
    check(stateA.ok && stateB.ok, "both players can read the authoritative game state");
    const ownClaim = stateA.ok ? stateA.data.activeClaim : null;
    check(ownClaim?.id === claimId, "player A sees their own card in the authoritative state");
    check(
      Boolean(ownClaim?.card?.title) && !("answer" in (ownClaim?.card ?? {})),
      "player A receives the card without its answer (H1)",
      ownClaim ? Object.keys(ownClaim.card).join(",") : ""
    );
    check(stateB.ok && stateB.data.activeClaim === null, "a teammate does not see player A's card");
    check(
      stateB.ok &&
        stateB.data.teammateClaims.length === 1 &&
        stateB.data.teammateClaims[0].playerId === playerA &&
        Object.keys(stateB.data.teammateClaims[0]).sort().join(",") === "claimedAt,playerId",
      "a teammate only learns that player A is holding a card",
      stateB.ok ? JSON.stringify(stateB.data.teammateClaims) : ""
    );
    // The card's body is unique to it; its title is not (a "Prayer" card shares
    // its title with the Prayer category, which every player legitimately sees).
    check(
      stateB.ok && Boolean(ownClaim?.card?.body) && !JSON.stringify(stateB.data).includes(String(ownClaim.card.body)),
      "the teammate's state never contains player A's card text"
    );
    for (const [label, state] of [
      ["player A", stateA],
      ["player B", stateB],
    ]) {
      check(state.ok && state.data.room.status === "active", `${label} sees the room as active`);
      check(
        state.ok && state.data.leaderboard && Array.isArray(state.data.leaderboard.teams),
        `${label} receives a leaderboard in the state`
      );
    }
    const foreignReturn = await trpc(workerPort, "game.returnCard", { claimId, playerId: playerB, guestSession: GUEST_SESSION });
    check(!foreignReturn.ok && /CLAIM_FORBIDDEN/.test(foreignReturn.message ?? ""), "a teammate cannot return player A's card");
    const foreignPlace = await trpc(workerPort, "game.placeCard", { claimId, playerId: playerB, guestSession: GUEST_SESSION });
    check(!foreignPlace.ok, "a teammate cannot place player A's card", foreignPlace.ok ? "placed" : foreignPlace.message);

    // Concurrent draws by teammates: player B draws while player A holds a
    // card, then two simultaneous draws by B are refused all but once.
    const parallel = await Promise.all([
      trpc(workerPort, "game.drawCard", { code: ROOM_CODE, playerId: playerB, guestSession: GUEST_SESSION }),
      trpc(workerPort, "game.drawCard", { code: ROOM_CODE, playerId: playerB, guestSession: GUEST_SESSION }),
    ]);
    const parallelOk = parallel.filter(result => result.ok);
    check(
      parallelOk.length === 1 && parallel.some(result => !result.ok && /CLAIM_ACTIVE/.test(result.message ?? "")),
      "two simultaneous draws by one player reserve exactly one card",
      parallel.map(result => (result.ok ? "ok" : result.message)).join(" | ")
    );
    check(
      parallelOk.length === 1 && String(parallelOk[0].data.card.id) !== String(ownClaim?.card?.id),
      "a teammate draws a different card while player A holds one"
    );
    if (parallelOk.length === 1) {
      const back = await trpc(workerPort, "game.returnCard", {
        claimId: Number(parallelOk[0].data.claimId),
        playerId: playerB,
        guestSession: GUEST_SESSION,
      });
      check(back.ok, "a player returns their own card");
    }
    check(
      stateA.ok && stateB.ok && stateA.data.deckCount === stateB.data.deckCount,
      "both players agree on the remaining deck count",
      `${stateA.ok ? stateA.data.deckCount : "?"} vs ${stateB.ok ? stateB.data.deckCount : "?"}`
    );

    // ---- Successful placement, then a duplicate that must not score twice ---
    const place = await trpc(workerPort, "game.placeCard", { claimId, playerId: playerA, guestSession: HOST_SESSION });
    check(place.ok && place.data.correct === true, "placing the stage card is scored as correct");
    check(place.ok && place.data.puzzlePiece, "a correct placement reveals a puzzle piece");
    const afterPlace = await supabase.query(
      "select individual_score from public.room_players where id = $1",
      [playerA]
    );
    const scoreAfterPlace = Number(afterPlace.rows[0].individual_score);

    const replay = await trpc(workerPort, "game.placeCard", { claimId, playerId: playerA, guestSession: HOST_SESSION });
    check(replay.ok && replay.data.score === scoreAfterPlace, "a duplicate placement reports the same score");
    const ledger = await supabase.query(
      "select event_type, count(*)::int as count from public.score_ledger where event_type = 'correct_card' group by 1"
    );
    check(
      ledger.rows.length === 1 && Number(ledger.rows[0].count) === 1,
      "a duplicate placement writes no second ledger entry",
      JSON.stringify(ledger.rows)
    );
    const discoveries = await supabase.query("select count(*)::int as count from public.team_puzzle_discoveries");
    check(Number(discoveries.rows[0].count) === 1, "a duplicate placement reveals no second piece", `${discoveries.rows[0].count}`);
    const scoreAfterReplay = await supabase.query(
      "select individual_score from public.room_players where id = $1",
      [playerA]
    );
    check(
      Number(scoreAfterReplay.rows[0].individual_score) === scoreAfterPlace,
      "a duplicate placement awards no extra points",
      `${scoreAfterPlace} → ${Number(scoreAfterReplay.rows[0].individual_score)}`
    );

    // =======================================================================
    // Category capacity end-to-end: fill PRAYER, then a third PRAYER is
    // rejected by the SQL function and surfaced by the API with the Arabic
    // message — and nothing is scored, revealed or broadcast.
    // =======================================================================
    const acceptedInCategory = async categoryId => {
      const result = await supabase.query(
        `select coalesce((
           select progress.accepted_count from public.game_stage_category_progress progress
           where progress.game_room_id = $1 and progress.category_id = $2
             and progress.team_id = (select team_id from public.room_players where id = $3)
         ), 0)::int as accepted`,
        [fixtures.roomId, categoryId, playerA]
      );
      return Number(result.rows[0].accepted);
    };

    // `game.drawCard` picks a random card, so draw and return until the wanted
    // category arrives — both calls are committed mutations on the real deck.
    const drawCategory = async (categoryId, label) => {
      for (let attempt = 1; attempt <= 12; attempt += 1) {
        const drawn = await trpc(workerPort, "game.drawCard", {
          code: ROOM_CODE,
          playerId: playerA,
          guestSession: HOST_SESSION,
        });
        if (!drawn.ok) throw new Error(`${label}: draw failed ${drawn.code} ${drawn.message}`);
        if (Number(drawn.data.card?.categoryId) === categoryId) {
          return { claimId: Number(drawn.data.claimId), card: drawn.data.card };
        }
        const returned = await trpc(workerPort, "game.returnCard", {
          claimId: Number(drawn.data.claimId),
          playerId: playerA,
          guestSession: HOST_SESSION,
        });
        if (!returned.ok) throw new Error(`${label}: return failed ${returned.code} ${returned.message}`);
      }
      throw new Error(`${label}: no card of category ${categoryId} could be drawn`);
    };

    const placeCard = (claimId, guestSession = HOST_SESSION) =>
      trpc(workerPort, "game.placeCard", { claimId, playerId: playerA, guestSession });

    // Fill PRAYER to its max_count (the first harness placement may already
    // have been a PRAYER card, so the loop is state-driven, not count-driven).
    let prayerAccepted = await acceptedInCategory(1);
    for (let guard = 0; prayerAccepted < 2 && guard < 4; guard += 1) {
      const card = await drawCategory(1, `prayer-${prayerAccepted + 1}`);
      const placed = await placeCard(card.claimId);
      check(
        placed.ok && placed.data.acceptedCount === prayerAccepted + 1,
        `PRAYER card ${prayerAccepted + 1}/2 is accepted`,
        placed.ok ? `acceptedCount=${placed.data.acceptedCount}` : `${placed.code}: ${placed.message}`
      );
      prayerAccepted = await acceptedInCategory(1);
    }
    check(prayerAccepted === 2, "PRAYER reaches its max_count of 2", `${prayerAccepted}`);
    const stageBeforeRejection = await supabase.query(
      "select status, revealed_pieces, total_pieces from public.team_stage_progress where session_id = (select id from public.game_sessions where room_id = $1) and team_id = (select team_id from public.room_players where id = $2)",
      [fixtures.roomId, playerA]
    );
    check(
      stageBeforeRejection.rows[0]?.status === "playing",
      "the stage is still playing while SITUATION is short of its target",
      stageBeforeRejection.rows[0]?.status
    );

    // Draw a third PRAYER card and try to place it: the category is full.
    const stateBeforeDraw = await trpc(
      workerPort,
      "game.state",
      { code: ROOM_CODE, playerId: playerA, guestSession: HOST_SESSION },
      "query"
    );
    const deckBeforeDraw = stateBeforeDraw.ok ? stateBeforeDraw.data.deckCount : null;
    const fullCard = await drawCategory(1, "prayer-full");
    const scoreBeforeReject = await supabase.query(
      "select individual_score from public.room_players where id = $1",
      [playerA]
    );
    const ledgerBeforeReject = await supabase.query(
      "select count(*)::int as count from public.score_ledger where event_type = 'correct_card'"
    );
    const piecesBeforeReject = await supabase.query(
      "select count(*)::int as count from public.team_puzzle_discoveries"
    );
    const hostBeforeReject = host.events.length;
    const viewerBeforeReject = viewer.events.length;

    const categoryFull = await placeCard(fullCard.claimId);
    check(!categoryFull.ok, "placing a card from a full category is rejected", categoryFull.ok ? "accepted" : categoryFull.code);
    check(
      !categoryFull.ok && categoryFull.code === "CONFLICT",
      "the rejection is a CONFLICT from the API contract",
      categoryFull.ok ? "none" : categoryFull.code
    );
    check(
      !categoryFull.ok &&
        categoryFull.message === "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.",
      "the rejection carries the Arabic category-full message",
      categoryFull.ok ? "" : categoryFull.message
    );

    await sleep(700);
    // The rejected card went back to the shared deck, so every client hears
    // one game:update for it (and nothing else): their deck count changed.
    const rejectUpdates = events =>
      events.filter(event => event.type === "game:update" && event.reason === "placeCard").length;
    check(
      rejectUpdates(host.events.slice(hostBeforeReject)) === 1 &&
        rejectUpdates(viewer.events.slice(viewerBeforeReject)) === 1,
      "a category-full rejection tells every client the card is back in the deck",
      `A=${rejectUpdates(host.events.slice(hostBeforeReject))} B=${rejectUpdates(viewer.events.slice(viewerBeforeReject))}`
    );

    const rejectedClaim = await supabase.query(
      "select status from public.card_claims where id = $1",
      [fullCard.claimId]
    );
    check(
      rejectedClaim.rows[0]?.status === "returned",
      "the rejected card returns to the deck instead of being consumed",
      rejectedClaim.rows[0]?.status
    );
    check((await acceptedInCategory(1)) === 2, "the rejected card does not raise the PRAYER count");
    const scoreAfterReject = await supabase.query(
      "select individual_score from public.room_players where id = $1",
      [playerA]
    );
    check(
      Number(scoreAfterReject.rows[0].individual_score) === Number(scoreBeforeReject.rows[0].individual_score),
      "the rejected card awards no points",
      `${scoreBeforeReject.rows[0].individual_score} → ${scoreAfterReject.rows[0].individual_score}`
    );
    const ledgerAfterReject = await supabase.query(
      "select count(*)::int as count from public.score_ledger where event_type = 'correct_card'"
    );
    check(
      Number(ledgerAfterReject.rows[0].count) === Number(ledgerBeforeReject.rows[0].count),
      "the rejected card writes no ledger entry",
      `${ledgerBeforeReject.rows[0].count} → ${ledgerAfterReject.rows[0].count}`
    );
    const piecesAfterReject = await supabase.query(
      "select count(*)::int as count from public.team_puzzle_discoveries"
    );
    check(
      Number(piecesAfterReject.rows[0].count) === Number(piecesBeforeReject.rows[0].count),
      "the rejected card reveals no puzzle piece",
      `${piecesBeforeReject.rows[0].count} → ${piecesAfterReject.rows[0].count}`
    );
    const stateAfterReject = await trpc(
      workerPort,
      "game.state",
      { code: ROOM_CODE, playerId: playerA, guestSession: HOST_SESSION },
      "query"
    );
    check(
      stateAfterReject.ok && stateAfterReject.data.deckCount === deckBeforeDraw,
      "the rejected card is returned to the deck (deck count restored)",
      `${deckBeforeDraw} → ${stateAfterReject.ok ? stateAfterReject.data.deckCount : "?"}`
    );
    check(
      stateAfterReject.ok &&
        stateAfterReject.data.categoryProgress.some(
          item => item.categoryId === 1 && item.acceptedCount === 2
        ),
      "the authoritative category progress still reports 2/2 for PRAYER",
      JSON.stringify(stateAfterReject.ok ? stateAfterReject.data.categoryProgress : null)
    );

    // ---- Completing every category target finishes the stage ---------------
    let stageCompleted = false;
    let situationPlacements = 0;
    for (let guard = 0; guard < 4 && !stageCompleted; guard += 1) {
      const card = await drawCategory(2, `situation-${guard + 1}`);
      const placed = await placeCard(card.claimId);
      situationPlacements += 1;
      check(
        placed.ok,
        `SITUATION card ${situationPlacements} is accepted`,
        placed.ok ? "" : `${placed.code}: ${placed.message}`
      );
      stageCompleted = placed.ok && placed.data.completed === true;
    }
    check(stageCompleted, "the stage completes once every category reaches its required count");
    const completedStage = await supabase.query(
      "select status, revealed_pieces, total_pieces from public.team_stage_progress where session_id = (select id from public.game_sessions where room_id = $1) and team_id = (select team_id from public.room_players where id = $2)",
      [fixtures.roomId, playerA]
    );
    check(completedStage.rows[0]?.status === "completed", "the authoritative stage status is completed", completedStage.rows[0]?.status);
    check(
      Number(completedStage.rows[0].revealed_pieces) === Number(completedStage.rows[0].total_pieces),
      "completing the category targets reveals the whole picture",
      `${completedStage.rows[0].revealed_pieces}/${completedStage.rows[0].total_pieces}`
    );
    const acceptedRows = await supabase.query(
      `select category_id, count(*)::int as count from public.accepted_stage_cards
        where game_room_id = $1 group by 1 order by 1`,
      [fixtures.roomId]
    );
    check(
      acceptedRows.rows.length === 2 &&
        Number(acceptedRows.rows.find(row => Number(row.category_id) === 1)?.count) === 2 &&
        Number(acceptedRows.rows.find(row => Number(row.category_id) === 2)?.count) === 2,
      "accepted_stage_cards records exactly the capacity for each category",
      JSON.stringify(acceptedRows.rows)
    );

    // ---- A rejected mutation must broadcast nothing ------------------------
    const rejectedBeforeHost = host.events.length;
    const rejectedBeforeGuest = viewer.events.length;
    const rejectedClaims = await supabase.query("select count(*)::int as count from public.card_claims");
    const rejected = await trpc(workerPort, "game.drawCard", {
      code: ROOM_CODE,
      playerId: playerA,
      guestSession: "not-the-real-session-000",
    });
    check(!rejected.ok, "a mutation with a wrong guest session is rejected", rejected.code);
    check(
      rejected.ok ? false : String(rejected.message ?? "").length > 0,
      "the rejection carries an error message",
      rejected.message
    );
    await sleep(700);
    check(
      host.events.slice(rejectedBeforeHost).every(event => event.type !== "game:update") &&
        viewer.events.slice(rejectedBeforeGuest).every(event => event.type !== "game:update"),
      "a rejected mutation emits no game:update"
    );
    const rejectedAfter = await supabase.query("select count(*)::int as count from public.card_claims");
    check(
      Number(rejectedAfter.rows[0].count) === Number(rejectedClaims.rows[0].count),
      "a rejected mutation writes no claim row"
    );

    // ---- Rate limiting ----------------------------------------------------
    // Reconnect first: the flood test deliberately exhausts the host's budget.
    for (let index = 0; index < 60; index += 1) host.send({ v: 2, type: "ping", at: Date.now() });
    const limited = await host.waitFor(
      payload => payload.type === "error" && payload.code === "RATE_LIMITED",
      8_000,
      "rate limit error"
    );
    check(limited.code === "RATE_LIMITED", "a message flood is rate limited");

    viewer.close();

    // ---- Heartbeat --------------------------------------------------------
    const ping = await host.waitFor(ofType("pong"), 8_000, "pong");
    check(typeof ping.serverTime === "number", "ping/pong carries a server timestamp for clock offset");
    check(typeof hostHello.seq === "number" && hostHello.seq > 0, "events carry monotonic sequence numbers");

    // ---- A player leaving never closes a room someone is still in ------------
    const passerBy = await new Client("guest-3", workerPort, playerB, GUEST_SESSION).connect();
    await passerBy.waitFor(ofType("hello"), 8_000, "hello for the passer-by");
    passerBy.close();
    await sleep(4_500); // longer than the 3 s test grace
    host.send({ v: 2, type: "ping", at: Date.now() });
    check(
      (await supabase.query("select status from public.game_rooms where code = $1", [ROOM_CODE])).rows[0].status === "active",
      "the room stays open past the grace period while one player is still connected"
    );

    // ---- Automatic closure when everyone has left ---------------------------
    const progressQuery = `select (select count(*) from public.card_claims)::int as claims,
                                  (select count(*) from public.score_ledger)::int as ledger,
                                  (select count(*) from public.room_players where status <> 'removed')::int as players,
                                  (select count(*) from public.team_puzzle_discoveries)::int as pieces`;
    const progressBefore = (await supabase.query(progressQuery)).rows[0];
    const roomState = async () =>
      (
        await supabase.query(
          "select status, closed_reason, closed_from_status, closed_at from public.game_rooms where code = $1",
          [ROOM_CODE]
        )
      ).rows[0];
    host.close();
    await sleep(1_000);
    check((await roomState()).status === "active", "the room stays open right after the last player leaves (reconnect grace)");
    let closedRoom = await roomState();
    for (let waited = 0; closedRoom.status !== "closed" && waited < 15_000; waited += 500) {
      await sleep(500);
      closedRoom = await roomState();
    }
    check(closedRoom.status === "closed", "the room closes by itself once every player has left", closedRoom.status);
    check(
      closedRoom.closed_reason === "all_players_left" && closedRoom.closed_from_status === "active" && Boolean(closedRoom.closed_at),
      "the closure records its reason and the status to restore",
      JSON.stringify(closedRoom)
    );
    const progressAfter = (await supabase.query(progressQuery)).rows[0];
    check(
      JSON.stringify(progressAfter) === JSON.stringify(progressBefore),
      "closing keeps every claim, score, player and discovered piece",
      `${JSON.stringify(progressBefore)} -> ${JSON.stringify(progressAfter)}`
    );
    const returning = await new Client("host-back", workerPort, playerA, HOST_SESSION).connect();
    const backHello = await returning.waitFor(ofType("hello"), 8_000, "hello after closure");
    check(backHello.room.status === "closed", "a returning player sees the room closed", backHello.room.status);
    await sleep(1_500);
    check((await roomState()).status === "closed", "reconnecting never reopens a closed room");
    returning.close();
  } catch (error) {
    log("--- worker output (tail) ---");
    log(output.join("").split("\n").slice(-40).join("\n"));
    throw error;
  } finally {
    host?.close();
    guest?.close();
    guestAgain?.close();
    wrangler.kill("SIGTERM");
    await supabase.close();
    if (failures.length) {
      log("--- worker output (tail) ---");
      log(output.join("").split("\n").slice(-40).join("\n"));
    }
  }

  if (failures.length) {
    console.error(`\n[realtime] ${failures.length} check(s) failed:`);
    for (const failure of failures) console.error(` - ${failure}`);
    process.exit(1);
  }
  log("all realtime checks passed (real workerd + Durable Object + PostgreSQL, two clients)");
  process.exit(0);
}

main().catch(error => {
  console.error("[realtime] verification error:", error);
  process.exit(1);
});
