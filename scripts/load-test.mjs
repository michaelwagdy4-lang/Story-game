#!/usr/bin/env node
// Multiplayer load test on the LOCAL stack.
//
//   pnpm load:test              # 10, 25, 50 and 100 players
//   pnpm load:test -- 25 50     # chosen sizes
//
// Real here: workerd running the Worker and the ROOM_COORDINATOR Durable
// Object, every tRPC procedure, the WebSocket channel, and PostgreSQL with the
// project's migrations and `sq_*` gameplay functions.
// Emulated: the Supabase HTTP surface (scripts/lib/local-supabase.mjs). Its
// database is in-process PGlite, which runs ONE query at a time, so the
// numbers below are a lower bound for this machine. They say nothing about
// how Supabase itself performs: do not read them as production capacity.
//
// Every simulated player behaves like the app: it holds a WebSocket, draws a
// card, thinks for a moment, places it, and reloads `game.state` after each
// `game:update` (debounced 120 ms, as GameBoard.tsx does). All players share
// one IP address, as a group on one Wi-Fi network does.

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { startLocalSupabase } from "./lib/local-supabase.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_EMAIL = "load-host@storyquest.test";
const PLAY_SECONDS = Number(process.env.LOAD_SECONDS ?? 20);
const sizes = process.argv.slice(2).map(Number).filter(n => n > 0);
const PLAYER_COUNTS = sizes.length ? sizes : [10, 25, 50, 100];

const deviceIds = new Map(); // guest session -> device id, like each browser keeps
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

async function waitForWorker(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.status < 500 || response.status === 503) return;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  throw new Error("Worker did not become ready in time");
}

/** Calls a procedure the way the SPA's httpBatchLink does; reports HTTP 429 separately. */
async function trpc(port, procedure, input, kind = "mutation") {
  const batch = JSON.stringify({ "0": { json: input } });
  const url =
    kind === "query"
      ? `http://127.0.0.1:${port}/api/trpc/${procedure}?batch=1&input=${encodeURIComponent(batch)}`
      : `http://127.0.0.1:${port}/api/trpc/${procedure}?batch=1`;
  const started = performance.now();
  const response = await fetch(url, {
    method: kind === "query" ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-sq-device": deviceIds.get(input.guestSession) ?? "" },
    ...(kind === "query" ? {} : { body: batch }),
    signal: AbortSignal.timeout(20_000),
  }).catch(error => ({ status: 0, error }));
  if (response.status === 0) return { ok: false, code: "TIMEOUT", ms: performance.now() - started };
  const ms = performance.now() - started;
  if (response.status === 429) return { ok: false, code: "HTTP_429", ms };
  const payload = await response.json().catch(() => null);
  const entry = Array.isArray(payload) ? payload[0] : payload;
  if (!entry || entry.error) {
    const error = entry?.error?.json ?? entry?.error;
    return { ok: false, code: error?.data?.appCode ?? error?.data?.code ?? `HTTP_${response.status}`, ms };
  }
  return { ok: true, data: entry.result?.data?.json ?? null, ms };
}

