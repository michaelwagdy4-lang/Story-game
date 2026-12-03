-- Keep at least one super admin.
--
-- The Worker's users.setRole procedure already refuses to demote the last
-- super admin, but it runs as the service role and two administrators could
-- demote each other at the same moment. This trigger closes that race in the
-- database: a role change that would leave no super admin is rejected.
--
-- Concurrent demotions are serialised with a transaction-scoped advisory lock,
-- so the second one sees the first one's result before it checks.
--
-- Additive and backward compatible: no data changes, no grant changes.
-- Rollback:
--   drop trigger if exists profiles_guard_last_super_admin on public.profiles;
--   drop function if exists public.guard_last_super_admin();

create or replace function public.guard_last_super_admin()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.role = 'super_admin' and new.role is distinct from 'super_admin' then
    perform pg_advisory_xact_lock(hashtext('eliora.guard_last_super_admin'));
    if not exists (
      select 1 from public.profiles where role = 'super_admin' and id <> old.id
    ) then
      raise exception 'LAST_SUPER_ADMIN: at least one super admin must remain'
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_last_super_admin() from public;

drop trigger if exists profiles_guard_last_super_admin on public.profiles;
create trigger profiles_guard_last_super_admin before update of role on public.profiles
  for each row execute function public.guard_last_super_admin();
