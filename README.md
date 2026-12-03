# ELIORA — إليورا

**A Journey of Light & Knowledge · رحلة النور والمعرفة** — *Discover. Learn. Play.*

ELIORA (formerly StoryQuest / Warsha 3amlna) is a bilingual (Arabic RTL /
English LTR) multiplayer educational puzzle game for teens. Players need no
account: they join with a room code and a name. Admins and game hosts sign in,
and their roles are enforced server-side in the Worker.

Internal identifiers (`storyquest` package name, Worker name, Android
application IDs, the `storyquest-*` localStorage keys) are kept unchanged on
purpose so existing installs, sessions and deployments keep working.

An Arabic-first (RTL) multiplayer educational puzzle game. A host publishes a
"story" made of stages and cards, opens a room, and teams of players join from
their phones with a room code. Teams draw cards from a shared deck, place the
correct ones to reveal pieces of stage artwork, and the server keeps the score in
an append-only ledger that ranks teams and players at the end.

## Stack

| Layer | Technology |
| --- | --- |
| Client | React 19, Vite 7, Tailwind CSS 4, shadcn/ui + Radix, wouter, TanStack Query |
| API | Cloudflare Worker + tRPC 11 (`worker/`) — same procedure names and payloads as the legacy Express API |
| Data | Supabase PostgreSQL 17 with Row Level Security, `sq_*` atomic gameplay functions |
| Identity | Supabase Auth (JWT), with an `auth.users` → `profiles` trigger |
| Storage | Supabase Storage buckets (`story-artwork`, `card-images`, `puzzle-images`, `avatars`) |
| Realtime | Cloudflare Durable Object per room (`RoomCoordinator`); Supabase Realtime publication available for reads |
| Legacy (kept until acceptance) | Express 4 + tRPC + Drizzle + MySQL + Manus OAuth (`server/`, `drizzle/`) |
| Tests | Vitest 2, PGlite-backed migration/RLS suite, Worker API regressions |
| CI/CD | GitHub Actions; Worker deployment via Wrangler |

> **Migration status.** The backend has been ported to **Cloudflare Workers +
> Supabase**; the SPA is unchanged because the tRPC contract is identical.
> PostgreSQL, RLS, storage buckets, the realtime publication and the atomic
> gameplay functions are **deployed and executed on a live Supabase project**,
> and H1/H3 are verified there. The Cloudflare **deployment is still blocked on
> `CLOUDFLARE_API_TOKEN`**, so no live two-player acceptance run has happened
> yet. Read [docs/ARCHITECTURE_MIGRATION.md](docs/ARCHITECTURE_MIGRATION.md) for
> the matrix and [PROJECT_SETUP_REPORT.md](PROJECT_SETUP_REPORT.md) for exact
> statuses. The legacy backend is intentionally untouched until acceptance.

## Quick start

### New architecture (Worker + Supabase)

```bash
pnpm install                     # pnpm 10, Node >= 20.19
pnpm build:static                # build the SPA to dist/public
pnpm worker:dry-run              # bundle the Worker for workerd (no credentials)

cp .env.example .env             # then fill SUPABASE_* (service role is server-only)
pnpm worker:dev                  # http://127.0.0.1:8787
```

For local `vite dev` (no Worker in front), set `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` so `/api/config` is served by the dev plugin.

### Safe local game trial (no credentials)

The full browser trial uses the real Worker, Durable Object, PostgreSQL migrations,
and an isolated in-memory PGlite database. It needs no `.env`, Supabase project,
production database, or Cloudflare account:

```bash
pnpm install
pnpm browser:install       # one-time Chromium download
pnpm browser:accept        # starts and stops its own isolated game stack
```

The local stack's SQL inspection endpoint is disabled unless the acceptance
runner supplies a fresh, private per-run token. Never reuse this test harness
with production credentials or expose a manually started stack as a public service.

Deployment, secrets and rollback: [docs/DEPLOYMENT_ROLLBACK.md](docs/DEPLOYMENT_ROLLBACK.md).
API reference: [docs/WORKER_API.md](docs/WORKER_API.md).

### Legacy backend (still runnable)

```bash
cp .env.example .env    # then fill DATABASE_URL and the MANUS_* values
pnpm db:migrate         # create the schema in your MySQL database
pnpm dev                # http://localhost:3000
```

Requirements for the legacy runtime:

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
| `pnpm check` | `tsc --noEmit` for the SPA/server/worker contract, then `tsc -p worker/tsconfig.json` for the Workers platform code |
| `pnpm lint` | ESLint 9 flat config |
| `pnpm test` | Vitest unit tests (skips DB integration tests without `TEST_DATABASE_URL`) |
| `pnpm test:integration` | Only the opt-in gameplay database suite |
| `pnpm db:migrate` | Apply checked-in Drizzle migrations |
| `pnpm db:generate` | Generate a migration from `drizzle/schema.ts` |
| `pnpm db:check` | Verify the migration journal/snapshot chain |
| `pnpm db:verify` | Execute the Supabase migrations and RLS checks in-process (PGlite) |
| `pnpm cf:verify` | Run the Pages Function, SPA fallback, headers and 503 path on the local Workers runtime (no credentials needed) |
| `pnpm cf:preflight` | Read-only check of `CLOUDFLARE_API_TOKEN`: account, Pages project and permissions |
| `pnpm worker:dev` | Worker + Durable Object + SPA assets on the local Workers runtime (port 8787) |
| `pnpm worker:dry-run` | Bundle the Worker for workerd and validate the Durable Object migration (no credentials) |
| `pnpm browser:install` | Download Playwright Chromium for the isolated local acceptance run |
| `pnpm browser:accept` | Run the full two-team browser game trial on disposable local PGlite (no production credentials) |
| `pnpm worker:deploy` | Deploy the Worker (requires `CLOUDFLARE_API_TOKEN`) |
| `pnpm dev:static` / `pnpm build:static` | Static client only (no API) |

## Mobile platform status

This checkout currently ships a responsive web SPA only. It has no Capacitor
configuration, Android Gradle project, or Xcode/iOS project, so it is **not yet
a native Android or iOS release build**. The client currently derives its API,
Supabase configuration, authentication callbacks, and room WebSocket endpoint
from the web origin. Before adding a Capacitor wrapper, define and test the
deployed service origin, authentication/deep-link callbacks, and WebSocket
transport for the packaged app; pointing a WebView at its local asset origin
would not by itself connect it to the game's backend.

For a future Android release, add and verify the Capacitor Android project and
its Gradle build before enabling APK/AAB CI. Debug artifacts can be built without
private signing material. Release signing must use a dedicated keystore encoded
in a protected GitHub Actions secret (for example `ANDROID_KEYSTORE_BASE64`) and
password/alias values stored only as GitHub Secrets; never commit a keystore,
password, or signing key. Configure protected branch/environment access and
rotate any signing credentials that may have been exposed. Google Play readiness
requires a successful signed release build and device/store checks.

For iOS, a valid Xcode project and macOS runner are required. The account owner
must configure Apple Developer signing, certificates, provisioning profiles,
and App Store Connect access as protected CI secrets; do not commit those files
or private keys. A successful simulator build is not App Store readiness without
the required Apple signing and release validation.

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

`pnpm test` runs the worker, server, shared, client, and script unit tests and
skips database-backed integration tests unless `TEST_DATABASE_URL` points at an
isolated database. `pnpm db:verify` runs 25
assertions against the Supabase migrations in an in-process PostgreSQL.

## License

[MIT](LICENSE). Replace the copyright holder with the owning legal entity before
any commercial release.
