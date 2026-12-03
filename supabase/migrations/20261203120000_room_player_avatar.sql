-- ELIORA: the avatar a player picked for a room.
--
-- Additive and backward compatible: a nullable column with no default, so
-- existing rows and the current Worker are unaffected. Players without a
-- chosen avatar keep the one derived from their id.
--
-- Only the Worker (service_role) writes it, after validating the key against
-- shared/avatar.ts; players get no new column grant. The check constraint
-- keeps the stored value to the "v1." + six digits format.
--
-- Rollback (no data loss for anything else):
--   alter table public.room_players drop column if exists avatar_key;

alter table public.room_players
  add column if not exists avatar_key varchar(16);

alter table public.room_players
  drop constraint if exists room_players_avatar_key_format;

alter table public.room_players
  add constraint room_players_avatar_key_format
  check (avatar_key is null or avatar_key ~ '^v1\.[0-9]{6}$');
