# StoryQuest — Project Setup Report

Date: 2026-11-30
Repository: `https://github.com/michaelwagdy4-lang/Story-game-`
Source archive: `archive/StoryQuest_PuzzleSchemaGuard_de6f01c.zip` (unmodified)

## Executive summary

The uploaded archive was a working StoryQuest application built on a different
stack than the brief assumed: **React 19 + Vite + Express + tRPC + Drizzle over
MySQL**, with identity and media supplied by the Manus platform. It was not a
Supabase or Cloudflare project.

The repository is now organized, documented, linted, CI-gated and verified: the
production build succeeds, 17 unit tests pass, the built server boots and answers,
the Drizzle migration chain is consistent, and a new Supabase PostgreSQL schema
with Row Level Security, storage buckets and a realtime publication is written and
executed against a real Postgres engine with 25 passing assertions.

The application **runtime was deliberately not rewritten**. Swapping MySQL for
Supabase Postgres, Manus OAuth for Supabase Auth and Manus storage for Supabase
Storage is a multi-step port that cannot be completed or honestly verified in one
pass without a Supabase project, credentials and a full regression run. Doing it
blind would have broken working gameplay. That work is specified, ordered and
blocked on the decisions and credentials listed at the end.

## Deliverable status

| # | Deliverable | Status |
| --- | --- | --- |
| 1 | Complete repository structure | COMPLETED |
| 2 | GitHub repository URL | COMPLETED (committed; push result reported in chat) |
| 3 | Supabase configuration status | CONFIGURED BUT NOT TESTED — schema, RLS, storage, realtime SQL exists and is executed in-process; no Supabase project is linked (credentials required) |
| 4 | Database schema and migration files | COMPLETED for the runtime (MySQL/Drizzle, repaired chain) and for the Supabase target (4 verified PostgreSQL migrations) |
| 5 | RLS and security policy status | CONFIGURED BUT NOT TESTED on a live project; 25 automated policy assertions pass in-process |
| 6 | Storage configuration | CONFIGURED BUT NOT TESTED — 4 buckets + policies in SQL; runtime still uses Manus S3 presign |
| 7 | Realtime configuration | CONFIGURED BUT NOT TESTED — publication + replica identity in SQL; runtime still polls every 2.5 s |
| 8 | Cloudflare deployment configuration | CONFIGURED AND LOCALLY VERIFIED — `wrangler.jsonc`, SPA fallback, security headers, `/api/*` proxy Function, manual deploy workflow, preflight script; the Function and the whole Pages layer were executed on workerd. The **deployment** is BLOCKED — CREDENTIALS REQUIRED (no Cloudflare token was reachable from this session) |
| 9 | GitHub Actions status | COMPLETED — workflows pushed to `main`; CI now also runs the Pages-layer test. No run has been observed on GitHub from here |
| 10 | Environment variables checklist | COMPLETED — `.env.example`, grouped and annotated |
| 11 | Production build results | COMPLETED — client 533 kB JS / 161 kB CSS, server 118 kB; server booted and answered |
| 12 | Test results | COMPLETED — see verification log |
| 13 | Missing credentials and permissions | BLOCKED — CREDENTIALS REQUIRED / BLOCKED — PERMISSION REQUIRED (below) |
| 14 | Remaining incomplete features | NOT IMPLEMENTED — itemized in [MISSING_FEATURES.md](MISSING_FEATURES.md) |
| 15 | Exact steps required from you | Listed at the end |

No deliverable is in the **FAILED** state.

## Verification log

Every line below was executed in this session on the extracted project.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | pass (pnpm 10.18.0) |
| `pnpm lint` (ESLint 9 flat config) | pass, 0 problems |
| `pnpm check` (`tsc --noEmit`) | pass |
| `pnpm db:check` (`drizzle-kit check`) | `Everything's fine 🐶🔥` |
| `pnpm db:verify` (Supabase migrations + RLS in PGlite) | 25 checks passed |
| `pnpm test` (Vitest) | 17 passed, 3 skipped (require `TEST_DATABASE_URL`) |
| `pnpm build` | pass |
| `PORT=3111 node dist/index.js` | `{"status":"ok"}` on `/api/health`, `/` 200 `text/html`, `/play/ABC123/1` 200 (SPA fallback), `/api/platform/config.js` returns only the 4 whitelisted values |
| `wrangler pages functions build` | pass — `functions/api/[[path]].ts` compiles for the Workers runtime |
| `pnpm cf:verify` (Pages layer on workerd) | 19/19 checks passed — proxy, forwarding headers, `no-store`, security headers, `Set-Cookie`, POST body/cookies, SPA fallback, immutable assets, missing-`API_ORIGIN` 503 |
| `pnpm cf:preflight` (no token) | exits 1 with `CLOUDFLARE_API_TOKEN is not set in this environment` |

