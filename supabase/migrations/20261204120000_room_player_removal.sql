-- Room controls: removing a player is final, and frees their seat.
--
-- `room_players.status = 'removed'` already blocks every gameplay function and
-- the realtime socket. This migration closes the remaining gaps:
--
--   1. A trigger keeps a removed player removed. Presence writes (socket
--      disconnect, ready toggle, a signed-in player's own heartbeat) can no
--      longer turn 'removed' back into 'offline' or 'online'.
--   2. sq_join_room refuses a removed player who tries to rejoin with the same
--      guest session (PLAYER_REMOVED) instead of handing back their old seat.
--   3. Seat and team-capacity counts ignore removed players, so removing
--      someone frees their seat for another player.
--
-- sq_join_room is the definition from 20261130130000 with only those changes;
-- its signature, owner and grants are unchanged (create or replace keeps them).
-- Additive and backward compatible; no data is changed.
--
-- Rollback:
--   drop trigger if exists room_players_keep_removed on public.room_players;
--   drop function if exists public.keep_room_player_removed();
--   and re-run the sq_join_room definition from 20261130130000.

create or replace function public.keep_room_player_removed()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.status = 'removed' and new.status is distinct from 'removed' then
    new.status := 'removed';
  end if;
  return new;
end;
$$;

revoke all on function public.keep_room_player_removed() from public;

drop trigger if exists room_players_keep_removed on public.room_players;
create trigger room_players_keep_removed before update of status on public.room_players
  for each row execute function public.keep_room_player_removed();

-- ---------------------------------------------------------------------------
-- Join a room (see 20261130130000): removed players stay out, seats free up.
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
      and (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') < t.max_players
    order by (select count(*) from public.room_players rp where rp.team_id = t.id and rp.status <> 'removed') asc, t.id asc
    limit 1;
    if not found then
      perform public.sq_raise('NO_SEAT', 'No team has an available seat');
    end if;
  elsif (select count(*) from public.room_players rp where rp.team_id = v_team.id and rp.status <> 'removed') >= v_team.max_players then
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
