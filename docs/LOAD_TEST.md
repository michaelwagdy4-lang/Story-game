# Load test (local stack)

`pnpm load:test` (default 10, 25, 50 and 100 players; `pnpm load:test -- 25` for one size,
`LOAD_SECONDS=30` to play longer).

## What it runs

- **Real:** workerd with the Worker and the `ROOM_COORDINATOR` Durable Object, every tRPC
  procedure, the WebSocket channel, and PostgreSQL with the project's migrations and `sq_*`
  gameplay functions.
- **Emulated:** the Supabase HTTP surface (`scripts/lib/local-supabase.mjs`). Its database is
  in-process PGlite, which runs **one query at a time**.

Each simulated player:
- holds a WebSocket;
- draws a card, waits 1.5–4 s, then places it;
- reloads `game.state` after every `game:update`, like `GameBoard.tsx` does.

All players come from one IP address, as a group on one Wi-Fi network does. At the end, the
script checks that placed cards, score entries and revealed pieces all match.

## How to read the numbers

Beyond about 10 players the bottleneck is PGlite's single query queue. Timeouts at 25+ players
here say nothing about Supabase, which runs queries in parallel. **This is not a production
capacity figure.** A capacity claim needs the same script pointed at a staging Supabase project.

## Results (2026-12-10, 20 s of play per level)

Before the request-limit change (limits of 120 moves and 600 reads per minute per IP), 25 players:

| | Result |
|---|---|
| Refused with 429 | 692 state reloads, 47 draws, 16 placements |
| Placed / scored / revealed | 52 / 52 / 52 |

After the change (a separate budget per device, plus a high per-IP ceiling):

| Players | Moves/min | drawCard p50 / p95 | placeCard p50 / p95 | game.state p50 / p95 | 429s | Placed / scored / revealed |
|---|---|---|---|---|---|---|
| 10 | 156 | 25 / 60 ms | 36 / 114 ms | 62 / 121 ms | 0 | 52 / 52 / 52 |
| 25 | 258 | 347 / 920 ms | 1322 / 1768 ms | 1278 / 6471 ms (484 timed out on the local DB) | 0 | 86 / 86 / 86 |

An earlier run at 50 and 100 players was made before the harness fixes (start retry, card
return). It also had no 429s and no mismatch between placed, scored and revealed. Its latencies
were dominated by PGlite timeouts, so they are not repeated here.
