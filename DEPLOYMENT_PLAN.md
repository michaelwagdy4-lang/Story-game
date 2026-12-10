# StoryQuest — Deployment Plan

> **Outdated.** This describes the legacy Express/MySQL/Manus backend. The
> live app runs on a Cloudflare Worker with Supabase: see
> `docs/DEPLOYMENT_ROLLBACK.md`, `docs/WORKER_API.md` and `CHANGELOG.md`.

## 1. Environments

| Environment | Purpose | Backend | URL |
| --- | --- | --- | --- |
| Local | Development | MySQL + Manus dev credentials | `http://localhost:3000` |
| Preview | Review each change | Cloudflare Pages (branch deploy) + preview Node API + preview database | `<branch>.story-game-ck6.pages.dev` |
| Production | Live game | Cloudflare Pages (production branch) + production Node API + production database | custom domain via Cloudflare DNS |

Preview and production must never share a database, a Supabase project or a
Manus project. The gameplay integration suite deletes rows it seeds.

## 2. Credentials required (nothing below is present in the repository)

| Need | Where it goes | Status |
| --- | --- | --- |
| MySQL connection string (prod + preview) | API host `DATABASE_URL` | **Missing — required** |
| `MANUS_JWT_SECRET` (32+ bytes) | API host | **Missing — required** |
| Manus project + OAuth + storage credentials | API host; public ones also at build time | **Missing — required** |
| Cloudflare account access, Pages project, API token | GitHub secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; variable `CLOUDFLARE_PAGES_PROJECT`; Pages project variable `API_ORIGIN` | **Provided by the owner, not reachable from this session — see the report's Cloudflare access check** |
| Cloudflare zone for the custom domain | Cloudflare DNS | **Missing — permission required** |
| Supabase project URL + anon key + service role key + DB URL | API host (service key) / build (anon key) | **Missing — only needed at cutover** |
| Node API host (Render/Fly/Railway/VPS) | DNS + `API_ORIGIN` | **Missing — decision required** |

## 3. Database migrations

The runtime database is **MySQL**. Migrations live in `drizzle/` and are applied
with `pnpm db:migrate`.

```bash
pnpm db:check     # journal + snapshot consistency (no database needed)
pnpm db:generate  # only when drizzle/schema.ts changes
pnpm db:migrate   # apply to $DATABASE_URL
```

Rules:

- Back up before migrating production. All current migrations are additive
  (`CREATE TABLE`, `ADD COLUMN`, `CREATE INDEX`); none drop data.
- Never edit an applied migration. Add a new one.
- `drizzle/legacy-manual/` holds two superseded hand-written files that were
  never journaled. **If your database already had them applied manually**, the
  consolidated `0004_puzzle_and_claim_keys.sql` will fail on duplicate
  table/column. In that case mark `0004` as applied in Drizzle's migrations table
  instead of re-running it, and reconcile with `pnpm db:check`.
- Do not run destructive migrations against production without explicit
  approval.

## 4. Cloudflare Pages (static client + API proxy)

Configuration in the repository:

- `wrangler.jsonc` — Pages project name, `pages_build_output_dir: dist/public`,
  compatibility date `2026-11-01`.
- `functions/api/[[path]].ts` — same-origin proxy that forwards `/api/*` to
  `API_ORIGIN`, so the browser keeps calling `/api/trpc` and cookies stay
  first-party.
- `client/public/_redirects` — SPA fallback `/* /index.html 200`.
- `client/public/_headers` — security headers and immutable caching for
  `/assets/*`.
- `.github/workflows/deploy-cloudflare-pages.yml` — manual Preview build and
  publish only; Cloudflare Pages Git integration publishes Production from `main`.
- `scripts/verify-pages-functions.mjs` — credential-free test of the Pages layer.
- `scripts/cloudflare-preflight.mjs` — read-only token/account/project/permission
  check.

### 4.1 Verified locally, without a Cloudflare account

`pnpm cf:verify` starts `wrangler pages dev` on **workerd** (the same engine the
edge runs) against the built SPA, with a stub API replacing Express, and asserts
the behaviour below. `wrangler pages functions build` also proves the Function
bundles for the Workers runtime with no Node-only APIs.

| Check | Result |
| --- | --- |
| Function compiles for the Workers runtime | pass |
| `GET /api/health` proxied to the API | 200, stub body returned |
| `x-forwarded-host` / `x-forwarded-proto` | set |
| `cache-control: no-store` + security headers on API responses | applied |
| `Set-Cookie` passthrough | preserved (cookies stay first-party) |
| `POST /api/trpc/...` method, JSON body, client cookie | forwarded intact |
| `GET /` and deep link `/play/ABC123/1` | 200 `index.html` |
| hashed `/assets/*.js` | `cache-control: … immutable` |
| `API_ORIGIN` unset | `/api/*` → 503 JSON naming the variable |

Not covered by this: the real edge, WAF/bot settings, the account's Pages project,
TLS and DNS. Those need the account and a deployment.

### 4.2 Deploying (requires the account)

1. `pnpm build` locally and confirm `dist/public/index.html` plus
   `dist/public/api/platform/config.js` exist. The config file is generated at
   build time, so `MANUS_PROJECT_ID`, `MANUS_OAUTH_PORTAL_URL`,
   `MANUS_API_URL` and `MANUS_API_BROWSER_KEY` must be set in the build
   environment.
2. Create the Pages project once (dashboard → Workers & Pages → Create → Pages,
   or `wrangler pages project create <name>`). CI cannot create it: `wrangler
   pages deploy` needs the project to exist already.
