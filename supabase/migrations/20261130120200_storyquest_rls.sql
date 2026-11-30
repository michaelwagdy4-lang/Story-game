-- StoryQuest — Row Level Security
--
-- Model:
--   * The trusted Node/tRPC server talks to Postgres with the service_role key,
--     which bypasses RLS. All authoritative game mutations (draw, place, score,
--     start, activate) stay server-side.
--   * Browser clients may only read. Guests stay anonymous and go through the
--     API; signed-in players additionally get realtime room reads.
--   * Cards carry answers. They are never readable by anon/authenticated through
--     PostgREST — only content admins and the service role can read them.

alter table public.profiles enable row level security;
alter table public.stories enable row level security;
alter table public.story_stages enable row level security;
alter table public.cards enable row level security;
alter table public.stage_puzzle_configs enable row level security;
alter table public.puzzle_pieces enable row level security;
alter table public.game_rooms enable row level security;
alter table public.room_teams enable row level security;
alter table public.room_players enable row level security;
alter table public.game_sessions enable row level security;
alter table public.team_stage_progress enable row level security;
alter table public.card_claims enable row level security;
alter table public.score_ledger enable row level security;
alter table public.team_puzzle_discoveries enable row level security;
alter table public.audit_events enable row level security;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_super_admin());

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

create policy profiles_super_admin_manage on public.profiles
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- ---------------------------------------------------------------------------
-- stories / stages / cards / puzzle content
-- ---------------------------------------------------------------------------
create policy stories_read_published on public.stories
  for select to anon, authenticated
  using (status = 'published' or public.is_content_admin());

create policy stories_content_admin_write on public.stories
  for insert to authenticated
  with check (public.is_content_admin());

create policy stories_content_admin_update on public.stories
  for update to authenticated
  using (public.is_content_admin())
  with check (public.is_content_admin());

create policy stories_content_admin_delete on public.stories
  for delete to authenticated
  using (public.is_super_admin());

create policy story_stages_read_published on public.story_stages
  for select to authenticated
  using (
    public.is_content_admin()
    or exists (
      select 1 from public.stories s
      where s.id = story_stages.story_id and s.status = 'published'
    )
  );

create policy story_stages_content_admin_write on public.story_stages
  for insert to authenticated
  with check (public.is_content_admin());

create policy story_stages_content_admin_update on public.story_stages
  for update to authenticated
  using (public.is_content_admin())
  with check (public.is_content_admin());

create policy story_stages_content_admin_delete on public.story_stages
  for delete to authenticated
  using (public.is_content_admin());

-- Cards are admin-only: `answer` and `educational_explanation` must never reach
-- a player before the server validates the placement.
create policy cards_content_admin_all on public.cards
  for all to authenticated
  using (public.is_content_admin())
  with check (public.is_content_admin());

create policy stage_puzzle_configs_read_published on public.stage_puzzle_configs
  for select to authenticated
  using (
    public.is_content_admin()
    or exists (
      select 1
      from public.story_stages st
      join public.stories s on s.id = st.story_id
      where st.id = stage_puzzle_configs.stage_id and s.status = 'published'
    )
  );

create policy stage_puzzle_configs_content_admin_write on public.stage_puzzle_configs
  for insert to authenticated
  with check (public.is_content_admin());

create policy stage_puzzle_configs_content_admin_update on public.stage_puzzle_configs
  for update to authenticated
  using (public.is_content_admin())
  with check (public.is_content_admin());

create policy stage_puzzle_configs_content_admin_delete on public.stage_puzzle_configs
  for delete to authenticated
  using (public.is_content_admin());

create policy puzzle_pieces_read_published on public.puzzle_pieces
  for select to authenticated
  using (
    public.is_content_admin()
    or exists (
      select 1
      from public.story_stages st
      join public.stories s on s.id = st.story_id
      where st.id = puzzle_pieces.stage_id and s.status = 'published'
    )
  );

create policy puzzle_pieces_content_admin_all on public.puzzle_pieces
  for all to authenticated
  using (public.is_content_admin())
  with check (public.is_content_admin());

-- ---------------------------------------------------------------------------
-- rooms: signed-in participants read their own room; writes are server-side
-- ---------------------------------------------------------------------------
create policy game_rooms_read_members on public.game_rooms
  for select to authenticated
  using (public.can_read_room(id));

create policy room_teams_read_members on public.room_teams
  for select to authenticated
  using (public.can_read_room(room_id));

create policy room_players_read_members on public.room_players
  for select to authenticated
  using (public.can_read_room(room_id));

-- Presence only: a player may refresh their own heartbeat, nothing else.
create policy room_players_update_self on public.room_players
  for update to authenticated
  using (profile_id = auth.uid())
  with check (profile_id = auth.uid());

create policy game_sessions_read_members on public.game_sessions
  for select to authenticated
  using (public.can_read_room(room_id));

create policy team_stage_progress_read_members on public.team_stage_progress
  for select to authenticated
  using (
    exists (
      select 1 from public.game_sessions s
      where s.id = team_stage_progress.session_id
        and public.can_read_room(s.room_id)
    )
  );

create policy card_claims_read_members on public.card_claims
  for select to authenticated
  using (
    exists (
      select 1 from public.game_sessions s
      where s.id = card_claims.session_id
        and public.can_read_room(s.room_id)
    )
  );

create policy score_ledger_read_members on public.score_ledger
  for select to authenticated
  using (public.can_read_room(room_id));

create policy team_puzzle_discoveries_read_members on public.team_puzzle_discoveries
  for select to authenticated
  using (
    exists (
      select 1 from public.game_sessions s
      where s.id = team_puzzle_discoveries.session_id
        and public.can_read_room(s.room_id)
    )
  );

create policy audit_events_read_super_admin on public.audit_events
  for select to authenticated
  using (public.is_super_admin());

-- ---------------------------------------------------------------------------
-- Least-privilege grants (RLS decides rows; grants decide operations)
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to anon, authenticated;

grant select on public.stories to anon;

grant select on public.stories, public.story_stages, public.stage_puzzle_configs,
  public.puzzle_pieces, public.profiles, public.game_rooms, public.room_teams,
  public.room_players, public.game_sessions, public.team_stage_progress,
  public.card_claims, public.score_ledger, public.team_puzzle_discoveries,
  public.audit_events
  to authenticated;

grant insert, update, delete on public.stories, public.story_stages, public.cards,
  public.stage_puzzle_configs, public.puzzle_pieces
  to authenticated;

grant update (display_name, avatar_path, last_signed_in) on public.profiles to authenticated;
grant update (status, last_seen_at) on public.room_players to authenticated;

grant usage, select on all sequences in schema public to authenticated;
