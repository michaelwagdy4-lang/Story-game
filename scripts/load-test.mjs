#!/usr/bin/env node
// Multiplayer load test.
//
//   pnpm load:test                      # 10, 25, 50 and 100 players, one room each
//   pnpm load:test -- 25 50             # chosen sizes
//   LOAD_ROOM_SIZE=10 pnpm load:test    # the same players spread over rooms of 10
//
// Two targets:
//
// 1. Local staging (default). workerd runs the Worker and the ROOM_COORDINATOR
//    Durable Object; the Supabase HTTP surface is emulated
//    (scripts/lib/local-supabase.mjs) on a REAL PostgreSQL 16 server
//    (scripts/lib/local-postgres.mjs) with every migration and `sq_*`
//    function, pg_stat_statements and normal durability. LOAD_DB=pglite uses
//    the old single-query in-process database instead.
//    Everything shares one machine: the numbers describe this machine, not
//    Supabase or Cloudflare.
//
// 2. Hosted staging. LOAD_TARGET_URL=https://<staging worker> and
//    LOAD_DATABASE_URL=<staging Postgres connection string> run the same
//    players against a deployed staging Worker and its Supabase database
//    (seeding and integrity checks go straight to that database). The
//    production Worker is refused.
//
// Every simulated player behaves like the app: it holds a WebSocket, draws a
// card, reads it for 1.5–4 s, places it, and reloads `game.state` after each
// `game:update` (debounced 120–400 ms, as GameBoard.tsx does). Players of one
// room share one IP address, as a group on one Wi-Fi network does.
//
// Measured per level: p50/p95/p99 of drawCard, placeCard and game.state; the
// sync delay (a move's start until each other player of the room receives its
// `game:update`, and until their refreshed `game.state` arrives); errors by
// code; database transactions, rollbacks, deadlocks, lock waits, peak
// connections and the top statements; CPU time of postgres and workerd.

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { pgliteLikeTypes, postgresAvailable, statsFor } from "./lib/local-postgres.mjs";
import { startLocalSupabase } from "./lib/local-supabase.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_EMAIL = "load-host@storyquest.test";
const PRODUCTION_HOSTS = ["storyquest.michaelwagdy4.workers.dev"];
const PLAY_SECONDS = Number(process.env.LOAD_SECONDS ?? 30);
const ROOM_SIZE = Number(process.env.LOAD_ROOM_SIZE ?? 0);
const POOL_SIZE = Number(process.env.LOAD_POOL ?? 15);
const TARGET_URL = process.env.LOAD_TARGET_URL?.replace(/\/$/, "") ?? null;
const REMOTE_DATABASE_URL = process.env.LOAD_DATABASE_URL ?? null;
const DB_KIND = process.env.LOAD_DB ?? (postgresAvailable() ? "postgres" : "pglite");
const sizes = process.argv.slice(2).map(Number).filter(n => n > 0);
const PLAYER_COUNTS = sizes.length ? sizes : [10, 25, 50, 100];
const RUN_ID = Date.now().toString(36).toUpperCase().slice(-4);
// LOAD_LAZY=0 measures the old behaviour (every move refreshes every player fast).
const LAZY_OTHER_TEAMS = process.env.LOAD_LAZY !== "0";
const KNOWN_LAYOUTS = new Set();

const sha256 = value => createHash("sha256").update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = (...args) => console.log("[load]", ...args);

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

async function waitForWorker(base, deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.status < 500 || response.status === 503) return;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  throw new Error("Worker did not become ready in time");
}

// --- CPU accounting (local target only) -------------------------------------
const TICKS = 100; // USER_HZ on Linux
function processCpuSeconds(names, pids = []) {
  let ticks = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const comm = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
      if (!names.some(name => comm.startsWith(name)) && !pids.includes(Number(entry))) continue;
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      ticks += Number(fields[11]) + Number(fields[12]); // utime + stime
    } catch {
      // the process ended
    }
  }
  return ticks / TICKS;
}

