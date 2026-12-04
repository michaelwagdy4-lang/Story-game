# StoryQuest Master Progress

| Area | Status | Evidence |
|---|---|---|
| Foundation, authentication, roles, theme | VERIFIED | Phase 1 checkpoint `7c3b460d87e8a6e9970694f19560a6a5a2f7a9e8`; existing checks passed |
| Content Studio: stories, stages, cards | VERIFIED | Phase 2 checkpoint `0348adc512e7c9a3b70f98812afb8cfe6569687c` |
| Rooms, teams, join flow, lobby | VERIFIED | Phase 3 checkpoint `1ebe037518de4f497f51f86a18979e9116e18f2b`; CSS regression fixed |
| Live gameplay: sessions, claims, stage progress | TESTED | Phase 4 checkpoint `6e0743d0313a334ce2c226af9f8751851f1181a8`; check/test/build/health passed |
| Phase 5 audit and leaderboard plan | VERIFIED | `PROJECT_COMPLETION_AUDIT.md` and Phase 5 section in `plan.md` |
| Phase 5 score ledger | TESTED | `drizzle/0003_lean_demogoblin.sql`; check/test/build pass |
| Phase 5 live/final leaderboard UI | TESTED | `game.leaderboard`, `game.state.leaderboard`, `GameBoard.tsx`; typecheck/build passed |
| Phase 5 automated verification and ZIP | IMPLEMENTED | check/test/build/health/routes passed; archive and checksum created; database fixture remains open |
| Phase 6 safe database fixture and integration tests | TESTED | `server/gameplay.integration.test.ts`; opt-in `TEST_DATABASE_URL` gate; active claim migration `0004_safe_active_claim_keys.sql`; default suite passes with integration cases skipped when no isolated DB is configured |
| Phase 7 puzzle database foundation | TESTED | `stagePuzzleConfigs`, `puzzlePieces`, and `teamPuzzleDiscoveries`; migration `0005_puzzle_foundation.sql`; `server/puzzle.ts` grid generator and persistence helpers; 4 Puzzle unit tests pass; migration not applied to shared database |
| Phase 8 content publishing validation | TESTED | `server/contentValidation.ts`, protected `content.validateStory`, approval/publish guards, Content Studio readiness panel; 5 validation tests pass; no shared database writes |
| Phase 8 Content Studio image upload and responsive forms | TESTED | Added protected `content.uploadImage` storage mutation, local device file selection with preview and size/type validation for story covers and stage artwork, and mobile-safe modal/form styling; check/test/build pass |
| Phase 8 Puzzle configuration editor | TESTED | `content.getPuzzleConfig`/`content.savePuzzleConfig`, atomic config-plus-piece regeneration, Arabic RTL form in Content Studio; full check/test/build/Drizzle checks pass; isolated DB/UI runtime evidence remains open |
| Phase 8 isolated Puzzle database verification | IMPLEMENTED | Added gated integration coverage for 3×4 creation, 2×2 regeneration, persisted piece geometry, and invalid dimensions; execution is blocked until a safe `TEST_DATABASE_URL` is provided |
| Phase 8 server-selected Puzzle discovery on placement | TESTED | `placeCard` selects the next undiscovered piece, records `teamPuzzleDiscoveries` with idempotency, returns the piece, and `game.state` exposes team-scoped discoveries; integration assertions added, isolated DB execution remains open |
| Phase 8 Puzzle schema compatibility guard | TESTED | Missing Puzzle tables no longer crash Content Studio or gameplay reads; approval/configuration returns an actionable migration message; check/test pass |

## Status definitions

`NOT STARTED` means no implementation has begun. `IN PROGRESS` means active work exists but is not stable. `IMPLEMENTED` means source behavior is present. `TESTED` means relevant automated checks passed. `VERIFIED` means the behavior and delivery evidence are complete for the area.


## GitHub integration and staged publication (2026-12-01)

| Area | Status | Evidence |
|---|---|---|
| Manus/GitHub tree audit | VERIFIED | `docs/MANUS_INTEGRATION.md`; 149 common files, 55 GitHub-only files, 2 local-only superseded migrations; no blind overwrite |
| GitHub staged migration branch | IMPLEMENTED | `integration/manus-staged-migration` created from fresh `main` at `09f9bcaa7e8d60ff996398c609c434a59649686e` |
| Worker/Supabase/Durable Object migration candidate | TESTED | `pnpm check`, `pnpm db:verify` (47/47), `pnpm worker:dry-run`, and `pnpm realtime:verify` passed |
| Realtime two-client local acceptance | TESTED | Workerd/Durable Object harness passed; live authenticated preview multiplayer remains NOT VERIFIED |
| Cloudflare Pages proxy layer | TESTED | `pnpm cf:verify` passed 19/19 locally; no Pages/Worker deployment performed |
| Cloudflare account access | IMPLEMENTED | Read-only connector account inventory succeeded for account `671eaa38da26e52364be52b41f1bb179`; deployment target/secrets still require explicit configuration |
| GitHub PR publication | IN PROGRESS | Branch and integration record prepared; checks and authenticated push/PR creation remain |
| Cloudflare/Supabase publication | NOT VERIFIED | No production runtime/database cutover; preview credentials, auth acceptance, and deployment approval remain required |

The active published Manus site and its database remain authoritative during review. See `docs/MANUS_INTEGRATION.md` for the full boundary and status definitions.
