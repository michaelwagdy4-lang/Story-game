# StoryQuest Phase 5 TODO

## Audit and authoritative scoring

- [x] Inspect the existing gameplay, room, content, schema, migration, route, test, and build paths; record findings in `PROJECT_COMPLETION_AUDIT.md`.
- [x] Add `scoreLedger` as an additive authoritative event table with session, room, player, team, card, stage, event type, delta, timestamp, and unique idempotency key.
- [x] Record correct-card points and wrong-card penalties server-side through the ledger.
- [x] Apply the configured `completionBonus` to every teammate once when the team completes a stage, with idempotent stage/player keys.
- [x] Record story-completion events once per player and preserve existing room/player aggregate scores for compatibility.

## Leaderboards and final statistics

- [x] Add an authorized `game.leaderboard` query and include the same projection in `game.state`.
- [x] Rank teams deterministically by score, completed stages, then stable team ID.
- [x] Rank players deterministically by score, then stable player ID.
- [x] Show live team/player rankings during play.
- [x] Show final team/player rankings, stage correct/wrong/points totals, verified ledger event count, and team completion time.
- [x] Preserve team isolation: a player can read results only for the room/session associated with their validated guest session.

## Verification and delivery

- [x] Generate and apply `drizzle/0003_lean_demogoblin.sql`.
- [x] `pnpm check` passes after Phase 5 changes.
- [x] `pnpm test` passes: 7 existing tests green.
- [x] `pnpm build` passes for client and server bundles.
- [ ] Add a database-backed gameplay integration fixture for draw/place/return, ledger idempotency, and final results.
- [ ] Run a seeded browser verification of the final results screen.
- [x] Update `MASTER_PROGRESS.md`, create the Phase 5 ZIP, update checksums, commit, push, and confirm checkpoint.

## Phase 6 — safe database integration testing

- [x] Add opt-in fixture gate requiring `TEST_DATABASE_URL` with a non-production marker.
- [x] Seed an isolated story, stage, cards, room, team, players, session, and progress row.
- [x] Clean the fixture after every test by deleting the room, story, and host user.
- [x] Add integration coverage for concurrent draw, return/release, correct placement, duplicate placement rejection, and final leaderboard totals.
- [x] Add database uniqueness keys for active card and active team claims.
- [x] Map duplicate active claims to a user-facing conflict response.
- [ ] Execute the integration suite against a dedicated test database and capture seeded browser screenshots.
- [ ] Harden place/return mutations with conditional updates/transactions so duplicate requests cannot increment progress or aggregate scores twice.

## Phase 7 — puzzle database foundation

- [x] Add one-to-one `stagePuzzleConfigs` records for puzzle type, grid dimensions, reveal strategy, difficulty, aspect ratio, and focal point.
- [x] Add immutable `puzzlePieces` geometry records with stage/piece and stage/cell uniqueness.
- [x] Add `teamPuzzleDiscoveries` scoped to session, team, stage, and piece with idempotency protection.
- [x] Add foreign keys, cascade rules, lookup indexes, and additive migration `0005_puzzle_foundation.sql`.
- [x] Verify TypeScript, existing tests, production build, Drizzle migration consistency, and diff whitespace.
- [ ] Apply migration only to the dedicated test database and verify rollback procedure.
- [x] Add server puzzle service and generate deterministic grid piece definitions.
- [x] Add database helpers for puzzle config, piece, discovery reads, and idempotent discovery writes.
- [x] Connect correct card placement to server-selected piece discovery.
- [x] Return team-scoped Puzzle pieces and discoveries from `game.state`.
- [x] Ensure wrong cards return to the deck without creating Puzzle discoveries.
- [ ] Build and test the persistent `PuzzleBoard` UI.

## Phase 8 — content studio and publishing validation

- [x] Add a server-side validator for stage order, artwork, playable cards, distractor flags, Puzzle settings, and card capacity.
- [x] Expose protected `content.validateStory` diagnostics for administrators.
- [x] Block approval/publishing when blocking content validation issues exist.
- [x] Block room activation when a published story fails launch validation.
- [x] Show actionable publishing requirements in the Content Studio overview.
- [x] Add an authorized publish action for approved stories.
- [x] Add unit coverage for valid content, missing artwork, missing Puzzle configuration, insufficient cards, ordering, and distractor mismatches.
- [x] Add Content Studio forms for editing stage Puzzle configuration and generating/updating piece definitions.
- [x] Add server-authoritative `savePuzzleConfig` mutation with stage ownership and dimension validation.
- [x] Regenerate Puzzle pieces atomically whenever the stage grid changes.
- [x] Add gated integration coverage for Puzzle creation, regeneration, persistence, and invalid dimensions.
- [x] Replace story-cover and stage-artwork URL fields with validated local-device image uploads, previews, managed storage URLs, and mobile-safe content forms.
- [ ] Add duplicate/preview/archive workflows with integration coverage.
- [ ] Run the Puzzle/content workflow against a dedicated test database and capture desktop/mobile evidence (`TEST_DATABASE_URL` required).
- [x] Prevent missing Puzzle migrations from crashing Content Studio; show an actionable migration error when configuration or publishing requires the absent tables.
