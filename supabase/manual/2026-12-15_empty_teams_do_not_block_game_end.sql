-- StoryQuest SQL fix 1: empty and abandoned teams no longer keep a game running.
--
-- REVIEW ONLY until the owner approves. Then: Supabase dashboard -> SQL
-- Editor -> paste this whole file -> Run. It replaces two function bodies
-- (sq_resolve_claim, sq_award_finish_bonus). It changes no table and no row;
-- running it twice is harmless.
--
--   20261215120000_empty_teams_do_not_block_game_end
--
-- Depends on: 20261209120000, 20261212120000, 20261214120000 (all applied in
-- production already). Apply BEFORE SQL fixes 2, 3, 4 and the reward PR,
-- which redefine sq_resolve_claim again on top of this one.
--
-- Validation (read-only).
--
-- V1. Rooms that are stuck today: active, and every team that still has a
--     player has finished. Before: zero or more rows (each one is a game the
--     bug keeps open; the host can end it from the room as before). After:
--     the same rows - existing games are not touched; the fix applies when
--     the next card is placed, and the host ends these games as usual.
--
--   select room.id, room.code, session.id as session_id
--     from public.game_rooms room
--     join public.game_sessions session on session.room_id = room.id
--    where room.status = 'active' and session.status = 'active'
--      and not exists (
--        select 1 from public.team_stage_progress progress
--         where progress.session_id = session.id
--           and progress.status <> 'completed'
--           and exists (select 1 from public.room_players player
--                        where player.team_id = progress.team_id
--                          and player.status <> 'removed'));
--
-- V2. The new bodies are in place. Expected after: two rows, both true.
--
--   select p.proname,
--          position('player.status <> ''removed''' in p.prosrc) > 0 as has_fix
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('sq_resolve_claim', 'sq_award_finish_bonus')
--      and p.pronargs in (0, 5);
--
-- V3. Grants unchanged. Expected: anon false, authed false for both;
--     worker true for sq_resolve_claim (sq_award_finish_bonus keeps the value
--     it had before, as shown by the same query run before).
--
--   select p.oid::regprocedure as fn,
--          has_function_privilege('anon', p.oid, 'execute') as anon,
--          has_function_privilege('authenticated', p.oid, 'execute') as authed,
--          has_function_privilege('service_role', p.oid, 'execute') as worker
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('sq_resolve_claim', 'sq_award_finish_bonus');

begin;

-- Empty and abandoned teams no longer keep a game running forever.
--
-- Problem
--   Teams mode: sq_activate_room seeds a progress row for EVERY team, also one
--   nobody joined (the host may start with empty teams after confirming). The
--   game ends when no progress row is unfinished, so a game with an empty team
--   never ended by itself: every playing team finished, and the room and the
--   session stayed 'active' until the host ended them by hand or the room
--   auto-closed. The same happened in both modes when the host removed every
--   player of a team during the game, and in a stage room such a group also
--   kept counting as "still playing" for the finish bonus of the others.
--
-- Fix
--   1. sq_resolve_claim (the wrapper that ends the game under the session's
--      finish lock) only waits for teams that still have a player who is not
--      removed.
--   2. sq_award_finish_bonus (stage rooms) counts only such groups as "still
--      playing".
--   sq_activate_room is NOT changed: empty teams still get their progress
--   rows, they are simply no longer waited for.
--
-- Data
--   No table, column or row is changed by this file: it replaces two function
--   bodies. Games already running keep their progress rows; for them the
--   change applies from the next card placed. Nothing is deleted.
--
-- Depends on
--   20261209120000_stage_groups (sq_award_finish_bonus),
--   20261212120000_gameplay_concurrency (sq_resolve_claim wrapper),
--   20261214120000_revoke_game_rpc_from_browser (grants, re-applied below).
--   Both functions keep their signatures.
--
-- Repeatable: create or replace only; running it twice changes nothing.
-- create or replace keeps each function's owner and existing grants; the
-- block at the end only re-states them.
--
-- Rollback: re-run sq_award_finish_bonus from 20261209120000 and the
-- sq_resolve_claim wrapper from 20261212120000, then the grants at the end of
-- this file. Games that ended under this rule stay ended (no data to undo).