3. Set the project variable `API_ORIGIN` (Pages → Settings → Environment
   variables) for **both** Preview and Production, unless the separately reviewed
   API fallback in PR #7 is merged. Without either, `/api/*` returns 503.
4. Run the GitHub Actions workflow with `environment: preview`. It publishes to
   a branch named `preview`; this workflow has no Production target.
5. Open the preview and check: landing page renders, `/api/health` returns
   `{"status":"ok"}`, sign-in round-trips, and the board loads.
6. Add the custom domain in Pages, then a proxied `CNAME` in Cloudflare DNS.
   SSL/TLS mode must be **Full (strict)**; leave "Always Use HTTPS" on. DNS
   changes need explicit approval.
7. Production is published by the Cloudflare Pages Git integration when approved
   changes reach `main`. Do not dispatch GitHub Actions to publish Production.

### 4.3 Required token permissions

One API token (My Profile → API Tokens → Create Token → Custom token) is enough:

| Scope | Permission | Why |
| --- | --- | --- |
| Account → Cloudflare Pages | Edit | upload deployments |
| Account → Account Settings | Read | list accounts during preflight |
| Account → Workers Scripts | Read | optional inventory |
| Zone → Zone | Read | optional, custom-domain discovery |

Limit **Account Resources** to the StoryQuest account (and **Zone Resources** to
its zone if a domain will be attached). Verify without printing the token:

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_PAGES_PROJECT=… \
  pnpm cf:preflight        # exits non-zero while something is missing
```

Caching policy: hashed assets under `/assets/*` are immutable — Pages sets
`Cache-Control: public, max-age=31536000, immutable` for fingerprinted files.
HTML must not be cached long-term; the SPA fallback returns `index.html` with
revalidation. `/api/*` must never be cached (the proxy forwards the API's own
headers; do not add a cache rule for `/api/*`).

Limitations, stated plainly:

- Cloudflare Pages hosts the **client only**. The Express/tRPC API needs a Node
  host; Workers cannot run this server (TCP MySQL, Express, Manus SDKs).
- The Pages layer is verified on the local Workers runtime, but never on an
  account: the real edge, DNS, TLS and the project's own settings are untested
  until the first preview deploy. Treat that deploy as the integration test.
- Realtime multiplayer does not depend on this layer, but it does need a Node
  host that keeps a persistent process; Pages alone cannot host it.

## 5. Node API host

Any Node 20+ runtime with a persistent process:

```bash
pnpm install --frozen-lockfile
pnpm build
NODE_ENV=production node dist/index.js    # binds 0.0.0.0:$PORT
```

Health endpoint: `GET /api/health`. Set all server-side variables from
`.env.example`. The Dockerfile at the repository root builds the same artifact.

Because the session cookie is `SameSite=None; Secure`, the API must be served over
HTTPS even behind the Pages proxy.

## 6. Supabase (cutover track)

Prepared and verified in SQL, **not yet used by the runtime**:

1. Create the Supabase project.
2. Apply `supabase/migrations/*.sql` in filename order, either with
   `supabase db push` (CLI, linked project) or by pasting each file into the SQL
   editor. The files are plain PostgreSQL and were executed end-to-end against a
   real Postgres engine by `pnpm db:verify`.
3. Confirm in the dashboard: 15 tables with RLS enabled, 4 storage buckets, the
   `supabase_realtime` publication listing the 8 game tables.
4. Create the first super admin:
   `update public.profiles set role = 'super_admin' where email = '...';`
5. Application cutover (not done here, see MISSING_FEATURES.md):
   Postgres Drizzle dialect → Supabase Auth JWT verification → storage buckets →
   realtime subscriptions → retire Manus credentials.
6. Only switch `DATABASE_URL` to `SUPABASE_DB_URL` after the data migration
   (`pg_dump`/`pgloader`) and a full regression run on a preview environment.

## 7. CI/CD

`.github/workflows/ci.yml` (on push and pull request): install → lint →
typecheck → migration check → Supabase schema verification → tests → build.

`.github/workflows/deploy-cloudflare-pages.yml` (manual Preview only): builds and
publishes to the Preview branch. It cannot target Production. The Cloudflare
Pages Git integration is the sole configured Production path from `main`.
Required configuration for this manual Preview workflow:

| Kind | Name | Purpose |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | Pages deploy permission |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Account selector |
| Secret | `MANUS_PROJECT_ID`, `MANUS_OAUTH_PORTAL_URL`, `MANUS_API_URL`, `MANUS_API_BROWSER_KEY` | Baked into `/api/platform/config.js` at build |
| Variable | `CLOUDFLARE_PAGES_PROJECT` | Pages project name |
| Variable | `API_ORIGIN` | API origin used by the proxy (also set in Pages settings) |

## 8. Rollback

- **Client:** re-deploy the previous successful Pages deployment (Pages keeps the
  history). No database impact.
- **API:** redeploy the previous commit; the server is stateless apart from
  storage.
- **Database:** migrations are additive, so rolling back code does not require a
  schema rollback. If a migration must be undone, restore the pre-migration
  backup — do not hand-edit production tables.
- **Supabase:** nothing in the runtime depends on it today, so it can be dropped
  without a production outage.

## 9. Post-deploy verification checklist

1. `GET /api/health` → `{"status":"ok"}`.
2. Landing page renders in Arabic RTL at 360 px and desktop widths.
3. Sign-in completes and `/auth/me` returns the user.
4. Content Studio loads an existing story; image upload succeeds (needs Manus
   storage credentials).
5. Create a room, join from a second device, start, activate, draw, place,
   return, complete a stage, and confirm final rankings.
6. Confirm `/api/trpc` responses do not contain `answer` for player calls
   (currently they do — finding H1).
