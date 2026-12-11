-- StoryQuest: "score totals summed in the database".
--
-- Paste this whole file into the Supabase dashboard -> SQL Editor -> Run.
-- It adds one read-only function. It changes no row of any table and no
-- existing function, table, index or permission. The Worker already falls
-- back to the old reads until this exists, so it can be run at any time.
-- One transaction; running it twice is harmless.
--
--   20261213120000_session_score_totals

begin;

-- Score totals for a session, summed in the database.
--
-- Every game.state used to read the session's whole score_ledger (one row
-- per move, metadata included) only to add it up in the Worker, so each call
-- got slower as a game went on. sq_session_score_totals returns, in one call:
--   totals: one row per (player, team, stage, event type) with the summed
--           points and the number of events, a few dozen rows however long
--           the game runs;
--   ledger: for p_team_id, that team's rows and every team's chapter
--           completions (its feed and achievements), without metadata.
--
-- Read-only (stable, no writes). Only the service role (the Worker) may call
-- it. The Worker falls back to reading the ledger while this function does
-- not exist, so it can be applied before or after the Worker is deployed.
-- Rollback: drop function public.sq_session_score_totals(bigint, bigint);

-- An earlier draft took only the session; replace it rather than overload it.
drop function if exists public.sq_session_score_totals(bigint);

create or replace function public.sq_session_score_totals(p_session_id bigint, p_team_id bigint default null)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'totals', (
      select coalesce(jsonb_agg(totals), '[]'::jsonb)
        from (
          select player_id,
                 team_id,
                 stage_id,
                 event_type::text as event_type,
                 sum(points_delta)::bigint as points,
                 count(*)::bigint as events
            from public.score_ledger
           where session_id = p_session_id
           group by player_id, team_id, stage_id, event_type
        ) totals
    ),
    'ledger', (
      select coalesce(jsonb_agg(feed order by feed.id), '[]'::jsonb)
        from (
          select id, player_id, team_id, stage_id, event_type::text as event_type,
                 points_delta, idempotency_key, created_at
            from public.score_ledger
           where session_id = p_session_id
             and p_team_id is not null
             and (team_id = p_team_id or event_type = 'stage_completion')
        ) feed
    )
  );
$$;

revoke all on function public.sq_session_score_totals(bigint, bigint) from public, anon, authenticated;
grant execute on function public.sq_session_score_totals(bigint, bigint) to service_role;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261213120000', 'session_score_totals')
on conflict (version) do nothing;

commit;

-- Check (one row, value true):
--   select to_regprocedure('public.sq_session_score_totals(bigint, bigint)') is not null as installed;
