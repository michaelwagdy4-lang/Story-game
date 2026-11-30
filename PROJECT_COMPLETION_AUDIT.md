# StoryQuest Project Completion Audit

## Current architecture

StoryQuest is a React 19/Vite client served by an Express/tRPC backend with Drizzle ORM over a MySQL-compatible managed database. Authentication uses the existing Manus OAuth/session layer. Public guest players are identified by a local guest session token whose hash is stored on `roomPlayers`. The primary route groups are content management, room/lobby management, guest join, and `/play/:code/:playerId` gameplay.

The authoritative gameplay model is currently distributed across `gameRooms`, `roomTeams`, `roomPlayers`, `gameSessions`, `teamStageProgress`, and `cardClaims`. `server/routers.ts` validates room/player/session relationships before draw, return, and place mutations. The current player state is polled through tRPC every 2.5 seconds; there is no competing realtime database.

## Verified capabilities

The repository has working story/stage/card CRUD, publishing gates, room creation, team assignment, lobby readiness, room activation, session initialization, stage progress, shared card claim visibility isolation, correct/wrong card validation, and basic individual/team score display. Phase 4 was committed at `6e0743d0313a334ce2c226af9f8751851f1181a8` and its migration is checked in as `drizzle/0002_nappy_the_hand.sql`.

## Findings

### High

1. **Scores are mutable player aggregates, not an immutable ledger.** `roomPlayers.individualScore` is updated directly in `placeCard`; there is no event record, idempotency key, or authoritative derivation for score history. The configured `completionBonus` is stored on a room but is not awarded by the current completion path.
2. **Final results are incomplete.** The current completion UI shows only the current player's individual score. There is no server endpoint for ranked teams, ranked players, stage statistics, attempts, completion time, bonuses, or deterministic tie-breaking.
3. **Card mutation concurrency is not database-atomic.** Draw reads current claims and inserts without a conditional lock/unique active-claim constraint. This is a Phase 4 integrity gap and should be hardened before treating leaderboard data as production-grade.

### Medium

4. **Team score is calculated by summing mutable player scores at read time.** It is not a separately recorded team event stream and cannot explain why a team has its total.
5. **Puzzle progress is a count only.** `revealedPieces` does not identify persistent piece IDs, so a refreshed client can show progress but cannot restore a deterministic jigsaw layout.
6. **Polling is the current synchronization mechanism.** It is compatible with the current authoritative backend, but it does not emit a structured activity feed or presence state.
7. **There is no dedicated gameplay integration test fixture.** Existing tests cover platform/auth behavior; gameplay tests cannot currently run without a database fixture.

### Low

8. The active game screen uses a blurred image/progress bar rather than actual jigsaw geometry.
9. A browser screenshot of a seeded live game has not been captured because no safe seeded room/player fixture is present in this environment.

## Phase 5 implementation plan

Add an additive `scoreLedger` table with session, room/player/team, event type, delta, related card/stage, idempotency key, and timestamp. Route all correct, wrong, stage-completion, and final-completion score changes through one server-side scoring helper. Add a protected public-player `game.leaderboard` query that returns deterministic team and player rankings, stage summaries, attempts, completion time, and score breakdowns. Add a final results route/view and a live compact leaderboard panel on the gameplay screen. Preserve old sessions and aggregate columns while making the ledger authoritative for new score events. Add unit tests for ranking/tie-breaking and scoring calculations, then run typecheck, tests, build, health, route-manifest checks, migration, and archive/checksum creation.

## Deployment assumptions

The application requires the configured managed MySQL database and existing Manus authentication/session services. No new secret or external service is required for Phase 5. The existing Express runtime must remain the authoritative API host. A source ZIP must exclude `node_modules`, `dist`, `.git`, and secrets.
