-- StoryQuest: "game functions are for the Worker only".
--
-- Paste this whole file into the Supabase dashboard -> SQL Editor -> Run.
-- It changes permissions only: it stops the public (anon) key and signed-in
-- browser sessions from calling the game's sq_* functions directly through
-- /rest/v1/rpc. The Worker uses the service_role key and keeps full access.
-- It changes no table, no row, no profile, role, story, room or score. Running
-- it twice is harmless.
--
--   20261214120000_revoke_game_rpc_from_browser
--
-- Check BEFORE and AFTER (read-only). Before: anon/authed are true for most
-- rows. After: every row is false/false/true.
--
--   select p.oid::regprocedure as fn,
--          has_function_privilege('anon', p.oid, 'execute') as anon,
--          has_function_privilege('authenticated', p.oid, 'execute') as authed,
--          has_function_privilege('service_role', p.oid, 'execute') as worker
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace and p.proname like 'sq\_%'
--    order by 1;

begin;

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

commit;
