# Superseded migrations (not applied)

These two SQL files were written by hand and placed in `drizzle/`, but they were
never added to `drizzle/meta/_journal.json` and had no snapshots. Drizzle only
applies migrations listed in the journal, so `pnpm db:migrate` silently skipped
them: a fresh environment got no puzzle tables and no active-claim unique keys,
and Content Studio failed at runtime with "Puzzle database tables are not
installed".

Their DDL was regenerated with `drizzle-kit generate` from `drizzle/schema.ts`
and is now applied by:

    drizzle/0004_puzzle_and_claim_keys.sql   (journaled, with 0004_snapshot.json)

Verified with `drizzle-kit check` ("Everything's fine") and a second
`drizzle-kit generate` that reports no pending schema changes.

The originals are kept only as a record of the hand-written DDL. Do not apply
them.

If a database already had `0004_safe_active_claim_keys.sql` or
`0005_puzzle_foundation.sql` applied manually, running `0004` again will fail on
duplicate columns/tables. In that case record `0004_puzzle_and_claim_keys` as
applied in Drizzle's `__drizzle_migrations` table instead of re-running it.
