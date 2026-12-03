# StoryQuest — Complete Pull Request Integration Audit

Audit date: 2026-12-02. Repository: `michaelwagdy4-lang/Story-game` (id `1472763111`, default branch `main`).
Scope: every pull request (#1–#11), every remote branch, the live Supabase schema (read-only), and the
Cloudflare Pages/Worker configuration. This report contains **no production change**: no merge to `main`,
no deployment, no migration applied, no production data or setting touched.

## 0. Executive summary

**What was already fixed before this audit**

- PR #2's server-side card projection is already in `main` through PR #3 (`server/playerCard.ts`, its tests,
  and the `toPlayerSafeCard` call sites in `server/routers.ts`).
- PR #10 already replaced PR #9's `signUp()` redirect with a stronger implementation
  (`getEmailConfirmationRedirect(origin)` plus OTP-expiry recovery, resend, and callback-cleaning in `Login.tsx`).
- PR #11 already made the `card_categories` bootstrap re-runnable and the Pages workflow preview-only, without
  duplicating PR #7's proxy or PR #9's grants.
- GitHub CI on `main` and on the open PRs is green except the single external `Workers Builds: story-game` check.

**What was still broken**

1. **The production database cannot serve the current Worker at all.** `service_role` holds exactly `Dxtm`
   (TRUNCATE/REFERENCES/TRIGGER/MAINTAIN) on all 15 tables and **no** `SELECT/INSERT/UPDATE/DELETE`, so every
   table read the Worker makes returns PostgREST 403. Sequences are equally ungranted.
2. **The production database is missing migration `20261130140000` entirely** (categories, per-stage category
   limits, `accepted_stage_cards`, `game_stage_category_progress`, `cards.category_id`, `story_stages.completion_mode`,
   `sq_submit_stage_card`, `sq_stage_category_state`, the 4-argument `sq_place_card`). `120300` and `130000`
   are applied but **not recorded** in `supabase_migrations.schema_migrations`.
3. **PR #9's original migration granted more than the Worker needs** (`GRANT ALL` → TRUNCATE + every routine),
   which — combined with the live `Dxtm` ACL — would have left destructive privileges in place.
4. **PR #9 could not merge** (`CONFLICTING`, and its `supabase.ts` change was the superseded one).
5. **PR #11's category seed could abort the whole migration** when a separately provisioned table already holds a
   custom row with `id = 1` (primary-key collision, not `code` collision).

**What this task actually changed** (branches and PRs only — nothing merged, nothing deployed)

- PR #9 branch: merged `main` (dropping the superseded `supabase.ts` hunk), narrowed the grants to the 19 tables
  the Worker queries with data privileges only, revoked the live `TRUNCATE/REFERENCES/TRIGGER`, dropped the
  redundant blanket routine grant, and extended `pnpm db:verify` from 92 to **98** checks (including a regression
  that reproduces the live `Dxtm` ACL and proves the revoke).
- PR #11 branch: changed the category seed to an untargeted `ON CONFLICT DO NOTHING` (verified: the targeted
  clause throws `duplicate key value violates unique constraint "card_categories_pkey"`), and corrected the stale
  Pages preview host in `DEPLOYMENT_PLAN.md`.
- This report.

**What was deliberately not changed**

- Nothing merged into `main`; no branch deleted; no PR closed.
- No migration applied; no SQL executed against the live database beyond `SELECT`.
- No Cloudflare, GitHub, or Supabase setting changed (including the failing `Workers Builds: story-game`).
- PR #7's `API_ORIGIN` fallback and its `"previews": {}` keys were left exactly as the author wrote them.
- No secrets read, printed, or written.

**PRs ready for review:** #9 (after this branch's fixes) and #11. #7 is mergeable but its value is now mostly
defensive. #1 and #2 are superseded and should be closed.

**Next safe action:** the owner produces a restorable backup of `zlcshyehpcyk…` (see §11), then a *single*
reconciliation migration is prepared and applied in a non-production project — not before. Verification of
that application is the gate for everything else.

---

## 1. Current repository and PR inventory

`main` at audit time: `daa162d3611b52aa8927f55e95d779dc894d363c`
("Merge pull request #10 from michaelwagdy4-lang/fix/email-confirmation-redirect", 2026-12-02).