Not executed, and why:

- **MySQL migrations applied to a database** — no MySQL server, Docker or root
  access in this environment. Consistency is proven offline (`drizzle-kit check`,
  a clean `drizzle-kit generate`); application is unverified here.
- **Gameplay integration tests** — skipped without an isolated `TEST_DATABASE_URL`.
- **Sign-in, uploads, lobby and gameplay in a browser** — require Manus
  credentials and a database.
- **Supabase project, RLS on a live instance, storage, realtime** — require a
  Supabase project and keys.
- **Cloudflare Pages deploy, DNS, TLS** — the Pages Function, SPA fallback,
  security headers and the missing-`API_ORIGIN` path were executed locally on
  workerd; the deploy itself needs account access, which this session did not
  have. Nothing was deployed and no DNS or TLS setting was touched.
- **RLS policies against a Supabase instance** — the migrations were executed on a
  plain PostgreSQL with `auth`/`storage`/publication stubs, not on Supabase
  itself.

## What changed in the repository

1. **Repository layout.** Source archive preserved under `archive/`; application
   source, docs, migrations, Supabase schema, scripts and Cloudflare files
   separated; `vite.config.ts.bak` deleted.
2. **Migration repair (H2).** `drizzle/0004_safe_active_claim_keys.sql` and
   `0005_puzzle_foundation.sql` existed but were absent from the journal, so
   `pnpm db:migrate` never applied them. They are replaced by the generated,
   journaled `drizzle/0004_puzzle_and_claim_keys.sql` with a snapshot; originals
   kept in `drizzle/legacy-manual/` for reference. `server/db.ts` now points users
   at `pnpm db:migrate`.
3. **Tooling.** ESLint 9 flat config, `lint`/`db:check`/`db:verify`/
   `test:integration` scripts, `engines`, repository metadata.
4. **Repository hygiene.** `.env.example` (all variables, no values),
   `.gitignore` hardened, `README.md` rewritten, `CONTRIBUTING.md`,
   `CHANGELOG.md`, `LICENSE` (MIT, as already declared in `package.json`).
5. **CI.** `.github/workflows/ci.yml` runs install → lint → typecheck → migration
   check → Supabase schema verification → tests → build. A separate
   `workflow_dispatch`-only workflow publishes to Cloudflare Pages.
6. **Supabase target backend.** `supabase/migrations/*` — 15 tables with keys,
   indexes and checks; `updated_at`, profile-provisioning, role-escalation and
   publication triggers; RLS on every table with least-privilege grants; 4 storage
   buckets; realtime publication. Verified by `scripts/verify-supabase-schema.mjs`.
7. **Cloudflare.** `wrangler.jsonc`, `client/public/_redirects`,
   `client/public/_headers`, `functions/api/[[path]].ts`, deploy workflow.
8. **Minor source fixes.** Removed 4 unused imports/state flagged by lint and a
   stale error message string. No endpoint, game rule, style or layout changed.

## Risks and known defects (unresolved)

| ID | Issue | Severity | Status |
| --- | --- | --- | --- |
| H1 | `game.drawCard` / `game.state` return the full card row, including `answer` and `educationalExplanation`, to players | High (information disclosure) | NOT FIXED — changes the player response contract; fix is one projection helper |
| H3 | `placeCard` scoring/progress is read-then-write across several statements; concurrent requests can double-increment progress | High (data integrity) | NOT FIXED — needs a transaction with row locking |
| M1 | Room passwords hashed with unsalted SHA-256 | Medium | NOT FIXED |
| M2 | Session cookie `SameSite=None`; no CSRF token, no rate limiting, no helmet | Medium | NOT FIXED |
| M3 | 50 MB JSON body limit on all routes | Medium | NOT FIXED |
| M4 | Realtime is 2.5 s polling | Medium | NOT IMPLEMENTED (Supabase publication prepared) |
| M5 | No user/role administration | Medium | NOT IMPLEMENTED |
| M6 | No automated coverage of draw/place/score without a test database | Medium | NOT IMPLEMENTED |

