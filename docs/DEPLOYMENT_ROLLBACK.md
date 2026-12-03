# Deployment and rollback

Target: **Cloudflare Workers** (API + SPA assets + Durable Object) with
**Supabase** (Postgres, Auth, Storage).

Two Cloudflare configs exist on purpose:

| File | Purpose |
| --- | --- |
| `wrangler.worker.jsonc` | The new Worker: `worker/index.ts`, static assets from `dist/public`, `ROOM_COORDINATOR` binding, migration `v1` |
| `wrangler.jsonc` | The transitional Pages project (`functions/api/[[path]].ts` proxy), kept for the current Pages deployment until cutover |

---

## 1. Prerequisites

| Secret / variable | Where | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | Worker secret | `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker secret | **Server only.** Bypasses RLS. Never in the SPA, never committed |
| `SUPABASE_ANON_KEY` | Worker variable or secret | Publishable; served to the browser by `/api/config` |
| `APP_ORIGIN` | Worker variable | Public origin, used for CORS preflight |
| `CLOUDFLARE_API_TOKEN` | CI secret / local env | Deploy only. Needs Workers Scripts: Edit, Durable Objects: Edit, Zone read |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | `.env` (local only) | `vite dev` has no Worker; the dev plugin mirrors `/api/config` from these |

`.env` is gitignored. Do not add service-role keys to any `VITE_*` variable —
those are compiled into the browser bundle.

---

## 2. Supabase

### Apply the migrations

```bash
npx supabase link --project-ref <ref>
npx supabase db push          # applies supabase/migrations/*.sql in filename order
```

Or, without the CLI, paste each file into the dashboard SQL editor in filename
order. Files are plain PostgreSQL; only `auth.*`, `storage.*` and
`supabase_realtime` are Supabase-provided.

Current migrations:

| File | Contents |
| --- | --- |
| `20261130120000_storyquest_core_schema.sql` | 15 tables, enums, indexes, constraints |
| `20261130120100_storyquest_functions_triggers.sql` | `updated_at`, profile provisioning, role guard, publication guard |
| `20261130120200_storyquest_rls.sql` | RLS on every table, least-privilege grants |
| `20261130120300_storyquest_storage_realtime.sql` | 4 buckets, storage policies, realtime publication |
| `20261130130000_storyquest_atomic_gameplay.sql` | `sq_*` atomic gameplay functions |

### Verify

```bash
pnpm db:verify        # applies every migration to in-process PostgreSQL and asserts 47 behaviours
```

Against the hosted project, spot-check RLS:

```sql
select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity;   -- expect 15
select count(*) from pg_policies where schemaname = 'public';           -- expect 28
select count(*) from storage.buckets;                                   -- expect 4
select count(*) from pg_publication_tables where pubname = 'supabase_realtime'; -- expect 8
```

### First administrator

New accounts are provisioned as `player` by the `on_auth_user_created`
trigger. Promote the first administrator once, from the SQL editor:

```sql
update public.profiles set role = 'super_admin' where email = 'owner@example.com';
```

> The storage policies in `20261130120300_…` need a role that owns
> `storage.objects`. If the SQL editor reports `must be owner of table objects`,
> the buckets and the publication still apply; run just the storage policy
> section from a role that owns the table, or manage uploads through the Worker
> (which uses the service role and bypasses storage RLS).

---

## 3. Cloudflare Worker

### Build and bundle check (no credentials needed)

```bash
pnpm build:static
pnpm worker:dry-run        # bundles for workerd, validates the DO migration
```

### Local runtime

```bash
# .dev.vars is gitignored; use throwaway values only
pnpm worker:dev            # http://127.0.0.1:8787
curl -s localhost:8787/api/health
curl -s localhost:8787/api/config
```

### Secrets and deploy

```bash
npx wrangler secret put SUPABASE_URL --config wrangler.worker.jsonc
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config wrangler.worker.jsonc
npx wrangler secret put SUPABASE_ANON_KEY --config wrangler.worker.jsonc

