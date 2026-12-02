-- Service-role object privileges (least privilege)
--
-- The Worker authenticates to PostgREST with the service role and reads/writes
-- the tables below directly. `20261130120200_storyquest_rls.sql` grants
-- operations to `anon` and `authenticated` only, so on a project without
-- Supabase's default privileges for `service_role` every Worker query fails
-- with `permission denied for table <name>` (PostgREST 403) even though the
-- key itself is valid.
--
-- Scope decisions:
--   * Only the 19 tables the Worker queries are listed. `TRUNCATE`, `REFERENCES`,
--     `TRIGGER`, and ownership are deliberately NOT granted: no Worker code path
--     truncates, adds constraints, or changes schema.
--   * Read-only inspection of the live project shows the opposite problem as
--     well: `service_role` currently holds exactly `Dxtm` (TRUNCATE, REFERENCES,
--     TRIGGER, MAINTAIN) on every `public` table and no data privilege at all.
--     Those destructive privileges are revoked here so the end state is
--     `SELECT/INSERT/UPDATE/DELETE` and nothing else.
--   * Sequences get `usage, select` (identity inserts need `nextval`), not the
--     full sequence privilege set.
--   * Routine grants are NOT added here. `20261130130000` and `20261130140000`
--     already `revoke all ... from public` and grant `execute` on the specific
--     `sq_*` entry points to `service_role`. A blanket
--     `grant all on all routines` would instead expose internal helpers such as
--     `sq_raise` and `sq_resolve_claim`.
--
-- This file grants nothing to `anon` or `authenticated`, so the browser surface
-- is unchanged, and it does not weaken RLS (`service_role` keeps BYPASSRLS).
-- (`MAINTAIN`, present on PostgreSQL 17, is left alone: it allows VACUUM/ANALYZE
-- only and cannot destroy rows.)

grant usage on schema public to service_role;

grant select, insert, update, delete on
  public.profiles,
  public.stories,
  public.story_stages,
  public.cards,
  public.card_categories,
  public.stage_category_limits,
  public.stage_puzzle_configs,
  public.puzzle_pieces,
  public.game_rooms,
  public.room_teams,
  public.room_players,
  public.game_sessions,
  public.team_stage_progress,
  public.team_puzzle_discoveries,
  public.game_stage_category_progress,
  public.card_claims,
  public.accepted_stage_cards,
  public.score_ledger,
  public.audit_events
to service_role;

-- Neutralise the TRUNCATE/REFERENCES/TRIGGER privileges the live project
-- currently grants to service_role on every table. No Worker query needs them.
revoke truncate, references, trigger on
  public.profiles,
  public.stories,
  public.story_stages,
  public.cards,
  public.card_categories,
  public.stage_category_limits,
  public.stage_puzzle_configs,
  public.puzzle_pieces,
  public.game_rooms,
  public.room_teams,
  public.room_players,
  public.game_sessions,
  public.team_stage_progress,
  public.team_puzzle_discoveries,
  public.game_stage_category_progress,
  public.card_claims,
  public.accepted_stage_cards,
  public.score_ledger,
  public.audit_events
from service_role;

-- Identity columns allocate from sequences on insert.
grant usage, select on all sequences in schema public to service_role;

-- Keep working for tables and sequences created by later migrations in this
-- schema, without the blanket `ALL` privilege.
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;

-- The project's default ACL for new tables in this schema still includes
-- TRUNCATE for service_role (observed live). Drop it so a table added by a
-- later migration does not reintroduce the privilege.
alter default privileges in schema public revoke truncate, references, trigger on tables from service_role;
