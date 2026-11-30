-- StoryQuest — atomic gameplay functions
--
-- Every authoritative game mutation lives here so a single PostgreSQL
-- transaction decides the outcome. The Cloudflare Worker calls these through
-- PostgREST (`/rest/v1/rpc/...`) with the service role; guests are identified by
-- the hash of their session token, which the caller never learns.
--
-- Why this migration exists:
--   * H3 (duplicate scoring) — the previous TypeScript implementation read a
--     claim, then wrote a ledger row. Two concurrent placements could both pass
--     the read and score the same card twice. Here the team row is locked with
--     pg_advisory_xact_lock, claim state is re-read inside the lock, and the
--     ledger's unique idempotency_key makes a repeat a no-op.
--   * H1 (answer leakage) — card rows returned to players are built by
--     public.sq_public_card(), which never selects `answer` or
--     `educational_explanation`. The Worker serialises through the same field
--     list, so a leak needs two independent mistakes.
--
-- Nothing in this file is reachable by anon/authenticated: execute is granted to
-- service_role only.

-- ---------------------------------------------------------------------------
-- Card projection: the single definition of what a player may see.
-- ---------------------------------------------------------------------------
create or replace function public.sq_public_card(p_card public.cards)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_card.id,
    'storyId', p_card.story_id,
    'stageId', p_card.stage_id,
    'title', p_card.title,
    'body', p_card.body,
    'detail', p_card.detail,
    'cardType', p_card.card_type,
    'difficulty', p_card.difficulty,
    'isDistractor', p_card.is_distractor,
    'biblicalReference', p_card.biblical_reference,
    'question', p_card.question,
    'active', p_card.active
  );
$$;

-- ---------------------------------------------------------------------------
-- Shared error helper: a stable machine code in the message prefix so the
-- Worker can map it to a tRPC error without parsing free text.
-- ---------------------------------------------------------------------------
create or replace function public.sq_raise(p_code text, p_message text)
returns void
language plpgsql
immutable
as $$
begin
  raise exception '%: %', p_code, p_message using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- Join a room: one transaction decides seat, team and room status.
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
  v_team_id bigint;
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
    return jsonb_build_object(
      'playerId', v_player.id,
      'roomCode', v_room.code,
      'teamId', v_player.team_id,
      'rejoined', true
    );
  end if;

  select count(*) into v_count from public.room_players where room_id = v_room.id;
  if v_count >= v_room.max_players then
    perform public.sq_raise('ROOM_FULL', 'This room is full');
  end if;

  if p_team_id is not null then
    select * into v_team from public.room_teams
    where id = p_team_id and room_id = v_room.id;
    if not found then
      perform public.sq_raise('TEAM_NOT_FOUND', 'Team not found in this room');
    end if;
  end if;

  -- Least-loaded team with a free seat, deterministic on ties.
  if v_team.id is null then
    select t.* into v_team
    from public.room_teams t
    where t.room_id = v_room.id
      and (select count(*) from public.room_players rp where rp.team_id = t.id) < t.max_players
    order by (select count(*) from public.room_players rp where rp.team_id = t.id) asc, t.id asc
    limit 1;
    if not found then
      perform public.sq_raise('NO_SEAT', 'No team has an available seat');
    end if;
  elsif (select count(*) from public.room_players rp where rp.team_id = v_team.id) >= v_team.max_players then
    perform public.sq_raise('NO_SEAT', 'That team is full');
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

