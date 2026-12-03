-- Team assignment modes.
--
-- A room now chooses how players get a team:
--
--   'auto'   (default, the previous behaviour) the server seats each player in
--            the least-loaded team; players cannot change it.
--   'choose' players join without a team and pick one in the lobby.
--   'mixed'  the server seats each player, and players may switch to another
--            team that still has a free seat.
--
-- `allow_team_switch` lets a 'choose' room freeze a player's first choice.
-- The host (or an administrator) can always move a player, in every mode.
--
-- Every seat change goes through sq_set_player_team, which locks the room row
-- first, so two players racing for the last seat of a team are serialised and
-- exactly one of them gets it. sq_join_room takes the same lock.
--
-- Additive and backward compatible: existing rooms become 'auto', which is
-- exactly how they behaved before. No data is changed.
--
-- Rollback:
--   drop function if exists public.sq_set_player_team(bigint, bigint, boolean);
--   drop function if exists public.sq_auto_assign_players(bigint);
--   alter table public.game_rooms drop column if exists team_assignment_mode,
--     drop column if exists allow_team_switch;
--   and re-run the sq_join_room definition from 20261204120000.

alter table public.game_rooms
  add column if not exists team_assignment_mode text not null default 'auto',
  add column if not exists allow_team_switch boolean not null default true;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'game_rooms_team_assignment_mode_valid'
  ) then
    alter table public.game_rooms
      add constraint game_rooms_team_assignment_mode_valid
      check (team_assignment_mode in ('auto', 'choose', 'mixed'));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Join a room (see 20261204120000). In 'choose' mode a player who did not ask
-- for a team joins without one and picks it in the lobby.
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
    if (select count(*) from public.room_players rp
        where rp.team_id = v_team.id and rp.status <> 'removed') >= v_team.max_players then
      perform public.sq_raise('TEAM_FULL', 'That team is full');
    end if;
  elsif v_room.team_assignment_mode <> 'choose' then
    -- Least-loaded team with a free seat, deterministic on ties.
    select t.* into v_team
    from public.room_teams t
    where t.room_id = v_room.id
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

-- ---------------------------------------------------------------------------
-- Put a player in a team. p_by_host = true is the host's override: it ignores
-- the room's mode and switch rule but never the team's capacity.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Seat every player who has not chosen a team yet (used when the game starts),
-- least-loaded team first. Returns how many players were seated.
-- ---------------------------------------------------------------------------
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

-- Only the Worker (service role) calls these; clients never reach them directly.
revoke all on function public.sq_set_player_team(bigint, bigint, boolean) from public;
revoke all on function public.sq_auto_assign_players(bigint) from public;
grant execute on function public.sq_set_player_team(bigint, bigint, boolean) to service_role;
grant execute on function public.sq_auto_assign_players(bigint) to service_role;