// --- tRPC like the SPA's httpBatchLink ---------------------------------------
async function trpc(base, procedure, input, { kind = "mutation", device, ip } = {}) {
  const batch = JSON.stringify({ "0": { json: input } });
  const url =
    kind === "query"
      ? `${base}/api/trpc/${procedure}?batch=1&input=${encodeURIComponent(batch)}`
      : `${base}/api/trpc/${procedure}?batch=1`;
  const started = performance.now();
  const headers = { "content-type": "application/json", "x-sq-device": device ?? "" };
  // As the app does (client/src/lib/puzzleLayouts.ts): name the layouts held.
  if (KNOWN_LAYOUTS.size && process.env.LOAD_LAYOUTS !== "0") headers["x-sq-known-pieces"] = [...KNOWN_LAYOUTS].join(",");
  if (ip && !TARGET_URL) headers["cf-connecting-ip"] = ip;
  const response = await fetch(url, {
    method: kind === "query" ? "GET" : "POST",
    headers,
    ...(kind === "query" ? {} : { body: batch }),
    signal: AbortSignal.timeout(20_000),
  }).catch(error => ({ status: 0, error }));
  if (response.status === 0) return { ok: false, code: "TIMEOUT", ms: performance.now() - started, started };
  const payload = await response.json().catch(() => null);
  const ms = performance.now() - started;
  if (response.status === 429) return { ok: false, code: "HTTP_429", ms, started };
  const entry = Array.isArray(payload) ? payload[0] : payload;
  if (!entry || entry.error) {
    const error = entry?.error?.json ?? entry?.error;
    return { ok: false, code: error?.data?.appCode ?? error?.data?.code ?? `HTTP_${response.status}`, ms, started };
  }
  const data = entry.result?.data?.json ?? null;
  // Every simulated player is one browser in the app; sharing the set here is
  // equivalent because each player fetched the layout once before using it.
  if (data?.puzzle?.piecesKey && Array.isArray(data.puzzle.pieces) && data.puzzle.pieces.length) KNOWN_LAYOUTS.add(data.puzzle.piecesKey);
  return { ok: true, data, ms, started };
}

// --- Seeding (straight SQL, local or staging database) ------------------------
async function seedRoom(db, hostProfileId, count, code) {
  const teamCount = Math.max(2, Math.ceil(count / 10));
  const perTeam = Math.ceil(count / teamCount);
  const story = await db.query(
    `insert into public.stories (slug, title, status, created_by)
     values ($1, 'Load test', 'draft', $2) returning id`,
    [`load-${code.toLowerCase()}`, hostProfileId]
  );
  const storyId = story.rows[0].id;
  const stage = await db.query(
    `insert into public.story_stages (story_id, stage_number, title, image_path)
     values ($1, 1, 'Load stage', '/art/load.jpg') returning id`,
    [storyId]
  );
  const stageId = stage.rows[0].id;
  // A deck larger than any team can place in the test, and a picture larger
  // still, so no team finishes and every player keeps playing.
  await db.query(
    `insert into public.cards (story_id, stage_id, title, body, category_id)
     select $1, $2, 'Card ' || n, 'Body ' || n, 1 from generate_series(1, 400) n`,
    [storyId, stageId]
  );
  await db.query(
    `insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces) values ($1, 20, 20, 400)`,
    [stageId]
  );
  await db.query(
    `insert into public.puzzle_pieces
       (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
     select $1, n, n / 20, n % 20, (n % 20) * 5, (n / 20) * 5, 5, 5 from generate_series(0, 399) n`,
    [stageId]
  );
  await db.query("update public.stories set status = 'published' where id = $1", [storyId]);

  const room = await db.query(
    `insert into public.game_rooms
       (code, name, story_id, host_id, status, max_players, team_count, players_per_team, countdown_seconds)
     values ($1, 'Load room', $2, $3, 'lobby', $4, $5, $6, 3) returning id`,
    [code, storyId, hostProfileId, teamCount * perTeam, teamCount, perTeam]
  );
  const roomId = room.rows[0].id;
  const teams = await db.query(
    `insert into public.room_teams (room_id, name, color, max_players, status)
     select $1, 'Team ' || n, 'gold', $2, 'waiting' from generate_series(1, $3) n returning id`,
    [roomId, perTeam, teamCount]
  );
  const players = [];
  for (let index = 0; index < count; index += 1) {
    const session = `load-${code}-player-${String(index).padStart(4, "0")}-${randomUUID()}`;
    const teamId = teams.rows[index % teamCount].id;
    const inserted = await db.query(
      `insert into public.room_players (room_id, team_id, profile_id, display_name, guest_session_hash, status)
       values ($1, $2, $3, $4, $5, 'waiting') returning id`,
      [roomId, teamId, index === 0 ? hostProfileId : null, `P${index}`, sha256(session)]
    );
    players.push({ id: Number(inserted.rows[0].id), teamId: Number(teamId), session, device: `load-device-${code}-${index}` });
  }
  return { code, roomId, storyId, players, teamCount };
}

