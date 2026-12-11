# Load test

```
pnpm load:test                        # 10, 25, 50, 100 players, one room each
pnpm load:test -- 25 50               # chosen sizes
LOAD_ROOM_SIZE=10 pnpm load:test      # the same players spread over rooms of 10
LOAD_SECONDS=60 pnpm load:test        # longer play per level (default 30)
LOAD_PROFILE=1 pnpm load:test -- 10   # also: one game.state's size and Worker CPU
LOAD_LAZY=0 / LOAD_LAYOUTS=0          # measure without the two optimisations below
LOAD_NO_TOTALS=1                      # without the score-totals function (the ledger fallback)
```

## Where it runs: locally, and only locally

> **Every number in this document is a LOCAL measurement on one development machine.** It is not
> a production capacity guarantee. The load test never targets a deployed Worker or a hosted
> database, so it never puts artificial players on live data. `scripts/workflow-security.test.ts`
> enforces this.

- workerd runs the Worker and the `ROOM_COORDINATOR` Durable Object.
- A **real PostgreSQL 16 server** (`scripts/lib/local-postgres.mjs`) holds every migration and `sq_*` function, with normal durability and `pg_stat_statements`.
- The Supabase HTTP surface is emulated in its own process (`scripts/lib/local-staging-server.mjs`), so the simulated players and the backend don't share one JavaScript thread.
- `LOAD_DB=pglite` uses the old in-process database instead, which runs one query at a time.

To understand real behaviour without stressing production, use what production already records:
- Cloudflare Workers observability: request latency and errors per procedure.
- The data of real games: moves per session and ledger and claim counts. Read it with read-only queries.

## What a simulated player does

Like `GameBoard.tsx`, each simulated player:
- holds a WebSocket;
- draws a card, reads it for 1.5–4 s, places it, then pauses 0.5–1.5 s;
- refreshes `game.state` 120–400 ms after a move by its own team, and 1.5–3 s after a move by
  another team;
- names the puzzle layouts it already holds.

A room's players share one IP address.

## What is measured, per level

- p50 / p95 / p99 latency of `drawCard`, `placeCard` and `game.state`.
- **Sync, update received:** from the start of a move until each other player of the room gets
  its `game:update`.
- **Sync, fresh state:** from the start of a teammate's move until that player's refreshed
  `game.state` has arrived. This is what a player sees.
- Errors, by code.
- Database: commits/s, rows written/s, rollbacks, deadlocks, peak connections, active queries,
  lock waits, cache hit rate, and the top statements.
- CPU: PostgreSQL, workerd, the Supabase stand-in and the simulated players.
- Integrity: placed cards = score entries = revealed pieces.

## Results — 2026-12-10, LOCAL measurement, 4 cores, 30 s per level, 400-piece stage

### Two bottlenecks found and fixed

1. **Fan-out.** Every move made every player of the room reload the full snapshot, so load grew
   with the square of the room size. Now only a move by your own team refreshes your board within
   120–400 ms. Another team's move, which only changes the leaderboard and the shared deck count,
   is folded into a refresh 1.5–3 s later.
2. **Snapshot size.** The stage's puzzle pieces were 93% of every `game.state` (53 of 57 KB at
   400 pieces), and they never change during a game. The client now names the layouts it holds
   (`x-sq-known-pieces`), and the server leaves them out. One snapshot went from **57 KB to
   4 KB**, and Worker CPU from **12.1 to 8.5 ms**.

### Rooms of 10 (the usual case), `game.state` p50 / p95 / p99 in ms

| Players | Before | After both fixes | Moves/min before → after | Errors | Placed / scored / revealed (after) |
|---|---|---|---|---|---|
| 10 | 22 / 44 / 58 | 18 / 33 / 46 | 146 → 142 | none | 79 / 79 / 79 |
| 25 | 29 / 92 / 154 | 20 / 47 / 96 | 362 → 360 | none | 204 / 204 / 204 |
| 50 | 408 / 1022 / 1336 | 60 / 173 / 223 | 625 → 701 | none | 406 / 406 / 406 |
| 100 | 6240 / 9166 / 9991 | 1723 / 2352 / 2612 | 479 → 919 | none | 541 / 541 / 541 |

After both fixes, with rooms of 10:
- Sync (fresh state, p50 / p95): 269 / 411 ms at 10 players, 369 / 593 ms at 50, and
  3755 / 4581 ms at 100.
- Database at 100 players: 2309 commits/s, 0 deadlocks, 0 rollbacks, 17 peak connections, 3 lock
  waits. PostgreSQL used 35% of one core.

