-- One shared deck for the whole story, and one puzzle piece per correct card.
--
-- 1. The deck now holds every active card of the story, from every stage, in
--    random order. A drawn card may belong to another stage: the players judge
--    that and return it (free) or place it (scored as wrong, as before). The
--    deck is shared by all teams of the room: a card held by one team cannot
--    be drawn by anyone else until it is returned. A team never draws again a
--    card it has already placed; another team still can, since every team
--    builds its own picture.
--    - Draws are serialised per session (and per team, as before), and the
--      held-card key is session-scoped, so the database itself refuses two
--      teams holding the same card.
--    - The player's card no longer carries its stage or the distractor flag:
--      with a mixed deck they would give the answer away.
--
-- 2. A stage's picture is cut into as many pieces as the stage has correct
--    cards (the sum of its category targets when it has category limits).
--    sq_sync_stage_puzzle re-cuts a stage when the count differs, when a room
--    starts or when an editor asks. It never deletes a piece: surplus pieces
--    are retired (puzzle_pieces.retired_at), so finished games keep their
--    discoveries. It does nothing while any game of the story is running.
--
-- Additive: one nullable column, a relaxed check (a grid may now have a
-- shorter last row), new functions, and new versions of existing functions.
--
-- Rollback:
--   re-run sq_public_card and sq_activate_room (20261130130000), sq_draw_card
--   and sq_resolve_claim (20261206120000);
--   drop function if exists public.sq_sync_stage_puzzle(bigint);
--   drop function if exists public.sq_stage_target_pieces(bigint);
--   -- only if every config is a full grid again:
--   alter table public.stage_puzzle_configs drop constraint if exists stage_puzzle_configs_total_fits_grid;
--   alter table public.stage_puzzle_configs add constraint stage_puzzle_configs_total_matches_grid
--     check (total_pieces = grid_rows * grid_columns);
--   retired pieces can stay; they are ignored by the old functions only if
--   nothing reads them, so leave puzzle_pieces.retired_at in place.

alter table public.puzzle_pieces
  add column if not exists retired_at timestamptz;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'stage_puzzle_configs_total_matches_grid') then
    alter table public.stage_puzzle_configs drop constraint stage_puzzle_configs_total_matches_grid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'stage_puzzle_configs_total_fits_grid') then
    alter table public.stage_puzzle_configs
      add constraint stage_puzzle_configs_total_fits_grid
      check (total_pieces > 0 and total_pieces <= grid_rows * grid_columns);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- The player's view of a card (20261130140000): no stage, no distractor flag,
-- no answer. The category stays, so the drawn card shows its identity.
-- ---------------------------------------------------------------------------
create or replace function public.sq_public_card(p_card public.cards)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', p_card.id,
    'storyId', p_card.story_id,
    'categoryId', p_card.category_id,
    'title', p_card.title,
    'body', p_card.body,
    'detail', p_card.detail,
    'cardType', p_card.card_type,
    'difficulty', p_card.difficulty,
    'biblicalReference', p_card.biblical_reference,
    'question', p_card.question,
    'active', p_card.active
  );
$$;

-- ---------------------------------------------------------------------------
-- How many correct cards complete a stage: the sum of its category targets
-- when it has any, otherwise its active non-distractor cards. 1 to 400.
-- ---------------------------------------------------------------------------
create or replace function public.sq_stage_target_pieces(p_stage_id bigint)
returns integer
language sql
stable
set search_path = public, pg_temp
as $$
  select least(400, greatest(1, coalesce(
    (select nullif(sum(limits.required_count), 0)::integer
     from public.stage_category_limits limits
     where limits.stage_id = p_stage_id),
    (select count(*)::integer
     from public.cards c
     where c.stage_id = p_stage_id and c.active and not c.is_distractor)
  )));
$$;

-- ---------------------------------------------------------------------------
-- Cut a stage's picture into one piece per correct card. Rows as square as
-- the picture allows; when the count does not divide evenly, the first rows
-- get one piece more. Existing pieces are reshaped in place, extra ones are
-- added, surplus ones are retired. Returns the live piece count.
-- ---------------------------------------------------------------------------
create or replace function public.sq_sync_stage_puzzle(p_stage_id bigint)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_story_id bigint;
  v_target integer;
  v_live integer;
  v_aspect text;
  v_ratio numeric;
  v_rows integer;
  v_base integer;
  v_extra integer;
  v_cols integer;
  v_ids bigint[];
  v_count integer;
  v_position integer := 0;
  v_row integer;
  v_col integer;
  v_x numeric;
  v_y numeric;
  v_w numeric;
  v_h numeric;