| # | Title | State | Head branch | Head SHA (as fetched) | Files | +/− |
|---|---|---|---|---|---|---|
| 1 | Document safe Manus integration and staged migration boundary | OPEN | `integration/manus-staged-migration` | `7c76fd7` | 2 | +104 |
| 2 | fix(game): keep card answers server-side | OPEN | `fix/player-safe-card-payload` (fork) | `06a9470` (not in this repo) | 6 | +89/−17 |
| 3 | Phase 2 security remediation review | MERGED | `security/room-password-hardening` | `149e269` | 41 | +1626/−176 |
| 4 | ci: deploy Cloudflare Pages automatically from main | CLOSED | `security/auto-deploy-cloudflare-pages` | `13a48ec` | 41 | +1633/−177 |
| 5 | ci: deploy Cloudflare Pages automatically from main | MERGED | `security/auto-deploy-cloudflare-pages-clean` | `ec65da8` | 1 | +10/−4 |
| 6 | ci: use MicEnv for production Cloudflare deployment | MERGED | `security/use-micenv-for-cloudflare` | `4d00bea` | 1 | +1/−1 |
| 7 | fix(pages): keep API proxy available when origin env is missing | OPEN | `fix/cloudflare-pages-api-origin-fallback` | `65c60dd` | 3 | +22/−5 |
| 8 | fix(worker): preserve fetch failure classification through causes | MERGED | `fix/health-fetch-cause-classification` | `4b927ab` | 4 | +325/−4 |
| 9 | fix(auth): add backend connection checks, service-role grants and sign-in hardening | OPEN | `fix/backend-connection-and-auth-hardening` | `82465eb` (after this task) | 9 | +~700 |
| 10 | fix(auth): route email confirmation and recover expired OTPs | MERGED | `fix/email-confirmation-redirect` | `606cd08` | 6 | +503/−30 |
| 11 | fix(ops): consolidate StoryQuest audit follow-up | OPEN | `audit/storyquest-consolidation` | `724c38b` (after this task) | 9 | +97/−108 |

Remote branches and their relationship to `main`:

