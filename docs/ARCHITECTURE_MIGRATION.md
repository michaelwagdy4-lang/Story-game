# StoryQuest — architecture migration

Moving the backend from **Express + tRPC + Drizzle + MySQL + Manus** to
**Cloudflare Workers + Supabase (PostgreSQL, Auth, Storage, RLS) + Durable
Objects**, while keeping the React 19 + Vite frontend and every existing screen.

Status legend: **COMPLETED** · **CONFIGURED BUT NOT TESTED** ·
**BLOCKED – CREDENTIALS REQUIRED** · **BLOCKED – PERMISSION REQUIRED** ·
**NOT IMPLEMENTED** · **FAILED**

| Area | Status |
| --- | --- |
| Supabase schema, RLS, storage buckets, realtime publication | COMPLETED (live project) |
| Atomic gameplay functions (`sq_*`) | COMPLETED (live project, executed) |
| Worker API (tRPC contract preserved) | COMPLETED (runs on workerd, unit + API tested) |
| H1 answer-leak fixes | COMPLETED (SQL projection + DTO allow-list + tests) |
| H3 duplicate-scoring fixes | COMPLETED (verified on the live database) |
| Durable Object room coordinator | COMPLETED (bundled; live two-client test blocked) |
| Frontend Supabase Auth integration | COMPLETED (compiles; live sign-in blocked) |
| Cloudflare deployment (preview) | BLOCKED – CREDENTIALS REQUIRED (`CLOUDFLARE_API_TOKEN`) |
| Live Supabase Auth sign-in / JWT RLS check | BLOCKED – CREDENTIALS REQUIRED (test users) |
| Two-player end-to-end game | BLOCKED – needs the preview deployment |
| Storage RLS policies on `storage.objects` | BLOCKED – PERMISSION REQUIRED (SQL role is not the table owner) |
| Legacy backend retirement | NOT IMPLEMENTED (deliberate: kept until acceptance) |

---

## 1. Target architecture

```mermaid
flowchart LR
  subgraph Browser
    SPA["React 19 + Vite SPA<br/>(all existing screens)"]
    AuthSDK["supabase-js<br/>Auth session"]
  end

  subgraph Cloudflare
    Worker["Worker: worker/index.ts<br/>/api/trpc, /api/health, /api/config"]
    Assets["Static assets<br/>(dist/public SPA)"]
    DO["Durable Object RoomCoordinator<br/>presence, ready, countdown, broadcast"]
  end

  subgraph Supabase
    GoTrue["Auth (GoTrue)<br/>JWT + profiles trigger"]
    PG["PostgreSQL 17<br/>15 tables + RLS"]
    RPC["Gameplay functions<br/>sq_draw_card, sq_place_card,<br/>sq_submit_answer, sq_activate_room,<br/>sq_join_room, sq_resolve_claim"]
    Storage["Storage buckets<br/>story-artwork, card-images,<br/>puzzle-images, avatars"]
    RT["Realtime publication<br/>8 game tables"]
  end

  SPA -- "Bearer JWT, tRPC/superjson" --> Worker
  AuthSDK -- "sign-in / refresh" --> GoTrue
  Worker -- "service role (server only)" --> PG
  Worker -- "rpc()" --> RPC
  Worker -- "upload (service role)" --> Storage
  Worker --> Assets
  SPA -- "WebSocket /api/ws/room/:code" --> DO
  DO -- "verify player, countdown" --> PG
  SPA -. "optional subscribes" .-> RT

  Legacy["Legacy: Express + tRPC + Drizzle + MySQL + Manus<br/>(server/, kept until acceptance)"]
```

**Authority split.** PostgreSQL decides every score, claim and puzzle piece
(inside one transaction per action). The Durable Object decides ordering in
time — who is connected, who is ready, when a countdown ends — and broadcasts
snapshots. Supabase Realtime is an *optional* read convenience, never the
authority for a transition.

---

## 2. Old → new inventory

### 2.1 API procedures

The Worker keeps the exact tRPC procedure names and payload shapes, so the SPA
does not change. `client/src/lib/trpc.ts` now imports its `AppRouter` type from
`worker/router.ts`; a shape drift is a compile error.

