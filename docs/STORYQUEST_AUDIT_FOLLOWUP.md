# StoryQuest audit follow-up

This branch contains repository-only changes. It does not apply SQL to Supabase, change Cloudflare settings, merge a pull request, or deploy to Production.

## Changes in this branch

The bootstrap section for `card_categories` now uses `CREATE TABLE IF NOT EXISTS`, inserts the four standard categories only when they are absent, sets the identity sequence from the current maximum ID, and creates its ordering index idempotently. This preserves customized rows with an existing category code and prevents a duplicate-table failure when that table was provisioned separately.

The seed uses an untargeted `ON CONFLICT DO NOTHING` on purpose. A separately provisioned table can hold a custom category in `id = 1`, so the seed collides on the primary key rather than on `code`; targeting `(code)` would re-raise that collision and abort the entire migration. Verified against PGlite: with a custom `id = 1` row in place, the targeted clause throws `duplicate key value violates unique constraint "card_categories_pkey"` while the untargeted clause seeds the remaining categories and keeps the custom row. This is still not a promise that the full migration is replay-safe — see the caveat below. `pnpm db:verify` repeats the seed operation and checks that rows are not duplicated and that the identity sequence advances.

This is deliberately **not** a claim that the full `20261130140000_storyquest_card_categories.sql` migration is safe to replay after arbitrary partial manual execution. The migration also changes `cards` and `story_stages`, creates related tables and indexes, and replaces gameplay functions. Before applying it to any shared database, inspect those objects and data against the complete migration. If any of those changes were partially applied, stop and prepare a schema-specific reconciliation migration with the database owner; do not mark the migration applied or rerun it blindly. The production database was not changed as part of this work.

GitHub Actions now publishes Cloudflare Pages **Preview only**, by manual dispatch. It no longer runs on pushes to `main` and has no Production job. Production remains on the already configured Cloudflare Pages Git integration from `main`. This removes the duplicate production publishing route without changing live Cloudflare configuration. The existing preview workflow still needs its GitHub environment secrets and project variable.

`package.json` now points to the verified repository name `michaelwagdy4-lang/Story-game`. No Supabase project names or project references were renamed.

## Existing PR dependencies and scope boundaries

- [PR #9](https://github.com/michaelwagdy4-lang/Story-game/pull/9) is the existing implementation for `service_role` table grants, backend connection verification, and sign-in/HSTS changes. This branch does not reproduce its grants or edit the PR. Worker health remains dependent on review and application of that change through an approved migration process.
- [PR #7](https://github.com/michaelwagdy4-lang/Story-game/pull/7) adds the Pages `API_ORIGIN` fallback. This branch does not duplicate that proxy code. API availability on Pages remains dependent on reviewing that PR or separately configuring `API_ORIGIN` in Cloudflare.
- Storage policy setup remains blocked on the database role owning `storage.objects`. This branch does not retry the failing ownership/RLS operation or weaken storage policies. Arrange an owner-authorized Storage setup separately.

## Review and release sequence

1. Review this PR and confirm it contains no changes to PR #9 or PR #7.
2. Review and resolve the existing PR #9 and PR #7 independently; neither is modified by this branch.
3. Have the Supabase project owner reconcile migration history and current objects, then apply approved migrations using the project's normal migration process. Do not apply the category migration until the partial-schema check above is complete.
4. Keep Production deployment on the Cloudflare Pages Git integration from `main`. Validate Preview through the manual GitHub Actions workflow if its Preview secrets are configured.
5. Merge and Production deployment require separate explicit approval by the project owner. Neither action is performed by this PR.

## Risks and validation limits

Changing the Pages workflow takes effect only after this branch is merged. Until then, the current `main` workflow still has its existing push-to-Production behavior, so avoid merging other commits or dispatching its Production option before this PR is reviewed and merged under the team's normal approval process. This branch itself does not alter Production.

The `card_categories` bootstrap is tolerant of the table and category codes already existing, but it cannot infer whether other parts of the large historical migration were applied manually. Local PGlite verification validates the intended migration path in a clean test schema, not the live Supabase schema. PR #9 and PR #7 remain open, so their functionality is not yet present in `main`.
