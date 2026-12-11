-- Game functions are for the Worker only: no direct /rest/v1/rpc calls.
--
-- Every sq_* function was written with "revoke all ... from public" and a
-- grant to service_role. On Supabase that is not enough: the project's default
-- privileges grant EXECUTE on each new function in schema public to anon and
-- authenticated EXPLICITLY, and revoking from PUBLIC does not remove those
-- grants. With the public anon key that /api/config hands to every browser, a
-- caller could then run, for example, sq_set_team_locked or sq_set_player_team
-- on any room, or sq_submit_stage_card for any player, skipping every check
-- the Worker makes.
--
-- This revokes EXECUTE on every public.sq_* function (whatever its signature)
-- from PUBLIC, anon and authenticated, and grants it to service_role, the
-- Worker's role. The browser never calls these functions (it talks to the
-- Worker), the row-level security helpers (is_content_admin, is_super_admin,
-- can_read_room, ...) are not sq_* and keep their grants, and functions
-- calling each other run as their owner, so nothing in the game changes.
--
-- No table or row is touched. Safe to run more than once.
--
-- Rollback (restores the previous, exposed state; not recommended):
--   do $$ declare f regprocedure; begin
--     for f in select p.oid::regprocedure from pg_proc p
--               where p.pronamespace = 'public'::regnamespace and p.proname like 'sq\_%'
--     loop execute format('grant execute on function %s to anon, authenticated', f); end loop;
--   end $$;

do $$
declare
  fn regprocedure;
  browser_roles text := (
    select string_agg(quote_ident(rolname), ', ')
      from pg_roles where rolname in ('anon', 'authenticated')
  );
begin
  for fn in
    select p.oid::regprocedure
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname like 'sq\_%'
  loop
    execute format('revoke all on function %s from public', fn);
    if browser_roles is not null then
      execute format('revoke all on function %s from %s', fn, browser_roles);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;
end
$$;
