# Worker API reference

The API of record is the Cloudflare Worker in `worker/`. It speaks the **same
tRPC contract as before** (superjson transformer, `httpBatchLink`), so the SPA
did not need a transport rewrite: only `client/src/lib/trpc.ts` changed, to take
its types from `worker/router.ts`.

Base URL: same origin as the SPA (`/api/trpc`).

---

## 1. HTTP endpoints

| Method | Path | Purpose | Auth |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Liveness + Supabase probe. `200` with `database: "supabase-connected"`, or `503` `degraded` | none |
| `GET` | `/api/config` | `{ supabaseUrl, supabaseAnonKey, realtimePath }` — publishable values only | none |
| `GET` | `/api/config.js` | Same values as `window.__STORYQUEST_CONFIG__` | none |
| `*` | `/api/trpc/<router>.<procedure>` | tRPC over HTTP, batching supported | `Authorization: Bearer <supabase access token>` for private procedures |
| `GET` | `/api/ws/room/:code` | WebSocket upgrade → `RoomCoordinator` Durable Object | query `playerId` + `guestSession` |
| `*` | anything else | Static SPA assets, single-page fallback | none |

Rate limiting (per isolate, per client IP): 600 reads/min, 120 writes/min.
Exceeding it returns `429` with `retry-after`. Game-state authority lives in the
database and the Durable Object, so this is only a flood guard.

`OPTIONS /api/*` answers CORS preflight for the configured `APP_ORIGIN`.

---

## 2. Authentication and roles

1. The SPA signs in with Supabase Auth and stores the session.
2. Every request carries the access token as a bearer header.
3. The Worker validates it with GoTrue (`auth.getUser`) and loads
   `profiles.role` — never from client input.
4. Invalid or expired tokens are treated as **anonymous** (public procedures keep
   working for guests).

| Role | Rank | Can |
| --- | --- | --- |
| `player` | 0 | Play, join rooms, read own room |
| `game_host` | 1 | + create rooms, start/activate own rooms, `rooms.list` |
| `content_admin` | 2 | + all `content.*` procedures |
| `super_admin` | 3 | + approve/publish/archive, change roles, see all rooms |

Guests (no account) use `publicProcedure` game calls, identified by a
`guestSession` token whose SHA-256 hash is stored in `room_players`. The raw
token never reaches the database and is never returned by the API.

---

## 3. Procedures

Inputs are validated with zod; the shapes below are the ones the SPA uses.

### auth

| Procedure | Kind | Input | Output |
| --- | --- | --- | --- |
| `auth.me` | query | — | `{ id, name, email, role, lastSignedIn } \| null` |
| `auth.logout` | mutation | — | `{ success: true }` |

### foundation

| Procedure | Kind | Input | Output |
| --- | --- | --- | --- |
| `foundation.bootstrap` | query (auth) | — | `{ user, permissions, stats, roles }` |
| `foundation.roleDirectory` | query (auth) | — | role descriptors |
| `foundation.stats` | query (content admin) | — | counts |
| `foundation.contentAccess` | query (content admin) | — | `{ allowed, nextRoute }` |

### content (content admin / super admin)

| Procedure | Kind | Input |
| --- | --- | --- |
| `content.listStories` | query | — |
| `content.getStory` | query | `{ id }` |
| `content.validateStory` | query | `{ id, target: "approved" \| "published" }` |
| `content.createStory` | mutation | story fields |
| `content.updateStory` | mutation | story fields + `{ id, status? }` |
| `content.archiveStory` | mutation (super admin) | `{ id }` |
| `content.createStage` / `updateStage` / `deleteStage` | mutation | stage fields |
| `content.getPuzzleConfig` | query | `{ storyId, stageId }` |
| `content.savePuzzleConfig` | mutation | `{ storyId, stageId, rows, columns, totalPieces }` |
| `content.createCard` / `updateCard` / `deleteCard` | mutation | card fields (answers included — admin only); `categoryId` is required |
| `content.listCategories` | query | — | the four card categories with code, Arabic/English name, colour, icon, order, active flag |
| `content.updateCategory` | mutation (super admin) | `{ id, nameAr?, nameEn?, color?, icon?, description?, displayOrder?, isActive? }` |
| `content.saveStageCategoryLimits` | mutation | `{ storyId, stageId, completionMode: "exact" \| "maximum", limits: [{ categoryId, requiredCount, maxCount }] }` |
| `content.uploadImage` | mutation | `{ fileName, contentType, dataBase64 }` → `{ url }` |

