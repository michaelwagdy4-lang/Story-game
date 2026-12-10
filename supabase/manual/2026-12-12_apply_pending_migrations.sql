-- StoryQuest: apply the three pending migrations to production in one go.
--
-- Paste this whole file into the Supabase dashboard -> SQL Editor -> Run.
-- (Or, from a machine with the CLI: `npx supabase link` then `npx supabase db push`,
--  which applies the same files from supabase/migrations and needs nothing here.)
--
-- Safe to run: it only replaces game functions, adds one function and one
-- trigger, and tightens two read permissions. It does NOT change, move or
-- delete any row of users, stories, stages, cards, rooms or scores.
-- Everything runs in one transaction: if any step fails, nothing is changed.
-- Running it twice is harmless.
--
-- Before running: confirm a recent backup exists
-- (Dashboard -> Database -> Backups).
--
--   20261212120000_gameplay_concurrency   (PR #45)
--   20261212130000_security_hardening     (PR #46)
--   20261212140000_puzzle_config_safety   (PR #48)

begin;

-- 0) Pre-check: the earlier migrations these build on must already be applied.
do $$
declare
  v_missing text := '';
begin
  if to_regprocedure('public.sq_resolve_claim_team(bigint, bigint, text, boolean, text)') is null then
    v_missing := v_missing || ' sq_resolve_claim_team (migration 20261210120000_player_cards);';
  end if;
  if to_regprocedure('public.sq_raise(text, text)') is null then
    v_missing := v_missing || ' sq_raise;';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'puzzle_pieces' and column_name = 'retired_at') then
    v_missing := v_missing || ' puzzle_pieces.retired_at (migration 20261208120000_shared_story_deck);';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'game_rooms' and column_name = 'play_mode') then
    v_missing := v_missing || ' game_rooms.play_mode (migration 20261209120000_stage_groups);';
  end if;
  if v_missing <> '' then
    raise exception 'Stopped, nothing changed. Apply the earlier migrations first:%', v_missing;
  end if;
end;
$$;

-- =======================================================================
-- 20261212120000_gameplay_concurrency.sql
-- =======================================================================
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

-- =======================================================================
-- 20261212130000_security_hardening.sql
-- =======================================================================
-- Security hardening for direct (browser) database access.
--
-- The SPA never reads game tables through PostgREST or Supabase Realtime:
-- every game read and write goes through the Worker (service role) and the
-- room's Durable Object. The grants below were wider than the app needs and
-- leaked game secrets to any signed-in player:
--
-- 1. card_claims / score_ledger: a signed-in room member could read every
--    team's claims and 'correct_card' / 'wrong_card' ledger rows, i.e. which
--    card ids are right for which stage and which are decoys. Browser roles
--    lose SELECT on both; the Worker is unaffected (service role).
-- 2. stories: a content admin could PATCH a story's status straight to
--    'published' (or 'archived') through PostgREST, skipping the Worker's
--    super-admin-only publishing and its content validation. A trigger now
--    refuses status changes into or out of published/archived by any signed-in
--    caller who is not a super admin. The service role (auth.uid() is null),
--    i.e. the Worker, is unaffected.
-- 3. sq_public_card: a decoy's card_type 'distractor' gave it away. Players
--    now see it as an ordinary information card.
--
-- Backward compatible for the app: no table or column changes; only browser
-- grants narrow.
--
-- Rollback:
--   grant select on public.card_claims, public.score_ledger to authenticated;
--   drop trigger stories_guard_status on public.stories;
--   drop function public.guard_story_status();
--   re-run sq_public_card from 20261208120000.

-- 1. -------------------------------------------------------------------------
revoke select on public.card_claims, public.score_ledger from anon, authenticated;

-- 2. -------------------------------------------------------------------------
create or replace function public.guard_story_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.is_super_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status in ('published', 'archived') then
      raise exception 'only super admins may publish or archive a story'
        using errcode = '42501';
    end if;
  elsif new.status is distinct from old.status
        and (new.status in ('published', 'archived') or old.status in ('published', 'archived')) then
    raise exception 'only super admins may publish or archive a story'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists stories_guard_status on public.stories;
create trigger stories_guard_status before insert or update on public.stories
  for each row execute function public.guard_story_status();

-- 3. -------------------------------------------------------------------------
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
    'cardType', case when p_card.card_type::text = 'distractor' then 'information' else p_card.card_type::text end,
    'difficulty', p_card.difficulty,
    'biblicalReference', p_card.biblical_reference,
    'question', p_card.question,
    'active', p_card.active
  );
$$;

