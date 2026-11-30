# StoryQuest — Architecture

## 1. Runtime topology (today)

```
                ┌─────────────────────────────────────────────┐
  Browser  ───► │ Express 4 (server/_core/index.ts)           │
  React 19      │  /api/health                              │
  Vite 7        │  /api/platform/config.js   (public only)   │
  wouter        │  /api/oauth/*              (Manus OAuth)   │
  tRPC client   │  /api/trpc/*               (tRPC router)   │
                │  /manus-storage/*          (asset redirect)│
                │  /*                        (Vite dev / dist/public)
                └───────────┬──────────────────┬──────────────┘
                            │                  │
                 ┌──────────▼────────┐  ┌──────▼─────────────┐
                 │ MySQL (Drizzle)   │  │ Manus platform     │
                 │ 15 tables         │  │ OAuth, S3 presign, │
                 │                   │  │ LLM / media APIs   │
                 └───────────────────┘  └────────────────────┘
```

One Node process serves both the SPA and the API, so the browser always calls
same-origin `/api/trpc`. There is no websocket layer; the client polls.

## 2. Request lifecycle

1. `createContext` (`server/_core/context.ts`) verifies the session cookie
   (`COOKIE_NAME`, HS256, `MANUS_JWT_SECRET`) through `server/_core/sdk.ts`. Failure
   is not fatal: `user` becomes `null` and public procedures continue.
2. Procedures are gated by three middlewares in `server/_core/trpc.ts`:
   `publicProcedure`, `protectedProcedure`, `roleProcedure(...)` /
   `adminProcedure` (`super_admin`, `content_admin`). Legacy roles `admin` and
   `user` are mapped onto `super_admin` / `player`.
3. Admin mutations write an `auditEvents` row with actor, action, entity.
4. Player mutations do **not** use the session cookie. They authenticate with
   `{ playerId, guestSession }`: `sha256(guestSession)` must equal
   `roomPlayers.guestSessionHash`, and the player must belong to the room and team
   the action touches.

## 3. Identity model

| Actor | Credential | Stored as |
| --- | --- | --- |
| Super admin / content admin / game host | Manus OAuth session cookie (JWT in httpOnly cookie) | `users.openId`, `users.role` |
| Guest player | Random token generated in the browser (`getGuestSession`), sent with every game call | `sha256(token)` in `roomPlayers.guestSessionHash` (unique per room) |
| Platform scheduler | `cron_*` openId + `Authorization: Bearer` | not used by game logic |

The guest model is what allows a classroom of players to join from phones without
accounts. It also means the token is a bearer credential: anyone who obtains
`playerId` + token can act as that player. Tokens are 128-bit random values kept
in browser storage, and the server only ever compares hashes.

## 4. Trust boundaries

- **Server is authoritative.** Card correctness, stage completion, puzzle piece
  selection, score deltas and leaderboard order are computed in
  `server/routers.ts` / `server/db.ts`. The client sends intent only.
- **Client-visible data should be minimal.** The tRPC layer currently returns full
  rows for cards (finding H1 in [PROJECT_AUDIT.md](PROJECT_AUDIT.md)); the server
  never trusts a client-supplied score, answer or placement, so the leak is an
  information-disclosure issue, not an integrity issue.
- **Unpublished content is hidden by procedure guards**, not by database policy:
  `content.*` is admin-only, and `rooms.create` / `rooms.activate` reject stories
  that are not `published` and fail publishing validation.
- **Service credentials never reach the browser.** `server/_core/publicConfig.ts`
  whitelists four public values for `/api/platform/config.js`; `MANUS_API_KEY`,
  `MANUS_JWT_SECRET` and `DATABASE_URL` have no client path.

## 5. Data model (MySQL, `drizzle/schema.ts`)

```
users ─┬─< stories ─┬─< storyStages ─┬─< cards
       │            │                └─1 stagePuzzleConfigs ─< puzzlePieces
       │            └─< gameRooms
       └─< gameRooms(host)

gameRooms ─┬─< roomTeams ─┬─< roomPlayers ──< cardClaims
           │              └─< teamStageProgress ──< teamPuzzleDiscoveries
           ├─1 gameSessions ─┬─< teamStageProgress
           │                 ├─< cardClaims
           │                 ├─< scoreLedger
           │                 └─< teamPuzzleDiscoveries
           └─< scoreLedger

auditEvents (polymorphic, no hard FK to entities)
```