begin
  select story_id into v_story_id from public.story_stages where id = p_stage_id;
  if not found then
    perform public.sq_raise('STAGE_NOT_FOUND', 'Stage not found');
  end if;

  perform pg_advisory_xact_lock(hashtext('sq:puzzle:' || p_stage_id::text));

  select count(*) into v_live from public.puzzle_pieces
  where stage_id = p_stage_id and retired_at is null;

  -- A running game keeps the board it started with.
  if exists (
    select 1 from public.game_sessions s
    join public.game_rooms r on r.id = s.room_id
    where s.status = 'active'
      and r.story_id = v_story_id
      and r.status in ('active', 'paused', 'countdown')
  ) then
    return v_live;
  end if;

  v_target := public.sq_stage_target_pieces(p_stage_id);
  if v_live = v_target then
    return v_live;
  end if;

  select aspect_ratio into v_aspect from public.stage_puzzle_configs where stage_id = p_stage_id;
  if v_aspect ~ '^[0-9]+(\.[0-9]+)?:[0-9]+(\.[0-9]+)?$' then
    v_ratio := split_part(v_aspect, ':', 1)::numeric / nullif(split_part(v_aspect, ':', 2)::numeric, 0);
  end if;
  v_ratio := least(4, greatest(0.25, coalesce(v_ratio, 16.0 / 9)));

  v_rows := greatest(1, least(v_target, round(sqrt(v_target / v_ratio))::integer));
  v_base := v_target / v_rows;
  v_extra := v_target % v_rows;

  select array_agg(id order by piece_index, id) into v_ids
  from public.puzzle_pieces
  where stage_id = p_stage_id and retired_at is null;
  v_count := coalesce(array_length(v_ids, 1), 0);

  -- Park the live pieces out of the way of the (stage, index) and
  -- (stage, row, column) keys before they are renumbered.
  update public.puzzle_pieces
    set piece_index = -id::integer, row_index = -id::integer, column_index = -id::integer
    where stage_id = p_stage_id and retired_at is null;

  for v_row in 0 .. v_rows - 1 loop
    v_cols := v_base + case when v_row < v_extra then 1 else 0 end;
    v_y := floor(100.0 * v_row / v_rows);
    v_h := floor(100.0 * (v_row + 1) / v_rows) - v_y;
    for v_col in 0 .. v_cols - 1 loop
      v_x := floor(100.0 * v_col / v_cols);
      v_w := floor(100.0 * (v_col + 1) / v_cols) - v_x;
      v_position := v_position + 1;
      if v_position <= v_count then
        update public.puzzle_pieces
          set piece_index = v_position - 1, row_index = v_row, column_index = v_col,
              x_percent = v_x, y_percent = v_y, width_percent = v_w, height_percent = v_h,
              shape_data = null
          where id = v_ids[v_position];
      else
        insert into public.puzzle_pieces
          (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
        values (p_stage_id, v_position - 1, v_row, v_col, v_x, v_y, v_w, v_h);
      end if;
    end loop;
  end loop;

  -- Surplus pieces stay parked and retired: finished games keep their history.
  if v_count > v_target then
    update public.puzzle_pieces
      set retired_at = now()
      where id = any(v_ids[v_target + 1 : v_count]);
  end if;

  insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces)
  values (p_stage_id, v_rows, v_base + case when v_extra > 0 then 1 else 0 end, v_target)
  on conflict (stage_id) do update
    set grid_rows = excluded.grid_rows,
        grid_columns = excluded.grid_columns,
        total_pieces = excluded.total_pieces,
        updated_at = now();

  return v_target;
end;
$$;

-- ---------------------------------------------------------------------------
-- Draw: random among every card of the story that no team holds and this
-- team has not placed.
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

  select * into v_session from public.game_sessions where room_id = v_room.id;
  if not found or v_session.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;

  -- One draw at a time per team (the resolver takes the same lock), then one
  -- draw at a time in the whole room: the deck is shared. Always this order.
  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_player.team_id::text));
  perform pg_advisory_xact_lock(hashtext('sq:session:' || v_session.id::text));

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
    and c.story_id = v_room.story_id
    -- Held by any team: out of everyone's reach until it is returned.
    and not exists (
      select 1 from public.card_claims held
      where held.session_id = v_session.id
        and held.card_id = c.id
        and held.status = 'claimed'
    )
    -- Placed by this team: it is already in this team's picture.
    and not exists (
      select 1 from public.card_claims placed
      where placed.session_id = v_session.id
        and placed.team_id = v_player.team_id
        and placed.card_id = c.id
        and placed.status = 'placed'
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
     'session:' || v_session.id || ':card:' || v_card.id,
     'session:' || v_session.id || ':team:' || v_player.team_id)
  returning id into v_claim_id;

  return jsonb_build_object(
    'claimId', v_claim_id,
    'card', public.sq_public_card(v_card)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Resolve a claim (20261206120000), ignoring retired pieces, and never
-- revealing again a piece the card names when the team already has it.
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
-- Activation (20261130130000), cutting each stage to its correct-card count.
-- ---------------------------------------------------------------------------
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
begin
  select * into v_room from public.game_rooms where id = p_room_id for update;
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;
  if v_room.host_id is distinct from p_actor then
    perform public.sq_raise('ROOM_FORBIDDEN', 'You do not own this room');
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

  select * into v_session from public.game_sessions where room_id = p_room_id;
  if not found then
    insert into public.game_sessions (room_id, status) values (p_room_id, 'active')
    returning * into v_session;
  end if;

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

  update public.game_rooms set status = 'active' where id = p_room_id;
  update public.room_players set status = 'playing', last_seen_at = now() where room_id = p_room_id;

  return jsonb_build_object(
    'sessionId', v_session.id,
    'stages', v_stage_count
  );
end;
$$;

revoke all on function public.sq_stage_target_pieces(bigint) from public;
revoke all on function public.sq_sync_stage_puzzle(bigint) from public;
revoke all on function public.sq_draw_card(text, bigint, text) from public;
revoke all on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) from public;
revoke all on function public.sq_activate_room(bigint, uuid) from public;
grant execute on function public.sq_stage_target_pieces(bigint) to service_role;
grant execute on function public.sq_sync_stage_puzzle(bigint) to service_role;
grant execute on function public.sq_draw_card(text, bigint, text) to service_role;
grant execute on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) to service_role;
grant execute on function public.sq_activate_room(bigint, uuid) to service_role;