| Branch | Ahead | Behind | Notes |
|---|---|---|---|
| `main` | — | — | merge point of #3, #5, #6, #8, #10 |
| `integration/manus-staged-migration` (PR #1) | 1 | 9 | docs only |
| `feature/nahumia-card-import` | **0** | 7 | **fully contained in `main`; no PR exists.** Safe to delete after owner confirmation |
| `fix/backend-connection-and-auth-hardening` (PR #9) | now 3 | 0 | merged `main` in this task |
| `fix/cloudflare-pages-api-origin-fallback` (PR #7) | 3 | 4 | `previews: {}` keys are no-ops |
| `fix/email-confirmation-redirect` (PR #10) | 0 | 1 | content is in `main` |
| `fix/health-fetch-cause-classification` (PR #8) | 1 | 4 | content is in `main` |
| `audit/storyquest-consolidation` (PR #11) | now 3 | 0 | rebased on current `main` |

The head commits of the merged fork PRs (#3, #4, #5, #6) and of PR #2 are not objects in this repository
(they live in `MahmouddFouadd/Story-game-`); their content is verified through `main`, not through the SHA.

## 2. Complete integration matrix

| PR | State | Functionality | Already in another PR / `main`? | Superseded / fixes | Remaining issues | Merge order |
|---|---|---|---|---|---|---|
| 1 | **SUPERSEDED** | Manus↔GitHub comparison record + progress rows | No | Contradicted by later work: it calls the Manus runtime "authoritative", cites `story-game-` URLs and 47 `db:verify` checks | 9 commits behind `main`; stale identity and stale validation counts | none — recommend close |
| 2 | **DUPLICATE** | `toPlayerSafeCard` allowlist + tests + routers use | **Yes — `main` via PR #3** | #3 | Docs hunks in `MISSING_FEATURES.md`/`PROJECT_AUDIT.md` only; nothing functional left | none — recommend close |
| 3 | COMPLETE | Phase 2 security remediation (playable payload, room passwords, rate limits) | merged | — | PR body says draft/security prerequisites; content is merged and CI green | — |
| 4 | DUPLICATE (closed) | auto-deploy workflow | superseded by #5 | #5 is the clean re-cut | closed as intended | — |
| 5 | COMPLETE | push→production Pages deploy | merged | — | later narrowed by #11 | — |
| 6 | COMPLETE | `MicEnv` environment for production deploy | merged | — | — | — |
| 7 | **NEEDS FIX (external) / READY FOR REVIEW** | Pages `API_ORIGIN` fallback to the `storyquest` Worker for `*.story-game-ck6.pages.dev` | not in `main` | not duplicated by #11 | CI red only on `Workers Builds: story-game`, which no branch can fix (see §9) | after #9/#11 |
| 8 | COMPLETE | fetch-cause classification for Worker health | merged | — | — | — |
| 9 | **READY FOR REVIEW** (was BLOCKED) | `service_role` grants, `backend:verify`, HSTS, sign-in redirect | conflict with `main` (#10 touched `supabase.ts`); grants not in `main` | sign-in redirect superseded by #10 | fixed on the branch in this task | 1st |
| 10 | COMPLETE | email confirmation callback + OTP recovery + resend | merged | supersedes #9's redirect | live Supabase Site URL/redirect list still unset (platform) | — |
| 11 | **READY FOR REVIEW** (`MERGEABLE`, CI re-running) | `card_categories` idempotency, preview-only workflow, stale repo refs, audit doc | not in `main` | does not duplicate #7/#9 by design | depends on #9 for a working Worker data path; seed collision fixed in this task | 2nd |

## 3. Complete / superseded / duplicated / blocked

- **COMPLETE:** #3, #5, #6, #8, #10 (merged, CI green, content verified in `main`).
- **SUPERSEDED:** #1 (documentation snapshot with an outdated authority claim). #4 is a closed duplicate of #5.
- **DUPLICATE:** #2 — every functional hunk is in `main` (see §4).
- **BLOCKED → READY FOR REVIEW:** #9 was `CONFLICTING` and carried an over-broad migration; both are resolved on
  the branch. It is still *operationally* blocked until the owner can apply SQL (see §12).
- **NEEDS FIX (cannot be fixed from the repository):** the `Workers Builds: story-game` check on PR #7.
- **ABANDONED BRANCH:** `feature/nahumia-card-import` — zero commits ahead of `main`.

## 4. Exact fixes already present in later PRs

| Earlier work | Where it landed | Evidence |
|---|---|---|
| PR #2 `server/playerCard.ts` + `playerCard.test.ts` + `routers.ts` use | PR #3 (merged) | `git log --diff-filter=A origin/main -- server/playerCard.ts` → `eead9ae Phase 2 security remediation review (#3)`; `routers.ts:1079` and `:1128` call `toPlayerSafeCard` |
| PR #9 `signUp({ emailRedirectTo: origin + "/login" })` | PR #10 (merged) | `main:client/src/lib/supabase.ts` uses `getEmailConfirmationRedirect(window.location.origin)` in both `signUp` and `resendSignupConfirmation` |
| PR #9 HSTS header | not yet in `main` — still only on the #9 branch | `worker/index.ts`, `functions/api/[[path]].ts`, `client/public/_headers` |
| PR #7 `API_ORIGIN` fallback | not in `main`; #11 deliberately does not duplicate it | PR #7 diff, `docs/STORYQUEST_AUDIT_FOLLOWUP.md` |
| PR #11 category idempotency | not in `main` | 140000 diff vs `main` |

Because #10 replaced the redirect, #9's only `supabase.ts` hunk is dead code. Resolving the conflict in favour of
`main` (done on the branch) removes the conflict without losing any behaviour.

## 5. Remaining issues that genuinely require implementation

1. **`service_role` data privileges do not exist in the live database** — fixed on the PR #9 branch
   (`20261130150000_storyquest_service_role_grants.sql`), not yet applied. This is the root cause of
   "API returns 403/empty" against production.
2. **`service_role` currently holds TRUNCATE/REFERENCES/TRIGGER** on all tables. The same migration now revokes
   them and removes them from the schema's default privileges for new tables.
3. **Migration `140000` is unapplied**, so the current Worker cannot read `card_categories` (PGRST205) or call
   `sq_submit_stage_card` / `sq_stage_category_state` / the 4-argument `sq_place_card`.
4. **PR #11's seed could abort** on a PK collision — fixed on the branch.
5. **`Workers Builds: story-game`** fails on every push to PR #7: external project configuration, see §9.
6. **No playable content**: `stories = 0`, `cards = 0` in production. Even with a correct schema the game has
   nothing to play until `pnpm content:import` (or Content Studio) runs.

## 6. Files changed and commits created during this task

### PR #9 branch `fix/backend-connection-and-auth-hardening`

| Commit | What |
|---|---|
| `9ac9b72` | `Merge remote-tracking branch 'origin/main'` — resolves the only conflict (`client/src/lib/supabase.ts`) in favour of `main`, because PR #10 supersedes that hunk |
| `c38ec6d` | Narrow `service_role` grants to the 19 tables the Worker queries; drop the blanket `ALL`/routine grants; extend `db:verify` |
| `82465eb` | Revoke `TRUNCATE/REFERENCES/TRIGGER` from `service_role` (live ACL is `Dxtm`), remove them from default privileges, add a converging regression check |

Files: `supabase/migrations/20261130150000_storyquest_service_role_grants.sql`,
`scripts/verify-supabase-schema.mjs`, plus the merge resolution in `client/src/lib/supabase.ts`.

### PR #11 branch `audit/storyquest-consolidation`

| Commit | What |
|---|---|
| `724c38b` | Untargeted `ON CONFLICT DO NOTHING` in the `card_categories` seed + the PGlite evidence in `docs/STORYQUEST_AUDIT_FOLLOWUP.md` |
| (this report) | Adds `docs/STORYQUEST_COMPLETE_INTEGRATION_AUDIT.md`; corrects the stale preview host in `DEPLOYMENT_PLAN.md` |

Files: `supabase/migrations/20261130140000_storyquest_card_categories.sql`,
`docs/STORYQUEST_AUDIT_FOLLOWUP.md`, `DEPLOYMENT_PLAN.md`, this report.

### Local only (never pushed)

- `trial/integration` — a throwaway merge of `main` + #9 + #11 + #7 used to prove the recommended order composes
  and passes every check. `main` was never touched.

## 7. CI and local test results

### Local, this environment (Node 24, pnpm 10.18.0, frozen lockfile)

| Check | `main` | PR #9 branch | PR #11 branch | Integrated trial (`main`+#9+#11+#7) |
|---|---|---|---|---|
| `pnpm check` | PASS | PASS | PASS | PASS |
| `pnpm lint` | PASS | PASS | PASS | PASS |
| `pnpm test` | PASS (106 passed, 4 skipped) | PASS (106/4) | PASS (106/4) | PASS (106/4) |
| `pnpm db:check` | **FAIL** — `DATABASE_URL is required` (environmental) | PASS with placeholder URL | PASS with placeholder URL | PASS with placeholder URL |
| `pnpm db:verify` | PASS | PASS (**98** checks) | PASS (77 checks) | PASS (**100** checks) |
| `pnpm cf:verify` | PASS (19/19) | PASS | PASS | PASS (19/19) |
| `pnpm realtime:verify` | PASS (2-client workerd + DO + PostgreSQL) | not re-run* | not re-run* | PASS |
| `pnpm build` | PASS | PASS | PASS | PASS |
| `pnpm build:static` | PASS | not re-run* | not re-run* | PASS |
| `pnpm worker:dry-run` | PASS | PASS | not re-run* | PASS |
| `pnpm browser:accept` | **UNAVAILABLE** — Chromium cannot start: `libglib-2.0.so.0: cannot open shared object file`; no root/apt in this sandbox | — | — | UNAVAILABLE (same reason) |
| `pnpm db:verify` simulated live ACL | — | PASS ("re-applying the grant migration revokes a blanket TRUNCATE privilege") | — | PASS |

\* Not re-run on that branch because the change is confined to SQL/scripts/docs; the same checks were run on the
integrated tree that contains all of them.

`pnpm browser:accept` did start its full stack (worker + fake Supabase + test SQL endpoint, which passed its
token check) and failed only when launching Chromium. **No UI or two-client gameplay behaviour was verified in
this audit.** Do not treat the category-limit UI as verified.

### GitHub Actions on the open PR heads

| PR | Rollup | Notes |
|---|---|---|
| #7 (`65c60dd`) | FAILURE | only `Workers Builds: story-game`; lint/typecheck/test/build, Cloudflare Pages, mobile, Supabase Preview all pass or skip |
| #9 (`82465eb`, after this task) | **SUCCESS** | GitHub reports `MERGEABLE` / merge state `CLEAN`; lint/typecheck/test/build, Cloudflare Pages, mobile and Supabase Preview all pass or skip |
| #11 (`bf73cef`, after this task) | PENDING | previous head `4254947` was SUCCESS; the new run had not finished when this audit closed, so GitHub reports `MERGEABLE` with state `UNSTABLE` |

## 8. Database schema and migration reconciliation

Read-only inspection of project `zlcshyehpcybkwtxnacm` (`Story-game-`, PostgreSQL 17, ACTIVE_HEALTHY).
No statement other than `SELECT` was issued.

### 8.1 Recorded migration history

```
20261130120000  storyquest_core_schema
20261130120100  storyquest_functions_triggers
20261130120200  storyquest_rls
```

### 8.2 Expected files in `main` vs actual objects

| Migration | Recorded | Actually applied? | Evidence |
|---|---|---|---|
| `20261130120000_storyquest_core_schema` | yes | yes | 15 core tables, enums, indexes |
| `20261130120100_storyquest_functions_triggers` | yes | yes | `handle_new_user`, `guard_profile_role`, `is_super_admin`, … |
| `20261130120200_storyquest_rls` | yes | yes | RLS on all 15 tables; anon/authenticated ACLs match the policy file |
| `20261130120300_storyquest_storage_realtime` | **no** | **yes** | 4 storage buckets; 8 tables in `supabase_realtime` |
| `20261130130000_storyquest_atomic_gameplay` | **no** | **yes** | `sq_join_room`, `sq_draw_card`, `sq_place_card(3)`, `sq_submit_answer`, `sq_activate_room`, `sq_public_card`, `sq_raise`, `sq_resolve_claim`; `score_ledger` present |
| `20261130140000_storyquest_card_categories` | no | **NO** | see 8.3 |
| `20261130150000_storyquest_service_role_grants` (PR #9) | no | **NO** | not applied, not on `main` yet |

The live database is therefore **two migrations ahead of its own history and one migration behind the code**.

### 8.3 What `140000` would have to add (all currently missing)

- `public.card_categories`, `public.stage_category_limits`, `public.accepted_stage_cards`,
  `public.game_stage_category_progress`.
- `cards.category_id` (NOT NULL, default 2) and `cards.puzzle_piece_id`.
- `story_stages.completion_mode` (`exact` | `maximum`).
- `sq_submit_stage_card(bigint,bigint,bigint,text)`, `sq_stage_category_state(bigint)`,
  `sq_place_card(bigint,bigint,text,text)`.
- The publication guard's category-aware checks and the stage-completion rewrite.

Tables present in the live `public` schema today (15): `audit_events`, `card_claims`, `cards`, `game_rooms`,
`game_sessions`, `profiles`, `puzzle_pieces`, `room_players`, `room_teams`, `score_ledger`,
`stage_puzzle_configs`, `stories`, `story_stages`, `team_puzzle_discoveries`, `team_stage_progress`.

### 8.4 Privilege reality (the most important finding)

`service_role` on every public table: **`Dxtm`** — TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, and **no**
`SELECT/INSERT/UPDATE/DELETE`. Sequences: no privileges at all. Functions: correct
(`{postgres=X,service_role=X}` on the `sq_*` entry points, nothing for `anon`/`authenticated`).

Consequences: every Worker read/write fails with PostgREST 403/`permission denied`, while the role can truncate
every table. Both halves are fixed by PR #9's migration as narrowed in this task.

The harmful default ACL also survives: for tables created by `postgres` in `public`, the default is
`anon=Dxtm, authenticated=Dxtm, service_role=Dxtm`. PR #9 removes the `service_role` part only.
**Recommended follow-up (not applied — it changes the browser roles and deserves its own review):**

```sql
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
```

`anon`/`authenticated` never need TRUNCATE, and today every newly created table would silently grant it.
`MAINTAIN` is left on `service_role` because it allows only VACUUM/ANALYZE/REINDEX and is not portable to
PostgreSQL releases before 17 used by the PGlite test harness.

### 8.5 Data state

| Table | Rows |
|---|---|
| `auth.users` | 4 (all e-mail confirmed) |
| `profiles` | 4 |
| `stories` | 0 |
| `cards` | 0 |
| `game_rooms` | 0 |
| `card_claims` | 0 |

Replaying `140000` would not destroy gameplay content because none exists. It *would* touch the 4 profiles
indirectly only through publication guards, not through data rewrites. The real risk is structural: the
migration is not written to survive arbitrary partial execution (`alter table … add column` without `IF NOT
EXISTS`, `create table` without `IF NOT EXISTS` for everything except `card_categories`).

### 8.6 Migration reconciliation plan (owner-executed, outside this task)

1. Take a restorable backup (§11). Do not proceed without it.
2. **Do not** replay `120300`/`130000`: they are already applied. Replaying them would fail on existing objects.
3. Record what is already applied so tooling stops disagreeing with reality:
   `insert into supabase_migrations.schema_migrations (version, name) values
   ('20261130120300','storyquest_storage_realtime'), ('20261130130000','storyquest_atomic_gameplay')
   on conflict do nothing;` — only after the owner has confirmed the objects match those files.
4. Apply `20261130140000` (with PR #11's seed fix) in a **non-production** project first; then apply
   `20261130150000` from PR #9.
5. Verify with `pnpm db:verify` locally and with read-only catalog checks on the target:
   `has_table_privilege('service_role','public.cards','SELECT')` must be `true` and
   `…,'TRUNCATE')` must be `false`.
6. Only then consider a production apply, under a separate, explicit approval.

Because `140000` starts from the state left by `130000` and the live database is exactly in that state, the
clean sequence (record `120300`/`130000`, then apply `140000`) is consistent — but that must be *verified*
against the live objects, not assumed from this report.

## 9. Cloudflare Pages and Worker configuration findings

**Identities are correct in the repository.** `wrangler.jsonc` and `wrangler.worker.jsonc` both name the Worker
`storyquest`; no file references a Worker named `story-game`. `story-game` exists only as the name of a
Cloudflare **Workers Builds** integration and a Pages project, not as a Worker deployed from this repo.

| Item | Finding |
|---|---|
| Pages project | `story-game`, production host `https://story-game-ck6.pages.dev`; Git integration from `main` is the production path |
| `wrangler.jsonc` | Pages config: `name: storyquest`, `pages_build_output_dir: dist/public`, **no `main`** |
| `wrangler.worker.jsonc` | Worker config: `main: worker/index.ts`, `nodejs_compat`, assets `dist/public` with SPA `not_found_handling`, `RoomCoordinator` DO + `v1` migration, `ENVIRONMENT=production` |
| `Workers Builds: story-game` (failing) | Root build runs `npx wrangler preview` from the repository root. The root config is Pages-only, so wrangler reports `Missing entry-point to Worker script or to assets directory`. **No repository change can fix this** — the build command and config path live in the Cloudflare project settings. Fix: point that project at `wrangler.worker.jsonc` with deploy command `npx wrangler deploy --config wrangler.worker.jsonc`, or disable Workers Builds for it (the canonical deploy is `pnpm worker:deploy`) |
| PR #7's `"previews": {}` | Valid in the wrangler schema (`PreviewsConfig`, a Worker Previews block) but a **no-op** for this failure; the commit message says it was added to retrigger a build. Harmless; remove only if you want the file to stop implying it does something |
| PR #7 fallback | `API_ORIGIN` wins when set; otherwise hosts ending in `story-game-ck6.pages.dev` (and its preview aliases) proxy to `https://storyquest.michaelwagdy4.workers.dev`; anything else still gets the explicit 503. Guarded and narrow; correct as written |
| Duplicate production path | Until PR #11 merges, `.github/workflows/deploy-cloudflare-pages.yml` still deploys Production on push to `main` **and** the Pages Git integration does too. After #11 it is manual Preview only |
| `_redirects` warning | The Worker build logs `Infinite loop detected … /* /index.html 200` and ignores the rule. It is redundant for the Worker (which uses `not_found_handling: single-page-application`) but still needed by Pages. **Update 2026-12:** Cloudflare now rejects it (code 100324) and fails `wrangler deploy`; `scripts/prepare-worker-assets.mjs` removes it from the Worker upload before every `worker:*` command |
| Stale references | `package.json` repository URL (`Story-game-.git`) — fixed by PR #11. `DEPLOYMENT_PLAN.md` preview host `<branch>.storyquest.pages.dev` — fixed by PR #11. `PROJECT_SETUP_REPORT.md` line 220 quotes the live project *name* `Story-game-`, which is factual. `docs/MANUS_INTEGRATION.md` (PR #1) keeps the old URL because #1 is superseded |
| Supabase Auth config | `site_url` unset and `redirect_urls` empty (PR #9/#10 report this). Until the dashboard lists `https://storyquest.michaelwagdy4.workers.dev/**` and (optionally) `http://localhost:3000/**`, confirmation e-mails have no usable destination |

## 10. Recommended final merge order and dependencies

1. **#9** (`fix/backend-connection-and-auth-hardening`) — self-contained, CI green, now mergeable, and the
   prerequisite for the Worker having any database access at all.
2. **#11** (`audit/storyquest-consolidation`) — rebased on current `main`, no conflicts, documents the #9/#7
   dependencies, and makes Actions preview-only.
3. **#7** (`fix/cloudflare-pages-api-origin-fallback`) — independent; merge if you want the proxy to survive a
   missing `API_ORIGIN`, otherwise configure `API_ORIGIN` and close it.
4. **Close #2** (duplicate of #3) and **close #1** (superseded snapshot).
5. **Delete `feature/nahumia-card-import`** after the owner confirms it is abandoned (it is 0 commits ahead).

All three merges were rehearsed locally in this order on `trial/integration`; they compose with **no conflicts**
and the integrated tree passes `check`, `lint`, `test`, `db:check`, `db:verify` (100 checks), `cf:verify`,
`realtime:verify`, `build`, `build:static`, and `worker:dry-run`.

Merging #9 and #11 does **not** deploy anything: #11 makes the Actions workflow preview-only and Pages Git
integration still publishes `main`. Sequence merge and release separately.

## 11. Production backup and restore requirements

The project is on Supabase **Free**. Automatic daily backups are a Pro/Team/Enterprise feature; there is no
retained backup and no evidence of a successful restore. This environment has no `SUPABASE_ACCESS_TOKEN`,
Supabase CLI, `pg_dump`, or Docker, so it cannot produce or verify one.

Before any schema change on production:

1. Owner exports the production database (`pg_dump`/Supabase dashboard export or `supabase db dump`), stores it
   off-platform, and records its timestamp and checksum.
2. Owner restores that dump into a **separate** project or local PostgreSQL and confirms 4 `auth.users`/`profiles`
   and an empty gameplay state come back.
3. Only then prepare the reconciliation migration from §8.6 and apply it to that restored copy first.

A "backup" that has never been restored is not a backup, and this audit does not treat one as existing.

## 12. Exact remaining blockers before Production release

| # | Blocker | Owner action |
|---|---|---|
| 1 | No restorable backup / restore test | §11 |
| 2 | `service_role` has no data privileges (Worker 403 on every query) | apply PR #9's `150000` after merge |
| 3 | `service_role` holds TRUNCATE/REFERENCES/TRIGGER | same migration (revokes them) |
| 4 | Migration `140000` unapplied (categories, limits, completion mode, new RPCs) | apply `140000` (with #11's seed fix) |
| 5 | Migration history disagrees with the database (`120300`, `130000`) | record them after object verification |
| 6 | Supabase Auth `site_url` / redirect allow-list unset | configure `https://storyquest.michaelwagdy4.workers.dev/**` |
| 7 | `Workers Builds: story-game` fails on every PR | repoint to `wrangler.worker.jsonc` or disable |
| 8 | No playable content (`stories = 0`, `cards = 0`) | run the content import / Content Studio publish |
| 9 | Two production publishing paths until #11 merges | merge #11 |
| 10 | No UI / two-client verification in this audit | run `pnpm browser:accept` on a machine with browser system libraries |
| 11 | `anon`/`authenticated` default ACL still grants TRUNCATE on future tables | optional follow-up in §8.4 |

**Nothing in this list was attempted here.** Every production-facing step above requires the owner's explicit
approval, a verified backup, and a separate release decision.