| Old (Express) | New (Worker) | Notes |
| --- | --- | --- |
| `auth.me` | `auth.me` | Supabase JWT → `profiles` row |
| `auth.logout` | `auth.logout` | Browser session is cleared client-side |
| `foundation.bootstrap` | `foundation.bootstrap` | Same permissions/stats shape |
| `foundation.roleDirectory` / `stats` / `contentAccess` | same | Unchanged |
| `content.listStories` / `getStory` | same | camelCase DTOs |
| `content.createStory` / `updateStory` / `archiveStory` | same | Publication guard preserved |
| `content.createStage` / `updateStage` / `deleteStage` | same | |
| `content.getPuzzleConfig` / `savePuzzleConfig` | same | Grid geometry regenerated server-side |
| `content.createCard` / `updateCard` / `deleteCard` | same | Answers stay admin-only |
| `content.validateStory` | same | Ported to `worker/validation.ts` |
| `content.uploadImage` | same | Supabase Storage (`story-artwork`), service role |
| `rooms.list` / `create` / `updateStatus` | same | Host ownership enforced |
| `rooms.getLobby` / `join` / `ready` | same | `join` is atomic (`sq_join_room`) |
| `rooms.start` / `activate` | same | `activate` atomic (`sq_activate_room`) |
| `game.state` | same | Public-card projection only |
| `game.leaderboard` | same | Ported `buildLeaderboard` |
| `game.drawCard` | same | Atomic (`sq_draw_card`) |
| `game.returnCard` | same | Conditional update on `status='claimed'` |
| `game.placeCard` | same | Atomic (`sq_place_card`) |
| — | `game.submitAnswer` | **New**: typed answer, atomic scoring, authorised reveal |
| `system.*` (Manus internals) | `system.health` | Manus-specific helpers dropped |

### 2.2 Database

| Old (MySQL / Drizzle) | New (PostgreSQL / Supabase) |
| --- | --- |
| `users` (Manus `openId`, int id) | `auth.users` + `profiles` (uuid, 1:1, trigger-provisioned) |
| `stories`, `storyStages`, `cards` | `stories`, `story_stages`, `cards` (snake_case) |
| `stagePuzzleConfigs`, `puzzlePieces` | `stage_puzzle_configs`, `puzzle_pieces` (`grid_rows`/`grid_columns`) |
| `gameRooms`, `roomTeams`, `roomPlayers` | `game_rooms`, `room_teams`, `room_players` |
| `gameSessions`, `teamStageProgress` | `game_sessions`, `team_stage_progress` |
| `cardClaims` (`activeCardKey`, `activeTeamKey`) | `card_claims` (same unique keys) |
| `scoreLedger` (`idempotencyKey`) | `score_ledger` (unique `idempotency_key`) |
| `teamPuzzleDiscoveries` | `team_puzzle_discoveries` |
| `auditEvents` | `audit_events` (`actor_id` uuid) |
| MySQL `SELECT … FOR UPDATE` in app code | `pg_advisory_xact_lock` + row locks inside `sq_*` functions |
| Application-level duplicate checks | Unique idempotency keys + `ON CONFLICT DO NOTHING` |

### 2.3 Dependencies removed from the request path

| Dependency | Old use | New |
| --- | --- | --- |
| Manus OAuth (`server/_core/oauth.ts`, `sdk.ts`) | Session cookie + user upsert | Supabase Auth JWT (`worker/auth.ts`, `client/src/lib/supabase.ts`) |
| Manus storage presign (`server/storage.ts`) | S3 uploads | Supabase Storage buckets |
| MySQL (`mysql2`, `drizzle-orm/mysql2`) | Runtime database | Supabase Postgres via PostgREST/RPC |
| Express (`server/_core/index.ts`) | HTTP server | Worker `fetch` handler |
| LLM helpers (`server/_core/llm.ts`, `imageGeneration.ts`) | Unused by the game loop | Not ported (no game procedure calls them) |
| Manus heartbeat / notification / maps / voice | Platform extras | Not ported |

The legacy files remain in `server/` during the cutover; nothing in `worker/`
imports them.

### 2.4 Realtime room channel (Durable Object → UI)

`shared/realtime.ts` is the single protocol definition: zod schemas for every
client frame, a discriminated union for server events, and the pure helpers
(`isFreshEvent`, `serverClockOffset`, `remainingSeconds`, `mergePresence`,
`isRateLimited`, `roomSocketUrl`). Both the Durable Object and the SPA import
it, so a shape change is a compile error on both sides.

