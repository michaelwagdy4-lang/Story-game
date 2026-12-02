# StoryQuest — Release & Verification Report (2026-12-02)

This report records what was executed, what was verified with real evidence, and what
remains blocked. Nothing below is inferred: every "verified" line comes from a command,
an API response, a database query, or an interaction driven in a real browser against
production.

## 1. Code merged into `main`

| Order | PR | Merge commit | Subject |
| --- | --- | --- | --- |
| 1 | #9 | `e5647c8d9b51530360717d64c3f99c29a5a65002` | backend connection checks, service-role grants, sign-in hardening |
| 2 | #11 | `74f65399fd62b2156c09058d99321324eaef83a2` | audit follow-up (category seed fix, preview-only Pages workflow, HSTS) |
| 3 | #7 | `51b5d375b4717dd9af17c1765f5056d4b13b3980` | Pages API proxy fallback when `API_ORIGIN` is unset |

PR #10 (email confirmation redirect) was merged earlier and is still present:
`getEmailConfirmationRedirect` exists and is covered by tests.

Follow-up commits pushed after release testing:

| Commit | Why |
| --- | --- |
| `a8b050f` | migration `20261202190000_harden_default_table_privileges.sql` — revoke `truncate/references/trigger` from `anon` and `authenticated` on new tables |
| `e12c30f` | fix: `/workspace/content` crashed with React error #310 for every admin |
| `21fd827` | fix: room WebSockets now reach the Worker origin from Pages (presence + start) |

`main` at time of writing: **`21fd827dfdad01dcfc76a3798c7c69240209410c`**.

CI for that commit: **CI = success** (`actions/runs/46963663622`),
**Mobile build readiness = success** (`actions/runs/46963663608`).

## 2. Live Supabase repair

Project `zlcshyehpcybkwtxnacm` (Production). Recovery point: full data export
(4 profiles, 4 auth user ids, 4 storage buckets) plus a schema rebuild test — the export was
restored into a fresh PGlite instance, 15 tables rebuilt, `RESTORE VERIFIED`. No `pg_dump`/PITR
is available on this plan, so this export + migration replay is the recovery method; it was
proven before touching production.

Applied / reconciled:

- `20261130120300`, `20261130130000` were already applied but unrecorded → recorded without replaying them (guarded by an object-existence check, so no destructive SQL ran twice).
- `20261130140000_storyquest_card_categories.sql` applied atomically (md5 `aaa5b4779cb8e8a98b0511e907974e5d`).
- `20261130150000_storyquest_service_role_grants.sql` applied (md5 `22b6a7607df22d0431369aada90d5a21`).
- `20261202190000_harden_default_table_privileges.sql` applied.
- All 7 migrations are now recorded in `supabase_migrations.schema_migrations`.

Verified after each stage:

- 19 tables, all 19 with RLS enabled, 6 indexes present.
- `sq_submit_stage_card`, `sq_stage_category_state`, 4-argument `sq_place_card` exist.
- `cards.category_id` NOT NULL default 2, `puzzle_piece_id` present,
  `story_stages.completion_mode` default `'exact'`.
- 4 seeded categories (PRAYER / SITUATION / RESPONSE / PRESENT) with the intended colors.
- `service_role`: `arwdm` on every table, sequence usage/select granted, `Dxtm` removed.
  TRUNCATE is denied — a real attempt returned `ERROR: 42501: permission denied for table cards`.
  `anon` / `authenticated` no longer hold `truncate/references/trigger`.
- Impersonated `service_role` reads of `profiles`, `cards`, `card_categories`, limits succeed.

Production data preserved: 4 real users/profiles, 0 stories/cards/rooms before and after.

## 3. Backend connectivity

