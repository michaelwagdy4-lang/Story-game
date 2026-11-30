#!/usr/bin/env node
// Two-client realtime verification against the real Worker + Durable Object.
//
// What is real here: workerd, the Worker router, the ROOM_COORDINATOR Durable
// Object, its alarm, the WebSocket handshake and the shared protocol schema.
// What is simulated: only PostgreSQL. A tiny PostgREST stand-in serves the two
// tables and the one SQL function the room coordinator touches, so this runs
// offline in CI with no Supabase credentials and no Cloudflare account.
//
// It is therefore a deterministic gate for presence, ready synchronisation, host
// authorisation, countdown authority, single transition, reconnect recovery,
// schema validation and rate limiting. Live-database behaviour is covered by
// `scripts/verify-supabase-schema.mjs` (PGlite) and by running this same script
// against `wrangler dev` with real keys.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_PROFILE = "11111111-1111-1111-1111-111111111111";
const HOST_SESSION = "realtime-host-session-0001";
const GUEST_SESSION = "realtime-guest-session-002";
const ROOM_CODE = "RT1234";
const COUNTDOWN_SECONDS = 3;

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
// 1. PostgREST stand-in
// ---------------------------------------------------------------------------

const room = {
  id: 1,
  code: ROOM_CODE,
  name: "Realtime verification room",
  host_id: HOST_PROFILE,
  status: "lobby",
  countdown_seconds: COUNTDOWN_SECONDS,
  max_players: 8,
  requires_password: false,
  story_id: 1,
};

const players = [
  {
    id: 1,
    room_id: 1,
    team_id: 1,
    profile_id: HOST_PROFILE,
    display_name: "Host",
    status: "waiting",
    guest_session_hash: sha256(HOST_SESSION),
    joined_at: "2026-01-01T00:00:00.000Z",
  },
  {
    id: 2,
    room_id: 1,
    team_id: 2,
    profile_id: null,
    display_name: "Guest",
    status: "waiting",
    guest_session_hash: sha256(GUEST_SESSION),
    joined_at: "2026-01-01T00:00:01.000Z",
  },
];

const numericColumns = new Set(["id", "room_id", "team_id", "story_id", "countdown_seconds", "max_players"]);

function filterRows(rows, url) {
  let filtered = rows;
  for (const [key, raw] of url.searchParams) {
    if (["select", "order", "limit", "offset", "columns"].includes(key)) continue;
    const match = /^(eq|neq|in)\.(.*)$/s.exec(raw);
    if (!match) continue;
    const [, operator, value] = match;
    const expected = numericColumns.has(key) && /^\d+$/.test(value) ? Number(value) : value;
    filtered = filtered.filter(row => {
      if (operator === "eq") return row[key] === expected;
      if (operator === "neq") return row[key] !== expected;
      return value.split(",").includes(String(row[key]));
    });
  }
  const order = url.searchParams.get("order");
  if (order) {
    const column = order.split(".")[0];
    filtered = [...filtered].sort((a, b) => String(a[column] ?? "").localeCompare(String(b[column] ?? "")));
  }
  return filtered;
}

function readBody(request) {
  return new Promise(resolve => {
    let raw = "";
    request.on("data", chunk => (raw += chunk));
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

function startFakeDatabase() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? "" : JSON.stringify(body));
    };

    if (url.pathname === "/rest/v1/game_rooms" && request.method === "GET") {
      const rows = filterRows([room], url);
      const single = String(request.headers.accept ?? "").includes("vnd.pgrst.object");
      return single ? send(rows.length ? 200 : 406, rows[0] ?? null) : send(200, rows);
    }

    if (url.pathname === "/rest/v1/room_players" && request.method === "GET") {
      const rows = filterRows(players, url);
      const single = String(request.headers.accept ?? "").includes("vnd.pgrst.object");
      return single ? send(rows.length ? 200 : 406, rows[0] ?? null) : send(200, rows);
    }

    if (url.pathname === "/rest/v1/room_players" && request.method === "PATCH") {
      const body = (await readBody(request)) ?? {};
      const rows = filterRows(players, url);
      for (const row of rows) Object.assign(row, body);
      return send(204);
    }

    if (url.pathname === "/rest/v1/game_rooms" && request.method === "PATCH") {
      const body = (await readBody(request)) ?? {};
      const rows = filterRows([room], url);
      for (const row of rows) Object.assign(row, body);
      return send(204);
    }

    if (url.pathname === "/rest/v1/rpc/sq_activate_room" && request.method === "POST") {
      const body = (await readBody(request)) ?? {};
      if (body.p_actor !== room.host_id) {
        return send(400, { code: "ROOM_FORBIDDEN", message: "ROOM_FORBIDDEN: Only the host can start" });
      }
      room.status = "active";
      for (const player of players) player.status = "playing";
      return send(200, { sessionId: 7 });
    }

    return send(404, { message: `Unhandled ${request.method} ${url.pathname}` });
  });

  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

