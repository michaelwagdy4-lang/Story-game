# StoryQuest — Educational Puzzle Game

An Arabic-first (RTL) multiplayer educational puzzle game. A host publishes a
"story" made of stages and cards, opens a room, and teams of players join from
their phones with a room code. Teams draw cards from a shared deck, place the
correct ones to reveal pieces of stage artwork, and the server keeps the score in
an append-only ledger that ranks teams and players at the end.

## Stack

| Layer | Technology |
| --- | --- |
| Client | React 19, Vite 7, Tailwind CSS 4, shadcn/ui + Radix, wouter, TanStack Query |
| API | Express 4 + tRPC 11 (server-authoritative game rules) |
| Data | Drizzle ORM over MySQL 8 / MariaDB (mysql2) |
| Platform | Manus OAuth login, S3-backed object storage, media/AI helpers |
| Tests | Vitest 2 |
| CI/CD | GitHub Actions, Cloudflare Pages configuration |

> **Backend status.** The running application talks to MySQL through Drizzle and
> authenticates with the Manus platform. A complete Supabase (PostgreSQL) schema
> with Row Level Security, storage buckets and a realtime publication is prepared
> and verified in [`supabase/`](supabase/README.md), but the Express runtime does
> not consume it yet — the cutover is tracked in
> [MISSING_FEATURES.md](MISSING_FEATURES.md). Cloudflare Pages hosting is
> configured for the SPA; the API still needs a Node host. Read
> [DEPLOYMENT_PLAN.md](DEPLOYMENT_PLAN.md) before deploying.

## Quick start

```bash
pnpm install            # pnpm 10, Node >= 20.19
cp .env.example .env    # then fill DATABASE_URL and the MANUS_* values
pnpm db:migrate         # create the schema in your MySQL database
pnpm dev                # http://localhost:3000
```

Requirements:

- **MySQL 8+ or MariaDB 10.6+** reachable through `DATABASE_URL`.
- **`MANUS_JWT_SECRET`** (32+ random bytes) for session signing.
- **Manus platform credentials** (`MANUS_PROJECT_ID`, `MANUS_OAUTH_API_URL`,
  `MANUS_API_URL`, `MANUS_API_KEY`, `MANUS_OAUTH_PORTAL_URL`) for login and
  image upload. Without them the landing page renders, but sign-in, content
  management and uploads fail.

See [.env.example](.env.example) for the full variable list, grouped by consumer
and marked server-side vs. public.

## Scripts

| Script | Purpose |
| --- | --- |
| `pnpm dev` | Express + Vite dev server (honours `PORT`, default 3000) |
| `pnpm build` | Build the client to `dist/public` and bundle the server to `dist/index.js` |
| `pnpm start` | Serve the production build |
| `pnpm check` | `tsc --noEmit` |
| `pnpm lint` | ESLint 9 flat config |
| `pnpm test` | Vitest unit tests (skips DB integration tests without `TEST_DATABASE_URL`) |
| `pnpm test:integration` | Only the opt-in gameplay database suite |
| `pnpm db:migrate` | Apply checked-in Drizzle migrations |
| `pnpm db:generate` | Generate a migration from `drizzle/schema.ts` |
| `pnpm db:check` | Verify the migration journal/snapshot chain |
| `pnpm db:verify` | Execute the Supabase migrations and RLS checks in-process (PGlite) |
| `pnpm cf:verify` | Run the Pages Function, SPA fallback, headers and 503 path on the local Workers runtime (no credentials needed) |
| `pnpm cf:preflight` | Read-only check of `CLOUDFLARE_API_TOKEN`: account, Pages project and permissions |
| `pnpm dev:static` / `pnpm build:static` | Static client only (no API) |

## Project structure

```
client/                 React app
  src/pages/            Home, ContentStudio, RoomStudio, JoinRoom, GameBoard
  src/components/ui/    shadcn/ui primitives
  public/               Static assets, SPA fallback (_redirects)
server/
  _core/                Express bootstrap, tRPC context/middleware, OAuth, env
  routers.ts            All tRPC procedures (content, rooms, game)
  db.ts                 Drizzle queries and persistence helpers
  puzzle.ts             Deterministic grid puzzle geometry
  contentValidation.ts  Publishing rules for stories and stages
  *.test.ts             Unit and gated integration tests
shared/                 Constants and shared types
drizzle/                MySQL schema, migrations and snapshots
  legacy-manual/        Superseded hand-written migrations (reference only)
supabase/               PostgreSQL target schema, RLS, storage, realtime
scripts/                Verification utilities
functions/              Cloudflare Pages Function that proxies /api/*
archive/                Original uploaded source archive (unmodified)
```

## Game flow

1. An admin publishes a story (stages, cards, puzzle grid) in the Content Studio.
2. A host creates a room for that story and shares the room code.
3. Players open `/join/<CODE>`, pick a display name, and are assigned to the
   least-loaded team.
4. The host starts and then activates the game, creating the session and
   per-team stage progress.
5. Players draw from a shared deck; a team can hold one card at a time. Placing a
   correct card reveals the next puzzle piece and adds ledger points; a distractor
   applies the room penalty and returns the card.
6. When a team reveals every piece the stage completes; the board shows live and
   final rankings from the score ledger.

Game state currently reaches the browser by tRPC polling (2.5 s on the board).
All rule decisions happen on the server; the client never receives scoring
authority.

## Query surface

| Group | Procedures |
| --- | --- |
| `auth` | `me`, `logout` |
| `foundation` | `bootstrap`, `roleDirectory`, `stats`, `contentAccess` |
| `content` | `listStories`, `getStory`, `validateStory`, `uploadImage`, `createStory`, `updateStory`, `archiveStory`, `createStage`, `updateStage`, `deleteStage`, `getPuzzleConfig`, `savePuzzleConfig`, `createCard`, `updateCard`, `deleteCard` |
| `rooms` | `list`, `getLobby`, `create`, `updateStatus`, `join`, `ready`, `start`, `activate` |
| `game` | `state`, `leaderboard`, `drawCard`, `returnCard`, `placeCard` |

## Documentation

- [PROJECT_AUDIT.md](PROJECT_AUDIT.md) — what exists, what is broken, risk list
- [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md) — runtime, data model, trust boundaries
- [MISSING_FEATURES.md](MISSING_FEATURES.md) — gaps between the brief and the code
- [DEPLOYMENT_PLAN.md](DEPLOYMENT_PLAN.md) — environments, Cloudflare, Supabase, CI/CD
- [PROJECT_SETUP_REPORT.md](PROJECT_SETUP_REPORT.md) — current status of every deliverable
- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, conventions, checks
- [CHANGELOG.md](CHANGELOG.md) — release history

## Testing

`pnpm test` runs 17 unit tests (platform/auth, puzzle geometry, content
validation) and skips 3 database-backed gameplay integration tests unless
`TEST_DATABASE_URL` points at an isolated database. `pnpm db:verify` runs 25
assertions against the Supabase migrations in an in-process PostgreSQL.

## License

[MIT](LICENSE). Replace the copyright holder with the owning legal entity before
any commercial release.
