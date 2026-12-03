-- Stage groups: a room where every group plays one stage of the story.
--
-- 1. game_rooms.play_mode: 'teams' (every team plays every stage, as before;
--    the default, so every existing room keeps its behaviour) or 'stages'
--    (one group per stage: room_teams.assigned_stage_id names it).
--    - A room may now have 1 to 40 groups, since a story's stage count sets
--      it (the old 2..12 range stays the rule for 'teams' rooms in the API).
-- 2. stories.auto_start: when every group of a 'stages' room is full or
--    closed by the host, the countdown starts by itself (the Worker checks
--    this; the database only stores the setting).
-- 3. sq_activate_room: in a 'stages' room each group with players gets one
--    progress row, for its own stage, already playing. Empty groups get none,
--    so they never hold the game open.
-- 4. sq_draw_card, in a 'stages' room only:
--    - a card placed by any group is gone from the library for everyone;
--    - a category the group's stage has filled is left out of its draws.
--    'teams' rooms draw exactly as before (20261208120000).
-- 5. Finish order (a 'stages' room only): a group that completes its stage
--    earns one point per group still playing, as a team-level ledger row
--    ('finish_bonus'). The first group to finish earns the most; the last
--    earns nothing.
--
-- Additive and backward compatible: two defaulted columns, one enum value, a
-- wider team_count range, a new trigger that does nothing outside 'stages'
-- rooms, and new versions of two functions that keep their old behaviour for
-- 'teams' rooms.
--
-- Rollback:
--   drop trigger if exists team_stage_progress_finish_bonus on public.team_stage_progress;
--   drop function if exists public.sq_award_finish_bonus();
--   re-run sq_draw_card and sq_activate_room from 20261208120000;
--   -- only when no room has more than 12 or fewer than 2 teams:
--   alter table public.game_rooms drop constraint if exists game_rooms_team_count_range;
--   alter table public.game_rooms add constraint game_rooms_team_count_range check (team_count between 2 and 12);
--   the columns and the enum value can stay (both are ignored by older code).

alter type public.score_event_type add value if not exists 'finish_bonus';

alter table public.game_rooms
  add column if not exists play_mode text not null default 'teams';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'game_rooms_play_mode_check'
  ) then
    alter table public.game_rooms
      add constraint game_rooms_play_mode_check check (play_mode in ('teams', 'stages'));
  end if;
end;
$$;

alter table public.game_rooms drop constraint if exists game_rooms_team_count_range;
alter table public.game_rooms
  add constraint game_rooms_team_count_range check (team_count between 1 and 40);

alter table public.stories
  add column if not exists auto_start boolean not null default false;

create index if not exists room_teams_assigned_stage_idx on public.room_teams (assigned_stage_id);

-- ---------------------------------------------------------------------------
-- Draw (20261208120000), with the library rules of a 'stages' room.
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
  v_stage_mode boolean;
begin
  select * into v_room from public.game_rooms where code = upper(btrim(p_code));
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;
  if v_room.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;
  v_stage_mode := v_room.play_mode = 'stages';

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
    -- Placed: by this team in a 'teams' room (every team builds its own
    -- pictures), by anyone in a 'stages' room (the card found its stage).
    and not exists (
      select 1 from public.card_claims placed
      where placed.session_id = v_session.id
        and (v_stage_mode or placed.team_id = v_player.team_id)
        and placed.card_id = c.id
        and placed.status = 'placed'
    )
    -- A category this group's stage has filled leaves its library.
    and not (
      v_stage_mode
      and exists (
        select 1
        from public.stage_category_limits limits
        join public.story_stages stage on stage.id = limits.stage_id
        join public.game_stage_category_progress progress
          on progress.game_room_id = v_room.id
         and progress.team_id = v_player.team_id
         and progress.stage_id = limits.stage_id
         and progress.category_id = limits.category_id
        where limits.stage_id = v_progress.stage_id
          and limits.category_id = c.category_id
          and progress.accepted_count >= case
            when stage.completion_mode = 'exact' then limits.required_count
            else limits.max_count
          end
      )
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
-- Activation (20261208120000). A 'stages' room seeds one playing row per
-- group with players, for the group's own stage.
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
  v_seeded integer := 0;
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

-- ---------------------------------------------------------------------------
-- Finish order. When a group of a 'stages' room completes its stage, it earns
-- one point per other group still playing. Serialised per session, so two
-- groups finishing together are ranked one after the other.
-- ---------------------------------------------------------------------------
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

  select count(distinct team_id) into v_still_playing
  from public.team_stage_progress
  where session_id = new.session_id
    and team_id <> new.team_id
    and status <> 'completed';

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

drop trigger if exists team_stage_progress_finish_bonus on public.team_stage_progress;
create trigger team_stage_progress_finish_bonus
  after update of status on public.team_stage_progress
  for each row execute function public.sq_award_finish_bonus();

revoke all on function public.sq_draw_card(text, bigint, text) from public;
revoke all on function public.sq_activate_room(bigint, uuid) from public;
revoke all on function public.sq_award_finish_bonus() from public;
grant execute on function public.sq_draw_card(text, bigint, text) to service_role;
grant execute on function public.sq_activate_room(bigint, uuid) to service_role;
