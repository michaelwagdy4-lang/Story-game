# StoryQuest — Project Audit

Audit date: 2026-11-30
Source: `archive/StoryQuest_PuzzleSchemaGuard_de6f01c.zip` (preserved unmodified)
Repository: `michaelwagdy4-lang/Story-game-`

## 1. Method

The archive was extracted into the repository root, dependencies were installed
from the committed lockfile, and the existing checks were executed before any
change. Findings below are either command output or direct code reading; nothing
in this document is inferred from a project description.

| Check | Command | Result before changes |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | ok (pnpm 10.18.0, Node 24.22.1; engines require Node >= 20.19) |
| Typecheck | `pnpm check` (`tsc --noEmit`) | pass |
| Tests | `pnpm test` | 17 passed, 3 skipped (need `TEST_DATABASE_URL`) |
| Build | `pnpm build` | pass — client 533 kB JS / 161 kB CSS, server bundle 118 kB |
| Lint | none configured | not applicable (now added) |
| Migrations | `drizzle-kit check` | **inconsistent** — see H2 |

## 2. Stack inventory

| Area | Reality |
| --- | --- |
| Frontend | React 19.2, Vite 7.3, TypeScript 5.9, Tailwind CSS 4.1, shadcn/ui on Radix, wouter 3.3 (patched), TanStack Query 5.90, framer-motion |
| Backend | Express 4.22 + tRPC 11.25 (single Node process), superjson transport |
| Language | TypeScript everywhere (client, server, shared); hand-written CSS layer in `client/src/index.css` (54 kB) |
| Data | Drizzle ORM 0.45 + `mysql2` → MySQL/MariaDB. 15 tables, 5 migrations |
| Auth | Manus OAuth (authorization-code + HS256 session cookie via `jose`); guest players use a client-held random session token whose SHA-256 hash is stored |
| Realtime | None. tRPC polling: 2.5 s on the game board and room lobby, 5 s on the room list |
| Storage | Manus Forge presigned S3 uploads (`server/storage.ts`), served through `/manus-storage/*` |
| AI/media helpers | `server/_core/llm.ts`, `imageGeneration.ts`, `map.ts`, `voiceTranscription.ts`, `AIChatBox` — template surface, not used by game logic |
| Admin dashboard | `/workspace/content` (Content Studio, 61 kB page) and `/workspace/rooms` (Room Studio) |
| Assets | No bundled image/font/sound files. Typography loads Cairo + DM Sans from Google Fonts; logo is a `dummyimage.com` URL in `app.config.ts` |
| Config | `vite.config.ts`, `drizzle.config.ts`, `vitest.config.ts`, `Dockerfile`, `pnpm-workspace.yaml`, `.prettierrc` |
| Supabase | Absent |
| Cloudflare | Absent |

## 3. Verified working capabilities

- Story/stage/card CRUD with audit events, role-gated (`super_admin`, `content_admin`).
- Publishing pipeline `draft → under_review → approved → published → archived`
  with server-side validation (`server/contentValidation.ts`): contiguous stage
  order, required artwork, playable cards, distractors, puzzle capacity.
- Puzzle grid configuration with atomic regeneration of piece geometry.
- Room creation with generated code, team seeding, optional room password, and
  lobby join with capacity checks and least-loaded team assignment.
- Session activation (all stages × all teams progress rows), guest reconnection
  by session hash, ready/start/activate host controls.
- Shared deck with one active claim per team and per card, enforced by unique
  indexes and mapped to a `CONFLICT` response.
- Correct/distractor validation on the server, team-scoped puzzle discovery with
  idempotency keys, append-only `scoreLedger`, live and final leaderboards with
  deterministic tie-breaking.
- Responsive Arabic RTL UI across landing, studio, lobby, join and game board.

## 4. Findings

### High

**H1 — Card answers are sent to players before they answer.**
`game.drawCard` returns the whole card row (`server/routers.ts`, `drawCard`
handlers) and `game.state` returns `activeTeamClaims[].card`, both built from
`workspace.cards`. Those rows include `answer`, `educationalExplanation` and
`detail`. The UI only renders `title`/`body`/`biblicalReference`
(`client/src/pages/GameBoard.tsx`), so the secret is not visible on screen — but
it is present in the tRPC JSON payload and readable in DevTools. Placement is
validated by `card.stageId` + `isDistractor`, so a player reading the payload can
identify correct cards with certainty. Fix: project a player-safe card shape
(`id, title, body, biblicalReference, cardType, difficulty, stageId, isDistractor`)
in every player-facing response. Not fixed in this pass because it changes the
response contract used by the board; see MISSING_FEATURES.md.