Integrity rules enforced by the database:

- `stories.slug` unique; `storyStages (storyId, stageNumber)` unique.
- `gameRooms.code` unique; `roomTeams (roomId, name)` unique.
- `roomPlayers (roomId, guestSessionHash)` unique.
- `gameSessions.roomId` unique — one session per room.
- `teamStageProgress (sessionId, teamId, stageId)` unique.
- `cardClaims.activeCardKey` and `.activeTeamKey` unique — one live claim per card
  and per team. Nullable so returned/placed claims do not collide.
- `scoreLedger.idempotencyKey` unique; `teamPuzzleDiscoveries` unique on
  `(sessionId, teamId, stageId, pieceId)` and on `idempotencyKey`.

## 6. Game state machine

```
room:    draft → open → lobby → countdown → active → completed → closed
                          └──────── paused (enum, no transition wired)
session: active → completed
progress (per team × stage): waiting → playing → completed
claim:   claimed → placed | returned
```

`rooms.activate` creates one `teamStageProgress` row per team per stage, marking
only the first stage `playing`, and creates the single `gameSessions` row. A stage
completes when `revealedPieces >= totalPieces`, where `totalPieces` is seeded from
the playable card count but capped by the configured puzzle grid on discovery.

## 7. Scoring invariants

- Every accepted card writes one `scoreLedger` entry with a stable key
  (`correct-card:<claimId>`, `wrong-card:<claimId>`), so retries cannot double
  count.
- `roomPlayers.individualScore` remains as a compatibility aggregate and is
  updated alongside the ledger.
- Leaderboards are derived from the ledger, not from the aggregate, with a legacy
  fallback when a session predates the ledger. Tie-break: score, then completed
  stages, then ascending id.
- Completing a stage awards `completionBonus` to every teammate once
  (`stage-completion:<session>:<team>:<stage>:player:<player>`), activates the
  team's next `waiting` stage, and — when no stage remains — writes one
  `story_completion` event per player and marks the session and room `completed`.
- Stage bonuses are written with a per-player read-then-write aggregate update,
  so the same concurrency caveat as H3 applies.

## 8. Client structure

| Route | Page | Purpose |
| --- | --- | --- |
| `/`, `/workspace` | `Home.tsx` | Landing + workspace entry, theme toggle, auth |
| `/workspace/content` | `ContentStudio.tsx` | Stories, stages, cards, puzzle config, uploads, publishing |
| `/workspace/rooms` | `RoomStudio.tsx` | Room list, creation, lobby control, start/activate |
| `/join/:code` | `JoinRoom.tsx` | Guest display name + join, redirects to the board |
| `/play/:code/:playerId` | `GameBoard.tsx` | Deck, claim, place/return, puzzle progress, rankings |

Styling is a hand-written RTL CSS layer on top of Tailwind tokens
(`client/src/index.css`), with `dir="rtl"` and `lang="ar"` in `client/index.html`.

## 9. Target topology (Supabase + Cloudflare)

```
Browser ──► Cloudflare Pages (static SPA, Functions /api/* proxy)
                    │
                    ▼
             Node API host (Express + tRPC, service_role)
                    │
        ┌───────────┴────────────┐
        ▼                        ▼
Supabase Postgres          Supabase Storage
(RLS: read-only client)    (artwork, avatars)
        │
        └─ Realtime (postgres_changes on room tables)
```

The Supabase schema in `supabase/migrations/` is written for this topology: UUID
profiles bound to `auth.users`, RLS on every table, reads allowed only to room
members, writes reserved for the service role. What is missing is the application
side: a Postgres Drizzle dialect, a Supabase JWT verifier replacing the Manus SDK,
storage calls, and realtime subscriptions. Those are deliberate non-goals of this
pass — see MISSING_FEATURES.md for the ordered cutover.

## 10. Why the API is not on Workers today

`server/_core/index.ts` is an Express server that owns a TCP MySQL pool through
`mysql2`, relies on `express.json`, `tsx watch` and `serveStatic`, and calls the
Manus OAuth/storage HTTP APIs. Cloudflare Workers cannot hold `mysql2` TCP
connections or run this Express app unmodified. Cloudflare is therefore
configured for the static client (Pages + Functions proxy) with the API on a Node
host; a Workers-native port would require replacing Express with a fetch handler
and moving to an HTTP-based database driver (Supabase PostgREST or a pooler).
