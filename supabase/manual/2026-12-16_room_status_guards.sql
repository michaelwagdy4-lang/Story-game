-- StoryQuest SQL fix 2: gameplay functions respect the room's status.
--
-- REVIEW ONLY until the owner approves. Then: Supabase dashboard -> SQL
-- Editor -> paste this whole file -> Run. It replaces three function bodies
-- (sq_activate_room, sq_resolve_claim, sq_resolve_claim_team). It changes no
-- table and no row; running it twice is harmless.
--
--   20261216120000_room_status_guards
--
-- Order: apply SQL fix 1 (2026-12-15_empty_teams_do_not_block_game_end.sql)
-- FIRST. This file's wrapper includes fix 1's rule.
--
-- Validation (read-only).
--
-- V1. Before: rooms that are not active but still hold a card in a hand
--     (the only state this fix acts on). Expected: zero or a few rows; they
--     are unaffected (the cards stay in hand, and return as before when the
--     room closes or the game ends). Same query after: same rows.
--
--   select room.id, room.status, count(*) as cards_in_hand
--     from public.card_claims claim
--     join public.game_sessions session on session.id = claim.session_id
--     join public.game_rooms room on room.id = session.room_id
--    where claim.status = 'claimed' and room.status <> 'active'
--    group by room.id, room.status;
--
-- V2. The new bodies are in place. Expected after: three rows, all true.
--
--   select p.proname,
--          case p.proname
--            when 'sq_activate_room' then position('ROOM_NOT_STARTABLE' in p.prosrc) > 0
--            when 'sq_resolve_claim' then position('GAME_NOT_ACTIVE' in p.prosrc) > 0
--            when 'sq_resolve_claim_team' then position('story_completion' in p.prosrc) = 0
--          end as has_fix
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('sq_activate_room', 'sq_resolve_claim', 'sq_resolve_claim_team');
--
-- V3. Grants unchanged. Expected: anon false, authed false, worker true for
--     all three.
--
--   select p.oid::regprocedure as fn,
--          has_function_privilege('anon', p.oid, 'execute') as anon,
--          has_function_privilege('authenticated', p.oid, 'execute') as authed,
--          has_function_privilege('service_role', p.oid, 'execute') as worker
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('sq_activate_room', 'sq_resolve_claim', 'sq_resolve_claim_team');

begin;