```
JoinRoom / GameBoard
   │  useRoomChannel (client/src/lib/roomChannel.ts)
   │   • backoff reconnect 0.5s→8s, heartbeat 20s, stale after 50s
   │   • drops seq ≤ lastSeq (duplicates / out-of-order)
   ▼
GET /api/ws/room/:code  ──upgrade only──▶  RoomCoordinator (worker/room.ts)
   • guest-session hash + room membership check
   • ready / start / cancel / snapshot / ping, schema-validated, 40 msg/10s
   • presence = room_players ∪ live sockets, keyed by playerId
   • countdown = storage alarm + server deadline
   ▼
sq_activate_room (same SQL function as HTTP)  →  room:active

Worker mutations (draw / return / place / submitAnswer)
   └── notifyRoom(env, code, { reason })  ──binding only──▶  game:update
```

UI wiring:

| Screen | Driven by the channel | Still authoritative from HTTP |
| --- | --- | --- |
| `JoinRoom` | presence, ready, host badge, connection state, countdown seconds, start/cancel controls | room status fallback, join/ready fallback while offline |
| `GameBoard` | presence + connection strip, `gameRevision` → refetch | every score, claim, piece, turn and stage (`game.state`) |

Design rules enforced here:

* the countdown is a **deadline** (`endsAt` + server-clock offset), never a
  client-side timer — a device with a wrong clock still shows the same seconds;
* only the host's profile id (`game_rooms.host_id`) may start or cancel; the
  socket's own attachment is the only player a `ready` frame can touch;
* gameplay messages are invalidations, not state, so duplicate/lost/reordered
  frames can only cause an extra refetch;
* the internal `/broadcast` and `/start` object routes are unreachable over
  HTTP because the public router forwards only WebSocket upgrades (others get
  `426`), so a browser cannot fabricate a `game:update` or a countdown.

H1/H3 are untouched by this layer: no card field, answer or score crosses the
socket. `game:update` carries only `reason`/`playerId`/`claimId`.

---

## 3. Security fixes

### H1 — answers and explanations can no longer leak

Three independent layers, each independently tested:

1. **SQL projection.** `sq_public_card()` builds the player payload field by
   field. `sq_draw_card()` returns `public.sq_public_card(card)`.
2. **DTO allow-list.** `worker/dto.ts` defines `PUBLIC_CARD_FIELDS` and
   `HIDDEN_CARD_FIELDS`; `publicCard()` constructs a new object instead of
   spreading a row, and `claimWithCard()` re-projects embedded cards.
3. **Role-based RLS.** `cards` has no `anon`/`authenticated` grant at all;
   only content admins and the service role can read the table.

Authorised reveal still works: `game.submitAnswer` returns
`expectedAnswer` + `educationalExplanation` **after** the submission, and
`content.*` returns answers to admins.

Tests: `worker/dto.test.ts` (6), `worker/api.test.ts` (game.state, drawCard,
submitAnswer), `scripts/verify-supabase-schema.mjs` (draw payload keys).

### H3 — a card is scored exactly once

`sq_resolve_claim()` is the single scoring implementation, used by both
`sq_place_card()` and `sq_submit_answer()`:

- takes `pg_advisory_xact_lock(hashtext('sq:team:<team>'))`, then **re-reads**
  the claim inside the lock;
- a claim already `placed` returns `{alreadyProcessed: true}` and never scores;
- every ledger write is `ON CONFLICT (idempotency_key) DO NOTHING`, and the
  player/progress update only runs when a row was actually inserted;
- stage-completion bonuses are keyed per teammate, story completion per player.

Verified on the **live** Supabase database: a duplicate `sq_place_card` after
the stage had completed returned `alreadyProcessed: true`, left the score at
11 and the ledger at one `correct_card` + one `stage_completion` row.

---

## 4. Business rules preserved

- Only published stories can host a room; publishing is guarded in the database
  (`stories_guard_publication`) and in `content.validateStory`.
- Puzzle geometry is derived server-side from `rows × columns`; clients never
  supply piece coordinates.
- One active card per team and one live claim per card (unique
  `active_team_key` / `active_card_key`).
