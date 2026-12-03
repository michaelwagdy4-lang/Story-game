-- Independent team decks, and closing a team in the lobby.
--
-- 1. Every team now draws from its own copy of the stage's cards. Before, a
--    card one team held or had placed disappeared from every other team's
--    deck, so the first team to play could starve the others. Now a card is
--    excluded only for the team that holds or placed it. The draw stays
--    atomic (one draw at a time per team, under the team's advisory lock) and
--    random among the current stage's cards.
--    - accepted_stage_cards: one accepted copy per team instead of per room.
--    - card_claims.active_card_key is now team-scoped for new claims.
--
-- 2. room_teams.locked: the host can close a team. A closed team keeps its
--    members; nobody can join it, leave it, or be moved in or out until the
--    host reopens it. Automatic seating skips closed teams.
--
-- Additive: no rows change. The unique constraint is relaxed from
-- (room, card) to (room, team, card), which every existing row satisfies.
--
-- Rollback:
--   alter table public.accepted_stage_cards
--     drop constraint if exists accepted_stage_cards_room_team_card_unique;
--   -- only if no card was accepted by two teams of the same room:
--   alter table public.accepted_stage_cards
--     add constraint accepted_stage_cards_room_card_unique unique (game_room_id, card_id);
--   re-run sq_draw_card (20261130130000), sq_resolve_claim (20261202121000)
--   and sq_join_room / sq_set_player_team / sq_auto_assign_players
--   (20261205120000); alter table public.room_teams drop column if exists locked;

alter table public.room_teams
  add column if not exists locked boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'accepted_stage_cards_room_team_card_unique'
  ) then
    alter table public.accepted_stage_cards
      add constraint accepted_stage_cards_room_team_card_unique unique (game_room_id, team_id, card_id);
  end if;
  if exists (
    select 1 from pg_constraint where conname = 'accepted_stage_cards_room_card_unique'
  ) then
    alter table public.accepted_stage_cards
      drop constraint accepted_stage_cards_room_card_unique;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Draw: random among the stage's cards this team has not drawn or placed.