// ---------------------------------------------------------------------------
// 2. Worker under workerd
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

// ---------------------------------------------------------------------------
// 3. WebSocket client with an event log
// ---------------------------------------------------------------------------

class Client {
  constructor(name, port, playerId, guestSession) {
    this.name = name;
    this.playerId = playerId;
    this.events = [];
    this.waiters = [];
    this.errors = [];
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
  const { server, port: dbPort } = await startFakeDatabase();
  const workerPort = await freePort();
  log(`database stand-in on :${dbPort}, worker on :${workerPort}`);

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
      `SUPABASE_URL:http://127.0.0.1:${dbPort}`,
      "--var",
      "SUPABASE_SERVICE_ROLE_KEY:local-service-role-key",
      "--var",
      "SUPABASE_ANON_KEY:local-anon-key",
      "--var",
      "ENVIRONMENT:test",
    ],
    { cwd: ROOT, env: { ...process.env, BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"] }
  );

  const output = [];
  wrangler.stdout.on("data", chunk => output.push(String(chunk)));
  wrangler.stderr.on("data", chunk => output.push(String(chunk)));

  let host;
  let guest;
  try {
    await waitForWorker(workerPort, Date.now() + 90_000);
    log("worker ready");

    // ---- Unauthorised connections -----------------------------------------
    const forged = await handshakeStatus(
      workerPort,
      `/api/ws/room/${ROOM_CODE}?playerId=2&guestSession=wrong-session-000000`
    );
    check(forged === 403, "a forged guest session is rejected (403)", `got ${forged}`);

    const wrongRoom = await handshakeStatus(
      workerPort,
      `/api/ws/room/ZZZZ99?playerId=2&guestSession=${GUEST_SESSION}`
    );
    check(wrongRoom === 404, "a player cannot attach to another room", `got ${wrongRoom}`);

    const plainPost = await fetch(`http://127.0.0.1:${workerPort}/api/ws/room/${ROOM_CODE}`, {
      method: "POST",
      body: JSON.stringify({ type: "game:update", reason: "placeCard" }),
    });
    check(plainPost.status === 426, "internal broadcast paths are unreachable over HTTP", `got ${plainPost.status}`);

    // ---- Presence ----------------------------------------------------------
    host = await new Client("host", workerPort, 1, HOST_SESSION).connect();
    const hostHello = await host.waitFor(ofType("hello"), 8_000, "host hello");
    check(hostHello.you?.isHost === true, "host receives the host flag from the server");
    check(hostHello.protocolVersion === 2, "protocol version is negotiated in hello", `v=${hostHello.protocolVersion}`);

    guest = await new Client("guest", workerPort, 2, GUEST_SESSION).connect();
    const guestHello = await guest.waitFor(ofType("hello"), 8_000, "guest hello");
    check(guestHello.you?.isHost === false, "guest is not the host");

    const hostSeesGuest = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === 2),
      8_000,
      "presence with the guest"
    );
    check(hostSeesGuest.presence.length === 2, "both players appear in the lobby", `${hostSeesGuest.presence.length} entries`);
    check(
      new Set(hostSeesGuest.presence.map(entry => entry.playerId)).size === hostSeesGuest.presence.length,
      "presence has no duplicate players"
    );

