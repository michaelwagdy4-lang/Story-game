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
| `content.createCard` / `updateCard` / `deleteCard` | mutation | card fields (answers included — admin only) |
| `content.uploadImage` | mutation | `{ fileName, contentType, dataBase64 }` → `{ url }` |

`validateStory` is a pure port of `server/contentValidation.ts`; the database
enforces the same rule on publish (`stories_guard_publication`).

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
| `game.state` | query | room, story, player, team score, progress, puzzle, deck count, leaderboard, active team claims |
| `game.leaderboard` | query | teams, players, stages |
| `game.drawCard` | mutation | `{ claimId, card }` — **public card fields only** |
| `game.returnCard` | mutation | `{ success: true }` |
| `game.placeCard` | mutation | `{ correct, score, completed, puzzlePiece }` |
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

The Durable Object:

1. verifies the guest hash against `room_players` and that the room code matches;
2. replaces any existing socket for the same player (closes it with `4001`);
3. marks the player `online` and broadcasts presence;
4. sends `hello` to the new socket.

Client → server:

```jsonc
{ "type": "ping" }
{ "type": "ready", "ready": true }   // marks online/waiting, persists last_seen_at
{ "type": "start" }                  // host only
{ "type": "snapshot" }               // ask for presence
```

Server → client:

```jsonc
{ "type": "hello", "you": {...}, "presence": [...], "roomStatus": "lobby" }
{ "type": "presence", "presence": [{ "playerId", "teamId", "displayName", "joinedAt" }] }
{ "type": "room:countdown", "roomId": 1, "seconds": 3, "endsAt": 1700000000000 }
{ "type": "room:active", "roomId": 1, "roomCode": "ABC123" }
{ "type": "pong", "at": 1700000000000 }
{ "type": "error", "message": "Only the room host can start the game" }
```

The countdown is a Durable Object **alarm**: one authority decides when the room
becomes active, and every client is told from the same broadcast. Scores and
pieces still come from PostgreSQL, never from a socket message.

Sockets that drop mark the player `offline`; a reconnect (same player id and
guest session) is accepted and replaces the old socket. Host rights are derived
from `game_rooms.host_id`, so a host can reconnect from another device.