**H2 — Migrations `0004` and `0005` were never applied by `db:migrate`.**
`drizzle/0004_safe_active_claim_keys.sql` and `drizzle/0005_puzzle_foundation.sql`
existed, but `drizzle/meta/_journal.json` listed only `0000`–`0003` and there were
no matching snapshots. `drizzle-kit migrate` therefore skipped the puzzle tables
and the active-claim unique keys, while `server/db.ts` only degraded gracefully
for *reads*. **Fixed**: the two files are superseded by the generated, journaled
migration `drizzle/0004_puzzle_and_claim_keys.sql` (identical DDL, verified by
`drizzle-kit check` and a clean `drizzle-kit generate`). The originals are kept in
`drizzle/legacy-manual/` for reference.

**H3 — Score and progress mutations are not atomic.**
`placeCard` reads the claim, then writes the ledger, the claim status, the team
progress and the player aggregate as separate statements, and increments use
read-then-write values (`progress.correctCards + 1`). Two concurrent requests can
pass the `status === "claimed"` check before either update lands, producing a
duplicate ledger entry attempt (blocked by the idempotency key) but a double
progress increment (not blocked). Fix: wrap in a transaction with
`SELECT … FOR UPDATE` on the claim, or make the update conditional on
`status = 'claimed'` and check `affectedRows`.

### Medium

**M1 — Room passwords use unsalted SHA-256.** `hashGuest()` in
`server/routers.ts` hashes both guest tokens and room passwords with a single
SHA-256. Guest tokens are high-entropy so that is acceptable; human room
passwords are not. Use `scrypt`/`argon2id` with a per-room salt.

**M2 — Session cookie is `SameSite=None`.** `server/_core/cookies.ts` returns
`{ httpOnly: true, path: "/", sameSite: "none", secure: true }` to support the
platform preview iframe. On a first-party production domain this weakens CSRF
defence for cookie-authenticated admin mutations (guest mutations carry the token
in the body, so they are unaffected). Express has no `helmet`, no CSRF token and
no rate limiting.

**M3 — Request body limits are large.** `express.json({ limit: "50mb" })` and a
14 MB base64 upload bound (`content.uploadImage`) mean an authenticated content
admin can push large payloads; an unauthenticated attacker can still open 50 MB
bodies against public procedures. Lower to ~1 MB for tRPC routes and keep a
separate, authenticated upload route.

**M4 — No realtime transport.** The board polls every 2.5 s. Correct but costly:
each poll runs lobby, session, progress, claims, puzzle discovery and ledger
queries, and `buildLeaderboard` re-reads the lobby. A 20-player room performs
roughly 8 polls per second per room.

**M5 — Publishing/approval and role administration have no UI for user
management.** `foundation.roleDirectory` is read-only and no procedure assigns a
role. Promotion currently requires a manual database update (or the
`OWNER_OPEN_ID` bootstrap).

**M6 — No automated coverage for the game state machine.** Unit tests cover
puzzle geometry, content validation, auth/logout and platform binding. Draw /
place / return / scoring are covered only by the 3 integration tests that skip
without `TEST_DATABASE_URL`, so CI proves nothing about gameplay.

### Low

- `client/src/pages/ComponentShowcase.tsx`, `components/AIChatBox.tsx`,
  `components/Map.tsx`, `components/ManusDialog.tsx` are template leftovers that
  ship in the bundle but are not routed.
- `app.config.ts` points the logo at `dummyimage.com`.
- `client/public/__manus__/debug-collector.js` (28 kB) is injected in development
  only; it is platform tooling, kept as-is.
- No `robots.txt`, no social/SEO metadata, no favicon.
- `drizzle/migrations/.gitkeep` is an empty directory kept by the template.

## 5. Supabase and Cloudflare readiness at import time

- **Supabase: none.** No Postgres dialect, no `@supabase/*` dependency, no RLS, no
  buckets. The schema is MySQL-specific (`mysqlEnum`, `onUpdateNow`, `int`
  autoincrement). Authentication is the Manus OAuth SDK, not Supabase Auth.
- **Cloudflare: none.** No `wrangler` configuration, no Pages project, no
  Functions, no CI.
- The app cannot run unchanged on Cloudflare Workers: it depends on a long-lived
  Node process, `mysql2` TCP connections and the Manus OAuth/storage HTTP APIs.

## 6. Changes made during this audit pass

See [CHANGELOG.md](CHANGELOG.md). Summary: migration chain repaired, lint and CI
added, four unused imports removed, `vite.config.ts.bak` deleted, documentation
written, `.env.example`/LICENSE/CONTRIBUTING/CHANGELOG added, Supabase target
schema and verification harness added, Cloudflare Pages configuration added.
No game logic, UI, endpoint or style was changed.