`validateStory` is a pure port of `server/contentValidation.ts`; the database
enforces the same rule on publish (`stories_guard_publication`). Category-aware
publication adds `CARD_CATEGORY_MISSING`, `CATEGORY_LIMIT_INVALID`
(`max < required`), `INSUFFICIENT_CATEGORY_CARDS` (fewer eligible cards than
`required_count`) and `CATEGORY_LIMITS_EMPTY` (a stage with cards but no
configured limits).

### Card categories and per-stage limits

Every card belongs to exactly one of four categories (`card_categories`):
`PRAYER` (صلاة, `#8B5CF6`), `SITUATION` (موقف, `#3B82F6`), `RESPONSE`
(استجابة, `#10B981`) and `PRESENT` (حاضرا, `#F59E0B`). Colour is never the only
signal: every surface renders the Arabic label and an icon (RTL) beside it.

Each stage configures its own limits in `stage_category_limits` — a required
count and a maximum per category, independent per stage, with `required <= max`.
`story_stages.completion_mode` decides when the stage finishes:

* `exact` (default) — accepts up to `required_count`, then rejects with
  `CATEGORY_FULL` and completes once every category reaches its required count.
* `maximum` — accepts up to `max_count`, then completes on the same condition.

A stage with **no** limits keeps the legacy rule (`revealed_pieces >=
total_pieces`), so existing stories behave exactly as before.

