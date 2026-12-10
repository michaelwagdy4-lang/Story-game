-- Gameplay concurrency and stage order.
--
-- Since 20261210120000 every teammate holds their own card, so a team's
-- members now place, answer and return cards at the same moment. Four races
-- and one ordering bug follow from that:
--
-- 1. sq_place_card / sq_submit_answer decided "correct for the playing stage"
--    BEFORE taking the team lock. A teammate completing the stage in between
--    made a stage-1 card count towards stage 2 (counter, piece and points).
--    Both now take the team lock first and judge against the stage that is
--    playing inside it.
-- 2. Return vs. place on the same claim: the Worker's return was a plain UPDATE
--    and the resolver ended with an unconditional `status = 'placed'`, so one
--    card could be returned (and redrawn by someone else) AND scored. The
--    resolver wrapper now row-locks the claim, and returns go through
--    sq_return_card under the same team lock (idempotent on replay).
-- 3. Teams mode: two teams finishing their last stage at the same moment each
--    counted the other as still playing, so nobody completed the game. The
--    wrapper re-counts under the session `sq:finish` lock (the lock the
--    stage-room trigger already uses) and completes the game exactly once.
-- 4. The next stage was chosen by stage id, not stage number. Stage numbers
--    are editable, so the two can disagree. After a stage completes, the
--    wrapper makes the lowest-numbered unfinished stage the playing one.
--
-- Lock order everywhere: team -> session -> finish. Never the other way.
--
-- Backward compatible: no table or column changes; the resolver's scoring
-- (sq_resolve_claim_team) is unchanged. A Worker that predates sq_return_card
-- keeps working: its plain UPDATE now waits on the claim row lock and then
-- matches nothing once the card is placed.
--
-- Rollback: re-run sq_place_card and sq_submit_answer from 20261130140000,
-- sq_resolve_claim from 20261210120000, and
--   drop function public.sq_return_card(bigint, bigint, text);

-- ---------------------------------------------------------------------------
-- 1. Judge a placement inside the team lock.
-- ---------------------------------------------------------------------------
create or replace function public.sq_place_card(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text,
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
  v_progress public.team_stage_progress%rowtype;
  v_card public.cards%rowtype;
  v_correct boolean;
begin
  select * into v_claim from public.card_claims where id = p_claim_id;
  if not found then
    perform public.sq_raise('CLAIM_NOT_FOUND', 'Claim not found');
  end if;
  select * into v_player from public.room_players where id = p_player_id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.team_id is distinct from v_claim.team_id then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card does not belong to your team');
  end if;

  -- The resolver takes the same lock again (re-entrant in one transaction).
  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_claim.team_id::text));
  select * into v_claim from public.card_claims where id = p_claim_id;

  -- A replay is answered from the claim state, even after the final stage.
  if v_claim.status = 'placed' then
    return public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, true, p_idempotency_key);
  end if;

  select * into v_progress from public.team_stage_progress
  where session_id = v_claim.session_id and team_id = v_claim.team_id and status = 'playing'
  order by stage_id asc limit 1;
  if not found then
    perform public.sq_raise('NO_ACTIVE_STAGE', 'Your team has no active stage');
  end if;

  select * into v_card from public.cards where id = v_claim.card_id;
  -- A story-wide card (NULL stage_id) is not a match; coalesce keeps NULL out.
  v_correct := coalesce(v_card.stage_id = v_progress.stage_id and not v_card.is_distractor, false);

  return public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, v_correct, p_idempotency_key);
end;
$$;

create or replace function public.sq_submit_answer(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text,
  p_answer text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim public.card_claims%rowtype;
  v_player public.room_players%rowtype;
  v_card public.cards%rowtype;
  v_correct boolean;
  v_eligible boolean;
  v_result jsonb;
  v_stored text;
  v_progress public.team_stage_progress%rowtype;
begin
  select * into v_claim from public.card_claims where id = p_claim_id;
  if not found then
    perform public.sq_raise('CLAIM_NOT_FOUND', 'Claim not found');
  end if;
  select * into v_player from public.room_players where id = p_player_id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.team_id is distinct from v_claim.team_id then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card does not belong to your team');
  end if;

  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_claim.team_id::text));
  select * into v_claim from public.card_claims where id = p_claim_id;

  select * into v_card from public.cards where id = v_claim.card_id;
  v_stored := coalesce(v_card.answer, '');

  v_correct := coalesce(
    length(btrim(v_stored)) > 0
    and lower(btrim(coalesce(p_answer, ''))) = lower(btrim(v_stored)),
    false
  );

  select * into v_progress from public.team_stage_progress
  where session_id = v_claim.session_id and team_id = v_claim.team_id and status = 'playing'
  order by stage_id asc limit 1;
  v_eligible := coalesce(
    v_progress.id is not null
    and v_card.stage_id = v_progress.stage_id
    and not v_card.is_distractor,
    false
  );
  v_correct := v_eligible and v_correct;

  v_result := public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, v_correct, null);

  return v_result || jsonb_build_object(
    'submittedAnswer', btrim(p_answer),
    'expectedAnswer', v_stored,
    'educationalExplanation', v_card.educational_explanation,
    'biblicalReference', v_card.biblical_reference
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2, 3 and 4. The resolver wrapper (20261210120000) with the claim row lock,
-- stage order by number and a serialised end of game.
-- ---------------------------------------------------------------------------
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

    select count(*) into v_unfinished from public.team_stage_progress
    where session_id = v_claim.session_id and status <> 'completed';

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

-- ---------------------------------------------------------------------------
-- 2. Returning a card: under the team lock, by its holder only, idempotent.
-- ---------------------------------------------------------------------------
create or replace function public.sq_return_card(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_player public.room_players%rowtype;
  v_claim public.card_claims%rowtype;
begin
  select * into v_player from public.room_players where id = p_player_id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.status = 'removed' then
    perform public.sq_raise('INVALID_PLAYER_SESSION', 'Player session is invalid');
  end if;

  select * into v_claim from public.card_claims where id = p_claim_id;
  if not found or v_claim.player_id is distinct from p_player_id then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card belongs to another player');
  end if;

  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_claim.team_id::text));
  select * into v_claim from public.card_claims where id = p_claim_id for update;

  if v_claim.status = 'placed' then
    perform public.sq_raise('CLAIM_RESOLVED', 'This card has already been placed');
  end if;
  if v_claim.status <> 'claimed' then
    -- Already back in the deck (a retry after a lost response): success.
    return jsonb_build_object('returned', true, 'alreadyProcessed', true);
  end if;

  update public.card_claims
    set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
    where id = v_claim.id;
  update public.room_players set last_seen_at = now() where id = p_player_id;

  return jsonb_build_object('returned', true, 'alreadyProcessed', false);
end;
$$;

revoke all on function public.sq_place_card(bigint, bigint, text, text) from public;
revoke all on function public.sq_submit_answer(bigint, bigint, text, text) from public;
revoke all on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) from public;
revoke all on function public.sq_return_card(bigint, bigint, text) from public;
grant execute on function public.sq_place_card(bigint, bigint, text, text) to service_role;
grant execute on function public.sq_submit_answer(bigint, bigint, text, text) to service_role;
grant execute on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) to service_role;
grant execute on function public.sq_return_card(bigint, bigint, text) to service_role;