- Wrong card: penalty applied once, claim returned, `wrong_cards` incremented.
- Correct card: next undiscovered piece by index, `revealed_pieces` capped at
  `total_pieces`, stage completion bonus to every teammate.
- Teams advance stage by stage; the story completes when every team finished
  every stage; the session and room are marked completed atomically.
- Guests never need an account; their identity is a SHA-256 hash of a
  browser-held token. Registered players map to `profiles` with RLS realtime.
- Room roles: only `super_admin`/`game_host` can create; only the host (or a
  super admin) may change status, start or activate.

---

## 5. Test coverage

| Suite | Command | Result |
| --- | --- | --- |
| Database migrations, RLS and atomic functions | `pnpm db:verify` | 47/47 checks pass (in-process PostgreSQL 17) |
| Unit + API regressions (existing) | `pnpm test` | 17 pre-existing pass, 3 skipped (need `TEST_DATABASE_URL`) |
| H1/H3 Worker regressions | `pnpm test` | 14 new tests pass |
| TypeScript (SPA + server + worker contract) | `pnpm check` | clean |
| TypeScript (worker platform code) | `pnpm check` | clean |
| Lint | `pnpm lint` | clean |
| SPA production build | `pnpm build:static` | ok |
| Worker bundle for workerd | `pnpm worker:dry-run` | ok (13 assets, DO migration `v1` accepted) |
| Worker runtime smoke | `wrangler dev` | `/api/config` 200, `/api/health` 503 without a reachable DB, `/` and `/play/ABC123/1` 200 HTML, `/api/trpc/system.health` 200, unknown API 404 |
| Live-database gameplay | SQL inside the Supabase project | join, activate, draw, place, duplicate, answer-submit all executed |
| Realtime protocol unit tests | `pnpm test` (`shared/realtime.test.ts`) | 10 checks: schema rejection, seq dedupe, clock offset, presence dedupe, rate window, socket URL |
| **Two-client realtime acceptance** | `pnpm realtime:verify` | 28 checks pass on real workerd + real Durable Object (see §5.1) |

Not yet covered (see status table): real authenticated browser sign-in, a live
two-player room **backed by the real database**, browser Realtime
subscriptions, and any Cloudflare deployment.

### 5.1 Real two-client acceptance (`pnpm realtime:verify`)

The script boots `wrangler dev` (real workerd) with a local PostgREST stand-in
for the two tables and the one SQL function the room coordinator uses, then
drives two WebSocket clients through the real Durable Object. Everything except
PostgreSQL is production code.

Verified end-to-end: forged guest session → `403`; player attaching to another
room → `404`; internal routes unreachable over HTTP (`426`); host flag derived
server-side; protocol version negotiation; both players appear once each;
ready broadcast to the other player; a player cannot ready another player;
non-host `start`/`cancel` → `FORBIDDEN`; start blocked until every player is
ready (`PLAYERS_NOT_READY`); both clients receive the same `endsAt`; duplicate
`start` replays the same deadline; countdown expiry activates the room **exactly
once** and both clients get `room:active`; a client cannot inject
`game:update`; disconnect updates presence immediately; reconnect restores the
authoritative room status without duplicating the player; a 60-message flood is
rate limited; `pong` carries a server timestamp; events carry monotonic `seq`.

What it does **not** prove: gameplay SQL under real RLS (covered by
`pnpm db:verify` against PGlite and by the earlier live-database probes), real
Supabase Auth sign-in in a browser, or behaviour on a deployed origin.

---

## 6. Remaining work

1. Add `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages/Workers: Edit) to run
   `pnpm worker:deploy` and verify a real preview.
2. Create the first `super_admin`, then run a two-player acceptance game on the
   preview origin.
3. Apply the storage object policies from `20261130120300_storyquest_storage_realtime.sql`
   with a role that owns `storage.objects` (dashboard SQL editor as `postgres`
   on a project where the role owns the table, or via the Storage API).
4. Data backfill from MySQL (only if existing rows must be preserved).
5. Run `pnpm realtime:verify` against a deployment (or a local `wrangler dev`
   with real Supabase secrets) to repeat the two-client acceptance on the real
   database and on a real origin.
6. Retire `server/`, `drizzle/`, `mysql2` and the Manus helpers after acceptance.
