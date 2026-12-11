-- StoryQuest: "supervisor sign-up requests".
--
-- Paste this whole file into the Supabase dashboard -> SQL Editor -> Run.
-- It adds one table (role_requests, readable only by the Worker) and makes
-- the sign-up trigger also record a pending request when the sign-up form
-- asked for supervisor access. It changes no profile, role, story, room or
-- game row. The only rows it writes are pending requests for accounts that
-- signed up but never confirmed their e-mail, so an admin can approve or
-- reject them from the users console. The Worker hides the requests panel
-- until this exists, so it can be run at any time. One transaction; running
-- it twice is harmless.
--
--   20261213130000_role_requests

begin;

create table if not exists public.role_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  requested_role public.user_role not null default 'game_host',
  status text not null default 'pending',
  granted_role public.user_role,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint role_requests_status check (status in ('pending', 'approved', 'rejected')),
  constraint role_requests_staff_role check (requested_role in ('game_host', 'content_admin')),
  constraint role_requests_decided check ((status = 'pending') = (decided_at is null)),
  constraint role_requests_granted check ((status = 'approved') = (granted_role is not null))
);

create unique index if not exists role_requests_one_pending_idx
  on public.role_requests (user_id) where status = 'pending';
create index if not exists role_requests_status_idx
  on public.role_requests (status, created_at);

alter table public.role_requests enable row level security;
revoke all on public.role_requests from public, anon, authenticated;
grant all on public.role_requests to service_role;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, display_name, email)
  values (
    new.id,
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    new.email
  )
  on conflict (id) do nothing;

  -- Only a request: the account stays a player until an admin approves.
  if new.raw_user_meta_data ->> 'requested_role' = 'game_host' then
    insert into public.role_requests (user_id, requested_role)
    values (new.id, 'game_host')
    on conflict do nothing;
  end if;
  return new;
end;
$$;

insert into public.role_requests (user_id, requested_role)
select profile.id, 'game_host'
  from public.profiles profile
  join auth.users account on account.id = profile.id
 where profile.role = 'player'
   and account.email_confirmed_at is null
   -- Any earlier request, decided or not: running this again never brings
   -- back a request an admin already rejected.
   and not exists (
     select 1 from public.role_requests request
      where request.user_id = profile.id
   );

insert into supabase_migrations.schema_migrations (version, name)
values ('20261213130000', 'role_requests')
on conflict (version) do nothing;

commit;

-- Check (one row: installed true, and how many requests are waiting):
--   select to_regclass('public.role_requests') is not null as installed,
--          (select count(*) from public.role_requests where status = 'pending') as pending;
--
-- Undo (drops the requests only):
--   drop table public.role_requests;
--   then re-run handle_new_user from 20261130120100_storyquest_functions_triggers.sql.