-- =======================================================================
-- 20261212140000_puzzle_config_safety.sql
-- =======================================================================
-- Saving a stage's puzzle layout without erasing game history.
--
-- content.savePuzzleConfig used to DELETE every piece of the stage and insert
-- a new grid. team_puzzle_discoveries.piece_id is `on delete cascade`, so that
-- erased the discovered pieces of every game ever played on the stage, and of
-- a game still running on it. It also ran as separate, unchecked requests.
--
-- sq_replace_stage_puzzle does the same job in one transaction, the way
-- sq_sync_stage_puzzle already reshapes pieces:
--   * refuses (STAGE_IN_PLAY) while a game of the story is running, the rule
--     sq_sync_stage_puzzle uses ("a running game keeps the board it started
--     with");
--   * retires the current pieces (parked out of the unique keys) instead of
--     deleting them, so finished games keep their history;
--   * upserts the config and inserts the new pieces.
--
-- Backward compatible: a new function only. The Worker falls back to its old
-- path (now with the in-play check) until this is applied.
--
-- Rollback: drop function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb);

create or replace function public.sq_replace_stage_puzzle(
  p_stage_id bigint,
  p_config jsonb,
  p_pieces jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_story_id bigint;
  v_count integer;
begin
  select story_id into v_story_id from public.story_stages where id = p_stage_id;
  if not found then
    perform public.sq_raise('STAGE_NOT_FOUND', 'Stage not found');
  end if;

  -- The same lock sq_sync_stage_puzzle takes.
  perform pg_advisory_xact_lock(hashtext('sq:puzzle:' || p_stage_id::text));

  if exists (
    select 1 from public.game_sessions s
    join public.game_rooms r on r.id = s.room_id
    where s.status = 'active'
      and r.story_id = v_story_id
      and r.status in ('active', 'paused', 'countdown')
  ) then
    perform public.sq_raise('STAGE_IN_PLAY', 'A game of this story is running; change the puzzle after it ends');
  end if;

  insert into public.stage_puzzle_configs
    (stage_id, puzzle_type, grid_rows, grid_columns, total_pieces, reveal_strategy, difficulty,
     aspect_ratio, focal_point_x, focal_point_y)
  values (
    p_stage_id,
    coalesce(p_config ->> 'puzzle_type', 'grid')::public.puzzle_type,
    (p_config ->> 'grid_rows')::integer,
    (p_config ->> 'grid_columns')::integer,
    (p_config ->> 'total_pieces')::integer,
    coalesce(p_config ->> 'reveal_strategy', 'one_per_correct_card')::public.reveal_strategy,
    coalesce(p_config ->> 'difficulty', 'medium')::public.difficulty,
    coalesce(p_config ->> 'aspect_ratio', '16:9'),
    coalesce((p_config ->> 'focal_point_x')::integer, 50),
    coalesce((p_config ->> 'focal_point_y')::integer, 50)
  )
  on conflict (stage_id) do update
    set puzzle_type = excluded.puzzle_type,
        grid_rows = excluded.grid_rows,
        grid_columns = excluded.grid_columns,
        total_pieces = excluded.total_pieces,
        reveal_strategy = excluded.reveal_strategy,
        difficulty = excluded.difficulty,
        aspect_ratio = excluded.aspect_ratio,
        focal_point_x = excluded.focal_point_x,
        focal_point_y = excluded.focal_point_y,
        updated_at = now();

  -- Retire, never delete: discoveries of past games point at these pieces.
  update public.puzzle_pieces
    set retired_at = now(),
        piece_index = -id::integer, row_index = -id::integer, column_index = -id::integer
    where stage_id = p_stage_id and retired_at is null;

  insert into public.puzzle_pieces
    (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
  select p_stage_id,
         (piece ->> 'piece_index')::integer,
         (piece ->> 'row_index')::integer,
         (piece ->> 'column_index')::integer,
         (piece ->> 'x_percent')::numeric,
         (piece ->> 'y_percent')::numeric,
         (piece ->> 'width_percent')::numeric,
         (piece ->> 'height_percent')::numeric
  from jsonb_array_elements(coalesce(p_pieces, '[]'::jsonb)) piece;
  get diagnostics v_count = row_count;

  return v_count;
end;
$$;

revoke all on function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb) from public;
grant execute on function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb) to service_role;

-- =======================================================================
-- Record them as applied, so a later `supabase db push` does not repeat them.
-- =======================================================================
insert into supabase_migrations.schema_migrations (version, name)
values
  ('20261212120000', 'gameplay_concurrency'),
  ('20261212130000', 'security_hardening'),
  ('20261212140000', 'puzzle_config_safety')
on conflict (version) do nothing;

commit;

-- After it finishes, this should list the three new functions:
--   select proname from pg_proc
--   where proname in ('sq_return_card', 'sq_replace_stage_puzzle', 'guard_story_status');
