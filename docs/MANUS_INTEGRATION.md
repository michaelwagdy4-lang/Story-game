# Manus Integration Record

Date: 2026-12-01
Repository: `https://github.com/michaelwagdy4-lang/Story-game-`
Integration branch: `integration/manus-staged-migration`

## Scope and safety decision

This branch records the comparison between the canonical Manus StoryQuest project and the freshly checked GitHub repository. It does **not** switch the published Manus site, shared production database, or production runtime. The current Manus Express/MySQL/Manus runtime remains authoritative while the Cloudflare Workers/Supabase/Durable Objects implementation is reviewed as a staged migration candidate.

The pre-integration Manus source was preserved at `/home/ubuntu/storyquest/backups/StoryQuest_pre_github_integration_20261201.zip` with SHA-256 `e5030b2bf08a7644b8ca1aaa8d6ec47be76164235aa1f83cecf79c575abde642`.

## Revisions and tree audit

| Source | Revision | State |
|---|---|---|
| Canonical Manus project | `488fc1db21a7cce11871666b8aaffd8d310426b9` | clean except pre-existing untracked `backups/` |
| GitHub `main` at audit time | `09f9bcaa7e8d60ff996398c609c434a59649686e` | clean; latest CI run `46431001565` passed |

The comparison found:

- 149 common tracked files.
- 55 GitHub-only tracked files, including Worker, Durable Object, Supabase, Pages, CI, realtime, and migration documentation.
- 2 local-only tracked files: the superseded manual migrations `drizzle/0004_safe_active_claim_keys.sql` and `drizzle/0005_puzzle_foundation.sql`.
- 22 common files with content differences.

No overlapping Manus source files were blindly copied. GitHub `main` already contains the newer compatible work for local image uploads, Puzzle configuration and schema compatibility, leaderboard/scoring, navigation, authentication boundaries, Durable Object realtime, and the repaired journaled migration chain. The two superseded local migrations are already preserved in GitHub under `drizzle/legacy-manual/`, while the active generated migration is `drizzle/0004_puzzle_and_claim_keys.sql`.

## Architecture status

### Active today: Manus runtime

The published site at `https://storyquest-zbczuiup.manus.space` remains on the existing React/Vite + Express + tRPC + Drizzle/MySQL-compatible database + Manus OAuth/storage runtime. It is intentionally not cut over by this PR.

### Staged migration candidate: GitHub target runtime

GitHub contains the migration path composed of:

- Cloudflare Worker API in `worker/`.
- Supabase PostgreSQL/Auth/Storage/RLS migrations in `supabase/migrations/`.
- Durable Object room coordination in `worker/room.ts`.
- Shared realtime protocol and client channel in `shared/realtime.ts` and `client/src/lib/roomChannel.ts`.
- Cloudflare Pages proxy in `functions/api/[[path]].ts`.
- CI and manual Pages deployment workflows in `.github/workflows/`.
- Legacy `server/`, `drizzle/`, and Manus helpers retained for rollback and staged acceptance.

The migration candidate must not become authoritative until preview authentication, storage, database access, browser gameplay, and two-client multiplayer behavior are demonstrated against the intended deployment.

## Fresh validation evidence

Executed from the clean GitHub checkout before this branch was created:

| Check | Result | Meaning |
|---|---|---|
| `pnpm install --frozen-lockfile` | passed | Dependencies are reproducible from the lockfile. |
| `pnpm lint` | passed | No lint errors. |
| `pnpm check` | passed | SPA/server and Worker TypeScript contracts compile. |
| `pnpm db:check` | passed | Drizzle migration chain is consistent. |
| `pnpm db:verify` | 47 checks passed | In-process schema/RLS/atomic gameplay/security assertions pass; not a live cutover. |
| `pnpm test` | 8 files, 43 passed, 3 DB-dependent skipped | Automated unit/API/realtime tests pass; isolated DB cases remain gated. |
| `pnpm build` | passed | Production SPA and server bundles build; normal Vite warnings remain. |
| `pnpm worker:dry-run` | passed | Worker bundle contains 13 assets, `ROOM_COORDINATOR`, `ASSETS`, and Durable Object migration `v1`. |
| `pnpm realtime:verify` | passed | Two-client workerd/Durable Object acceptance harness passed its documented checks. |
| `pnpm cf:verify` | 19/19 passed | Pages proxy, SPA fallback, headers, cookies, cache, and missing-origin behavior pass locally. |

Status vocabulary is deliberate:

- **IMPLEMENTED** means source/configuration exists.
- **TESTED** means the relevant automated or local runtime check passed.
- **VERIFIED** is reserved for behavior with the appropriate live database, authentication, browser/UI, or deployment evidence. Local tests do not by themselves make production multiplayer or Cloudflare publication VERIFIED.

## Deployment and credential boundary

The Cloudflare connector is authenticated and read-only account inventory is available for account `671eaa38da26e52364be52b41f1bb179` (`Michaelwagdy4@gmail.com's Account`). This branch has not deployed a Worker, Pages project, DNS record, or database migration.

The current shell environment still has no project deployment secrets or runtime values for Cloudflare, Supabase, API origin, or an isolated `TEST_DATABASE_URL`. No secret is committed here. Before any deployment attempt, the remaining required facts must be supplied through the appropriate secret stores and verified without printing values:

1. The target Cloudflare Pages project and API origin.
2. Worker secrets for the intended Supabase project (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` as required by the deployment design).
3. Preview authentication/test-user access.
4. An isolated `TEST_DATABASE_URL` if database integration tests are to run.
5. Explicit approval for preview or production deployment and any database cutover.

Until those conditions and browser acceptance evidence exist, Cloudflare/Supabase publication is **READY TO PREPARE but NOT VERIFIED**, not complete. The existing Manus publication remains the rollback-safe active site.

## Preserved gameplay invariants

The integration keeps the server-authoritative rules under review: a card cannot be concurrently claimed by two players, an active claim remains unavailable until returned or placed, and an incorrect placement returns the card to the deck, applies the configured penalty, and reveals no Puzzle piece. The migration candidate includes automated atomic/idempotency checks, but live two-client behavior is not claimed verified until executed on the intended preview deployment.
