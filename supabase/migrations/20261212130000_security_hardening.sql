-- Security hardening for direct (browser) database access.
--
-- The SPA never reads game tables through PostgREST or Supabase Realtime:
-- every game read and write goes through the Worker (service role) and the
-- room's Durable Object. The grants below were wider than the app needs and
-- leaked game secrets to any signed-in player:
--
-- 1. card_claims / score_ledger: a signed-in room member could read every
--    team's claims and 'correct_card' / 'wrong_card' ledger rows, i.e. which
--    card ids are right for which stage and which are decoys. Browser roles
--    lose SELECT on both; the Worker is unaffected (service role).
-- 2. stories: a content admin could PATCH a story's status straight to
--    'published' (or 'archived') through PostgREST, skipping the Worker's
--    super-admin-only publishing and its content validation. A trigger now
--    refuses status changes into or out of published/archived by any signed-in
--    caller who is not a super admin. The service role (auth.uid() is null),
--    i.e. the Worker, is unaffected.
-- 3. sq_public_card: a decoy's card_type 'distractor' gave it away. Players
--    now see it as an ordinary information card.
--
-- Backward compatible for the app: no table or column changes; only browser
-- grants narrow.
--
-- Rollback:
--   grant select on public.card_claims, public.score_ledger to authenticated;
--   drop trigger stories_guard_status on public.stories;
--   drop function public.guard_story_status();
--   re-run sq_public_card from 20261208120000.

-- 1. -------------------------------------------------------------------------
revoke select on public.card_claims, public.score_ledger from anon, authenticated;

-- 2. -------------------------------------------------------------------------
create or replace function public.guard_story_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.is_super_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status in ('published', 'archived') then
      raise exception 'only super admins may publish or archive a story'
        using errcode = '42501';
    end if;
  elsif new.status is distinct from old.status
        and (new.status in ('published', 'archived') or old.status in ('published', 'archived')) then
    raise exception 'only super admins may publish or archive a story'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists stories_guard_status on public.stories;
create trigger stories_guard_status before insert or update on public.stories
  for each row execute function public.guard_story_status();

-- 3. -------------------------------------------------------------------------
create or replace function public.sq_public_card(p_card public.cards)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', p_card.id,
    'storyId', p_card.story_id,
    'categoryId', p_card.category_id,
    'title', p_card.title,
    'body', p_card.body,
    'detail', p_card.detail,
    'cardType', case when p_card.card_type::text = 'distractor' then 'information' else p_card.card_type::text end,
    'difficulty', p_card.difficulty,
    'biblicalReference', p_card.biblical_reference,
    'question', p_card.question,
    'active', p_card.active
  );
$$;
