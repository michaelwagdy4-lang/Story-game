-- StoryQuest — Supabase Storage buckets and Realtime publication
--
-- Buckets hold public artwork (readable by anyone with the URL) and per-user
-- avatars (writable only inside the owner's folder). Realtime publishes the
-- tables a live lobby/board needs, so the client can replace 2.5s polling.

-- ---------------------------------------------------------------------------
-- Buckets
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('story-artwork', 'story-artwork', true, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('card-images', 'card-images', true, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('puzzle-images', 'puzzle-images', true, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

alter table storage.objects enable row level security;

create policy "storyquest public artwork is readable"
  on storage.objects for select to anon, authenticated
  using (bucket_id in ('story-artwork', 'card-images', 'puzzle-images', 'avatars'));

create policy "content admins upload artwork"
  on storage.objects for insert to authenticated
  with check (
    bucket_id in ('story-artwork', 'card-images', 'puzzle-images')
    and public.is_content_admin()
  );

create policy "content admins update artwork"
  on storage.objects for update to authenticated
  using (
    bucket_id in ('story-artwork', 'card-images', 'puzzle-images')
    and public.is_content_admin()
  )
  with check (
    bucket_id in ('story-artwork', 'card-images', 'puzzle-images')
    and public.is_content_admin()
  );

create policy "content admins delete artwork"
  on storage.objects for delete to authenticated
  using (
    bucket_id in ('story-artwork', 'card-images', 'puzzle-images')
    and public.is_content_admin()
  );

create policy "players write their own avatar"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "players replace their own avatar"
  on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "players delete their own avatar"
  on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
alter table public.game_rooms replica identity full;
alter table public.room_players replica identity full;
alter table public.room_teams replica identity full;
alter table public.game_sessions replica identity full;
alter table public.team_stage_progress replica identity full;
alter table public.card_claims replica identity full;
alter table public.score_ledger replica identity full;
alter table public.team_puzzle_discoveries replica identity full;

do $$
declare
  target text;
  targets text[] := array[
    'public.game_rooms',
    'public.room_players',
    'public.room_teams',
    'public.game_sessions',
    'public.team_stage_progress',
    'public.card_claims',
    'public.score_ledger',
    'public.team_puzzle_discoveries'
  ];
begin
  foreach target in array targets loop
    begin
      execute format('alter publication supabase_realtime add table %s', target);
    exception
      when duplicate_object then null;
      when undefined_object then null;
    end;
  end loop;
end;
$$;
