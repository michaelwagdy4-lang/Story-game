-- StoryQuest — Supabase functions and triggers
--
-- Role helpers, profile provisioning from auth.users, updated_at maintenance and
-- role-escalation protection. All helpers are SECURITY DEFINER with a pinned
-- search_path so RLS policies can use them without recursive policy evaluation.

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger stories_set_updated_at before update on public.stories
  for each row execute function public.set_updated_at();
create trigger story_stages_set_updated_at before update on public.story_stages
  for each row execute function public.set_updated_at();
create trigger cards_set_updated_at before update on public.cards
  for each row execute function public.set_updated_at();
create trigger stage_puzzle_configs_set_updated_at before update on public.stage_puzzle_configs
  for each row execute function public.set_updated_at();
create trigger game_rooms_set_updated_at before update on public.game_rooms
  for each row execute function public.set_updated_at();
create trigger room_teams_set_updated_at before update on public.room_teams
  for each row execute function public.set_updated_at();
create trigger game_sessions_set_updated_at before update on public.game_sessions
  for each row execute function public.set_updated_at();
create trigger team_stage_progress_set_updated_at before update on public.team_stage_progress
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Role helpers (used by the policies in the next migration)
-- ---------------------------------------------------------------------------
create or replace function public.current_profile_role()
returns public.user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select role = 'super_admin' from public.profiles where id = auth.uid()),
    false
  );
$$;

create or replace function public.is_content_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select role in ('super_admin', 'content_admin') from public.profiles where id = auth.uid()),
    false
  );
$$;

create or replace function public.is_room_host(p_room_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.game_rooms
    where id = p_room_id and host_id = auth.uid()
  );
$$;

create or replace function public.is_room_member(p_room_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.room_players
    where room_id = p_room_id and profile_id = auth.uid()
  );
$$;

create or replace function public.can_read_room(p_room_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_room_host(p_room_id)
      or public.is_room_member(p_room_id)
      or public.is_super_admin();
$$;

-- ---------------------------------------------------------------------------
-- One profile per auth user
-- ---------------------------------------------------------------------------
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
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Role escalation guard: only a super admin (or the service role, where
-- auth.uid() is null) may change a profile role.
-- ---------------------------------------------------------------------------
create or replace function public.guard_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.role is distinct from old.role
     and auth.uid() is not null
     and not public.is_super_admin() then
    raise exception 'only super admins may change profile roles'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_role before update on public.profiles
  for each row execute function public.guard_profile_role();

-- ---------------------------------------------------------------------------
-- Publishing invariant: a story may only move to published when it has at
-- least one stage and at least one active card. Content-level validation still
-- lives in server/contentValidation.ts; this is the database backstop.
-- ---------------------------------------------------------------------------
create or replace function public.guard_story_publication()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'published' and (old.status is distinct from 'published') then
    if not exists (select 1 from public.story_stages where story_id = new.id) then
      raise exception 'a story needs at least one stage before it can be published'
        using errcode = '23514';
    end if;
    if not exists (
      select 1 from public.cards where story_id = new.id and active = true and is_distractor = false
    ) then
      raise exception 'a story needs at least one active playable card before it can be published'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger stories_guard_publication before update on public.stories
  for each row execute function public.guard_story_publication();