I did not silently patch H1/H3: both change behaviour of the live game path and
deserve a reviewable change with regression coverage.

## Cloudflare access check (2026-11-30)

You reported that a Cloudflare API token has been provided. This session could
not find it, so **no authenticated Cloudflare call succeeded**. What was actually
tried:

| Attempt | Result |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` in the process environment | unset (also checked `CF_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PAGES_PROJECT`, `API_ORIGIN`) |
| Secret files in the workspace (`.env*`, `.dev.vars*`, `*cloudflare*`) | none exist; only `.env.example`, which has empty placeholders |
| Connected Cloudflare app (`cloudflare_cardol-cueva`), `GET /accounts` | HTTP 400, code 6003/6111 — the integration's own credential is rejected as an invalid `Authorization` header |
| Connected Cloudflare app, `GET /zones` | HTTP 200 but **zero zones** visible |
| `pnpm cf:preflight` | exits 1, `CLOUDFLARE_API_TOKEN is not set` |
| `wrangler pages deploy` with a deliberately fake token | HTTP 400 `Invalid format for Authorization header` — i.e. the command line and config are accepted, only credentials are missing |

Therefore the following could **not** be retrieved, and are not guessed anywhere in
this repository: account ID, Pages projects, Workers scripts, zones/domains, and
existing deployment configuration. A token pasted in chat is not a credential
store, and one saved under a *site's* Secrets reaches only that published site, so
nothing was written into the repo, `.env`, or a workflow file.

To unblock, add the token once under **Settings → Project settings → Secrets** (or
GitHub → Settings → Secrets and variables → Actions → `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`, plus the variable `CLOUDFLARE_PAGES_PROJECT`), then send a
message — the secret reaches my commands on the next turn. `pnpm cf:preflight`
then reports the account, the project and the permissions, and identifies the
missing ones by name.

## Blocked on you

### BLOCKED — CREDENTIALS REQUIRED

1. `DATABASE_URL` for a production/preview MySQL database, and `MANUS_JWT_SECRET`
   (`openssl rand -hex 32`).
2. Manus values: `MANUS_PROJECT_ID`, `MANUS_OAUTH_API_URL`, `MANUS_OAUTH_PORTAL_URL`,
   `MANUS_API_URL`, `MANUS_API_KEY`, `MANUS_API_BROWSER_KEY` (the last two public
   ones are needed at build time).
3. For the Supabase track: project URL, anon key, service role key, database URL.
4. Optional: an isolated `TEST_DATABASE_URL` so the gameplay integration suite can
   run in CI.

Provide these through the hosting provider's environment/secret store and the
repository's GitHub secrets — not as files in the repo. (Nothing here is read from
the chat by the code.)

### BLOCKED — PERMISSION REQUIRED

1. Cloudflare: make the API token reachable (Project settings → Secrets, or the
   two GitHub secrets above) and set the variable `CLOUDFLARE_PAGES_PROJECT` plus
   the Pages project variable `API_ORIGIN`. Minimum scopes: Account → Cloudflare
   Pages → Edit, Account → Account Settings → Read, limited to the StoryQuest
   account (see DEPLOYMENT_PLAN.md §4.3). The Pages project itself must be
   created once, because CI cannot create it.
2. DNS/SSL changes for a custom domain.
3. Approval before any production deploy or destructive migration.

## Exact steps required from you

1. Decide the deployment target for the API: a Node host (fastest, matches today's
   code) or a Workers/Supabase rewrite (larger, removes the Manus dependency).
2. Add the MySQL, Manus and Cloudflare values above to the API host and GitHub.
3. Run `.github/workflows/deploy-cloudflare-pages.yml` with `environment: preview`,
   open the preview URL, and confirm: page renders, `/api/health` returns ok,
   sign-in works, a room can be created and joined.
4. Approve the prompt fixes H1 (player-safe card payload) and H3 (transactional
   placement) so they can be implemented and tested.
5. For Supabase: create the project (or authorise it), then approve the ordered
   cutover in [MISSING_FEATURES.md](MISSING_FEATURES.md) §6.
6. Confirm the legal owner to put in `LICENSE` (currently "StoryQuest
   contributors", MIT as declared in `package.json`).

## Honest bottom line

The repository is clean, documented, reproducible and green on every check that
can run without external services. The game itself was not regressed, and its
migration bug was fixed. Supabase is **prepared and SQL-verified, not live** and
needs a code-level cutover. Cloudflare is further along: its Pages layer is
**executed and passing on the real Workers runtime**, its configuration and deploy
workflow are complete, and only account access stands between that and a first
preview deployment. Nothing was deployed, and no DNS record was changed.

---

## Strategic architecture migration (2026-11-30)

The backend was ported from **Express + tRPC + Drizzle + MySQL + Manus** to
**Cloudflare Workers + Supabase (PostgreSQL, Auth, Storage, RLS) + Durable
Objects**. The React 19 SPA is unchanged: the Worker keeps the identical tRPC
procedure names and payloads, and `client/src/lib/trpc.ts` now takes its types
from `worker/router.ts`, so any contract drift is a compile error.

Live Supabase project: `zlcshyehpcybkwtxnacm` ("Story-game-", PostgreSQL 17,
eu-west-1). Current state, read back from the project: **15 tables, 15 with RLS,
28 policies, 18 public functions, 4 storage buckets, 8 realtime tables**.

### Deliverables

| # | Deliverable | Status |
| --- | --- | --- |
| 1 | Architecture diagram | COMPLETED — `docs/ARCHITECTURE_MIGRATION.md` (Mermaid target architecture) |
| 2 | Old-to-new migration matrix | COMPLETED — API procedures, database tables, dependencies, business rules |
| 3 | Database schema and migrations | COMPLETED — 5 versioned SQL migrations; 4 applied in full to the live project, storage **policies** blocked (see below) |
| 4 | Worker API documentation | COMPLETED — `docs/WORKER_API.md` (endpoints, roles, procedures, error contract, realtime protocol) |
| 5 | Durable Objects implementation | COMPLETED — `worker/room.ts`: presence, ready, host-only start, countdown alarm, reconnect, host recovery; bundles with migration `v1`. Live two-client test BLOCKED (no deployment) |
| 6 | Updated frontend integration | COMPLETED — Supabase Auth (`client/src/lib/supabase.ts`, `/login`), same screens and tRPC client. Live sign-in BLOCKED – CREDENTIALS REQUIRED (no test users) |
| 7 | Automated security and regression tests | COMPLETED — H1: 6 DTO tests + 5 API tests + SQL projection checks; H3: idempotency tests in SQL and API layers; all pass |
| 8 | Deployment and rollback guide | COMPLETED — `docs/DEPLOYMENT_ROLLBACK.md` (Supabase apply/verify, Worker secrets, preview, promote, rollback, CI). The **deployment** itself is BLOCKED – CREDENTIALS REQUIRED |
| 9 | Updated README and this report | COMPLETED |
| 10 | Detailed migration report | COMPLETED — this section, plus `docs/ARCHITECTURE_MIGRATION.md` |

### Critical fixes

- **H1 — answer/explanation leakage.** Three independent layers: the SQL
  projection `sq_public_card()` (used by `sq_draw_card`), the DTO allow-list
  `PUBLIC_CARD_FIELDS` in `worker/dto.ts`, and RLS (no `anon`/`authenticated`
  grant on `cards` at all). `game.submitAnswer` still returns the answer and
  explanation **after** submission — the authorised reveal.
- **H3 — duplicate scoring.** `sq_resolve_claim()` is the only scoring path,
  shared by `sq_place_card()` and `sq_submit_answer()`. It takes a per-team
  advisory lock, re-reads the claim inside the lock, returns
  `alreadyProcessed: true` for a replayed claim, and writes every ledger row
  with `ON CONFLICT (idempotency_key) DO NOTHING`. A replay is answered from the
  claim state even after the stage completed, so a late retry never fails or
  scores twice.

### Verification actually executed

| Check | Command | Result |
| --- | --- | --- |
| Migrations, RLS, atomic functions | `pnpm db:verify` | **47/47** checks pass on in-process PostgreSQL |
| Unit + API + regression tests | `pnpm test` | **31 passed, 3 skipped** (34 total; skips need `TEST_DATABASE_URL`) |
| TypeScript | `pnpm check` | SPA/server/worker contract clean; Workers platform config clean |
| Lint | `pnpm lint` | 0 problems |
| SPA build | `pnpm build:static` | ok |
| Worker bundle for workerd | `pnpm worker:dry-run` | ok — 13 assets, 1,764 KiB (318 KiB gzip), `ROOM_COORDINATOR` + `ASSETS` bindings, DO migration accepted |
| Worker runtime (local) | `wrangler dev` | `/api/config` 200; `/api/health` 503 with a deliberately unreachable DB; `/` and `/play/ABC123/1` 200 HTML; `/api/trpc/system.health` 200 (superjson envelope); unknown `/api/*` 404 |
| Live Supabase gameplay | SQL in the hosted project | `sq_join_room`, `sq_activate_room`, `sq_draw_card`, `sq_place_card`, duplicate replay and `sq_submit_answer` all executed successfully |
| Live H1 evidence | hosted `sq_draw_card` | payload contains title/body/question and **no** `answer`/`educationalExplanation` |
| Live H3 evidence | hosted duplicate `sq_place_card` | `alreadyProcessed: true`, score stayed **11**, ledger held exactly one `correct_card` + one `stage_completion` |

All probe rows created for the live checks were deleted afterwards: the project
is back to 0 stories, 0 rooms, 0 ledger rows and 0 profiles, with the schema,
functions, buckets and publication intact.

### Blocked and unverified

| Item | Status | Why |
| --- | --- | --- |
| Cloudflare preview/production deployment | READY BUT NOT EXECUTED | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` are now present in this session; a deploy needs the Supabase secrets on the Worker plus explicit approval. Nothing was published |
| Supabase secrets on the Worker (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`) | BLOCKED – CREDENTIALS REQUIRED | Not present in this session or in `.env.local` (which holds only Cloudflare values), so `wrangler dev` against the real database and any working deployment cannot run yet |
| Real authenticated sign-in (Supabase Auth → Worker JWT → `profiles`) | BLOCKED – CREDENTIALS REQUIRED | No test user exists; creating one needs the project's auth settings/e-mail confirmation |
| Two-player end-to-end game on a deployment | BLOCKED – CREDENTIALS REQUIRED | Depends on the preview deployment above |
| Browser Realtime subscription | CONFIGURED BUT NOT TESTED | Publication is live (8 tables); no authenticated browser session to observe it |
| Storage object RLS policies | BLOCKED – PERMISSION REQUIRED | The management SQL role is not the owner of `storage.objects` (`42501`). Buckets are public and the Worker uploads with the service role, so uploads work server-side |
| RLS enforced against real JWTs | CONFIGURED BUT NOT TESTED | Policies are verified by role simulation in PGlite (28 policies), not by a signed-in browser |
| Legacy backend retirement | NOT IMPLEMENTED (deliberate) | `server/`, `drizzle/`, `mysql2` and the Manus helpers stay until acceptance |
| Cloudflare Pages → Workers cutover of the existing site | NOT IMPLEMENTED | Needs the deployment token; the Pages config is preserved in `wrangler.jsonc` |

**The migration is not claimed complete.** Per the acceptance rule, completion
requires a real Supabase deployment (done), a real Cloudflare preview deployment
(blocked), working authentication (blocked), functional game APIs (done on the
database and locally) and successful real multiplayer tests (blocked).

### What is needed to finish

1. Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_ANON_KEY` as
   Worker secrets, then run `npx wrangler deploy --config wrangler.worker.jsonc`
   for a preview. The Cloudflare token is already available.
2. Create the first administrator:
   `update public.profiles set role = 'super_admin' where email = '…';`
3. Run the acceptance game: two signed-in/guest players in one room, draw,
   place, observe synchronized updates and final results; repeat with two rooms
   in parallel.

---

## Realtime multiplayer: Durable Object → UI (2026-11-30)

### What was already working (inspected, not rebuilt)

The Worker, the tRPC contract, the `sq_*` atomic functions, H1/H3, the
`RoomCoordinator` class and its binding/migration all existed from `fd35bf3`.
`JoinRoom` and `GameBoard` still polled `trpc` every 2.5 s and never opened
`/api/ws/room/:code`, and CI had no `pnpm worker:dry-run` step. Those were the
actual gaps.

### What changed

| Area | Change |
| --- | --- |
| `shared/realtime.ts` | **New.** Protocol v2: zod schema for every client frame, server-event union, `seq` freshness, server-clock offset, deadline maths, presence merge, rate-limit helpers, socket URL |
| `worker/room.ts` | Schema validation + size cap + 40 msg/10 s per socket, host-authorised `start`/`cancel`, one `beginCountdown`, countdown cancel on host/player disconnect or un-ready, single `alarm()` activation via `sq_activate_room`, `hello` snapshot with countdown, presence as room rows ∪ sockets, `seq` on every event, internal `/broadcast` + `/start` |
| `worker/notify.ts` | **New.** `notifyRoom()` after each gameplay mutation, `startRoomCountdown()` for the HTTP host console |
| `worker/router.ts` | Game mutations broadcast `game:update`; `rooms.start` delegates the countdown to the Durable Object (HTTP fallback kept when the binding is absent) |
| `worker/index.ts` | Durable Object reachable **only** on WebSocket upgrade (`426` otherwise); `env` added to the tRPC context |
| `client/src/lib/roomChannel.ts` | **New.** `useRoomChannel`: backoff reconnect, heartbeat, stale timeout, `seq` dedupe, server-clock offset, `gameRevision` |
| `client/src/pages/JoinRoom.tsx` | Wired to the channel: live presence (name/team/ready/host/connected), own ready toggle, host start/cancel, countdown seconds from the server deadline, connection states, single navigation on `room:active` |
| `client/src/pages/GameBoard.tsx` | Wired to the same channel: live indicator + presence count, `gameRevision` refetch of `game.state`, polling only as fallback (15 s live / 2.5 s offline) |
| `.github/workflows/ci.yml` | `pnpm worker:dry-run` and `pnpm realtime:verify` added; lint, check, `db:check`, `db:verify`, test, build, `cf:verify` kept; no deploy step |
| `scripts/verify-realtime.mjs` | **New.** Two-client acceptance on real workerd + Durable Object |
| `shared/realtime.test.ts`, `vitest.config.ts` | Protocol unit tests; `shared/**/*.test.ts` included |

### Protocol (v2)

Client: `ping`, `ready`, `start`, `cancel`, `snapshot`.
Server: `hello`, `presence`, `countdown`, `countdown:cancelled`, `room:status`,
`room:active`, `game:update`, `pong`, `error`.
Every server event carries `v`, `seq`, `serverTime`; the countdown is
`{ endsAt, seconds, startedBy }` in server time.

### Verification actually run

| Check | Result |
| --- | --- |
| `pnpm check` | clean (SPA + server + Worker contract + Worker platform) |
| `pnpm lint` | clean |
| `pnpm test` | 43 passed, 3 skipped (databases-dependent legacy tests) |
| `pnpm realtime:verify` | **28/28** two-client checks on real workerd + Durable Object |
| `pnpm db:verify` | 47/47 |
| `pnpm worker:dry-run` | ok (13 assets, `ROOM_COORDINATOR` + migration `v1`) |

The two-client run proves: forged guest session `403`; foreign room `404`;
internal routes `426` over HTTP; host flag from the server; both players appear
once; ready syncs and cannot be set for another player; non-host start/cancel
`FORBIDDEN`; start blocked until everyone is ready; identical `endsAt` on both
clients; duplicate start replays the same deadline; activation exactly once;
clients cannot inject `game:update`; disconnect updates presence; reconnect
restores authoritative state without duplicates; 60-message flood rate limited.

### Not claimed

* No deployment was made (production needs explicit approval; Supabase secrets
  are also missing).
* The two-client run uses a local PostgREST stand-in, not the live database, so
  "two authenticated players against Supabase" is still **not** executed. The
  harness runs unchanged once the three Supabase secrets exist.
* The UI was typechecked and built, not clicked through in a browser.
