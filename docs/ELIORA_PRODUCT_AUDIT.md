# ELIORA product audit and backlog (Phase 1)

Audited against `main` at `3bd9dac`. Every statement below was checked against the
code in this repository, not against older documentation.

## 1. What exists today

### Routes (client/src/App.tsx)

| Route | Screen | Who |
| --- | --- | --- |
| `/` | Player landing (room-code entry) or workspace when signed in | everyone |
| `/login` | Sign-in | staff |
| `/workspace` | Workspace overview (stats, role panel, journey map) | signed-in |
| `/workspace/content` | Content Studio (stories, stages, cards, puzzle) | `super_admin`, `content_admin` |
| `/workspace/rooms` | Room Studio (create, lobby, start, status) | `super_admin`, `game_host` |
| `/join/:code` | Guest join | public |
| `/play/:code/:playerId` | Game board | player session |

### Backend capabilities (worker/router.ts, enforced server-side)

| Area | Procedures | Guard |
| --- | --- | --- |
| Foundation | `bootstrap`, `roleDirectory`, `stats` | protected / admin |
| Stories | `listStories`, `getStory`, `createStory`, `updateStory` (status workflow; approve/publish only by `super_admin`), `validateStory`, `archiveStory` (`super_admin`) | admin |
| Stages | `createStage`, `updateStage`, `deleteStage`, `saveStageCategoryLimits` | admin |
| Cards | `createCard`, `updateCard`, `deleteCard`, `listCategories`, `updateCategory` | admin |
| Puzzle | `getPuzzleConfig`, `savePuzzleConfig` | admin |
| Assets | `uploadImage` (JPEG/PNG/WebP/GIF, ≤10 MB) | admin |
| Rooms | `list`, `create`, `updateStatus`, `start`, `activate` | host (owner or `super_admin`) |
| Players | `getLobby`, `join`, `ready` | public + room code |
| Gameplay | `state`, `leaderboard`, `drawCard`, `returnCard`, `placeCard`, `submitAnswer` | player session |

Database (supabase/migrations): 19 tables with RLS on every table, including
`audit_events`. Content and room mutations call `recordAuditEvent` (17 call sites).

## 2. Fixed in this PR

| # | Issue (from the user's screenshots) | Root cause | Fix |
| --- | --- | --- | --- |
| F1 | Android: “The requested file could not be read…” when uploading a stage image | The picked `File` was read only after state updates and a re-render. Android can revoke access to picker files (especially cloud-backed Google Photos/Drive items), and Chromium then throws `NotReadableError`. The raw browser text was shown. | `client/src/lib/imageFile.ts` reads the bytes as the first step of the change handler and retries once. It also accepts files that Android delivers with an empty MIME type, using the extension. Remaining failures show a bilingual, actionable message. Covered by `imageFile.test.ts`. |
| F2 | Content Studio mobile header: “EN”, theme and “→ المساحة الرئيسية” stacked into three lines | `.studio-controls`, `.studio-control` and `.studio-back` had no CSS at all | Real styles with 44 px touch targets. The back link collapses to an icon (with an accessible label) under 850 px. Under 420 px the subtitle and avatar hide. Verified at 360 px, 412 px and 1366 px with no horizontal overflow. |
| F3 | Sidebar “Help center — Not available” (a dead item) | Placeholder with no content or backend | Removed. |
| F4 | Sidebar “Roles & permissions — Core” (not clickable) | Placeholder | Now a real link to the role panel (`#roles`) on the overview. |
| F5 | Android launcher icon looked small and flat | The adaptive foreground mark filled about 38 % of the canvas, on a flat background | The mark is re-rendered from `favicon.svg` at 58 dp of 108 dp (inside the 66 dp safe circle). The background is the brand's violet radial gradient. A monochrome layer adds Android 13+ themed icons. Reproducible with `scripts/render-android-icons.mjs`. The unused Capacitor template drawables were removed. |

The light theme with English text in the screenshot is the user-selectable
light theme combined with the EN layout. It renders consistently with the
brand (checked), so it was not changed. The default theme remains dark.

## 3. Gaps: requested capability vs. what the backend supports

The overhaul brief asks for a full admin Control Center. The following items
have **no backend support today**. Building them means new server procedures
(and, where noted, backward-compatible migrations). They are not UI-only work
and are not faked in this PR.

| Priority | Capability | Current state | What is needed |
| --- | --- | --- | --- |
| P0 | Audit log viewer | `audit_events` is written but nothing reads it | `admin.auditLog` query (`super_admin`, paginated, filters) + screen |
| P0 | User and role management | `permissions.canManageUsers` is computed, but there is no procedure to list users or change roles. The role panel claims “إدارة الأدوار والمستخدمين”. | `users.list` / `users.setRole` (`super_admin`, audited, cannot demote the last super admin), respecting the existing role-escalation DB guard |
| P1 | Story duplicate | Missing | `content.duplicateStory` (deep copy of stages, cards and puzzle as a draft) |
| P1 | Story hard delete | Only archive exists | Keep archive-only unless there is a recovery plan; at most, delete drafts that were never used by a room |
| P1 | Reports / export (CSV, Excel, PDF) | Only the live `leaderboard` | `reports.roomResults` query + client-side CSV export first; Excel/PDF later |
| P1 | Room recovery (pause/resume/close, kick player) | `updateStatus` exists (paused/closed); no kick | Expose pause/resume/close in Room Studio; add a `rooms.removePlayer` procedure |
| P2 | Global vs per-story game rules | Per-stage category limits and puzzle config only | Define the rules model first (timers, scoring, hints); this needs a migration |
| P2 | Revisions / version history | `stories.version` counter only | `story_revisions` table (migration) |
| P2 | Hints and difficulty per question | Not in the schema | Columns on `cards` (migration) |
| P2 | Asset library | Upload only, no listing | `assets.list` over the storage bucket |

## 4. Player experience backlog (Phases 2–3)

- Sound effects with a mute toggle, persisted per device and respecting `prefers-reduced-motion`.
- Mobile bottom tab bar for the game board; card-flip and reveal animations with reduced-motion fallbacks.
- Results screen: podium, team colours, shareable summary.
- Illustrations and character art: needs real assets (none are in the repo).

## 5. Next PRs (proposed order)

1. **This PR**: Phase 1 audit and the urgent fixes above.
2. Audit-log viewer and user/role management (P0): server procedures with tests, then UI.
3. Room recovery controls and result export (P1).
4. Story duplicate (P1).
5. Design-system and player polish (Phases 2–3).
6. Rules model, revisions, hints (P2, with migrations and a rollback note).