### One room per level, `game.state` p50 / p95 / p99 in ms

| Players | Lazy refresh only | Both fixes | Errors | Placed / scored / revealed (both fixes) |
|---|---|---|---|---|
| 10 | 19 / 30 / 38 | 12 / 24 / 39 | none | 82 / 82 / 82 |
| 25 | 36 / 93 / 138 | 19 / 52 / 525 | none | 198 / 198 / 198 |
| 50 | 980 / 2330 / 2669 | 288 / 732 / 908 | none | 361 / 361 / 361 |
| 100 | 11489 / 16381 / 17552 | 7894 / 11652 / 12165 | none | 332 / 332 / 332 |

### How to read these numbers

- **The ceiling here is the local Worker runtime, not the database.** `wrangler dev` runs one
  workerd thread. At 100 players it uses about 115% CPU, while PostgreSQL uses about 35%. On
  Cloudflare, requests spread across many isolates, so this ceiling does not exist in
  production. These figures are therefore a lower bound for 50–100 players, not a production
  capacity.
- **The database figures transfer better.** About 2300 commits/s at 100 players in rooms of 10:
  roughly 15 short queries per `game.state`, each its own transaction, as with PostgREST.
- **What a local run cannot show:** Supabase's network latency, its compute size and its PostgREST pool, and the Cloudflare edge. Those are observed in production monitoring, never load-tested. **No production capacity figure is claimed.**
- A stage cut into 400 pieces is the maximum allowed, so this is the worst case for snapshot
  size.

### A longer session: does `game.state` slow down as a game goes on?

The report splits `game.state` latency into the first and the last quarter of play. Setup: rooms of 10 players, 180 s of play. By the end, each room holds about 400 claims and 400 ledger rows.

| Players | First quarter p50 / p95 / p99 | Last quarter p50 / p95 / p99 | Moves | Errors | Integrity |
|---|---|---|---|---|---|
| 25 | 13 / 31 / 61 | 28 / 68 / 97 | 1193 | none | 1193 / 1193 / 1193 |
| 50 | 70 / 258 / 445 | 84 / 331 / 548 | 2325 | none | 2325 / 2325 / 2325 |

(The 50-player row comes from the run in which the card join below had been removed; that change made no measurable difference.)

**Finding: `game.state` grows with the number of moves in a session, and the database is not the cause.**
- Every call reads the session's whole `score_ledger` and all of its `card_claims`. Their mean time stays at 0.17–0.22 ms per statement throughout (`pg_stat_statements`).
- What grows is the number of rows that the Worker receives, parses and walks on every call: leaderboard, team activity and achievements.

**Tried and dropped:** reading the claims without the `cards(*)` join, attaching each card from the cached story instead. Measured at 25 players, the last quarter was still 28 / 78 / 225 ms, so the change was reverted.

**Done: `sq_session_score_totals` (migration `20261213120000`).**
- One call returns the session's score totals (summed in SQL) and the caller's team feed: its own rows plus every chapter completion, without metadata.
- `game.state` now makes the same number of database calls as before: one for scores, one for claims.
- Until the function exists, the Worker reads the ledger once, as before. A missing function is remembered for 60 s per isolate.

A/B on one machine, the same day, one after the other. LOCAL measurement: workerd + PostgreSQL 16 on 4 cores, rooms of 10, 25 players, 180 s, about 1,180 moves. `game.state` in ms:

| Build | All p50 / p95 / p99 | First quarter p50 / p95 | Last quarter p50 / p95 / p99 |
|---|---|---|---|
| main (reads the whole ledger) | 47 / 130 / 176 | 33 / 75 | 70 / 154 / 188 |
| this change, function installed | 45 / 108 / 157 | 40 / 100 | 51 / 115 / 206 |
| this change, before the migration (`LOAD_NO_TOTALS=1`) | 46 / 128 / 195 | 38 / 92 | 56 / 161 / 227 |

- With the function, the slowdown over a session mostly goes away:
  - from early to late, p50 grows by 11 ms here, against 37 ms on main;
  - late-game p50 drops by about a quarter, and so does p95.
- The cost:
  - inside Postgres the function takes about 1.7 ms per call, against about 0.3 ms for main's plain ledger read;
  - so early in a game, while the ledger is still small, it is a few ms slower.
- Before the migration, this change performs like main.
- At 50 players this 4-core machine is saturated. The same build measured 503 and 626 ms p50 in two back-to-back runs, so 50-player differences of that size are noise, not a result.

These are local numbers, not a production capacity guarantee.

This matters for long games with many moves. A typical classroom session ends well before a room reaches a thousand moves.