- Worker `GET /api/health` → `200 {"status":"ok","service":"storyquest-worker","environment":"production","database":"supabase-connected","runtime":"cloudflare-workers"}`.
- Pages `GET /api/health` → `200` through the Pages Function proxy (the `DEFAULT_API_ORIGIN`
  fallback from PR #7 is what makes this work with `API_ORIGIN` unset).
- Authenticated tRPC calls (content, rooms, game) succeed with a real session token;
  unauthenticated `content.*` calls are rejected by the admin procedure.
- `service_role` cannot TRUNCATE (see above); destructive operations are refused at the
  database level.

## 4. Bugs found by testing production, and fixed

1. **`/workspace/content` blank for every admin — React error #310.**
   `saveStageCategoryLimits` was declared *after* the loading/permission early returns, so the
   hook count changed when `canManageContent` flipped to true. Fixed in `e12c30f`; the studio
   now renders the story builder with live data.
2. **Rooms could never start on the Pages domain.**
   The client opened `/api/ws/room/:code` on its own origin. The Pages Function proxy only
   speaks HTTP, so the WebSocket upgrade never reached the Durable Object; players stayed
   `offline` in the database and `rooms.start` always failed with
   "All players must be ready before starting", even though the lobby showed them ready.
   Fixed in `21fd827` (socket origin resolves to the Worker unless `VITE_API_ORIGIN` is set) and
   the Worker origin was allowlisted in `connect-src`. The CSP regression test was updated to
   assert the new exact allowlist (self + Supabase + Worker `https`/`wss`), not loosened.

## 5. UI testing (real interactions, Cloud browser against production)

| Flow | Result |
| --- | --- |
| Admin login (Supabase password) | Pass — redirect to `/workspace`, live data rendered |
| Admin workspace data | Pass — users, role `super_admin`, counts from the live DB |
| Content Studio load | Pass after `e12c30f` |
| Story creation | Pass — "تم إنشاء القصة", library showed `1 قصة`, draft status |
| Stage / card / puzzle config | Created through the app's own tRPC API called from the authenticated browser session (not via the form UI) |
| Image upload | Pass — uploaded a real 92 KB JPEG, stored in `story-artwork`, public URL served |
| Publish validation | Pass — server refused to publish without a stage image and 4 correct cards, then succeeded once satisfied |
| Player login | Pass — redirect to `/workspace`, role `لاعب` |
| Join room by code | Pass — lobby with room name, story title, team assignment |
| Ready | Pass — presence "1 متصل / 1 مستعد" with the ✓ marker |
| Live channel | Pass after `21fd827` — "متصل مباشر" over `wss://storyquest-michaelwagdy4.workers.dev/api/ws/room/74I713` |
| Start room (host) | Pass — `countdownSeconds: 3`, then `rooms.activate` → `success` |
| Game board | Pass — stage title, deck count, team, score panel, live leaderboard |
| Draw card | Pass — card reserved for the team with place/return actions, zero failed API calls |
| Place card + scoring | Pass — `score_ledger` row `event_type=correct_card, points_delta=1`, player `individual_score=1` |
| Realtime sync to second user | Pass — the other player's board updated live to "1 أحداث نقاط موثقة" and a 1-point team total without reloading |

Not exercised: signup + real email confirmation (no mailbox available in this environment),
token-expiry recovery, and the question/answer (`submitAnswer`) variant of a card.

Test data was removed afterwards: the QA room, story, cards, stage, puzzle config and both QA
accounts are deleted; production is back to 4 real users, 0 stories, 0 cards, 0 rooms.
One orphaned artwork object remains in the `story-artwork` bucket — Supabase blocks direct
`storage.objects` deletes and this environment has no Storage API credentials.

## 6. Deployments

- **Cloudflare Pages** (`story-game`, production, branch `main`): auto-deployed from the GitHub
  push. Verified live: `200`, `content-security-policy` contains the Worker `https`/`wss`
  origins, asset hash `index-DfLHNs-O.js`, Content Studio loads, gameplay works, WebSocket
  connects to the Worker.
- **Cloudflare Worker** (`storyquest.michaelwagdy4.workers.dev`): **not redeployed.** It still
  serves the previous build, so the HSTS header added by PR #9 is not live on the Worker origin.
  There is no `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` in this environment, `wrangler` is
  unauthenticated (`wrangler whoami` → "You are not authenticated"), no workflow deploys the
  Worker, and the version-upload API needs the assets upload JWT which this tooling does not
  expose. Because it is a Worker-with-assets deployment, it must be published with Wrangler:

  ```bash
  CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=671eaa38da26e52364be52b41f1bb179 \
    pnpm worker:deploy
  ```

- **Workers Builds check** (red on PR #7): it is an external Cloudflare Workers Builds project
  for a stray `story-game` worker created from a dashboard template — it has no assets, no
  routes, and is not built from this repo. It cannot be changed from the repository and was not
  disabled to make CI green. Fix it in the Cloudflare dashboard (point the build at
  `wrangler.worker.jsonc` with `npx wrangler deploy --config wrangler.worker.jsonc`, or delete
  that build project).

## 7. Android APKs — blocked, not fabricated

- The repository has **no `android/` project**; `capacitor.config.ts` exists
  (`com.storyquest.educationalpuzzle`, webDir `dist/public`) but `npx cap add android` has never
  been run, so there is nothing to assemble.
- This environment has no JDK, no Android SDK and no Gradle (`java`, `javac`, `gradle`, `adb`
  all absent, `ANDROID_HOME` unset), so a local build is impossible.
- There is no existing signing identity: no keystore in the repo, and
  `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` /
  `ANDROID_KEY_PASSWORD` are not configured. `.github/workflows/mobile.yml` skips the Android
  job entirely and reports "Android build is not configured".
- Creating a new keystore would mean a **different app signature**: the build could not update
  installs signed with an older key, and any future identity change would again require a new
  package. That decision belongs to the owner, so no keystore was created.

To produce APKs: run `npx cap add android` on a machine with the Android SDK, commit the
generated project, add the four signing secrets above, then dispatch the
"Mobile build readiness" workflow with `build_release=true`; the signed APK/AAB is uploaded as
the `android-<sha>` artifact.

## 8. Remaining limitations

1. Worker redeploy needs a Cloudflare API token (command above).
2. The stray Workers Builds project keeps PR checks red until it is fixed in the dashboard.
3. APKs blocked by the missing Android project, SDK and signing identity.
4. Signup + real email confirmation not exercised (no mailbox in this environment).
5. Browsers in this sandbox cannot run `pnpm browser:accept` (Chromium lacks `libglib-2.0.so.0`
   and there is no root); all browser verification used the Cloud browser instead.