-- ---------------------------------------------------------------------------
-- Draw a card: serialised per team, so two players cannot claim two cards and
-- the same card cannot be handed to two teams.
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
-- Resolve a claim exactly once. Internal: called by sq_place_card and
-- sq_submit_answer so both paths share one scoring implementation.
-- ---------------------------------------------------------------------------
create or replace function public.sq_resolve_claim(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text,
  p_correct boolean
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
      'correct', false,
      'score', v_score,
      'completed', false
    );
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

  if not found then
    perform public.sq_raise('PUZZLE_COMPLETE', 'This stage''s puzzle pieces are already revealed');
  end if;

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
  v_stage_completed := v_revealed >= v_progress.total_pieces;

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

  select individual_score into v_score from public.room_players where id = v_player.id;

  select to_jsonb(v_piece) into v_next_piece;

  return jsonb_build_object(
    'alreadyProcessed', false,
    'correct', true,
    'score', v_score,
    'completed', v_stage_completed,
    'storyCompleted', v_completed,
    'revealedPieces', v_revealed,
    'totalPieces', v_progress.total_pieces,
    'puzzlePiece', jsonb_build_object(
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
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Place the team's claimed card on the current stage.
-- Correctness is derived here (never trusted from the client).
-- ---------------------------------------------------------------------------
create or replace function public.sq_place_card(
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
  v_claim public.card_claims%rowtype;
  v_player public.room_players%rowtype;
  v_progress public.team_stage_progress%rowtype;
  v_session public.game_sessions%rowtype;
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

  -- A replay must be answered from the claim state, even when the stage has
  -- since completed and no team has an "active stage" any more. Checking this
  -- first is what makes a duplicate submission harmless on the final stage.
  if v_claim.status = 'placed' then
    return public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, true);
  end if;

  select * into v_session from public.game_sessions where room_id = v_player.room_id;
  if not found then
    perform public.sq_raise('NO_ACTIVE_STAGE', 'Your team has no active stage');
  end if;
  select * into v_progress from public.team_stage_progress
  where session_id = v_session.id and team_id = v_claim.team_id and status = 'playing'
  order by stage_id asc limit 1;
  if not found then
    perform public.sq_raise('NO_ACTIVE_STAGE', 'Your team has no active stage');
  end if;

  select * into v_card from public.cards where id = v_claim.card_id;
  -- A NULL stage_id (story-wide card) is not a match, and `not null` is null,
  -- so the whole predicate is coalesced to false rather than leaking NULL into
  -- the scorer's boolean branch.
  v_correct := coalesce(v_card.stage_id = v_progress.stage_id and not v_card.is_distractor, false);

  return public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, v_correct);
end;
$$;

-- ---------------------------------------------------------------------------
-- Typed answer validation with an authorised reveal.
-- Returns the stored answer and explanation *only* after a submission, which is
-- the reveal flow H1 must keep working.
-- ---------------------------------------------------------------------------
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

  select * into v_card from public.cards where id = v_claim.card_id;
  v_stored := coalesce(v_card.answer, '');

  v_correct := coalesce(
    length(btrim(v_stored)) > 0
    and lower(btrim(coalesce(p_answer, ''))) = lower(btrim(v_stored)),
    false
  );

  -- A matching answer is only authoritative for the card that belongs on the
  -- team's active stage: otherwise a distractor that happens to carry the right
  -- answer text would score as a correct placement.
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

  if v_correct then
    v_result := public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, true);
  else
    v_result := public.sq_resolve_claim(p_claim_id, p_player_id, p_guest_session_hash, false);
  end if;

  return v_result || jsonb_build_object(
    'submittedAnswer', btrim(p_answer),
    'expectedAnswer', v_stored,
    'educationalExplanation', v_card.educational_explanation,
    'biblicalReference', v_card.biblical_reference
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Activation: create the session and per-team/per-stage progress atomically.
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
        (select count(*) from public.puzzle_pieces where stage_id = v_stage.id),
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

-- ---------------------------------------------------------------------------
-- Privileges: service role only. Guests reach these through the Worker.
-- ---------------------------------------------------------------------------
revoke all on function public.sq_public_card(public.cards) from public;
revoke all on function public.sq_raise(text, text) from public;
revoke all on function public.sq_join_room(text, text, text, text, bigint) from public;
revoke all on function public.sq_draw_card(text, bigint, text) from public;
revoke all on function public.sq_resolve_claim(bigint, bigint, text, boolean) from public;
revoke all on function public.sq_place_card(bigint, bigint, text) from public;
revoke all on function public.sq_submit_answer(bigint, bigint, text, text) from public;
revoke all on function public.sq_activate_room(bigint, uuid) from public;

grant execute on function public.sq_join_room(text, text, text, text, bigint) to service_role;
grant execute on function public.sq_draw_card(text, bigint, text) to service_role;
grant execute on function public.sq_place_card(bigint, bigint, text) to service_role;
grant execute on function public.sq_submit_answer(bigint, bigint, text, text) to service_role;
grant execute on function public.sq_activate_room(bigint, uuid) to service_role;