pnpm worker:deploy         # wrangler deploy --config wrangler.worker.jsonc
```

`pnpm worker:deploy` requires `CLOUDFLARE_API_TOKEN` in the environment (or
`wrangler login`). Without it, deployment cannot proceed — this repository has
been bundled and smoke-tested on workerd, but not published.

### Preview first

```bash
npx wrangler versions upload --config wrangler.worker.jsonc
```

This returns a versioned preview URL without moving traffic. Verify on it:

1. `GET /api/health` → `200`, `database: "supabase-connected"`.
2. `GET /api/config` → returns the project URL and the anon key only.
3. `/` and a deep link such as `/play/ABC123/1` → `200 text/html`.
4. Sign in at `/login`; `/workspace` loads with the right role.
5. Two browsers join one room, both ready, host starts; card draw, placement
   and score updates appear for both; final results render.
6. `wrangler tail --config wrangler.worker.jsonc` shows no `[trpc] internal
   error` lines.

Only then promote with `pnpm worker:deploy`. Do not change DNS or remove the
legacy backend without explicit approval.

---

## 4. CI/CD

`.github/workflows/ci.yml` runs on every push to `main`, every pull request and
`workflow_dispatch`:

```text
pnpm install --frozen-lockfile
pnpm lint
pnpm check                     # SPA + server + Worker contract, Worker platform
pnpm db:check                  # migration chain consistency
pnpm db:verify                 # migrations, RLS, atomic functions (PGlite)
pnpm test                      # unit + API + realtime protocol
pnpm build                     # SPA + server bundle
pnpm worker:dry-run            # workerd bundle + ROOM_COORDINATOR + migration v1
pnpm cf:verify                 # Pages layer on workerd
pnpm realtime:verify           # two clients, real workerd + real Durable Object
```

Every step is deterministic and credential-free; a failure fails the job (no
`continue-on-error`, no conditional skipping). `pnpm db:verify` needs no
Supabase project (in-process PostgreSQL) and `pnpm worker:dry-run` bundles
locally without a Cloudflare account, so a missing secret can never silently
disable either gate.

`pnpm realtime:verify` runs the real Worker and Durable Object against a local
PostgREST stand-in. It proves presence, readiness, host authorization, countdown
authority, exactly-once activation, reconnect recovery, schema rejection and
rate limiting without needing live credentials. Live-database behaviour is a
separate, explicitly reported run (`wrangler dev` with real secrets, or a
deployed preview).

**CI itself does not deploy.** The Worker is published only by
`.github/workflows/deploy-worker.yml`, which runs after a **successful CI run of
a push to `main`** (or a manual dispatch with the confirmation `deploy`). The
job declares the GitHub environment **`MicEnv`**: the Cloudflare credentials
(`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) are environment secrets of
`MicEnv`, so a job that does not name that environment cannot see them. It
builds the SPA (`pnpm build:static`) before `pnpm worker:deploy`, then checks
that `/api/health` reports `supabase-connected` and that the live HTML references
the `assets/index-*.js` bundle that was just built, so a stale deployment fails
the job instead of passing silently. Never echo the secrets; use
`wrangler secret put` or the dashboard.

> **Incident 2026-12 (React #310 in production).** The source fix for the
> ContentStudio hook-order bug was already on `main`, but production kept
> serving an old bundle: the deploy job never declared `MicEnv`, so its secrets
> resolved empty, and it did not rebuild the SPA. The workflow now declares the
> environment, rebuilds, and verifies the served bundle hash.

---

## 5. Rollback

### Worker code

```bash
npx wrangler deployments list --config wrangler.worker.jsonc
npx wrangler rollback <deployment-id> --config wrangler.worker.jsonc
```

Rollback is a pointer move: assets and bindings revert together. Durable Object
storage is preserved (`new_sqlite_classes` migration `v1` is additive; never
edit or reorder an applied migration tag).

### Database

Migrations are forward-only. Two safe routes:

1. **Point-in-time restore** — Supabase dashboard → Database → Backups. Choose a
   timestamp before the migration; this reverts data and schema together.
2. **Targeted reverse** — for the atomic gameplay layer only:

```sql
drop function if exists public.sq_activate_room(bigint, uuid);
drop function if exists public.sq_submit_answer(bigint, bigint, text, text);
drop function if exists public.sq_place_card(bigint, bigint, text);
drop function if exists public.sq_resolve_claim(bigint, bigint, text, boolean);
drop function if exists public.sq_draw_card(text, bigint, text);
drop function if exists public.sq_join_room(text, text, text, text, bigint);
drop function if exists public.sq_raise(text, text);
drop function if exists public.sq_public_card(public.cards);
```

Tables, RLS and data are untouched by that reverse; only the Worker's atomic
paths stop working, so roll the Worker back first.

### Legacy backend

`server/`, `drizzle/`, `functions/` and `wrangler.jsonc` are untouched by this
migration. The Express API can keep serving `/api/trpc` while the Worker is
verified; switching the proxy target or retiring the server is a separate,
explicitly approved step.
