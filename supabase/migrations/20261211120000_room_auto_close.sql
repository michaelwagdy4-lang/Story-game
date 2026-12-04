-- Automatic room closure and admin reopening.
--
-- A room now closes by itself when every player has left, or after fifteen
-- minutes without any player activity. Closing keeps everything: the room's
-- previous status is stored, and nothing about players, teams, scores, claims,
-- puzzle pieces or the session is touched. Only an admin (the room's host or a
-- super admin) can reopen it, which puts back the stored status.
--
-- The Worker's Durable Object decides when to close and the Worker's router
-- decides who may reopen; both write through the service role, as before.
-- These columns are only the record of what happened.
--
-- Additive and idempotent: six nullable columns and two checks. No row is
-- changed, existing closed rooms keep closed_from_status = null (they cannot be
-- reopened through the new action, exactly as today).
--
-- Rollback (safe at any time; the Worker treats missing columns as "feature
-- off" and keeps closing rooms manually as before):
--   alter table public.game_rooms
--     drop constraint if exists game_rooms_closed_reason_known,
--     drop constraint if exists game_rooms_closed_from_reopenable,
--     drop column if exists closed_at,
--     drop column if exists closed_reason,
--     drop column if exists closed_by,
--     drop column if exists closed_from_status,
--     drop column if exists reopened_at,
--     drop column if exists reopened_by;

alter table public.game_rooms
  add column if not exists closed_at timestamptz,
  add column if not exists closed_reason text,
  add column if not exists closed_by uuid references public.profiles (id) on delete set null,
  add column if not exists closed_from_status public.room_status,
  add column if not exists reopened_at timestamptz,
  add column if not exists reopened_by uuid references public.profiles (id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'game_rooms_closed_reason_known') then
    alter table public.game_rooms
      add constraint game_rooms_closed_reason_known
      check (closed_reason is null or closed_reason in ('all_players_left', 'inactivity', 'manual'));
  end if;
  -- A room is never "closed from closed", so a reopen always lands somewhere playable.
  if not exists (select 1 from pg_constraint where conname = 'game_rooms_closed_from_reopenable') then
    alter table public.game_rooms
      add constraint game_rooms_closed_from_reopenable
      check (closed_from_status is null or closed_from_status <> 'closed');
  end if;
end;
$$;

comment on column public.game_rooms.closed_reason is
  'Why the room was last closed: all_players_left, inactivity (automatic) or manual (host).';
comment on column public.game_rooms.closed_from_status is
  'The status the room had when it was closed; an admin reopen restores it.';
