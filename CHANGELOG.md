# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