async function cleanupRoom(db, room) {
  // Staging only: remove what the test created, newest dependants first.
  await db.query("delete from public.game_rooms where id = $1", [room.roomId]);
  await db.query("delete from public.stories where id = $1", [room.storyId]);
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}
function quarter(values, times, which) {
  if (!times.length) return [];
  let start = Infinity;
  let end = -Infinity;
  for (const time of times) {
    start = Math.min(start, time);
    end = Math.max(end, time);
  }
  const span = end - start;
  return values.filter((_, index) => (which === "first" ? times[index] <= start + span / 4 : times[index] >= end - span / 4));
}

const dist = values =>
  values.length
    ? {
        n: values.length,
        p50: Math.round(percentile(values, 50)),
        p95: Math.round(percentile(values, 95)),
        p99: Math.round(percentile(values, 99)),
        max: Math.round(Math.max(...values)),
      }
    : { n: 0 };

function connect(base, code, player, onEvent) {
  const query = new URLSearchParams({ playerId: String(player.id), guestSession: player.session });
  const socket = new WebSocket(`${base.replace(/^http/, "ws")}/api/ws/room/${code}?${query}`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`player ${player.id}: connect timeout`)), 20_000);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.addEventListener("error", () => reject(new Error(`player ${player.id}: socket error`)));
    socket.addEventListener("message", event => {
      try {
        onEvent(JSON.parse(String(event.data)));
      } catch {
        // ignore
      }
    });
  });
}