-- Gameplay functions respect the room's status.
--
-- Problem
--   The Worker checks the room's status and then calls the database in a
--   separate step, so a change between the two is not seen:
--   a) sq_activate_room had no status check at all. Called for a room that is
--      closed, completed or paused (a host's start racing a close, an old
--      tab, a retried request), it set the room back to 'active' and every
--      player back to 'playing', under the old session.
--   b) A card placed (or answered wrong) right after the host paused, closed
--      or ended the game was still resolved: it scored, revealed a piece and
--      could complete a stage in a game that was no longer running.
--   c) The inner resolver (sq_resolve_claim_team) still carried its own
--      copy of "end the game": without the session's finish lock and without
--      checking that the room is still active, so it could also overwrite a
--      'closed' room with 'completed'. The wrapper already ends the game
--      correctly (20261212120000, 20261215120000).
--
-- Fix
--   1. sq_activate_room, under its existing row lock: an 'active' room with
--      an active session answers with that session and changes nothing
--      (idempotent); any room not 'open', 'lobby' or 'countdown' is refused
--      with ROOM_NOT_STARTABLE (the Worker already refuses these before
--      calling, with the same code).
--   2. sq_resolve_claim (wrapper): a card still in a hand is resolved only
--      while the room is 'active'; otherwise GAME_NOT_ACTIVE and nothing
--      changes (the card stays in the hand). Replays of a card already
--      placed are still answered.
--   3. sq_resolve_claim_team: the duplicate end-of-game block is removed;
--      the wrapper alone ends the game. Nothing else in it changes.
--
-- Data
--   No table, column or row is changed by this file: it replaces three
--   function bodies (same signatures). Nothing is deleted.
--
-- Depends on
--   20261215120000_empty_teams_do_not_block_game_end (SQL fix 1): the wrapper
--   below is that file's wrapper plus the status check, so fix 1 must be
--   applied first (applying this file alone would also apply fix 1's rule).
--   20261209120000_stage_groups (sq_activate_room),
--   20261208120000_shared_story_deck / 20261210120000_player_cards (inner
--   resolver), 20261214120000_revoke_game_rpc_from_browser (grants).
--
-- Repeatable: create or replace only; running it twice changes nothing.
-- create or replace keeps each function's owner and grants; the block at the
-- end only re-states them.
--
-- Rollback: re-run sq_activate_room from 20261209120000, the wrapper from
-- 20261215120000, and sq_resolve_claim from 20261208120000 renamed to
-- sq_resolve_claim_team (first line only), then the grants at the end of this
-- file. No data to restore.

-- 1. Activation
create or replace function public.sq_activate_room(p_room_id bigint, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.game_rooms%rowtype;
  v_session public.game_sessions%rowtype;
  v_stage record;
  v_team record;
  v_first_stage bigint;
  v_stage_count integer := 0;
  v_seeded integer := 0;
begin
  select * into v_room from public.game_rooms where id = p_room_id for update;
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;
  if v_room.host_id is distinct from p_actor then
    perform public.sq_raise('ROOM_FORBIDDEN', 'You do not own this room');
  end if;

  -- Only a room waiting for its players starts (checked under the row lock
  -- above, so a concurrent close or pause is seen). A second call for a room
  -- that is already playing changes nothing and answers with its session.
  if v_room.status = 'active' then
    select * into v_session from public.game_sessions
    where room_id = p_room_id and status = 'active';
    if found then
      return jsonb_build_object(
        'sessionId', v_session.id,
        'stages', (select count(*) from public.story_stages where story_id = v_room.story_id),
        'groups', (select count(distinct team_id) from public.team_stage_progress where session_id = v_session.id),
        'alreadyActive', true
      );
    end if;
  end if;
  if v_room.status not in ('open', 'lobby', 'countdown') then
    perform public.sq_raise('ROOM_NOT_STARTABLE', format('A %s room cannot be started', v_room.status));
  end if;

  if not exists (select 1 from public.story_stages where story_id = v_room.story_id) then
    perform public.sq_raise('STORY_NOT_PLAYABLE', 'The story has no playable stages');
  end if;
  if not exists (
    select 1 from public.cards
    where story_id = v_room.story_id and active = true and is_distractor = false
  ) then
    perform public.sq_raise('STORY_NOT_PLAYABLE', 'The story has no playable cards');
  end if;

  select min(stage_number), count(*) into v_first_stage, v_stage_count
  from public.story_stages where story_id = v_room.story_id;

  -- One puzzle piece per correct card, for every stage. Skipped while any
  -- game of this story is still being played, so a running board never
  -- changes under its players (sq_sync_stage_puzzle checks that itself).
  for v_stage in
    select id from public.story_stages where story_id = v_room.story_id
  loop
    perform public.sq_sync_stage_puzzle(v_stage.id);
  end loop;

  if v_room.play_mode = 'stages' then
    if not exists (
      select 1 from public.room_teams team
      join public.story_stages stage on stage.id = team.assigned_stage_id and stage.story_id = v_room.story_id
      where team.room_id = p_room_id
        and exists (
          select 1 from public.room_players player
          where player.team_id = team.id and player.status <> 'removed'
        )
    ) then
      perform public.sq_raise('NO_PLAYERS', 'No stage group has players');
    end if;
  end if;

  select * into v_session from public.game_sessions where room_id = p_room_id;
  if not found then
    insert into public.game_sessions (room_id, status) values (p_room_id, 'active')
    returning * into v_session;
  end if;

  if v_room.play_mode = 'stages' then
    for v_team in
      select team.id, team.assigned_stage_id
      from public.room_teams team
      join public.story_stages stage on stage.id = team.assigned_stage_id and stage.story_id = v_room.story_id
      where team.room_id = p_room_id
        and exists (
          select 1 from public.room_players player
          where player.team_id = team.id and player.status <> 'removed'
        )
      order by stage.stage_number asc, team.id asc
    loop
      insert into public.team_stage_progress
        (session_id, team_id, stage_id, revealed_pieces, total_pieces, status)
      values (
        v_session.id, v_team.id, v_team.assigned_stage_id, 0,
        greatest(1, (select count(*) from public.puzzle_pieces
                     where stage_id = v_team.assigned_stage_id and retired_at is null)),
        'playing'::public.progress_status
      )
      on conflict (session_id, team_id, stage_id) do nothing;
      v_seeded := v_seeded + 1;
    end loop;
  else
    for v_stage in
      select id, stage_number from public.story_stages
      where story_id = v_room.story_id order by stage_number asc
    loop
      for v_team in
        select id from public.room_teams where room_id = p_room_id order by id asc
      loop
        insert into public.team_stage_progress
          (session_id, team_id, stage_id, revealed_pieces, total_pieces, status)
        values (
          v_session.id, v_team.id, v_stage.id, 0,
          greatest(1, (select count(*) from public.puzzle_pieces where stage_id = v_stage.id and retired_at is null)),
          case when v_stage.stage_number = v_first_stage then 'playing'::public.progress_status
               else 'waiting'::public.progress_status end
        )
        on conflict (session_id, team_id, stage_id) do nothing;
      end loop;
    end loop;
  end if;

  update public.game_rooms set status = 'active' where id = p_room_id;
  update public.room_players set status = 'playing', last_seen_at = now()
  where room_id = p_room_id and status <> 'removed';

  return jsonb_build_object(
    'sessionId', v_session.id,
    'stages', v_stage_count,
    'groups', v_seeded
  );
end;
$$;

-- 2. Resolver wrapper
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

    -- A card still in a hand is only resolved while the game is being
    -- played: not while the host has paused it, nor after it ended or the
    -- room closed. The card stays in the player's hand (nothing changes).
    -- A replay of a card already placed is still answered below.
    if v_claim.status = 'claimed' then
      select room.* into v_room
      from public.game_sessions session
      join public.game_rooms room on room.id = session.room_id
      where session.id = v_claim.session_id;
      if v_room.status is distinct from 'active' then
        perform public.sq_raise('GAME_NOT_ACTIVE', case v_room.status
          when 'paused' then 'The host paused the game'
          when 'closed' then 'The room is closed'
          else 'The game is not active' end);
      end if;
    end if;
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

-- 3. Inner resolver (the 20261208120000 body, renamed in 20261210120000)
create or replace function public.sq_resolve_claim_team(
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
  v_player public.room_players%rowtype;
  v_room public.game_rooms%rowtype;
  v_session public.game_sessions%rowtype;
  v_progress public.team_stage_progress%rowtype;
  v_piece public.puzzle_pieces%rowtype;
  v_next_piece jsonb;
  v_rows integer := 0;
  v_discovered integer := 0;
  v_revealed integer := 0;
  v_stage_completed boolean := false;
  v_completed boolean := false;
  v_score integer;
  v_teammate record;
  v_next_progress public.team_stage_progress%rowtype;
  v_has_limits boolean := false;
  v_category_id bigint;
  v_limit public.stage_category_limits%rowtype;
  v_category_progress public.game_stage_category_progress%rowtype;
  v_effective_max integer;
  v_category_code text;
  v_accepted integer := 0;
  v_missing integer := 0;
begin
  select * into v_claim from public.card_claims where id = p_claim_id;
  if not found then
    perform public.sq_raise('CLAIM_NOT_FOUND', 'Claim not found');
  end if;

  select * into v_player from public.room_players where id = p_player_id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.team_id is distinct from v_claim.team_id
     or v_player.status = 'removed' then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card does not belong to your team');
  end if;

  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_claim.team_id::text));

  -- Re-read inside the lock: the authoritative claim state.
  select * into v_claim from public.card_claims where id = p_claim_id;

  select * into v_room from public.game_rooms where id = v_player.room_id;
  select * into v_session from public.game_sessions where room_id = v_player.room_id;

  if v_claim.status = 'placed' then
    -- Idempotent replay: report the stored outcome, never score again.
    return jsonb_build_object(
      'alreadyProcessed', true,
      'accepted', true,
      'correct', true,
      'score', (select individual_score from public.room_players where id = p_player_id),
      'completed', false
    );
  end if;

  if v_claim.status <> 'claimed' then
    perform public.sq_raise('CLAIM_RESOLVED', 'This card has already been returned');
  end if;

  select * into v_progress from public.team_stage_progress
  where session_id = v_claim.session_id and team_id = v_claim.team_id and status = 'playing'
  order by stage_id asc
  limit 1;
  if not found then
    perform public.sq_raise('NO_ACTIVE_STAGE', 'Your team has no active stage');
  end if;

  if not p_correct then
    insert into public.score_ledger
      (session_id, room_id, player_id, team_id, card_id, stage_id, event_type, points_delta, idempotency_key)
    values
      (v_session.id, v_room.id, v_player.id, v_claim.team_id, v_claim.card_id, v_progress.stage_id,
       'wrong_card', -v_room.wrong_penalty, 'wrong-card:' || v_claim.id)
    on conflict (idempotency_key) do nothing;
    get diagnostics v_rows = row_count;

    update public.card_claims
      set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
      where id = v_claim.id;

    if v_rows > 0 then
      update public.team_stage_progress
        set wrong_cards = wrong_cards + 1
        where id = v_progress.id;
      update public.room_players
        set individual_score = greatest(0, individual_score - v_room.wrong_penalty),
            last_seen_at = now()
        where id = v_player.id
        returning individual_score into v_score;
    else
      select individual_score into v_score from public.room_players where id = v_player.id;
    end if;

    return jsonb_build_object(
      'alreadyProcessed', v_rows = 0,
      'accepted', false,
      'correct', false,
      'score', v_score,
      'completed', false
    );
  end if;

  -- -------------------------------------------------------------------------
  -- Category capacity. Only stages with configured limits enforce it, so every
  -- existing story keeps its previous behaviour.
  -- -------------------------------------------------------------------------
  select c.category_id into v_category_id from public.cards c where c.id = v_claim.card_id;
  select * into v_limit from public.stage_category_limits
  where stage_id = v_progress.stage_id and category_id = v_category_id;

  if found then
    v_has_limits := true;

    select code into v_category_code from public.card_categories where id = v_category_id;

    -- 'exact' stages accept up to the required target; 'maximum' stages accept
    -- up to the capacity ceiling. Both never exceed max_count.
    select case when completion_mode = 'exact' then v_limit.required_count else v_limit.max_count end
      into v_effective_max
    from public.story_stages where id = v_progress.stage_id;

    insert into public.game_stage_category_progress
      (game_room_id, team_id, stage_id, category_id, accepted_count)
    values (v_room.id, v_claim.team_id, v_progress.stage_id, v_category_id, 0)
    on conflict (game_room_id, team_id, stage_id, category_id) do nothing;

    -- Row lock: the counter cannot be read stale by a concurrent submission.
    select * into v_category_progress from public.game_stage_category_progress
    where game_room_id = v_room.id
      and team_id = v_claim.team_id
      and stage_id = v_progress.stage_id
      and category_id = v_category_id
    for update;

    if exists (
      select 1 from public.accepted_stage_cards accepted
      where accepted.game_room_id = v_room.id
        and accepted.team_id = v_claim.team_id
        and accepted.card_id = v_claim.card_id
    ) then
      update public.card_claims
        set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
        where id = v_claim.id;
      return jsonb_build_object(
        'alreadyProcessed', false,
        'accepted', false,
        'rejected', 'CARD_ALREADY_ACCEPTED',
        'correct', false,
        'score', (select individual_score from public.room_players where id = p_player_id),
        'completed', false,
        'categoryId', v_category_id,
        'categoryCode', v_category_code,
        'acceptedCount', v_category_progress.accepted_count,
        'requiredCount', v_limit.required_count,
        'maxCount', v_limit.max_count
      );
    end if;

    if v_category_progress.accepted_count >= v_effective_max then
      -- Return the card to the shared deck; nothing is scored or revealed.
      update public.card_claims
        set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
        where id = v_claim.id;

      return jsonb_build_object(
        'alreadyProcessed', false,
        'accepted', false,
        'rejected', 'CATEGORY_FULL',
        'correct', false,
        'score', (select individual_score from public.room_players where id = p_player_id),
        'completed', false,
        'categoryId', v_category_id,
        'categoryCode', v_category_code,
        'acceptedCount', v_category_progress.accepted_count,
        'requiredCount', v_limit.required_count,
        'maxCount', v_limit.max_count
      );
    end if;

    insert into public.accepted_stage_cards
      (game_room_id, team_id, stage_id, card_id, category_id, player_id, claim_id, idempotency_key)
    values
      (v_room.id, v_claim.team_id, v_progress.stage_id, v_claim.card_id, v_category_id, p_player_id,
       v_claim.id,
       coalesce(p_idempotency_key, 'accepted-card:' || v_room.id || ':team:' || v_claim.team_id || ':' || v_claim.card_id))
    on conflict (idempotency_key) do nothing;
    get diagnostics v_rows = row_count;

    -- A card can be accepted once per team even if a duplicate claim sneaks in.
    if v_rows > 0 then
      update public.game_stage_category_progress
        set accepted_count = accepted_count + 1, updated_at = now()
        where id = v_category_progress.id;
    end if;
  end if;

  select * into v_piece from public.puzzle_pieces
  where stage_id = v_progress.stage_id
    and retired_at is null
    and not exists (
      select 1 from public.team_puzzle_discoveries d
      where d.session_id = v_claim.session_id
        and d.team_id = v_claim.team_id
        and d.stage_id = v_progress.stage_id
        and d.piece_id = public.puzzle_pieces.id
    )
  order by piece_index asc
  limit 1;

  -- A card may name the exact piece it reveals; fall back to the next one.
  select * into v_piece from public.puzzle_pieces p
  where p.id = coalesce(
    (select c.puzzle_piece_id from public.cards c
     join public.puzzle_pieces named on named.id = c.puzzle_piece_id
     where c.id = v_claim.card_id
       and named.stage_id = v_progress.stage_id
       and named.retired_at is null
       and not exists (
         select 1 from public.team_puzzle_discoveries d
         where d.session_id = v_claim.session_id
           and d.team_id = v_claim.team_id
           and d.piece_id = named.id
       )),
    v_piece.id
  );

  -- A category stage may require more cards than its puzzle has pieces (10
  -- available and 5 required in each of four categories is 20 cards against a
  -- 3x3 puzzle). Once every piece is revealed, there is nothing left to insert,
  -- but the correct card must still be scored and counted towards its category
  -- target; raising here would make such a stage impossible to complete.
  if v_piece.id is null then
    v_revealed := v_progress.total_pieces;
  else
    insert into public.team_puzzle_discoveries
      (session_id, team_id, stage_id, piece_id, source_claim_id, idempotency_key)
    values
      (v_claim.session_id, v_claim.team_id, v_progress.stage_id, v_piece.id, v_claim.id,
       'puzzle-discovery:' || v_claim.session_id || ':' || v_claim.team_id || ':' || v_progress.stage_id || ':' || v_claim.id)
    on conflict (idempotency_key) do nothing;
    get diagnostics v_rows = row_count;

    select count(*) into v_discovered from public.team_puzzle_discoveries
    where session_id = v_claim.session_id
      and team_id = v_claim.team_id
      and stage_id = v_progress.stage_id;

    v_revealed := least(v_progress.total_pieces, greatest(v_discovered, 1));
  end if;

  if v_has_limits then
    select coalesce(sum(limits.required_count), 0) into v_accepted
    from public.stage_category_limits limits
    where limits.stage_id = v_progress.stage_id;

    select count(*) into v_missing
    from public.stage_category_limits limits
    where limits.stage_id = v_progress.stage_id
      and limits.required_count > coalesce((
        select progress.accepted_count
        from public.game_stage_category_progress progress
        where progress.game_room_id = v_room.id
          and progress.team_id = v_claim.team_id
          and progress.stage_id = v_progress.stage_id
          and progress.category_id = limits.category_id
      ), 0);

    v_stage_completed := v_accepted > 0 and v_missing = 0;
    if v_stage_completed then
      v_revealed := v_progress.total_pieces;
    end if;
  else
    v_stage_completed := v_revealed >= v_progress.total_pieces;
  end if;

  insert into public.score_ledger
    (session_id, room_id, player_id, team_id, card_id, stage_id, event_type, points_delta, idempotency_key)
  values
    (v_session.id, v_room.id, v_player.id, v_claim.team_id, v_claim.card_id, v_progress.stage_id,
     'correct_card', v_room.correct_points, 'correct-card:' || v_claim.id)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_rows = row_count;

  update public.card_claims
    set status = 'placed', active_card_key = null, active_team_key = null, resolved_at = now()
    where id = v_claim.id;

  update public.team_stage_progress
    set revealed_pieces = v_revealed,
        correct_cards = correct_cards + 1,
        status = case when v_stage_completed then 'completed'::public.progress_status else status end,
        completed_at = case when v_stage_completed then coalesce(completed_at, now()) else completed_at end
    where id = v_progress.id;

  if v_rows > 0 then
    update public.room_players
      set individual_score = individual_score + v_room.correct_points,
          last_seen_at = now()
      where id = v_player.id;
  end if;

  if v_stage_completed then
    -- Stage bonus lands once per teammate, keyed by session/team/stage/player.
    for v_teammate in
      select id from public.room_players where room_id = v_room.id and team_id = v_claim.team_id
    loop
      insert into public.score_ledger
        (session_id, room_id, player_id, team_id, stage_id, event_type, points_delta, idempotency_key)
      values
        (v_session.id, v_room.id, v_teammate.id, v_claim.team_id, v_progress.stage_id,
         'stage_completion', v_room.completion_bonus,
         'stage-completion:' || v_session.id || ':' || v_claim.team_id || ':' || v_progress.stage_id || ':player:' || v_teammate.id)
      on conflict (idempotency_key) do nothing;
      get diagnostics v_rows = row_count;
      if v_rows > 0 then
        update public.room_players
          set individual_score = individual_score + v_room.completion_bonus
          where id = v_teammate.id;
      end if;
    end loop;

    select * into v_next_progress from public.team_stage_progress
    where session_id = v_claim.session_id and team_id = v_claim.team_id and status = 'waiting'
    order by stage_id asc
    limit 1;
    if found then
      update public.team_stage_progress set status = 'playing' where id = v_next_progress.id;
    end if;

    -- The end of the game is decided by the sq_resolve_claim wrapper only,
    -- under the session's finish lock and only while the room is active
    -- (20261212120000 / 20261215120000). This copy used to end it as well,
    -- without either check.
  end if;

  select individual_score into v_score from public.room_players where id = p_player_id;
  select to_jsonb(v_piece) into v_next_piece;

  return jsonb_build_object(
    'alreadyProcessed', false,
    'accepted', true,
    'correct', true,
    'score', v_score,
    'completed', v_stage_completed,
    'storyCompleted', v_completed,
    'revealedPieces', v_revealed,
    'totalPieces', v_progress.total_pieces,
    'categoryId', v_category_id,
    'categoryCode', v_category_code,
    'acceptedCount', (select accepted_count from public.game_stage_category_progress
                      where game_room_id = v_room.id and team_id = v_claim.team_id
                        and stage_id = v_progress.stage_id and category_id = v_category_id),
    'requiredCount', v_limit.required_count,
    'maxCount', v_limit.max_count,
    'puzzlePiece', case
      when v_piece.id is null then null
      else jsonb_build_object(
        'id', v_piece.id,
        'stageId', v_piece.stage_id,
        'pieceIndex', v_piece.piece_index,
        'rowIndex', v_piece.row_index,
        'columnIndex', v_piece.column_index,
        'xPercent', v_piece.x_percent,
        'yPercent', v_piece.y_percent,
        'widthPercent', v_piece.width_percent,
        'heightPercent', v_piece.height_percent
      )
    end
  );
end;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.sq_activate_room(bigint, uuid)',
    'public.sq_resolve_claim(bigint, bigint, text, boolean, text)',
    'public.sq_resolve_claim_team(bigint, bigint, text, boolean, text)'
  ] loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;
end
$$;

commit;