-- ---------------------------------------------------------------------------
create or replace function public.sq_draw_card(
  p_code text,
  p_player_id bigint,
  p_guest_session_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.game_rooms%rowtype;
  v_player public.room_players%rowtype;
  v_session public.game_sessions%rowtype;
  v_progress public.team_stage_progress%rowtype;
  v_card public.cards%rowtype;
  v_claim_id bigint;
begin
  select * into v_room from public.game_rooms where code = upper(btrim(p_code));
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;
  if v_room.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;

  select * into v_player from public.room_players
  where id = p_player_id and room_id = v_room.id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.status = 'removed' then
    perform public.sq_raise('INVALID_PLAYER_SESSION', 'Player session is invalid');
  end if;
  if v_player.team_id is null then
    perform public.sq_raise('NO_TEAM', 'You are not assigned to a team');
  end if;

  -- One draw at a time per team.
  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_player.team_id::text));

  select * into v_session from public.game_sessions where room_id = v_room.id;
  if not found or v_session.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;

  select * into v_progress from public.team_stage_progress
  where session_id = v_session.id and team_id = v_player.team_id and status = 'playing'
  order by stage_id asc
  limit 1;
  if not found then
    perform public.sq_raise('TEAM_COMPLETED', 'Your team has completed the story');
  end if;

  if exists (
    select 1 from public.card_claims
    where session_id = v_session.id and team_id = v_player.team_id and status = 'claimed'
  ) then
    perform public.sq_raise('CLAIM_ACTIVE', 'Return or place your team''s current card first');
  end if;

  select c.* into v_card
  from public.cards c
  where c.active
    and (c.stage_id is null or c.stage_id = v_progress.stage_id)
    and not exists (
      select 1 from public.card_claims cc
      where cc.session_id = v_session.id
        and cc.team_id = v_player.team_id
        and cc.card_id = c.id
        and cc.status in ('claimed', 'placed')
    )
  order by random()
  limit 1;

  if not found then
    perform public.sq_raise('DECK_EMPTY', 'The deck is empty');
  end if;

  insert into public.card_claims
    (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
  values
    (v_session.id, v_card.id, v_player.team_id, v_player.id, 'claimed',
     'session:' || v_session.id || ':team:' || v_player.team_id || ':card:' || v_card.id,
     'session:' || v_session.id || ':team:' || v_player.team_id)
  returning id into v_claim_id;

  return jsonb_build_object(
    'claimId', v_claim_id,
    'card', public.sq_public_card(v_card)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Resolve a claim (20261202121000) with the duplicate check scoped to the team.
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
  v_unfinished integer := 0;
  v_finisher record;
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
    (select c.puzzle_piece_id from public.cards c where c.id = v_claim.card_id),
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

    select count(*) into v_unfinished from public.team_stage_progress
    where session_id = v_claim.session_id and status <> 'completed';

    if v_unfinished = 0 then
      for v_finisher in
        select id, team_id from public.room_players where room_id = v_room.id
      loop
        insert into public.score_ledger
          (session_id, room_id, player_id, team_id, event_type, points_delta, idempotency_key)
        values
          (v_session.id, v_room.id, v_finisher.id, v_finisher.team_id,
           'story_completion', 0,
           'story-completion:' || v_session.id || ':player:' || v_finisher.id)
        on conflict (idempotency_key) do nothing;
      end loop;

      update public.game_sessions
        set status = 'completed', completed_at = coalesce(completed_at, now())
        where id = v_session.id;
      update public.game_rooms set status = 'completed' where id = v_room.id;
      v_completed := true;
    end if;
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

-- ---------------------------------------------------------------------------
-- Seating (20261205120000) with closed teams.
-- ---------------------------------------------------------------------------
create or replace function public.sq_join_room(
  p_code text,
  p_guest_session_hash text,
  p_display_name text,
  p_password_hash text default null,
  p_team_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.game_rooms%rowtype;
  v_player public.room_players%rowtype;
  v_team public.room_teams%rowtype;
  v_count integer;
begin
  select * into v_room from public.game_rooms
  where code = upper(btrim(p_code))
  for update;

  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;

  if v_room.status not in ('open', 'lobby') then
    perform public.sq_raise('ROOM_CLOSED', 'This room is no longer accepting players');
  end if;

  if v_room.password_hash is not null
     and coalesce(p_password_hash, '') <> v_room.password_hash then
    perform public.sq_raise('ROOM_PASSWORD', 'Incorrect room password');
  end if;

  select * into v_player from public.room_players
  where room_id = v_room.id and guest_session_hash = p_guest_session_hash;

  if found then
    if v_player.status = 'removed' then
      perform public.sq_raise('PLAYER_REMOVED', 'The host removed this player from the room');
    end if;
    return jsonb_build_object(
      'playerId', v_player.id,
      'roomCode', v_room.code,
      'teamId', v_player.team_id,
      'rejoined', true
    );
  end if;

  select count(*) into v_count from public.room_players
  where room_id = v_room.id and status <> 'removed';
  if v_count >= v_room.max_players then
    perform public.sq_raise('ROOM_FULL', 'This room is full');
  end if;

  -- Only a room where players choose may honour a requested team at join.
  if p_team_id is not null and v_room.team_assignment_mode <> 'auto' then
    select * into v_team from public.room_teams
    where id = p_team_id and room_id = v_room.id;
    if not found then
      perform public.sq_raise('TEAM_NOT_FOUND', 'Team not found in this room');
    end if;
    if v_team.locked then
      perform public.sq_raise('TEAM_LOCKED', 'The host closed this team');
    end if;
    if (select count(*) from public.room_players rp
        where rp.team_id = v_team.id and rp.status <> 'removed') >= v_team.max_players then
      perform public.sq_raise('TEAM_FULL', 'That team is full');
    end if;
  elsif v_room.team_assignment_mode <> 'choose' then
    -- Least-loaded team with a free seat, deterministic on ties.
    select t.* into v_team
    from public.room_teams t
    where t.room_id = v_room.id
      and not t.locked
      and (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') < t.max_players
    order by (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') asc, t.id asc
    limit 1;
    if not found then
      perform public.sq_raise('NO_SEAT', 'No team has an available seat');
    end if;
  end if;

  insert into public.room_players
    (room_id, team_id, display_name, guest_session_hash, status, individual_score)
  values
    (v_room.id, v_team.id, left(btrim(p_display_name), 120), p_guest_session_hash, 'waiting', 0)
  returning * into v_player;

  if v_room.status = 'open' then
    update public.game_rooms set status = 'lobby' where id = v_room.id;
  end if;

  return jsonb_build_object(
    'playerId', v_player.id,
    'roomCode', v_room.code,
    'teamId', v_player.team_id,
    'rejoined', false
  );
end;
$$;

create or replace function public.sq_set_player_team(
  p_player_id bigint,
  p_team_id bigint,
  p_by_host boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_player public.room_players%rowtype;
  v_room public.game_rooms%rowtype;
  v_team public.room_teams%rowtype;
  v_taken integer;
begin
  select * into v_player from public.room_players where id = p_player_id;
  if not found then
    perform public.sq_raise('PLAYER_NOT_FOUND', 'Player not found');
  end if;

  -- The room lock serialises every seat change and join in this room.
  select * into v_room from public.game_rooms where id = v_player.room_id for update;

  -- Re-read the player under the lock: a concurrent change may have landed.
  select * into v_player from public.room_players where id = p_player_id;

  if v_player.status = 'removed' then
    perform public.sq_raise('PLAYER_REMOVED', 'The host removed this player from the room');
  end if;

  if v_room.status not in ('open', 'lobby') then
    perform public.sq_raise('TEAMS_LOCKED', 'Teams can only change before the game starts');
  end if;

  if not p_by_host then
    if v_room.team_assignment_mode = 'auto' then
      perform public.sq_raise('TEAM_CHOICE_DISABLED', 'The host assigns teams in this room');
    end if;
    if v_player.team_id is not null and not v_room.allow_team_switch then
      perform public.sq_raise('TEAM_SWITCH_DISABLED', 'Switching teams is not allowed in this room');
    end if;
  end if;

  select * into v_team from public.room_teams where id = p_team_id and room_id = v_room.id;
  if not found then
    perform public.sq_raise('TEAM_NOT_FOUND', 'Team not found in this room');
  end if;

  -- A closed team keeps its members and takes nobody new, for players and
  -- the host alike; the host reopens it first.
  if v_team.locked then
    perform public.sq_raise('TEAM_LOCKED', 'The host closed this team');
  end if;
  if v_player.team_id is not null and v_player.team_id <> v_team.id
     and (select locked from public.room_teams where id = v_player.team_id) then
    perform public.sq_raise('TEAM_LOCKED', 'The host closed this team');
  end if;

  if v_player.team_id = v_team.id then
    return jsonb_build_object('playerId', v_player.id, 'teamId', v_team.id, 'changed', false);
  end if;

  select count(*) into v_taken from public.room_players
  where team_id = v_team.id and status <> 'removed';
  if v_taken >= v_team.max_players then
    perform public.sq_raise('TEAM_FULL', 'That team is full');
  end if;

  update public.room_players set team_id = v_team.id where id = v_player.id;

  return jsonb_build_object(
    'playerId', v_player.id,
    'teamId', v_team.id,
    'previousTeamId', v_player.team_id,
    'changed', true
  );
end;
$$;

create or replace function public.sq_auto_assign_players(p_room_id bigint)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_player record;
  v_team_id bigint;
  v_seated integer := 0;
begin
  perform 1 from public.game_rooms where id = p_room_id for update;
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;

  for v_player in
    select id from public.room_players
    where room_id = p_room_id and team_id is null and status <> 'removed'
    order by joined_at, id
  loop
    select t.id into v_team_id
    from public.room_teams t
    where t.room_id = p_room_id
      and not t.locked
      and (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') < t.max_players
    order by (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') asc, t.id asc
    limit 1;
    if v_team_id is null then
      perform public.sq_raise('NO_SEAT', 'No team has an available seat');
    end if;
    update public.room_players set team_id = v_team_id where id = v_player.id;
    v_seated := v_seated + 1;
  end loop;

  return v_seated;
end;
$$;

revoke all on function public.sq_draw_card(text, bigint, text) from public;
revoke all on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) from public;
revoke all on function public.sq_set_player_team(bigint, bigint, boolean) from public;
revoke all on function public.sq_auto_assign_players(bigint) from public;
grant execute on function public.sq_draw_card(text, bigint, text) to service_role;
grant execute on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) to service_role;
grant execute on function public.sq_set_player_team(bigint, bigint, boolean) to service_role;
grant execute on function public.sq_auto_assign_players(bigint) to service_role;

-- ---------------------------------------------------------------------------
-- Close or reopen a team. Takes the room lock, like every seat change, so a
-- join cannot slip into a team in the middle of closing it.
-- ---------------------------------------------------------------------------
create or replace function public.sq_set_team_locked(p_team_id bigint, p_locked boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_team public.room_teams%rowtype;
  v_room public.game_rooms%rowtype;
begin
  select * into v_team from public.room_teams where id = p_team_id;
  if not found then
    perform public.sq_raise('TEAM_NOT_FOUND', 'Team not found');
  end if;
  select * into v_room from public.game_rooms where id = v_team.room_id for update;
  if v_room.status not in ('open', 'lobby') then
    perform public.sq_raise('TEAMS_LOCKED', 'Teams can only change before the game starts');
  end if;
  update public.room_teams set locked = p_locked where id = v_team.id;
  return jsonb_build_object('teamId', v_team.id, 'locked', p_locked);
end;
$$;

revoke all on function public.sq_set_team_locked(bigint, boolean) from public;
grant execute on function public.sq_set_team_locked(bigint, boolean) to service_role;