async function runLevel({ db, hostProfileId, base, dbStats, backendPid }, count) {
  const roomSizes = [];
  if (ROOM_SIZE > 0) {
    for (let left = count; left > 0; left -= ROOM_SIZE) roomSizes.push(Math.min(ROOM_SIZE, left));
  } else roomSizes.push(count);
  const rooms = [];
  for (const [index, size] of roomSizes.entries()) {
    rooms.push(await seedRoom(db, hostProfileId, size, `L${RUN_ID}${String(count).padStart(3, "0")}${index}`));
  }
  const stats = { draw: [], place: [], state: [], stateAt: [], deliver: [], fresh: [], errors: {}, moves: 0, updates: 0 };
  const error = codeName => {
    stats.errors[codeName] = (stats.errors[codeName] ?? 0) + 1;
  };
  let playing = false;
  // claimId -> start of the move that produced the update (performance.now()).
  const moveStarts = new Map();
  const sockets = [];

  const teamOf = new Map(rooms.flatMap(room => room.players.map(player => [player.id, player.teamId])));
  for (const [roomIndex, room] of rooms.entries()) {
    const ip = `10.${Math.floor(roomIndex / 250)}.${roomIndex % 250}.7`;
    room.ip = ip;
    for (const player of room.players) {
      player.ip = ip;
      let timer = null;
      let lazy = false; // the pending refresh is the slow, other-team one
      let pendingSince = null; // earliest own-team move not yet reflected
      player.activated = new Promise(resolve => (player.resolveActive = resolve));
      const refresh = async () => {
        timer = null;
        if (!playing) return;
        const since = pendingSince;
        pendingSince = null;
        const state = await trpc(
          base,
          "game.state",
          { code: room.code, playerId: player.id, guestSession: player.session },
          { kind: "query", device: player.device, ip }
        );
        if (state.ok) {
          stats.state.push(state.ms);
          stats.stateAt.push(performance.now());
          if (since !== null) stats.fresh.push(performance.now() - since);
        } else error(`state:${state.code}`);
      };
      const socket = await connect(base, room.code, player, event => {
        if (event.type === "room:active") player.resolveActive();
        if (event.type !== "game:update" || !playing) return;
        stats.updates += 1;
        const startedAt = event.claimId ? moveStarts.get(Number(event.claimId)) : undefined;
        const author = Number(event.playerId);
        const ownMove = author === player.id;
        const otherTeam = LAZY_OTHER_TEAMS && teamOf.has(author) && teamOf.get(author) !== player.teamId;
        if (startedAt !== undefined && !ownMove) {
          stats.deliver.push(performance.now() - startedAt);
          if (!otherTeam) pendingSince = pendingSince === null ? startedAt : Math.min(pendingSince, startedAt);
        }
        // As GameBoard.tsx: an own-team move refreshes after 120–400 ms
        // (replacing a pending slow refresh); another team's move after
        // 1.5–3 s, unless a refresh is already pending.
        if (!otherTeam && timer && lazy) {
          clearTimeout(timer);
          timer = null;
        }
        if (timer) return;
        lazy = otherTeam;
        timer = setTimeout(refresh, otherTeam ? 1500 + Math.floor(Math.random() * 1500) : 120 + Math.floor(Math.random() * 280));
      });
      sockets.push(socket);
      room.sockets = room.sockets ?? [];
      room.sockets.push(socket);
    }
  }
  log(`${count}: ${sockets.length} sockets connected in ${rooms.length} room(s)`);

  // Everyone is ready; each room's host starts once the ready frames landed.
  await Promise.all(
    rooms.map(async room => {
      for (const socket of room.sockets) socket.send(JSON.stringify({ v: 2, type: "ready", ready: true }));
      const allActive = Promise.all(room.players.map(player => player.activated));
      let started = false;
      allActive.then(() => (started = true));
      for (let attempt = 0; attempt < 20 && !started; attempt += 1) {
        await sleep(1_500);
        if (!started) room.sockets[0].send(JSON.stringify({ v: 2, type: "start" }));
      }
      await Promise.race([allActive, sleep(15_000)]);
      if (!started) throw new Error(`${room.code}: the room never became active`);
    })
  );

  if (process.env.LOAD_PROFILE === "1") {
    // One player, sequential game.state calls on an otherwise idle stack:
    // the Worker CPU and response size of a single snapshot.
    const room = rooms[0];
    const player = room.players[1] ?? room.players[0];
    const input = { code: room.code, playerId: player.id, guestSession: player.session };
    const url = `${base}/api/trpc/game.state?batch=1&input=${encodeURIComponent(JSON.stringify({ "0": { json: input } }))}`;
    const headers = { "x-sq-device": player.device };
    const firstBody = JSON.parse(await (await fetch(url, { headers })).text())[0].result.data.json;
    if (firstBody.puzzle?.piecesKey && process.env.LOAD_LAYOUTS !== "0") headers["x-sq-known-pieces"] = firstBody.puzzle.piecesKey;
    const cpu0 = processCpuSeconds(["workerd"]);
    const started = performance.now();
    let bytes = 0;
    for (let i = 0; i < 100; i += 1) bytes = (await (await fetch(url, { headers })).text()).length;
    const wall = (performance.now() - started) / 100;
    const cpu = ((processCpuSeconds(["workerd"]) - cpu0) * 1000) / 100;
    const body = JSON.parse(await (await fetch(url, { headers })).text())[0].result.data.json;
    const parts = Object.entries(body).map(([key, value]) => [key, JSON.stringify(value ?? null).length]).sort((a, b) => b[1] - a[1]);
    log(`PROFILE sizes: ${parts.slice(0, 8).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    if (body.puzzle) log(`PROFILE puzzle: ${Object.entries(body.puzzle).map(([k, v]) => `${k}=${JSON.stringify(v ?? null).length}`).join(" ")}`);
    log(`PROFILE game.state: ${wall.toFixed(1)} ms wall, ${cpu.toFixed(1)} ms workerd CPU, ${bytes} bytes per call`);
  }
  log(`${count}: all rooms active, playing ${PLAY_SECONDS}s`);
  const before = dbStats ? await dbStats.stats() : null;
  if (dbStats?.resetStatements) await dbStats.resetStatements();
  const cpuNow = () => ({
    postgres: processCpuSeconds(["postgres"]),
    workerd: processCpuSeconds(["workerd"]),
    api: backendPid && backendPid !== process.pid ? processCpuSeconds([], [backendPid]) : 0,
    players: processCpuSeconds([], [process.pid]),
  });
  const cpuBefore = TARGET_URL ? null : cpuNow();
  const peak = { connections: 0, active: 0, lock_waits: 0 };
  let sampling = Boolean(dbStats);
  const sampler = (async () => {
    while (sampling) {
      const sample = await dbStats.stats().catch(() => null);
      if (sample) for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], sample[key] ?? 0);
      await sleep(500);
    }
  })();
  playing = true;
  const playStarted = performance.now();
  const deadline = Date.now() + PLAY_SECONDS * 1000;
  await Promise.all(
    rooms.flatMap(room =>
      room.players.map(async player => {
        await sleep(Math.random() * 2_000);
        const options = { device: player.device, ip: room.ip };
        while (Date.now() < deadline) {
          const input = { code: room.code, playerId: player.id, guestSession: player.session };
          const draw = await trpc(base, "game.drawCard", input, options);
          if (!draw.ok) {
            error(`draw:${draw.code}`);
            await sleep(1_000);
            continue;
          }
          stats.draw.push(draw.ms);
          await sleep(1_500 + Math.random() * 2_500); // reading the card
          const claimId = Number(draw.data.claimId);
          const moveStart = performance.now();
          moveStarts.set(claimId, moveStart);
          const place = await trpc(base, "game.placeCard", { ...input, claimId }, options);
          if (place.ok) {
            stats.place.push(place.ms);
            stats.moves += 1;
          } else {
            error(`place:${place.code}`);
            // Like the app's "return card" button, so the player can draw again.
            await trpc(base, "game.returnCard", { ...input, claimId }, options);
          }
          await sleep(500 + Math.random() * 1_000);
        }
      })
    )
  );
  const playSeconds = (performance.now() - playStarted) / 1000;
  playing = false;
  sampling = false;
  await sampler;
  const after = dbStats ? await dbStats.stats() : null;
  const cpuAfter = cpuBefore ? cpuNow() : null;
  const top = dbStats?.topStatements ? await dbStats.topStatements(6) : [];
  log(`${count}: play finished`);
  await sleep(1_000);
  for (const socket of sockets) socket.close(1000, "done");

  // Integrity: every placed card was scored exactly once and revealed one piece.
  const codes = rooms.map(room => room.code);
  const integrity = await db.query(
    `select
       (select count(*) from public.card_claims c join public.game_sessions s on s.id = c.session_id join public.game_rooms r on r.id = s.room_id where r.code = any($1) and c.status = 'placed')::int as placed,
       (select count(*) from public.score_ledger l join public.game_rooms r on r.id = l.room_id where r.code = any($1) and l.event_type = 'correct_card')::int as scored,
       (select count(*) from public.team_puzzle_discoveries d join public.game_sessions s on s.id = d.session_id join public.game_rooms r on r.id = s.room_id where r.code = any($1))::int as revealed,
       (select count(*) from public.card_claims c join public.game_sessions s on s.id = c.session_id join public.game_rooms r on r.id = s.room_id where r.code = any($1) and c.status = 'claimed')::int as still_held`,
    [codes]
  );
  if (TARGET_URL) for (const room of rooms) await cleanupRoom(db, room).catch(() => undefined);
  const delta = key => (after && before ? Number(after[key]) - Number(before[key]) : null);
  const requests = stats.draw.length + stats.place.length + stats.state.length;
  return {
    count,
    rooms: rooms.length,
    teams: rooms.reduce((sum, room) => sum + room.teamCount, 0),
    seconds: Math.round(playSeconds),
    moves: stats.moves,
    movesPerMinute: Math.round((stats.moves / playSeconds) * 60),
    requestsPerSecond: Math.round(requests / playSeconds),
    drawCard: dist(stats.draw),
    placeCard: dist(stats.place),
    gameState: dist(stats.state),
    // game.state in the first and the last quarter of play, to show whether it slows as a session grows.
    gameStateEarly: dist(quarter(stats.state, stats.stateAt, "first")),
    gameStateLate: dist(quarter(stats.state, stats.stateAt, "last")),
    syncDeliver: dist(stats.deliver),
    syncFresh: dist(stats.fresh),
    errors: stats.errors,
    database: after
      ? {
          commitsPerSecond: Math.round(delta("xact_commit") / playSeconds),
          rollbacks: delta("xact_rollback"),
          deadlocks: delta("deadlocks"),
          rowsWrittenPerSecond: Math.round((delta("tup_inserted") + delta("tup_updated") + delta("tup_deleted")) / playSeconds),
          cacheHitPct: Math.round((1000 * delta("blks_hit")) / Math.max(1, delta("blks_hit") + delta("blks_read"))) / 10,
          peakConnections: peak.connections,
          peakActive: peak.active,
          peakLockWaits: peak.lock_waits,
          top,
        }
      : null,
    cpu: cpuAfter
      ? {
          postgresPct: Math.round((100 * (cpuAfter.postgres - cpuBefore.postgres)) / playSeconds),
          workerdPct: Math.round((100 * (cpuAfter.workerd - cpuBefore.workerd)) / playSeconds),
          apiPct: Math.round((100 * (cpuAfter.api - cpuBefore.api)) / playSeconds),
          playersPct: Math.round((100 * (cpuAfter.players - cpuBefore.players)) / playSeconds),
          cores: os.cpus().length,
        }
      : null,
    integrity: integrity.rows[0],
  };
}

/** Spawns the PostgreSQL + Supabase stand-in backend in its own process. */
async function startStagingBackend(users) {
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "lib", "local-staging-server.mjs")], {
    cwd: ROOT,
    env: { ...process.env, STAGING_USERS: JSON.stringify(users), STAGING_POOL: String(POOL_SIZE) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", chunk => process.stderr.write(chunk));
  const ready = await new Promise((resolve, reject) => {
    let buffer = "";
    child.stdout.on("data", chunk => {
      buffer += String(chunk);
      const line = buffer.split("\n").find(item => item.startsWith("{"));
      if (line) resolve(JSON.parse(line));
    });
    child.once("exit", code => reject(new Error(`staging backend exited (${code})`)));
    setTimeout(() => reject(new Error("staging backend did not start")), 180_000);
  });
  const pool = new pg.Pool({ connectionString: ready.databaseUrl, max: 4, types: pgliteLikeTypes });
  return {
    url: ready.url,
    pid: ready.pid,
    users: ready.users,
    db: pool,
    dbStats: statsFor(pool),
    close: async () => {
      await pool.end().catch(() => undefined);
      child.kill("SIGTERM");
      await new Promise(resolve => (child.exitCode !== null ? resolve() : child.once("exit", resolve)));
    },
  };
}

async function startLocalTarget() {
  ensureAssets();
  const users = { [HOST_EMAIL]: { password: "load-host-password", role: "game_host", displayName: "Host" } };
  // PGlite stays in-process (it cannot be shared); PostgreSQL runs beside it.
  const backend =
    DB_KIND === "postgres"
      ? await startStagingBackend(users)
      : await (async () => {
          const supabase = await startLocalSupabase({ root: ROOT, log, users });
          return {
            url: supabase.url,
            pid: process.pid,
            users: { [HOST_EMAIL]: supabase.users[HOST_EMAIL].id },
            db: { query: (sql, params) => supabase.query(sql, params) },
            dbStats: null,
            close: () => supabase.close?.(),
          };
        })();
  const port = await freePort();
  const wrangler = spawn(
    "pnpm",
    [
      "exec", "wrangler", "dev", "--config", "wrangler.worker.jsonc", "--port", String(port), "--ip", "127.0.0.1",
      "--var", `SUPABASE_URL:${backend.url}`,
      "--var", "SUPABASE_SERVICE_ROLE_KEY:local-service-role-key",
      "--var", "SUPABASE_ANON_KEY:local-anon-key",
      "--var", "ENVIRONMENT:test",
    ],
    // Its own process group: `pnpm exec` does not pass a signal on to wrangler
    // and workerd, so the whole group is stopped (see stopGroup).
    { cwd: ROOT, env: { ...process.env, BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"], detached: true }
  );
  const stopWrangler = () => stopGroup(wrangler.pid);
  process.once("exit", stopWrangler);
  const output = [];
  wrangler.stdout.on("data", chunk => output.push(String(chunk)));
  wrangler.stderr.on("data", chunk => output.push(String(chunk)));
  const base = `http://127.0.0.1:${port}`;
  await waitForWorker(base, Date.now() + 90_000);
  return {
    base,
    db: backend.db,
    dbStats: backend.dbStats,
    backendPid: backend.pid,
    hostProfileId: backend.users[HOST_EMAIL],
    label: `local staging: workerd + ${DB_KIND === "postgres" ? `PostgreSQL 16 (pool ${POOL_SIZE})` : "PGlite"} on ${os.cpus().length} cores`,
    output,
    close: async () => {
      stopWrangler();
      await backend.close();
    },
  };
}

function stopGroup(pid) {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

async function startRemoteTarget() {
  const host = new URL(TARGET_URL).host;
  if (PRODUCTION_HOSTS.includes(host)) throw new Error(`refusing to load-test production (${host}); use the staging Worker`);
  if (!REMOTE_DATABASE_URL) throw new Error("LOAD_DATABASE_URL (the staging database) is required with LOAD_TARGET_URL");
  const pool = new pg.Pool({ connectionString: REMOTE_DATABASE_URL, max: 4, ssl: { rejectUnauthorized: false } });
  await waitForWorker(TARGET_URL, Date.now() + 30_000);
  // A host profile for the seeded rooms (the auth trigger creates the profile).
  const existing = await pool.query("select id from auth.users where email = $1", [HOST_EMAIL]);
  const hostProfileId =
    existing.rows[0]?.id ??
    (
      await pool.query(
        `insert into auth.users (id, email, aud, role, raw_user_meta_data)
         values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '{"full_name":"Load host"}') returning id`,
        [HOST_EMAIL]
      )
    ).rows[0].id;
  await pool.query("update public.profiles set role = 'game_host' where id = $1", [hostProfileId]);
  const statements = await pool
    .query("select 1 from pg_extension where extname = 'pg_stat_statements'")
    .then(result => result.rowCount > 0)
    .catch(() => false);
  return {
    base: TARGET_URL,
    db: pool,
    dbStats: {
      stats: async () => {
        const [database, activity] = await Promise.all([
          pool.query(
            `select xact_commit::bigint, xact_rollback::bigint, deadlocks::bigint, blks_hit::bigint, blks_read::bigint,
                    tup_inserted::bigint, tup_updated::bigint, tup_deleted::bigint
               from pg_stat_database where datname = current_database()`
          ),
          pool.query(
            `select count(*)::int as connections, count(*) filter (where state = 'active')::int as active,
                    count(*) filter (where wait_event_type = 'Lock')::int as lock_waits
               from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`
          ),
        ]);
        return { ...database.rows[0], ...activity.rows[0] };
      },
      topStatements: statements
        ? async (limit = 6) =>
            (
              await pool.query(
                `select calls::bigint, round(total_exec_time)::bigint as total_ms, round(mean_exec_time::numeric, 2)::float8 as mean_ms,
                        round(max_exec_time::numeric, 1)::float8 as max_ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 110) as query
                   from pg_stat_statements where query not ilike '%pg_stat%' order by total_exec_time desc limit $1`,
                [limit]
              )
            ).rows
        : null,
      resetStatements: null, // never reset a shared database's statistics
    },
    hostProfileId,
    label: `hosted staging: ${host}`,
    output: [],
    close: () => pool.end(),
  };
}

function printReport(label, results) {
  console.log(`\n## Load test — ${label}`);
  console.log(`${PLAY_SECONDS}s of play per level; ${ROOM_SIZE > 0 ? `rooms of ${ROOM_SIZE}` : "one room per level"}; latency in ms (p50 / p95 / p99)\n`);
  const triple = d => (d.n ? `${d.p50} / ${d.p95} / ${d.p99}` : "—");
  console.log("| Players | Rooms | Moves/min | Req/s | drawCard | placeCard | game.state | Sync: update received | Sync: fresh state | Errors | Placed / scored / revealed |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    const errors = Object.entries(r.errors).map(([k, v]) => `${k}×${v}`).join(", ") || "none";
    const i = r.integrity;
    console.log(
      `| ${r.count} | ${r.rooms} | ${r.movesPerMinute} | ${r.requestsPerSecond} | ${triple(r.drawCard)} | ${triple(r.placeCard)} | ${triple(r.gameState)} | ${triple(r.syncDeliver)} | ${triple(r.syncFresh)} | ${errors} | ${i.placed} / ${i.scored} / ${i.revealed} |`
    );
  }
  console.log("\n| Players | game.state, first quarter of play | game.state, last quarter of play |");
  console.log("|---|---|---|");
  for (const r of results) console.log(`| ${r.count} | ${triple(r.gameStateEarly)} | ${triple(r.gameStateLate)} |`);
  if (results.some(r => r.database)) {
    console.log("\n| Players | DB commits/s | Rows written/s | Rollbacks | Deadlocks | Peak conns / active / lock waits | Cache hit | CPU postgres / workerd / Supabase stand-in / simulated players |");
    console.log("|---|---|---|---|---|---|---|---|");
    for (const r of results) {
      const d = r.database;
      if (!d) continue;
      const cpu = r.cpu
        ? `${r.cpu.postgresPct}% / ${r.cpu.workerdPct}% / ${r.cpu.apiPct}% / ${r.cpu.playersPct}% (of ${r.cpu.cores * 100}%)`
        : "—";
      console.log(
        `| ${r.count} | ${d.commitsPerSecond} | ${d.rowsWrittenPerSecond} | ${d.rollbacks} | ${d.deadlocks} | ${d.peakConnections} / ${d.peakActive} / ${d.peakLockWaits} | ${d.cacheHitPct}% | ${cpu} |`
      );
    }
    const last = results.at(-1);
    if (last?.database?.top?.length) {
      console.log(`\nTop statements by total time at ${last.count} players:`);
      for (const row of last.database.top) console.log(`  ${row.calls} calls, ${row.total_ms} ms total, mean ${row.mean_ms} ms, max ${row.max_ms} ms — ${row.query}`);
    }
  }
}

async function main() {
  const target = TARGET_URL ? await startRemoteTarget() : await startLocalTarget();
  log(`target: ${target.label}`);
  const results = [];
  try {
    for (const count of PLAYER_COUNTS) {
      log(`--- ${count} players ---`);
      const result = await runLevel(target, count);
      results.push(result);
      log(JSON.stringify({ ...result, database: result.database && { ...result.database, top: undefined } }));
    }
  } catch (error) {
    console.error(target.output.join("").slice(-3000));
    throw error;
  } finally {
    const workerErrors = target.output.join("").split("\n").filter(line => /error|exception/i.test(line));
    if (workerErrors.length) {
      const counts = new Map();
      for (const line of workerErrors) {
        const key = line.replace(/\d+/g, "#").slice(0, 200);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log("\nWorker log errors (grouped):");
      for (const [line, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${n}× ${line}`);
    }
    await target.close();
  }
  printReport(target.label, results);
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify({ label: target.label, results }, null, 2));
  const broken = results.filter(r => r.integrity.placed !== r.integrity.scored || r.integrity.placed !== r.integrity.revealed);
  if (broken.length) {
    console.error(`INTEGRITY FAILURE at ${broken.map(r => r.count).join(", ")} players: placed, scored and revealed counts differ`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
