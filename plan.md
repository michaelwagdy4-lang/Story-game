

## Phase 4 — Live Gameplay

### Delivered scope

- Added persistent gameplay tables and migration `drizzle/0002_nappy_the_hand.sql` for game sessions, per-team stage progress, and card claims.
- Added server-side gameplay procedures for authenticated guest sessions: live state, shared-deck card draw, return, placement, correct/distractor validation, score updates, puzzle reveal progress, stage activation, and final completion.
- Added `/play/:code/:playerId` with a responsive Arabic RTL gameplay board: blurred stage artwork, hint/title, team and individual scores, shared deck count, private claimed card, place/return actions, feedback, progress metrics, and final completion state.
- The join screen now redirects active players into gameplay, and the route manifest includes the dynamic gameplay route.
- Preserved the existing Foundation, Content Studio, Rooms, Lobby, light/dark, and RTL/LTR styles by appending the gameplay CSS layer.

### Design direction

The gameplay board continues the existing StoryQuest visual language: an editorial workshop surface with navy depth, ivory paper cards, gold discovery accents, and teal success feedback. The primary interaction is deliberately team-oriented: the shared deck is visually central, the private card stays inside the team's card panel, and the image reveal remains a calm progress surface rather than a noisy animation. Mobile layout collapses into the image first, then the deck and team actions.

### Project structure additions

- `client/src/pages/GameBoard.tsx` owns the player-facing gameplay route and tRPC mutation/query state.
- `server/routers.ts` owns server-side player/session authorization and all gameplay transitions.
- `server/db.ts` owns persistence helpers for sessions, progress, and claims.
- `drizzle/schema.ts` and `drizzle/0002_nappy_the_hand.sql` own the durable gameplay model.


## Phase 5 — Leaderboards, Score Ledger, and Final Statistics

Phase 5 extends the existing gameplay backend instead of creating a parallel scoring source. The additive `scoreLedger` table records each accepted card, penalty, stage-completion bonus, and story-completion event with session/player/team relationships and a unique idempotency key. New scoring events are recorded server-side while the existing player aggregate remains available for compatibility with older sessions.

The `buildLeaderboard` server projection derives deterministic team and individual ranks from the ledger, falls back to legacy aggregates for pre-migration sessions, and includes completed stages, player counts, stage-level correct/wrong/points totals, verified event count, and completion seconds. The player gameplay board now shows a live ranking during play and a final results view after completion with team rankings, player rankings, stage statistics, and completion time.

The visual direction remains the StoryQuest workshop surface: gold rank accents, navy/ivory result cards, teal progress signals, compact mobile stacking, and Arabic RTL-compatible semantic layout. No previous CSS layer is replaced.


## Phase 8 — Content Studio and Publishing Validation

The first Phase 8 unit adds a server-authoritative content validator. It checks contiguous stage ordering, required stage artwork, active playable cards, distractor consistency, Puzzle configuration dimensions, and enough cards to reveal the configured number of pieces. `content.validateStory` exposes actionable diagnostics to administrators; approval/publishing and room activation reject invalid content. Content Studio shows the readiness state and publish requirements while preserving the existing Arabic RTL and responsive design. The next unit is an authorized Puzzle configuration editor that persists stage settings and generates piece definitions, followed by duplicate/preview workflows and isolated database/browser verification.

The Puzzle configuration editor is now implemented for existing stages. `content.getPuzzleConfig` reads the stage configuration and generated pieces, while `content.savePuzzleConfig` validates stage ownership and grid dimensions, then replaces the configuration and piece geometry atomically. The Content Studio form calculates total pieces from rows and columns and reports the generated piece count. No shared database migration or write was performed; isolated database and browser evidence remain the next verification gate.

The isolated integration suite now covers creation of a 3×4 grid, persistence of 12 geometry rows, regeneration to 2×2 with exactly 4 replacement rows, and rejection of mismatched totals. The suite is gated by `TEST_DATABASE_URL` and refuses URLs containing production markers; it was not executed in this session because no safe test URL is configured.

Correct `placeCard` operations now select the next undiscovered piece on the server, persist a team/session/stage-scoped `teamPuzzleDiscoveries` record with an idempotency key, and return the selected geometry. `game.state` returns only the current team's puzzle pieces and discovery IDs. Incorrect cards still return to the deck without creating discoveries. The remaining gameplay unit is the persistent `PuzzleBoard` renderer and isolated-database execution evidence.

Content Studio image fields now use the managed storage service instead of asking administrators to paste URLs. Authorized users select local JPG, PNG, WebP, or GIF files up to 10 MB, receive a preview and upload status, and save the returned managed path for story covers and stage artwork. The modal and two-column form collapse into a touch-friendly single-column layout on mobile.