async function seed(db, hostProfileId, count, code) {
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
    const session = `load-${code}-player-${String(index).padStart(4, "0")}`;
    const teamId = teams.rows[index % teamCount].id;
    const inserted = await db.query(
      `insert into public.room_players (room_id, team_id, profile_id, display_name, guest_session_hash, status)
       values ($1, $2, $3, $4, $5, 'waiting') returning id`,
      [roomId, teamId, index === 0 ? hostProfileId : null, `P${index}`, sha256(session)]
    );
    players.push({ id: Number(inserted.rows[0].id), session });
    deviceIds.set(session, `load-device-${code}-${index}`);
  }
  return { players, teamCount };
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function connect(port, code, player, onEvent) {
  const query = new URLSearchParams({ playerId: String(player.id), guestSession: player.session });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws/room/${code}?${query}`);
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

async function runLevel(supabase, hostProfileId, port, count) {
  const code = `LD${String(count).padStart(4, "0")}`;
  const { players, teamCount } = await seed(supabase.db, hostProfileId, count, code);
  const stats = { draw: [], place: [], state: [], errors: {}, moves: 0, updates: 0 };
  const error = codeName => {
    stats.errors[codeName] = (stats.errors[codeName] ?? 0) + 1;
  };

  let playing = false;
  const sockets = [];
  const activeWaiters = [];
  for (const player of players) {
    let timer = null;
    player.activated = new Promise(resolve => activeWaiters.push(resolve));
    const resolveActive = activeWaiters.at(-1);
    const socket = await connect(port, code, player, async event => {
      if (event.type === "room:active") resolveActive();
      if (event.type !== "game:update" || !playing) return;
      stats.updates += 1;
      if (timer) return;
      // Same spread as GameBoard.tsx: 120 ms + up to 280 ms.
      timer = setTimeout(async () => {
        timer = null;
        if (!playing) return;
        const state = await trpc(port, "game.state", { code, playerId: player.id, guestSession: player.session }, "query");
        if (state.ok) stats.state.push(state.ms);
        else error(`state:${state.code}`);
      }, 120 + Math.floor(Math.random() * 280));
    });
    sockets.push(socket);
  }
  log(`${count}: ${sockets.length} sockets connected`);
  for (const socket of sockets) socket.send(JSON.stringify({ v: 2, type: "ready", ready: true }));
  // The host starts once everyone's ready state has landed; retried, because a
  // start before the last ready frame is refused with PLAYERS_NOT_READY.
  const allActive = Promise.all(players.map(player => player.activated));
  let started = false;
  allActive.then(() => (started = true));
  for (let attempt = 0; attempt < 20 && !started; attempt += 1) {
    await sleep(1_500);
    if (!started) sockets[0].send(JSON.stringify({ v: 2, type: "start" }));
  }
  await Promise.race([allActive, sleep(15_000)]);
  if (!started) throw new Error(`${count}: the room never became active`);

  log(`${count}: room active, playing`);
  playing = true;
  const deadline = Date.now() + PLAY_SECONDS * 1000;
  await Promise.all(
    players.map(async player => {
      await sleep(Math.random() * 2_000);
      while (Date.now() < deadline) {
        const input = { code, playerId: player.id, guestSession: player.session };
        const draw = await trpc(port, "game.drawCard", input);
        if (!draw.ok) {
          error(`draw:${draw.code}`);
          await sleep(1_000);
          continue;
        }
        stats.draw.push(draw.ms);
        await sleep(1_500 + Math.random() * 2_500); // reading the card
        const place = await trpc(port, "game.placeCard", { ...input, claimId: Number(draw.data.claimId) });
        if (place.ok) {
          stats.place.push(place.ms);
          stats.moves += 1;
        } else {
          error(`place:${place.code}`);
          // Like the app's "return card" button, so the player can draw again.
          await trpc(port, "game.returnCard", { ...input, claimId: Number(draw.data.claimId) });
        }
        await sleep(500 + Math.random() * 1_000);
      }
    })
  );
  playing = false;
  log(`${count}: play finished`);
  await sleep(1_000);
  for (const socket of sockets) socket.close(1000, "done");

  // Integrity: every placed card was scored exactly once and revealed one piece.
  const integrity = await supabase.query(
    `select
       (select count(*) from public.card_claims c join public.game_rooms r on r.id = (select room_id from public.game_sessions s where s.id = c.session_id) where r.code = $1 and c.status = 'placed') as placed,
       (select count(*) from public.score_ledger l join public.game_rooms r on r.id = l.room_id where r.code = $1 and l.event_type = 'correct_card') as scored,
       (select count(*) from public.team_puzzle_discoveries d join public.game_sessions s on s.id = d.session_id join public.game_rooms r on r.id = s.room_id where r.code = $1) as revealed`,
    [code]
  );
  const row = integrity.rows[0];
  const fmt = values =>
    values.length ? `p50 ${percentile(values, 50).toFixed(0)} ms, p95 ${percentile(values, 95).toFixed(0)} ms (n=${values.length})` : "none";
  return {
    count,
    teamCount,
    moves: stats.moves,
    movesPerMinute: Math.round((stats.moves / PLAY_SECONDS) * 60),
    draw: fmt(stats.draw),
    place: fmt(stats.place),
    state: fmt(stats.state),
    errors: stats.errors,
    integrity: { placed: Number(row.placed), scored: Number(row.scored), revealed: Number(row.revealed) },
  };
}

async function main() {
  ensureAssets();
  const supabase = await startLocalSupabase({
    root: ROOT,
    log,
    users: { [HOST_EMAIL]: { password: "load-host-password", role: "game_host", displayName: "Host" } },
  });
  const hostProfileId = supabase.users[HOST_EMAIL].id;
  const port = await freePort();
  const wrangler = spawn(
    "pnpm",
    [
      "exec", "wrangler", "dev", "--config", "wrangler.worker.jsonc", "--port", String(port), "--ip", "127.0.0.1",
      "--var", `SUPABASE_URL:${supabase.url}`,
      "--var", "SUPABASE_SERVICE_ROLE_KEY:local-service-role-key",
      "--var", "SUPABASE_ANON_KEY:local-anon-key",
      "--var", "ENVIRONMENT:test",
    ],
    { cwd: ROOT, env: { ...process.env, BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"] }
  );
  const output = [];
  wrangler.stdout.on("data", chunk => output.push(String(chunk)));
  wrangler.stderr.on("data", chunk => output.push(String(chunk)));
  const results = [];
  try {
    await waitForWorker(port, Date.now() + 90_000);
    log(`worker ready; ${PLAY_SECONDS}s of play per level; all players on one IP`);
    for (const count of PLAYER_COUNTS) {
      log(`--- ${count} players ---`);
      const result = await runLevel(supabase, hostProfileId, port, count);
      results.push(result);
      log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(output.join("").slice(-3000));
    throw error;
  } finally {
    const workerErrors = output.join("").split("\n").filter(line => /error|exception/i.test(line));
    if (workerErrors.length) {
      const counts = new Map();
      for (const line of workerErrors) {
        const key = line.replace(/\d+/g, "#").slice(0, 200);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log("\nWorker log errors (grouped):");
      for (const [line, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${n}× ${line}`);
    }
    wrangler.kill("SIGTERM");
    await supabase.close?.();
  }
  console.log("\n| Players | Teams | Moves/min | drawCard | placeCard | game.state | Errors | Placed / scored / revealed |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    const errors = Object.entries(r.errors).map(([k, v]) => `${k}×${v}`).join(", ") || "none";
    console.log(
      `| ${r.count} | ${r.teamCount} | ${r.movesPerMinute} | ${r.draw} | ${r.place} | ${r.state} | ${errors} | ${r.integrity.placed} / ${r.integrity.scored} / ${r.integrity.revealed} |`
    );
  }
  const broken = results.some(r => r.integrity.placed !== r.integrity.scored || r.integrity.placed !== r.integrity.revealed);
  if (broken) {
    console.error("INTEGRITY FAILURE: placed, scored and revealed counts differ");
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
