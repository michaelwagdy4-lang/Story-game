# StoryQuest — Missing Features and Gaps

Status values: **COMPLETED** (implemented and covered by an executed check),
**PARTIAL** (some behaviour exists), **DIVERGENT** (implemented differently than
the brief describes), **NOT IMPLEMENTED**.

## 1. Player journey

| # | Brief step | Status | Evidence / gap |
| --- | --- | --- | --- |
| 1 | Landing page | COMPLETED | `client/src/pages/Home.tsx`, Arabic RTL, theme toggle |
| 2 | Registration and login | PARTIAL | Manus OAuth only (`server/_core/oauth.ts`). No email/password signup, no password reset. Players join as guests without accounts. |
| 3 | User profile | PARTIAL | `/auth/me` + `foundation.bootstrap` return name, email, role, `lastSignedIn`. No profile editing, no avatar upload surfaced (the Supabase schema has `avatar_path`). |
| 4 | Game lobby | COMPLETED | `RoomStudio.tsx`, `rooms.getLobby` |
| 5 | Create or join a room | COMPLETED | `rooms.create` (host roles), `rooms.join` (public, room code) |
| 6 | Invite players | PARTIAL | Room code + join link with copy action. No QR code (the icon was imported but unused), no email/SMS invite, no share sheet. |
| 7 | Waiting room | COMPLETED | Lobby lists teams and players with ready state and capacity |
| 8 | Select game mode | NOT IMPLEMENTED | One fixed mode (team puzzle reveal). No mode enum, no mode selection. |
| 9 | Select game stages | NOT IMPLEMENTED | All stages of the room's story are seeded as progress rows in `rooms.activate`; the host cannot choose a subset. |
| 10 | Select deck | NOT IMPLEMENTED | One implicit deck per story. No `decks` table; cards belong to a story/stage. |
| 11 | Display available cards | PARTIAL | The board shows only `deckCount`. Cards are revealed one at a time by drawing. |
| 12 | Draw a card | COMPLETED | `game.drawCard`, unique active claim per team/card |
| 13 | Card image with puzzle-edge design | PARTIAL | Cards have no image field. Stage artwork is blurred and progressively revealed as puzzle pieces using percentage geometry (`puzzlePieces`), rendered as a grid; there is no jigsaw edge shape (`shapeData` is never written, puzzle type is `grid` only). |
| 14 | Reveal question or challenge | PARTIAL | `cards.question` exists but is never rendered; the board shows `title`, `body` and `biblicalReference`. |
| 15 | Provide hints when permitted | PARTIAL | `storyStages.hint` is always shown for the active stage. No permission rule, no hint cost/penalty, no reveal button. |
| 16 | Submit answers | DIVERGENT | Gameplay is card placement, not free-text answers. `cards.answer` is authored but unused by the game; correctness is `card.stageId === activeStage && !isDistractor`. |
| 17 | Validate answers | COMPLETED | Server-side validation in `game.placeCard` |
| 18 | Update player progress | COMPLETED | `teamStageProgress`, `scoreLedger`, player aggregate |
| 19 | Move between stages | COMPLETED | On completion the next `waiting` stage is activated for the team |
| 20 | Complete the game | COMPLETED | Last stage completion writes `story_completion` per player and sets session/room `completed` |
| 21 | Calculate scores | COMPLETED | Ledger-derived, deterministic tie-breaking |
| 22 | Display final results | COMPLETED | `GameBoard` final view with team/player ranks, stage stats, completion time |
| 23 | Winners and achievements | PARTIAL | Winners are shown via ranks. No achievements table, badges or awards. |
| 24 | Replay or return to lobby | NOT IMPLEMENTED | No replay/reset procedure; a completed room stays completed. A host must create a new room. |

## 2. Administrative workflow

| Capability | Status | Gap |
| --- | --- | --- |
| Admin login | COMPLETED | Manus OAuth + role check; legacy `admin` → `super_admin` |
| Create/edit stages | COMPLETED | `content.createStage`, `content.updateStage` |
| Manage decks and cards | PARTIAL | Cards complete; decks do not exist as an entity |
| Upload images | COMPLETED | `content.uploadImage` → Manus presigned S3; requires `MANUS_API_URL`/`MANUS_API_KEY`. Local file picker, type and 10 MB size checks. |
| Create questions and hints | PARTIAL | Both fields exist and are editable; only hints reach gameplay |
| Preview content | NOT IMPLEMENTED | No preview-as-player mode, no duplicate workflow |
| Approve or reject content | PARTIAL | Status transitions `draft → under_review → approved → published` with validation gates. No reviewer queue, no reviewer notes, no dedicated reject action (revert to `draft`). |
| Publish and unpublish | PARTIAL | Publish is gated and audited. "Unpublish" means selecting another status; no one-click unpublish and no unpublish audit action. |
| Manage users and roles | NOT IMPLEMENTED | `foundation.roleDirectory` is read-only. No procedure or UI assigns roles; promotion requires SQL or the `OWNER_OPEN_ID` bootstrap. |
| Review game statistics | PARTIAL | `foundation.stats` returns counters. No per-room/per-card analytics, no export. |