-- 1. End of game (resolver wrapper)
create or replace function public.sq_resolve_claim(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text,
  p_correct boolean,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim public.card_claims%rowtype;
  v_room public.game_rooms%rowtype;
  v_result jsonb;
  v_unfinished integer;
  v_next_id bigint;
  v_finisher record;
begin
  select * into v_claim from public.card_claims where id = p_claim_id;
  if found and v_claim.player_id is distinct from p_player_id then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card belongs to another player');
  end if;

  if found then
    perform pg_advisory_xact_lock(hashtext('sq:team:' || v_claim.team_id::text));
    -- Row lock: a concurrent return waits, then sees the outcome.
    select * into v_claim from public.card_claims where id = p_claim_id for update;
  end if;

  v_result := public.sq_resolve_claim_team(
    p_claim_id, p_player_id, p_guest_session_hash, p_correct, p_idempotency_key
  );

  if not coalesce((v_result ->> 'completed')::boolean, false) then
    return v_result;
  end if;

  -- 4. The next stage is the lowest-numbered one this team has not finished.
  select progress.id into v_next_id
  from public.team_stage_progress progress
  join public.story_stages stage on stage.id = progress.stage_id
  where progress.session_id = v_claim.session_id
    and progress.team_id = v_claim.team_id
    and progress.status <> 'completed'
  order by stage.stage_number asc, progress.stage_id asc
  limit 1;
  if v_next_id is not null then
    update public.team_stage_progress
      set status = case when id = v_next_id then 'playing'::public.progress_status
                        else 'waiting'::public.progress_status end
      where session_id = v_claim.session_id
        and team_id = v_claim.team_id
        and status in ('playing', 'waiting')
        and status is distinct from (case when id = v_next_id then 'playing'::public.progress_status
                                          else 'waiting'::public.progress_status end);
  else
    -- The team finished its last stage: its members' other cards are moot.
    update public.card_claims
      set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
      where session_id = v_claim.session_id
        and team_id = v_claim.team_id
        and status = 'claimed';
  end if;

  -- 3. End of game, counted once under the session-wide finish lock.
  if not coalesce((v_result ->> 'storyCompleted')::boolean, false) and v_next_id is null then
    perform pg_advisory_xact_lock(hashtext('sq:finish:' || v_claim.session_id::text));

    -- A team whose players were all removed can never finish: it is not
    -- waited for. (A removal is final; see 20261204120000.)
    select count(*) into v_unfinished from public.team_stage_progress progress
    where progress.session_id = v_claim.session_id
      and progress.status <> 'completed'
      and exists (
        select 1 from public.room_players player
        where player.team_id = progress.team_id and player.status <> 'removed'
      );

    if v_unfinished = 0 then
      select room.* into v_room
      from public.game_sessions session
      join public.game_rooms room on room.id = session.room_id
      where session.id = v_claim.session_id;

      if found and v_room.status = 'active' then
        for v_finisher in
          select id, team_id from public.room_players where room_id = v_room.id
        loop
          insert into public.score_ledger
            (session_id, room_id, player_id, team_id, event_type, points_delta, idempotency_key)
          values
            (v_claim.session_id, v_room.id, v_finisher.id, v_finisher.team_id,
             'story_completion', 0,
             'story-completion:' || v_claim.session_id || ':player:' || v_finisher.id)
          on conflict (idempotency_key) do nothing;
        end loop;

        update public.game_sessions
          set status = 'completed', completed_at = coalesce(completed_at, now())
          where id = v_claim.session_id;
        update public.game_rooms set status = 'completed' where id = v_room.id;
        v_result := v_result || jsonb_build_object('storyCompleted', true);
      end if;
    end if;
  end if;

  -- The whole game is over: nobody's card is in play any more.
  if coalesce((v_result ->> 'storyCompleted')::boolean, false) then
    update public.card_claims
      set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
      where session_id = v_claim.session_id
        and status = 'claimed';
  end if;

  return v_result;
end;
$$;

-- 2. Stage-room finish bonus
create or replace function public.sq_award_finish_bonus()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.game_rooms%rowtype;
  v_still_playing integer := 0;
begin
  if new.status <> 'completed' or old.status = 'completed' then
    return new;
  end if;

  select room.* into v_room
  from public.game_sessions session
  join public.game_rooms room on room.id = session.room_id
  where session.id = new.session_id;
  if not found or v_room.play_mode <> 'stages' then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtext('sq:finish:' || new.session_id::text));

  select count(distinct progress.team_id) into v_still_playing
  from public.team_stage_progress progress
  where progress.session_id = new.session_id
    and progress.team_id <> new.team_id
    and progress.status <> 'completed'
    and exists (
      select 1 from public.room_players player
      where player.team_id = progress.team_id and player.status <> 'removed'
    );

  if v_still_playing > 0 then
    insert into public.score_ledger
      (session_id, room_id, player_id, team_id, stage_id, event_type, points_delta, idempotency_key, metadata)
    values
      (new.session_id, v_room.id, null, new.team_id, new.stage_id, 'finish_bonus', v_still_playing,
       'finish-bonus:' || new.session_id || ':team:' || new.team_id,
       jsonb_build_object('stillPlaying', v_still_playing))
    on conflict (idempotency_key) do nothing;
  end if;

  return new;
end;
$$;

-- Worker only (see 20261214120000): never the browser roles.
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.sq_resolve_claim(bigint, bigint, text, boolean, text)',
    'public.sq_award_finish_bonus()'
  ] loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn);
    end if;
    -- Only the Worker calls the resolver; the finish bonus is a trigger
    -- function and keeps whatever service_role grant it already had.
    if fn like 'public.sq_resolve_claim%' and exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;
end
$$;

commit;