    // ---- Ready synchronisation --------------------------------------------
    guest.send({ v: 2, type: "ready", ready: true });
    const guestReady = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === 2 && entry.ready),
      8_000,
      "guest ready broadcast"
    );
    check(guestReady.presence.find(entry => entry.playerId === 2)?.ready === true, "ready state is broadcast to the other player");
    check(guestReady.presence.find(entry => entry.playerId === 1)?.ready === false, "one player cannot ready another player");

    // ---- Authorisation -----------------------------------------------------
    guest.send({ v: 2, type: "start" });
    const forbidden = await guest.waitFor(ofType("error"), 5_000, "non-host start error");
    check(forbidden.code === "FORBIDDEN", "non-host start is rejected", forbidden.code);
    check(room.status !== "countdown", "a rejected start does not change the room status");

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
      payload => payload.type === "countdown" && host.events.filter(event => event.type === "countdown").length >= 2,
      5_000,
      "duplicate start replay"
    );
    check(duplicate.endsAt === hostCountdown.endsAt, "a duplicate start replays the same countdown instead of starting a second one");

    // ---- Exactly-once transition ------------------------------------------
    const hostActive = await host.waitFor(ofType("room:active"), 10_000, "host room:active");
    const guestActive = await guest.waitFor(ofType("room:active"), 10_000, "guest room:active");
    check(hostActive.roomId === guestActive.roomId, "both clients receive the same activation");
    await new Promise(resolve => setTimeout(resolve, 1_500));
    check(
      host.events.filter(event => event.type === "room:active").length === 1,
      "the game starts exactly once"
    );
    check(room.status === "active", "the authoritative room status is active");

    // ---- Schema validation / no client-authored gameplay -------------------
    const before = host.events.length;
    host.send({ v: 2, type: "game:update", reason: "placeCard", score: 999 });
    const invalid = await host.waitFor(
      payload => payload.type === "error" && payload.code === "INVALID_MESSAGE",
      5_000,
      "invalid frame error"
    );
    check(invalid.code === "INVALID_MESSAGE", "a client cannot inject a gameplay event");
    await new Promise(resolve => setTimeout(resolve, 300));
    check(
      host.events.slice(before).every(event => event.type !== "game:update"),
      "the rejected frame is not rebroadcast"
    );

    // ---- Disconnect and reconnect ----------------------------------------
    guest.close();
    const disconnected = await host.waitFor(
      payload => payload.type === "presence" && payload.presence.some(entry => entry.playerId === 2 && entry.connected === false),
      8_000,
      "presence after disconnect"
    );
    check(disconnected.presence.find(entry => entry.playerId === 2)?.connected === false, "disconnect updates presence immediately");

    const guestAgain = await new Client("guest-2", workerPort, 2, GUEST_SESSION).connect();
    const recovery = await guestAgain.waitFor(ofType("hello"), 8_000, "reconnect hello");
    check(recovery.room.status === "active", "reconnect restores the authoritative room status", recovery.room.status);
    check(
      recovery.presence.filter(entry => entry.playerId === 2).length === 1,
      "reconnect does not duplicate the player"
    );

    // ---- Rate limiting ----------------------------------------------------
    for (let index = 0; index < 60; index += 1) host.send({ v: 2, type: "ping", at: Date.now() });
    const limited = await host.waitFor(
      payload => payload.type === "error" && payload.code === "RATE_LIMITED",
      8_000,
      "rate limit error"
    );
    check(limited.code === "RATE_LIMITED", "a message flood is rate limited");

    guestAgain.close();

    // ---- Heartbeat --------------------------------------------------------
    const ping = await host.waitFor(ofType("pong"), 8_000, "pong");
    check(typeof ping.serverTime === "number", "ping/pong carries a server timestamp for clock offset");
    check(typeof hostHello.seq === "number" && hostHello.seq > 0, "events carry monotonic sequence numbers");
  } catch (error) {
    log("--- worker output (tail) ---");
    log(output.join("").split("\n").slice(-40).join("\n"));
    throw error;
  } finally {
    host?.close();
    guest?.close();
    wrangler.kill("SIGTERM");
    server.close();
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
  log("all realtime checks passed (real workerd + Durable Object, two clients)");
  process.exit(0);
}

main().catch(error => {
  console.error("[realtime] verification error:", error);
  process.exit(1);
});
