# Contributing to StoryQuest

Thanks for helping. This project is a realtime, mobile-first educational game, so
correctness of the server-authoritative game state matters more than visual
polish.

## Setup

```bash
pnpm install                 # pnpm 10, Node >= 20.19
cp .env.example .env         # fill DATABASE_URL and the MANUS_* values
pnpm db:migrate              # apply drizzle migrations to your local MySQL
pnpm dev                     # http://localhost:3000
```

You need a MySQL 8 / MariaDB database. Login, media upload and AI helpers call
the Manus platform, so those flows require platform credentials; content, lobby
and gameplay code can be developed without them by mocking at the tRPC boundary.

## Before you open a pull request

Run the same checks CI runs:

```bash
pnpm lint
pnpm check        # tsc --noEmit
pnpm db:check     # drizzle migration journal/snapshot consistency
pnpm db:verify    # executes the Supabase migrations + RLS checks in-process
pnpm test
pnpm build
```

`pnpm test` runs server, worker, shared, client and script unit tests and skips
database integration tests unless `TEST_DATABASE_URL` points at an isolated,
non-production database.
Never point `TEST_DATABASE_URL` at a shared or production database — the suite
seeds and deletes rows.

## Conventions

- **Never trust the client.** Every game mutation (`drawCard`, `placeCard`,
  `returnCard`, `start`, `activate`) must validate room, player, guest session
  and team membership server-side before changing state. See the rules in
  `server/routers.ts`.
- **Scores are events.** Write score changes through `scoreLedger` with a
  stable idempotency key; never adjust an aggregate without a ledger entry.
- **Schema changes ship as migrations.** Run `pnpm db:generate`, review the SQL,
  then `pnpm db:migrate`. Keep `drizzle/meta/_journal.json` in sync — an orphaned
  `.sql` file that is missing from the journal is never applied.
- **Secrets stay server-side.** Only `server/_core/publicConfig.ts` may expose
  values to the browser. Never add a `VITE_` prefix to a secret, and never pass
  `process.env` through to the client.
- **Arabic RTL first.** New screens must render correctly in `dir="rtl"` and at
  mobile widths (360 px) before desktop.

## Commit messages

Use imperative, scoped subjects: `fix(game): reject duplicate placement`,
`feat(content): add puzzle preview`, `docs: document Supabase cutover`. Keep
each commit buildable.

## Reporting security issues

Do not open a public issue for a vulnerability. Report it privately to the
repository owner with reproduction steps and impact.