Capacity is enforced inside `sq_resolve_claim` while it holds the existing
`pg_advisory_xact_lock` and the `FOR UPDATE` row lock on
`game_stage_category_progress`, so two concurrent submissions can never exceed a
category's cap. Rejections come back as data (`rejected: "CATEGORY_FULL" |
"CARD_ALREADY_ACCEPTED"`) so the claim returns to the shared deck in the same
committed transaction, and the Worker maps them to `TRPCError CONFLICT` with:

> هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.

Accepted cards are recorded once in `accepted_stage_cards` (unique per room and
card, plus a unique `idempotency_key`), so replays never double-score or reveal a
second piece. `sq_submit_stage_card(room_id, player_id, card_id, idempotency_key)`
is the direct entry point; `sq_stage_category_state(room_id)` returns the
authoritative counters.

### rooms

| Procedure | Kind | Auth | Notes |
| --- | --- | --- | --- |
| `rooms.getLobby` | query | public | `{ room, storyTitle, teams, players }`; never returns `password_hash` or guest hashes |
| `rooms.join` | mutation | public | atomic `sq_join_room`; idempotent per guest session |
| `rooms.ready` | mutation | public | heartbeat + ready flag |
| `rooms.list` | query | host / super admin | own rooms (all for super admin) |
| `rooms.create` | mutation | host / super admin | published stories only |
| `rooms.updateStatus` | mutation | host / super admin | |
| `rooms.start` | mutation | host / super admin | requires every player ready and every team occupied |
| `rooms.activate` | mutation | host / super admin | atomic `sq_activate_room` (session + progress rows) |

### game

All take `{ code, playerId, guestSession }` (except `returnCard` /
`placeCard` / `submitAnswer`, which take `{ claimId, playerId, guestSession }`).

| Procedure | Kind | Output |
| --- | --- | --- |
| `game.state` | query | room, story, stages, player, team score, progress, puzzle, deck count, leaderboard, active team claims, `categories`, `categoryLimits`, `allCategoryLimits`, `categoryProgress`, `acceptedCards` |
| `game.leaderboard` | query | teams, players, stages |
| `game.drawCard` | mutation | `{ claimId, card }` — **public card fields only** |
| `game.returnCard` | mutation | `{ success: true }` |
| `game.placeCard` | mutation | `{ correct, score, completed, puzzlePiece, categoryId?, acceptedCount? }`; `CONFLICT` when the category is full or the card was already accepted (the claim is already back in the deck) |
| `game.submitAnswer` | mutation | `{ correct, score, completed, alreadyProcessed, answer, educationalExplanation, biblicalReference }` |

`game.submitAnswer` is the only player-facing procedure that returns the stored
answer, and only after a submission has been recorded — the authorised reveal.

---

## 4. Error contract

tRPC error codes are preserved, so existing UI error handling still works.

| Source | tRPC code | Message |
| --- | --- | --- |
| No/invalid token on a private procedure | `UNAUTHORIZED` | `Please login (10001)` |
| Wrong role | `FORBIDDEN` | `You do not have required permission (10002)` |
| `ROOM_PASSWORD`, `INVALID_PLAYER_SESSION`, `CLAIM_FORBIDDEN`, `ROOM_FORBIDDEN` | `FORBIDDEN` | SQL message |
| `ROOM_NOT_FOUND`, `CLAIM_NOT_FOUND` | `NOT_FOUND` | SQL message |
| `ROOM_FULL`, `NO_SEAT`, `CLAIM_ACTIVE`, `DECK_EMPTY`, `CLAIM_RESOLVED`, `PUZZLE_COMPLETE`, `TEAM_COMPLETED`, `ROOM_CLOSED` | `CONFLICT` | SQL message |
| `GAME_NOT_ACTIVE`, `NO_ACTIVE_STAGE`, `STORY_NOT_PLAYABLE`, `NO_TEAM` | `BAD_REQUEST` | SQL message |

PostgreSQL raises `P0001` with a `CODE: human message` prefix; `toDbError()`
extracts the code so the mapping never depends on prose.

---

## 5. Realtime room protocol

`GET /api/ws/room/:code?playerId=<id>&guestSession=<token>` (upgrade required).

Protocol version **2**, defined once in `shared/realtime.ts` and imported by
both the Durable Object and the SPA (`client/src/lib/roomChannel.ts`). Every
server event carries `v`, a monotonic `seq` and `serverTime`. A client applies
an event only when `seq` is newer than the last one it saw; `hello` resets that
baseline after a reconnect.

The handshake:

1. validates `playerId`, `guestSession` (≥16 chars) and the room code;
2. hashes the guest session and compares it with `room_players.guest_session_hash`,
   rejects `status='removed'` and mismatched room codes (`403`/`404`);
3. replaces any existing socket for that player (closes it with `4001`);
4. updates `last_seen_at` — connecting is *presence*, not consent: the player is
   present but **not ready** until they toggle it;
5. sends `hello` to the new socket and broadcasts `presence`.

Client → server (schema-validated, unknown keys stripped):

```jsonc
{ "v": 2, "type": "ping", "at": 1700000000000 }
{ "v": 2, "type": "ready", "ready": true }   // own player only
{ "v": 2, "type": "start" }                  // host only
{ "v": 2, "type": "cancel" }                 // host only
{ "v": 2, "type": "snapshot" }               // ask for authoritative presence
```

Server → client:

```jsonc
{ "v": 2, "seq": 1, "serverTime": 1700000000000, "type": "hello",
  "you": { "playerId": 7, "isHost": true, "teamId": 1, "displayName": "…" },
  "room": { "code": "ABC123", "status": "lobby" },
  "protocolVersion": 2, "countdown": null,
  "presence": [{ "playerId", "displayName", "teamId", "profileId", "isHost", "connected", "ready", "joinedAt" }] }
{ "v": 2, "seq": 2, "serverTime": …, "type": "presence", "presence": [...] }
{ "v": 2, "seq": 3, "serverTime": …, "type": "countdown", "endsAt": 1700000003000, "seconds": 3, "startedBy": 7 }
{ "v": 2, "seq": 4, "serverTime": …, "type": "countdown:cancelled", "reason": "host-cancelled" }
{ "v": 2, "seq": 5, "serverTime": …, "type": "room:status", "status": "countdown" }
{ "v": 2, "seq": 6, "serverTime": …, "type": "room:active", "roomId": 1, "sessionId": 7 }
{ "v": 2, "seq": 7, "serverTime": …, "type": "game:update", "reason": "placeCard", "playerId": 7, "claimId": 12 }
{ "v": 2, "seq": 8, "serverTime": …, "type": "pong", "at": 1700000000000 }
{ "v": 2, "seq": 9, "serverTime": …, "type": "error", "code": "FORBIDDEN", "message": "Only the room host can start the game" }
```

Error codes: `BAD_FRAME`, `BAD_JSON`, `FRAME_TOO_LARGE`, `INVALID_MESSAGE`,
`RATE_LIMITED`, `FORBIDDEN`, `NO_COUNTDOWN`, `ROOM_NOT_FOUND`,
`ROOM_NOT_STARTABLE`, `PLAYERS_NOT_READY`, `TEAM_MISSING`, `LOBBY_UNAVAILABLE`.

### Countdown authority

The countdown is a Durable Object **alarm**. `start` (socket) and
`rooms.start` (HTTP, host console) both funnel into one `beginCountdown`:

* host identity is re-checked against `game_rooms.host_id`, never a client flag;
* every player must be `online` and assigned a team;
* a duplicate `start` replays the existing `endsAt` instead of creating a
  second timer;
* `cancel`, a host disconnect, a player disconnect or an un-ready cancels the
  alarm and broadcasts `countdown:cancelled`;
* at `endsAt` the alarm calls `sq_activate_room` (the same atomic SQL function
  the HTTP API uses) and then broadcasts `room:active` — one alarm, one
  transition, independent of client clocks.

### Gameplay synchronisation

Gameplay numbers never travel over the socket. After a committed mutation the
Worker calls the room object through its binding (`worker/notify.ts`), which
broadcasts `game:update`; `GameBoard` then refetches `game.state`. Because the
broadcast is an invalidation rather than state, a missed, duplicated or
out-of-order event can only cause a refetch, never a wrong score. The internal
routes (`/broadcast`, `/start`) are not reachable over HTTP: `worker/index.ts`
forwards **only** WebSocket upgrades to the object and answers everything else
with `426`.

### Reliability

* per-socket sliding-window rate limit: 40 messages / 10 s, then `RATE_LIMITED`;
* heartbeat: client pings every 20 s and forces a reconnect after 50 s of silence;
* reconnect: exponential backoff (0.5 s → 8 s), `hello` restores presence, room
  status and any live countdown;
* presence is the union of `room_players` and live sockets, keyed by `playerId`,
  so reconnects update one entry and stale sockets cannot linger;
* a replaced socket (`4001`) is not retried by the old tab.

### Client integration

`useRoomChannel({ code, playerId, guestSession })` in
`client/src/lib/roomChannel.ts` returns connection status, presence, the
countdown deadline with a server-clock offset (`remainingSeconds(endsAt, offset)`)
and a `gameRevision` counter.

* `JoinRoom` renders presence, ready/host state, connection status, the host's
  start/cancel controls, and navigates to `/play/:code/:playerId` once on
  `room:active` (or when the lobby reports `active`).
* `GameBoard` refetches `game.state` on every `gameRevision` and falls back to
  2.5 s polling only while the socket is down (15 s when live).

Host rights are derived from `game_rooms.host_id`, so a host can reconnect from
another device.