## 3. Proposed entities from the brief vs. the actual schema

| Proposed | Reality |
| --- | --- |
| `profiles` | `users` (MySQL) / `profiles` + `auth.users` (Supabase target) |
| `user_roles` | Role enum column on `users`; role directory is static code |
| `game_sessions` | `gameSessions` |
| `game_lobbies` | `gameRooms` + room status enum |
| `lobby_players` | `roomPlayers` |
| `game_stages` | `storyStages` |
| `decks` | Not present — one deck per story |
| `cards` | `cards` |
| `card_categories` | `cardType` enum (`information`, `character`, `event`, `location`, `verse`, `question`, `context`, `evidence`, `challenge`, `distractor`) |
| `card_images` | None — cards have no image column |
| `questions` | `cards.question` / `cards.answer` text columns |
| `hints` | `storyStages.hint` text column |
| `puzzles` | `stagePuzzleConfigs` + `puzzlePieces` |
| `player_answers` | Not present — placement instead of answers |
| `game_progress` | `teamStageProgress` + `teamPuzzleDiscoveries` |
| `game_results` | Derived from `scoreLedger` on read (no results table) |
| `achievements` | Not present |
| `admin_approvals` | Story status transitions + `auditEvents` |
| `content_publications` | `stories.status` + `stories.version` |

## 4. Security requirements from the brief

| Requirement | Status | Note |
| --- | --- | --- |
| RLS on all exposed tables | NOT APPLICABLE / TARGET READY | The runtime is MySQL, which has no RLS. The Supabase target enables RLS on all 15 tables and is verified by 25 executed checks (`pnpm db:verify`). |
| Never expose the service_role key | COMPLETED | No Supabase key exists in the codebase; `publicConfig.ts` whitelists browser values. |
| Restrict admin operations | COMPLETED | `roleProcedure`/`adminProcedure`; audit rows on every admin mutation. |
| Validate lobby membership and actions server-side | COMPLETED | Every player mutation re-checks room, player, guest-session hash and team. |
| Prevent access to unpublished content | COMPLETED (runtime), TARGET READY (RLS) | Procedure gates + publishing validation; Supabase policies allow only `published` stories to anon. |
| Prevent players modifying others' scores | COMPLETED | No client-writable score path. In the Supabase target, players have no write grant and RLS blocks updates. |
| Protect private user information | COMPLETED (player card payloads) | `auth.me` returns the caller's own row; leaderboards expose display names only. Emails are not exposed. Gameplay card responses use an explicit allowlist that excludes answer keys and correctness metadata. |

## 5. Platform work that is prepared but not wired

| Item | Status |
| --- | --- |
| Supabase schema, indexes, constraints, triggers | Configured and SQL-verified; not consumed by the runtime |
| Supabase RLS policies | Configured and verified in-process; not enforced on the MySQL runtime |
| Supabase storage buckets (`story-artwork`, `card-images`, `puzzle-images`, `avatars`) | Configured in SQL; app still uploads through Manus |
| Supabase realtime publication | Configured in SQL; app still polls |
| Supabase Auth (replacing Manus OAuth) | Not implemented |
| Postgres Drizzle dialect + `db.ts` port | Not implemented |
| Cloudflare Pages SPA hosting + `/api/*` proxy | Configured; not deployed |
| Cloudflare deploy workflow | Configured; requires repository secrets |
| Custom domain, DNS, TLS | Not configured (needs Cloudflare account access) |

## 6. Ordered work to close the gap

1. [x] **H1** project player-safe card payloads (small, high value).
2. **H3** make `placeCard` and stage-completion writes transactional.
3. Add a database-backed gameplay suite to CI (provision `TEST_DATABASE_URL` in
   a throwaway MySQL service container).
4. Add user/role administration and content preview.
5. Realtime: subscribe signed-in players to room tables (Supabase) or add an SSE
   endpoint; drop polling intervals.
6. Supabase cutover: Postgres dialect → auth → storage → realtime, behind a
   feature flag, then decommission the Manus dependencies.
7. Game modes, deck selection, achievements and replay — product decisions first.
