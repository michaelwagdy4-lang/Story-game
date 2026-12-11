-- StoryQuest SQL fix 4: a wrong card's ledger row records the points
-- actually taken, so a player's ledger always adds up to their score.
--
-- REVIEW ONLY until the owner approves. Then: Supabase dashboard -> SQL
-- Editor -> paste this whole file -> Run. It replaces one function body
-- (sq_resolve_claim_team). It changes no table and no row; past ledger rows
-- are not rewritten. Running it twice is harmless.
--
--   20261218120000_wrong_card_ledger_matches_score
--
-- Order: apply SQL fixes 1, 2 and 3 FIRST (this body builds on fix 3's).
--
-- Validation (read-only).
--
-- V1. Players whose ledger and score disagree (past floored penalties).
--     Before: the players affected so far (possibly none). After: the same
--     rows - history is not rewritten - and no NEW rows from games played
--     after the fix (run again after a game to confirm).
--
--   select player.room_id, player.id as player_id, player.individual_score,
--          coalesce(sum(ledger.points_delta), 0) as ledger_total
--     from public.room_players player
--     left join public.score_ledger ledger on ledger.player_id = player.id
--    group by player.room_id, player.id, player.individual_score
--   having player.individual_score <> coalesce(sum(ledger.points_delta), 0)
--    order by player.room_id, player.id;
--
-- V2. After the fix, wrong-card rows carry what was applied. Expected: for
--     rows written after the fix, applied = -points_delta and
--     applied <= penalty. (Older rows have no metadata and show nulls.)
--
--   select id, points_delta, metadata ->> 'penalty' as penalty,
--          metadata ->> 'applied' as applied, created_at
--     from public.score_ledger
--    where event_type = 'wrong_card'
--    order by id desc limit 20;
--
-- V3. The new body is in place. Expected after: true.
--
--   select position('''applied''' in prosrc) > 0 as has_fix
--     from pg_proc where proname = 'sq_resolve_claim_team'
--      and pronamespace = 'public'::regnamespace;
--
-- V4. Grants unchanged. Expected: anon false, authed false, worker true.
--
--   select has_function_privilege('anon', p.oid, 'execute') as anon,
--          has_function_privilege('authenticated', p.oid, 'execute') as authed,
--          has_function_privilege('service_role', p.oid, 'execute') as worker
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace and p.proname = 'sq_resolve_claim_team';

begin;

-- A wrong card's ledger row records the points actually taken.
--
-- Problem
--   A wrong card takes wrong_penalty points from the player, but a score
--   never goes below zero (room_players.individual_score >= 0). The resolver
--   floored the score at zero yet always wrote the full -wrong_penalty into
--   score_ledger. Leaderboards, session totals, the dashboard and the
--   activity feed sum the ledger, so a player at 0 who answered wrong showed
--   a negative total there while their score said 0; teams lost points they
--   never had. The two sources of truth disagreed.
--
-- Fix (sq_resolve_claim_team only, wrong-answer path)
--   Under the team lock the player's row is locked and read; the points
--   taken are least(wrong_penalty, current score). The ledger row records
--   exactly that (0 when the score is already 0), with
--   metadata {"penalty": <room's penalty>, "applied": <points taken>}, and
--   the score drops by the same amount. The row is still always written: it
--   is the record of the wrong answer (wrong_cards counters, achievements
--   and the activity feed rely on it). Idempotency is unchanged
--   ('wrong-card:' || claim id).
--
-- Data
--   No table, column or row is changed by this file: it replaces one function
--   body (same signature). Past ledger rows are NOT rewritten - history keeps
--   what was recorded; the validation query V1 below lists the players whose
--   past ledger and score disagree. Nothing is deleted.
--
-- Depends on
--   20261217120000_category_stage_completion (SQL fix 3): this is that file's
--   inner resolver plus the rule above, so fixes 1, 2 and 3 must be applied
--   first. 20261214120000_revoke_game_rpc_from_browser (grants).
--
-- Repeatable: create or replace only; running it twice changes nothing.
-- create or replace keeps the function's owner and grants; the block at the
-- end only re-states them.
--
-- Rollback: re-run sq_resolve_claim_team from 20261217120000, then the grants
-- at the end of this file. Ledger rows written meanwhile stay correct for
-- the scores they changed.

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
  v_stage_limited boolean := false;
  v_penalty integer := 0;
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
    -- A score never goes below zero, so the ledger records the points actually
    -- taken (at most the player's current score), not the nominal penalty;
    -- the sum of a player's ledger rows then always equals their score. The
    -- row is written even when nothing is taken: it is the record of the
    -- wrong answer. The player's row is locked so the score read is current.
    select individual_score into v_score from public.room_players where id = v_player.id for update;
    v_penalty := least(greatest(v_room.wrong_penalty, 0), greatest(v_score, 0));

    insert into public.score_ledger
      (session_id, room_id, player_id, team_id, card_id, stage_id, event_type, points_delta, idempotency_key, metadata)
    values
      (v_session.id, v_room.id, v_player.id, v_claim.team_id, v_claim.card_id, v_progress.stage_id,
       'wrong_card', -v_penalty, 'wrong-card:' || v_claim.id,
       jsonb_build_object('penalty', v_room.wrong_penalty, 'applied', v_penalty))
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
        set individual_score = individual_score - v_penalty,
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
  -- A stage is a category stage as soon as it has any limit row; its
  -- completion then always depends on the category targets (below), whatever
  -- the category of the card placed.
  v_stage_limited := exists (
    select 1 from public.stage_category_limits where stage_id = v_progress.stage_id
  );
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

  -- In a category stage, a correct card of a category without a limit there
  -- still scores, but counts towards no target and reveals no piece: pieces
  -- in such a stage follow the category targets only.
  if v_stage_limited and not v_has_limits then
    v_revealed := v_progress.revealed_pieces;
  else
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
  end if;

  if v_stage_limited then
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
  fn text := 'public.sq_resolve_claim_team(bigint, bigint, text, boolean, text)';
begin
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
end
$$;

commit;
