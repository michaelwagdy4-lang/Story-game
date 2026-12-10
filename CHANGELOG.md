# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### ELIORA — gameplay integrity, security and admin fixes (PRs #44–#49)

Database migrations in this group must be applied to production with
`npx supabase db push` (see `docs/DEPLOYMENT_ROLLBACK.md`):
`20261212120000_gameplay_concurrency`, `20261212130000_security_hardening`,
`20261212140000_puzzle_config_safety`. The Worker works before and after.

- **Added — accounts with a password (#44).** A super admin can add a user
  with a password and role, and reset another user's password; every
  signed-in user can change their own password under My account.
- **Fixed — card races (#45).** Placing, answering and returning a card are
  judged under the team lock, so two moves can no longer score the same card
  or return a card that was just placed. A team's next stage is the lowest
  stage number left, and a game completes exactly once.
- **Security (#46).** Players can no longer read claims or score rows
  directly; only super admins move stories in or out of published/archived;
  decoy cards are shown as information cards; a room is started only from
  open, lobby or countdown.
- **Fixed — creating a room (#47).** The form checks the name (2+ characters)
  and password (empty or 4+), the error names the field at fault instead of
  "an unexpected error", and a failed room leaves no half-made room behind.
- **Fixed — saving a stage's puzzle erased game history (#48).** Old pieces
  are retired, not deleted, in one transaction, and the layout cannot change
  while a game of the story is running.
- **Fixed — publish check (#49).** A stage's category requirement counts only
  the stage's own cards, which are the only ones the game accepts on it.
  Creating a user removes the login again if its profile cannot be saved.

### ELIORA — recover from a deploy in an open tab

- **Fixed — "Failed to fetch dynamically imported module"** on the admin
  screens (Room Studio, Content Studio, Login, Admin Console) when a tab
  opened before a deploy asks for chunk files the new build replaced. The
  page now reloads once to fetch the new build; a short marker in session
  storage prevents a reload loop, so a chunk that is really missing still
  reaches the error screen. Vite's `vite:preloadError` is handled the same way.

### ELIORA — every player plays their own card

- **Changed — teammates play side by side.** Every member of a team draws,
  holds and resolves their own card from the shared story deck; a team is no
  longer limited to one card at a time. Progress, puzzle, category counters,
  score, completion and the activity feed stay shared by the team.
- **Changed — a card is private to the player who drew it.** The game state
  gives each player their own card only; teammates see who is holding a card
  ("Mina is holding a card"), never the card or its question. Only the holder
  can place, answer or return it (`CLAIM_FORBIDDEN` otherwise, checked in the
  database and in the Worker).
- **Added — abandoned cards return to the deck.** A removed player's card,
  and the card of a player disconnected for more than three minutes, go back
  to the deck at the next draw, without a penalty. Reconnecting to a running
  game marks the player as playing again. When a team finishes its last
  stage (or the game ends) the cards its members still hold return as well.
- **Database — `20261210120000_player_cards.sql`** (backward compatible, no
  table changes): `sq_draw_card` reserves one active card per player, and
  `sq_resolve_claim` checks ownership around the unchanged scoring resolver
  (renamed `sq_resolve_claim_team`).

### ELIORA — the program emblem as the app icon

- **Changed — app and browser icons** now use the program emblem (the golden
  cross with the dove over the open book, on the brand blue): the favicon, the
  PWA icons (regular and maskable), the Apple touch icon, and in the Android
  Player and Admin APKs the legacy, round and adaptive launcher icons, with a
  monochrome layer for Android 13+ themed icons.
- **Changed — Android splash screens** show the full program logo, portrait
  and landscape, at every density.
- **Changed — the in-app mark** (headers, loading screen, landing page) is the
  same emblem.
- **Added — `brand/eliora-logo.html`**, the vector source of the logo (fonts
  bundled, SIL Open Font License), and `scripts/render-app-icons.mjs`, which
  renders every icon and splash image from it. It replaces
  `scripts/render-android-icons.mjs` and `client/public/favicon.svg`, which
  drew the previous star mark.

### ELIORA — stage groups: one group per stage

- **Added — a "one group per stage" room** (شكل اللعب ← مجموعة لكل مرحلة). The
  room gets one group per stage of the story, in story order; each player
  picks the stage they play in the lobby until it is full or the host closes
  it. Classic team rooms are unchanged.
- **Added — a room board for stage rooms**: the program logo, the story
  summary, and a card per stage (number, title, description, its picture
  blurred and grey).
- **Added — per-story start setting** (`stories.auto_start`). When on, a stage
  room starts by itself once every group is full or closed; otherwise the
  host starts it.
- **Changed — the library in a stage room**: a card placed on its stage leaves
  the library for everyone; a wrong card costs a point and goes back; a
  category the group's stage has filled leaves that group's library. The
  available count follows the same rules.
- **Added — finish order bonus**: a group that completes its stage earns one
  point per group still playing (`finish_bonus` ledger rows, team level).
  Every player of the group still earns the stage bonus (+10).
- **Added — waiting and results**: a finished group sees its stage picture
  clear and waits; at the end every player sees each stage's picture, title
  and explanation in order, the winning group and the winning player.
- **Changed — the hidden picture is grey** under the blur; found pieces show in
  colour.
- Migration `20261209120000_stage_groups.sql` (additive): `game_rooms.play_mode`
  (default `teams`), `stories.auto_start` (default false), enum value
  `finish_bonus`, `team_count` range 1–40, new `sq_draw_card` and
  `sq_activate_room` (unchanged for team rooms), finish-order trigger.

### ELIORA — one shared deck for the whole story

- **Changed — the deck holds every card of the story, from every stage**, in
  random order. A drawn card may belong to another chapter: the team judges it
  and returns it for free, or places it and loses the wrong-card penalty.
- **Changed — the deck is shared by the room.** A card held by one team cannot
  be drawn by anyone else until it is returned. A team never draws again a card
  it already placed; other teams still can, since each team builds its own
  picture. The database refuses two holders of one card (session-scoped key),
  and draws are serialised per room.
- **Changed — one picture piece per correct card.** A stage's picture is cut
  into as many pieces as it has correct cards (the sum of its category targets
  when it has category limits), so the picture is complete with the last
  correct card. Seven pieces are laid out as 4 + 3; the jigsaw keeps the seam
  above a shorter row straight. The cut happens when a room starts, or from the
  studio ("قسّم الصورة الآن"), which replaces the manual rows × columns form.
  A running game's picture never changes, and no piece is deleted: surplus
  pieces are retired so finished games keep their discoveries.
- **Security:** the card a player receives no longer carries its stage or the
  decoy flag, which would give the answer away in a mixed deck.
- **Migration:** `20261208120000_shared_story_deck.sql` (additive: one nullable
  column, a relaxed grid check, new functions and new function versions).
- **Tests:** database checks for the shared deck (mixing, holding, returning,
  wrong stage, the duplicate-holder refusal), the piece cut (target, 4 + 3
  layout, retiring, running games untouched); API tests for the shared deck
  count, the hidden stage and the studio's cut; a jigsaw test for a shorter
  row; the browser scenario now plays a mixed deck.

### ELIORA — achievements

- **Added — seven achievements.**
  - Personal: first correct card ("أول نور"), three correct in a row
    ("يد ثابتة"), five correct cards ("مستكشف").
  - Team: every teammate placed a correct card ("روح الفريق"), a chapter with
    no wrong card ("فصل بلا أخطاء"), the first team to finish a chapter
    ("السبّاقون"), and the whole story ("نهاية الرحلة").
- A newly earned achievement is announced once with a toast and the reveal
  sound. The results screen shows every achievement, earned or locked.
- Achievements are calculated on the server from the card claims and the score
  ledger, never from anything the client sends, so they always match the score
  and cannot be granted twice. A card returned without a penalty is not counted
  as a mistake. No migration.
- **Tests:** unit tests for every achievement and for edge cases (free returns,
  teammates' cards, other teams, a player without a team); an API test through
  `game.state`; browser checks of the results-screen gallery.

### ELIORA — team activity feed

- **Added — a live feed of what the team is doing**, next to the deck. It
  lists who drew a card, who placed a card correctly (with the points), who
  tried a wrong card (with the penalty), who returned a card, and when the
  team completed a chapter. The newest move comes first, and new moves slide in.
- The feed is built on the server from the records the game already keeps
  (card claims and the score ledger), so it always matches the score. A player
  sees only their own team's moves. A drawn card's title appears only after it
  has been played, so the feed never reveals what a teammate is still holding.
- No migration.
- **Tests:** unit tests for the feed (outcomes from the ledger, other teams
  excluded, one event per completed chapter, limit), an API test through
  `game.state`, and browser checks (newest first, a player's own moves in the
  second person, teammates by name, another team's feed untouched).

### ELIORA — story missions, chapters and discoveries

- **Added — a mission for every story.** The admin can write a mission
  briefing, a final objective, an ending and a learning summary in the content
  studio. Players see the briefing when the game starts.
- **Added — chapters.** Each stage can have a chapter introduction and an
  objective. The introduction opens when the team reaches the chapter, and the
  objective stays visible on the board.
- **Added — discoveries.** Each stage can have a discovery title and text. The
  server sends a discovery only after that team has completed the stage, so it
  cannot be read early. The team sees it with a reveal sound.
- **Added — the story's ending** on the results screen: the conclusion, what
  the team discovered, and the learning summary. The ending is sent only when
  the team has completed every stage.
- Each story moment opens once per player and room, and does not reopen after
  a reload.
- **Migration:** `20261207120000_story_missions.sql` (additive: eight nullable
  text columns; stories without them play exactly as before).
- **Tests:** API tests that unearned discoveries and the ending are withheld,
  revealed on completion, and that new columns are written only when used;
  database column checks; browser checks for the mission, the chapter and its
  objective, no reopening after reload, and the ending on the results screen.

### ELIORA — a deck per team, closing a team, starting early

- **Fixed — every team now draws from its own deck.** Before, a card one team
  held or had placed disappeared from every other team's deck, so the fastest
  team could starve the others. Now a card leaves only the deck of the team
  that drew it. The draw is still random among the current stage's cards (plus
  the story's general cards that belong to no stage), one draw at a time per
  team. Each team can accept a card once.
- **Added — the host can close a team** in the lobby. A closed team keeps its
  players; nobody can join it, leave it or be moved in or out until the host
  reopens it. Automatic seating skips closed teams.
- **Added — starting before the room is complete.** If players are not ready,
  or a team would have nobody, the host sees exactly what is missing and
  chooses to wait or start now. A forced start is recorded in the activity log.
  A room with no players at all still cannot start.
- **Migration:** `20261206120000_team_decks_and_team_lock.sql` (additive; the
  one-accepted-copy rule moves from per room to per team).
- **Tests:** database checks for closed teams (choice, host move, automatic
  seating) and for two teams drawing and accepting the same card; API tests
  for the confirmation flow, forced start, closing a team and the per-team deck
  count; browser checks for closing/reopening a team and the start warning.

### ELIORA — a physical card deck and game sounds

- **Added — the team's deck is a 3D stack** in the team's colour. Its height
  follows the cards really left (the count still comes from the server), and
  every card back carries the team's name. Drawing lifts the top card off the
  deck; the card arrives in the team's hand face down and turns over.
- **Added — cards on the picture:** a small pile beside the hand shows how many
  cards the team has laid on the picture (the stage's accepted cards). Returned
  cards go back into the deck, as before; there is no separate discard pile.
- **Added — game sounds** for drawing, turning a card over, a correct card, a
  wrong card, returning a card and completing a stage. Every sound is
  synthesised in the browser (Web Audio), so there are no audio files and
  nothing to license. The audio starts only after the player taps.
- **Added — sound settings** in the game header: on/off, volume and a test
  button, remembered on this device.
- **Accessibility:** with "reduce motion" the deck is flat and cards appear
  without flying or turning. The sound button is 44 px.
- **Tests:** unit tests for the stored sound settings and the stack height;
  browser acceptance checks that the deck shrinks by exactly the drawn card and
  grows back on return, that the drawn card arrives face down and turns over,
  that drawing and returning play their sounds, that muting is remembered after
  a reload and silences every cue, and that reduced motion removes the turn.

### ELIORA — desktop layouts for play and content editing

- **Changed — the game board on desktop (≥1280 px)** is a three-column table:
  the team's hand and stage progress, the picture, and the live standings.
  Players no longer scroll away from the board to see scores; the hand and
  standings stay in view (sticky) and scroll on their own when long. The
  picture is sized so the whole image fits on the first screen. Phones and
  tablets are unchanged.
- **Changed — the stage editor on desktop (≥1100 px)** is a wide two-column
  window: the stage text on one side, the pictures and the stage's card rules
  on the other, so the author sees the image while writing about it. The save
  bar stays at the bottom of the window.
- **Tests:** browser acceptance checks at 1440×900 and 1920×1080 that the hand,
  the draw button (visible and unclipped), the whole picture and the standings
  share the first screen with no horizontal scrolling, and that the stage
  editor shows the uploaded picture beside the text without scrolling.

### ELIORA — team assignment modes

- **Added — three ways to form teams**, chosen when the room is created:
  *automatic* (the previous behaviour: balanced seating), *players choose*
  (players pick a team in the lobby; the host can make the first choice
  final), and *mixed* (balanced seating, and players may move to a team with
  a free seat).
- **Seat changes are atomic.** Every choice and host move goes through
  `sq_set_player_team`, which locks the room row before counting seats, so two
  players racing for the last seat are serialised: exactly one gets it and the
  other is told the team just filled up. Mode, switch rule, capacity and room
  status are all enforced on the server.
- **Host override:** the host can move any player to another team (or seat a
  player who has not chosen) before the game starts; each move is audited.
- **Nobody starts without a team:** players who never chose are seated
  automatically, least-loaded team first, when the host starts the game.
- **Migration** `20261205120000_team_assignment_modes.sql` (additive; existing
  rooms become *automatic*). The Worker keeps working before it is applied.

### ELIORA — stage images, jigsaw puzzle and reported gameplay bugs

- **Fixed — the puzzle did not show the complete uploaded image.** The board
  had a fixed height; the blurred layer used `background-size: cover` (cropping
  the picture) while revealed pieces stretched the whole image to the box, so
  the two layers used different coordinates. The board now takes the image's
  own aspect ratio, and the blurred layer and every piece are drawn in one SVG
  coordinate system from the original image URL.
- **Added — real jigsaw pieces.** Pieces are interlocking jigsaw shapes
  generated from the stored grid (shared edges drawn identically from both
  sides, so there are no gaps), with outlines for pieces still hidden and a
  short arrival animation for a newly revealed piece (off with reduced motion).
- **Fixed — "Unexpected token '<' … is not valid JSON" on image upload.** Large
  phone photos sent as base64 could exceed the Worker's limits, and the
  platform answered with an HTML error page. Images are now scaled in the
  browser to at most 2560 px on the longest side (never cropped), the Worker
  decodes base64 without a per-byte callback, checks the file signature
  against the declared type, and the editor shows a clear message if the
  server still cannot process an image.
- **Fixed — the story cover image was never displayed.** It now shows in the
  content studio overview and on the player's join card.
- **Fixed — players were thrown out of the game.** Any failed refresh of the
  game state (a dropped connection, a brief server error) replaced the board
  with "could not open the journey". The board now stays on screen with an
  "unstable connection" notice while it retries; only a definitive refusal
  ends the session view.
- **Fixed — the stage editor's category-limits heading was squeezed on
  phones** (one word per line, title shown twice).
- **Tests:** the local stack now emulates Storage, and the browser acceptance
  run uploads a real portrait image through the story and stage editors,
  checks the stored bytes and URL, and compares the board pixel by pixel
  against the original after a refresh and on a second device.

### ELIORA — room controls and results export

- **Added — host controls in Room Studio:** pause, resume and end a running
  session (ending asks for confirmation), and close a finished room. The
  server only allows real transitions (active ⇄ paused, active/paused →
  completed, completed → closed, open/lobby → closed); anything else is
  refused, a concurrent change is a `CONFLICT`, and every change is audited
  as `room.status.<status>`.
- **Pause is enforced on the server.** While a room is paused, drawing,
  placing, returning and answering are all refused, and players see a
  "session paused" banner with the controls disabled.
- **Added — remove a player** (with confirmation). Only the room's host or a
  super admin can do it; a card the player holds goes back to their team, the
  player's open connection is closed, they see a "removed by the host" screen
  and cannot rejoin. The action is written to the audit log.
- **Added — results report** with team ranking, per-player points and
  correct/wrong cards (removed players marked), and stage statistics, plus a
  **CSV download** that opens correctly in Excel (UTF-8 byte-order mark) and
  neutralises spreadsheet formulas in player names.
- Signed-in users who join a room are linked to their account, so the host's
  own lobby entry is recognised and cannot be removed.
- **Migration** `20261204120000_room_player_removal.sql` (additive): a removed
  player stays removed, `sq_join_room` refuses their rejoin and no longer
  counts them toward room or team capacity. The Worker already refuses the
  rejoin before the migration is applied; until then, a removed player's seat
  is not freed.

### ELIORA — admin console: users, roles and activity log

- **Added — `/workspace/admin`** (super administrators only):
  - **Users:** search by name or email, filter by role with live counts, and
    change a role after a confirmation dialog.
  - **Roles & permissions:** the role descriptions and a permission matrix
    generated from the same table the server enforces.
  - **Activity log:** the existing `audit_events`, newest first, with actor
    names, filters by type and by person, details, and "show older events".
- **Server-side enforcement.** New procedures `users.list`, `users.setRole`,
  `admin.auditLog` and `admin.capabilities` are super-admin only and refuse
  everyone else with `FORBIDDEN`. A super admin cannot change their own role,
  a role change only applies if the role did not change meanwhile, and every
  change is written to the audit log with the old and new role.
- **Single source of truth for permissions.** `ROLE_CAPABILITIES` in
  `worker/auth.ts` now builds the content, room, publishing and admin
  procedures, so the matrix shown in the console is what the server checks.
- **Migration** `20261203130000_guard_last_super_admin.sql` (additive trigger):
  the last super administrator can never be demoted, even by two concurrent
  requests. The Worker also checks this, so the console is safe before the
  migration is applied.
### ELIORA — player avatar choice

- **Added — choose your character.** The join screen has a character editor
  (hair and hat, hair colour, skin tone, eyes, extras, background, plus a
  random button). Players can change their character from the lobby. The
  chosen avatar shows in the lobby, the game HUD, the podium and rankings.
- **Server-side validation.** Avatars are stored as a short key
  (`room_players.avatar_key`), validated against the trait tables by the
  Worker and by a database check constraint. Only the player's own session can
  change it (`rooms.setAvatar`). Players have no direct column grant.
- **Migration** `20261203120000_room_player_avatar.sql` (additive, nullable
  column). Until it is applied, joins keep working with the default avatar and
  changing the character reports that it is not available yet.

### ELIORA overhaul — Phase 1 (audit and urgent fixes)

- **Fixed — Android image upload.** Picking a stage/story image on Android could
  fail with “The requested file could not be read…” (`NotReadableError`). The
  file is now read immediately on selection with one retry. Files without a MIME
  type are accepted by extension. Failures show a bilingual message instead of
  the raw browser text.
- **Fixed — Content Studio mobile header.** The language, theme and
  back-to-workspace controls had no styles and wrapped into three lines. They are
  now 44 px controls on one row, verified down to 360 px.
- **Fixed — dead sidebar items.** “Help center — Not available” is removed.
  “Roles & permissions” links to the role panel.
- **Changed — Android launcher icon.** Larger mark inside the adaptive safe zone,
  a violet gradient background, and a monochrome layer for Android 13+ themed
  icons (`scripts/render-android-icons.mjs`).
- **Added — `docs/ELIORA_PRODUCT_AUDIT.md`.** Capabilities vs. the overhaul brief,
  with a prioritized backlog.

### ELIORA rebrand and production recovery

- **Fixed — Worker deploy rejected.** The Workers API now rejects the Pages
  `_redirects` SPA rule (`/*  /index.html  200`) as an infinite loop (code
  100324). `worker:deploy`, `worker:dry-run` and `worker:dev` drop it from the
  Worker upload first; the Worker's own SPA fallback serves those paths and
  Pages keeps the file.
- **Fixed — production React error #310.** Root cause: the Worker deploy job did
  not declare the `MicEnv` GitHub environment (so its Cloudflare secrets were
  empty) and did not rebuild the SPA, so production kept serving a bundle from
  before the ContentStudio hook-order fix. `deploy-worker.yml` now runs after a
  green CI on `main`, declares `MicEnv`, builds the SPA, and verifies that the
  live HTML serves the freshly built bundle.
- **Added — hook-order guard.** Custom ESLint rule `eliora/member-hooks` catches
  conditional / after-early-return calls of member hooks such as
  `trpc.x.useMutation()` (which `react-hooks/rules-of-hooks` does not see), plus
  the regression test `client/src/hooksOrder.test.ts`.
- **Changed — brand.** New ELIORA identity: SVG mark and wordmark, night/violet/
  gold design tokens (`client/src/styles/eliora.css`), new player landing page
  with a room-code entry (no sign-up), game-like board, lobby, results and
  error/404 screens, favicon, PWA manifest, Android launcher icons and splash
  screens, app names "ELIORA" / "ELIORA Admin".
- **Fixed — text.** Untranslated English kickers, raw team IDs and technical
  labels replaced with bilingual strings; every new string has an English entry.
- **Fixed — dev-only plugins.** The `jsxLoc` attribute plugin and the debug
  collector are no longer included in production builds.
- **Changed — performance.** Admin pages are lazy-loaded and vendor code is split
  into `react`, `supabase` and `data` chunks.
- **Fixed — UX.** Joining with a non-existent room code no longer retries for
  seconds; the error boundary is bilingual and shows the component stack for
  support.

### Added

- Repository documentation: audit, architecture, missing features, deployment
  plan and setup report.
- `.env.example` covering every variable the code reads, grouped by consumer and
  marked server-side vs. public.
- ESLint 9 flat config with TypeScript and React Hooks rules, and a `pnpm lint`
  script used by CI.
- GitHub Actions CI: install, lint, typecheck, migration consistency, Supabase
  schema verification, tests and production build.
- Supabase target schema under `supabase/migrations`: 15 tables, indexes,
  constraints, role helpers, profile provisioning, publication and role-escalation
  guards, Row Level Security on every table, four storage buckets with policies,
  and the realtime publication for live game tables.
- `scripts/verify-supabase-schema.mjs` (`pnpm db:verify`): applies the Supabase
  migrations to an in-process PostgreSQL and asserts 25 schema and RLS
  behaviours, so the SQL can be validated without a database server.
- Cloudflare Pages configuration for the SPA (`wrangler.jsonc`, SPA fallback,
  `/api/*` proxy Function) and a manual deployment workflow.

### Fixed

- **Migrations `0004` and `0005` were never applied.** Both SQL files existed but
  were absent from `drizzle/meta/_journal.json` and had no snapshots, so
  `pnpm db:migrate` silently skipped the puzzle tables and active-claim unique
  keys. They are replaced by the generated, journaled migration
  `drizzle/0004_puzzle_and_claim_keys.sql`; `drizzle-kit check` and `generate`
  now report a consistent chain. The original hand-written files are preserved
  under `drizzle/legacy-manual/` for reference.
- Removed unused imports/state flagged by the new lint rules, and the stray
  `vite.config.ts.bak` build artifact.

## [1.0.0] — 2026-11-29

### Added

- Import of the StoryQuest source archive (`archive/StoryQuest_PuzzleSchemaGuard_de6f01c.zip`).
- Arabic RTL content studio, room/lobby management, guest join flow and the
  `/play/:code/:playerId` gameplay board.
- Server-authoritative gameplay: room codes, team assignment, shared deck card
  claims, correct/distractor validation, stage progression, puzzle piece
  discovery and a score ledger with leaderboards.
- Content publishing validation with approval/publish gates and Puzzle grid
  configuration.
- Vitest suites for platform, auth, puzzle, content validation and gated
  database gameplay integration tests.
