-- A password reset by a super admin signs the user out everywhere.
--
-- users.setPassword changed the password but left every existing session
-- alive, so resetting a stolen or shared account did not lock anyone out.
-- sq_revoke_user_sessions deletes the user's sessions and refresh tokens:
-- no device can refresh its login, and the Worker's token check (GoTrue
-- /user) refuses a token whose session is gone.
--
-- Only the service role (the Worker) may call it. It touches nothing but
-- that user's login sessions: no profile, game or content rows.
-- Rollback: drop function public.sq_revoke_user_sessions(uuid);

create or replace function public.sq_revoke_user_sessions(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sessions integer := 0;
begin
  if p_user_id is null then
    return 0;
  end if;
  if to_regclass('auth.refresh_tokens') is not null then
    -- user_id is a varchar in GoTrue's refresh_tokens table.
    delete from auth.refresh_tokens where user_id = p_user_id::text;
  end if;
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions where user_id = p_user_id;
    get diagnostics v_sessions = row_count;
  end if;
  return v_sessions;
end;
$$;

revoke all on function public.sq_revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.sq_revoke_user_sessions(uuid) to service_role;
