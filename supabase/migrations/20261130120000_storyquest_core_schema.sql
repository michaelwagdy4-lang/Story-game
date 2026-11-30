-- StoryQuest — Supabase (PostgreSQL) core schema
--
-- This is the Supabase target model for StoryQuest. It mirrors drizzle/schema.ts
-- (the MySQL schema the Express/tRPC runtime uses today) with PostgreSQL types,
-- UUID identities bound to auth.users, and snake_case naming.
--
-- Status: authored and unit-validated (scripts/verify-supabase-schema.mjs). Not
-- yet consumed by the running application — see MISSING_FEATURES.md and
-- DEPLOYMENT_PLAN.md for the cutover work.

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------
create type public.user_role as enum ('player', 'game_host', 'content_admin', 'super_admin');
create type public.story_status as enum ('draft', 'under_review', 'approved', 'published', 'archived');
create type public.room_status as enum ('draft', 'open', 'lobby', 'countdown', 'active', 'paused', 'completed', 'closed');
create type public.team_status as enum ('waiting', 'ready', 'playing', 'completed');
create type public.room_player_status as enum ('online', 'offline', 'waiting', 'playing', 'completed', 'removed');
create type public.session_status as enum ('active', 'completed');
create type public.progress_status as enum ('waiting', 'playing', 'completed');
create type public.card_type as enum ('information', 'character', 'event', 'location', 'verse', 'question', 'context', 'evidence', 'challenge', 'distractor');
create type public.difficulty as enum ('easy', 'medium', 'hard');
create type public.claim_status as enum ('claimed', 'placed', 'returned');
create type public.score_event_type as enum ('correct_card', 'wrong_card', 'stage_completion', 'story_completion');
create type public.puzzle_type as enum ('grid');
create type public.reveal_strategy as enum ('one_per_correct_card');

-- ---------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key default gen_random_uuid() references auth.users (id) on delete cascade,
  display_name text,
  email text,
  avatar_path text,
  role public.user_role not null default 'player',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_signed_in timestamptz not null default now()
);
create index profiles_role_idx on public.profiles (role);

-- ---------------------------------------------------------------------------
-- Content: stories, stages, cards
-- ---------------------------------------------------------------------------
create table public.stories (
  id bigint generated always as identity primary key,
  slug varchar(120) not null unique,
  title varchar(220) not null,
  subtitle varchar(320),
  description text,
  category varchar(80),
  educational_objective text,
  story_language varchar(12) not null default 'ar',
  cover_image_path varchar(1024),
  status public.story_status not null default 'draft',
  version integer not null default 1,
  created_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index stories_status_idx on public.stories (status);
create index stories_created_by_idx on public.stories (created_by);

create table public.story_stages (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories (id) on delete cascade,
  stage_number integer not null,
  title varchar(220) not null,
  subtitle varchar(320),
  description text,
  hint text,
  educational_explanation text,
  learning_objective text,
  image_path varchar(1024),
  blurred_image_path varchar(1024),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint story_stages_story_order_unique unique (story_id, stage_number),
  constraint story_stages_stage_number_positive check (stage_number > 0)
);
create index story_stages_story_idx on public.story_stages (story_id);

create table public.cards (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories (id) on delete cascade,
  stage_id bigint references public.story_stages (id) on delete set null,
  title varchar(220) not null,
  body text not null,
  detail text,
  card_type public.card_type not null default 'information',
  difficulty public.difficulty not null default 'medium',
  is_distractor boolean not null default false,
  educational_explanation text,
  biblical_reference varchar(220),
  question text,
  answer text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cards_body_not_empty check (length(btrim(body)) > 0)
);
create index cards_story_idx on public.cards (story_id);
create index cards_stage_idx on public.cards (stage_id);
create index cards_active_stage_idx on public.cards (active, stage_id);

-- ---------------------------------------------------------------------------
-- Puzzle geometry (per stage)
-- ---------------------------------------------------------------------------
create table public.stage_puzzle_configs (
  id bigint generated always as identity primary key,
  stage_id bigint not null unique references public.story_stages (id) on delete cascade,
  puzzle_type public.puzzle_type not null default 'grid',
  grid_rows integer not null default 3,
  grid_columns integer not null default 3,
  total_pieces integer not null default 9,
  reveal_strategy public.reveal_strategy not null default 'one_per_correct_card',
  difficulty public.difficulty not null default 'medium',
  aspect_ratio varchar(24) not null default '16:9',
  focal_point_x integer not null default 50,
  focal_point_y integer not null default 50,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stage_puzzle_configs_grid_positive check (grid_rows > 0 and grid_columns > 0),
  constraint stage_puzzle_configs_total_matches_grid check (total_pieces = grid_rows * grid_columns),
  constraint stage_puzzle_configs_focal_range check (
    focal_point_x between 0 and 100 and focal_point_y between 0 and 100
  )
);
create index stage_puzzle_configs_stage_idx on public.stage_puzzle_configs (stage_id);

create table public.puzzle_pieces (
  id bigint generated always as identity primary key,
  stage_id bigint not null references public.story_stages (id) on delete cascade,
  piece_index integer not null,
  row_index integer not null,
  column_index integer not null,
  x_percent numeric(6, 2) not null,
  y_percent numeric(6, 2) not null,
  width_percent numeric(6, 2) not null,
  height_percent numeric(6, 2) not null,
  shape_data jsonb,
  created_at timestamptz not null default now(),
  constraint puzzle_pieces_stage_piece_unique unique (stage_id, piece_index),
  constraint puzzle_pieces_stage_cell_unique unique (stage_id, row_index, column_index)
);
create index puzzle_pieces_stage_idx on public.puzzle_pieces (stage_id);

-- ---------------------------------------------------------------------------
-- Rooms, teams, players
-- ---------------------------------------------------------------------------
create table public.game_rooms (
  id bigint generated always as identity primary key,
  code varchar(16) not null unique,
  name varchar(180) not null,
  description text,
  story_id bigint not null references public.stories (id) on delete restrict,
  host_id uuid not null references public.profiles (id) on delete restrict,
  password_hash text,
  status public.room_status not null default 'draft',
  max_players integer not null default 20,
  team_count integer not null default 4,
  players_per_team integer not null default 4,
  countdown_seconds integer not null default 3,
  correct_points integer not null default 1,
  wrong_penalty integer not null default 1,
  completion_bonus integer not null default 10,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint game_rooms_team_count_range check (team_count between 2 and 12),
  constraint game_rooms_players_per_team_range check (players_per_team between 1 and 20),
  constraint game_rooms_scoring_non_negative check (correct_points >= 0 and wrong_penalty >= 0 and completion_bonus >= 0)
);
create index game_rooms_status_idx on public.game_rooms (status);
create index game_rooms_story_idx on public.game_rooms (story_id);
create index game_rooms_host_idx on public.game_rooms (host_id);

create table public.room_teams (
  id bigint generated always as identity primary key,
  room_id bigint not null references public.game_rooms (id) on delete cascade,
  name varchar(120) not null,
  color varchar(32) not null,
  max_players integer not null,
  assigned_stage_id bigint references public.story_stages (id) on delete set null,
  status public.team_status not null default 'waiting',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint room_teams_room_name_unique unique (room_id, name)
);
create index room_teams_room_idx on public.room_teams (room_id);

create table public.room_players (
  id bigint generated always as identity primary key,
  room_id bigint not null references public.game_rooms (id) on delete cascade,
  team_id bigint references public.room_teams (id) on delete set null,
  profile_id uuid references public.profiles (id) on delete set null,
  display_name varchar(120) not null,
  guest_session_hash varchar(128),
  status public.room_player_status not null default 'waiting',
  individual_score integer not null default 0,
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint room_players_room_session_unique unique (room_id, guest_session_hash),
  constraint room_players_identity_present check (profile_id is not null or guest_session_hash is not null),
  constraint room_players_score_non_negative check (individual_score >= 0)
);
create index room_players_room_idx on public.room_players (room_id);
create index room_players_team_idx on public.room_players (team_id);
create index room_players_profile_idx on public.room_players (profile_id);

-- ---------------------------------------------------------------------------
-- Sessions and progress
-- ---------------------------------------------------------------------------
create table public.game_sessions (
  id bigint generated always as identity primary key,
  room_id bigint not null unique references public.game_rooms (id) on delete cascade,
  status public.session_status not null default 'active',
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index game_sessions_room_idx on public.game_sessions (room_id);

create table public.team_stage_progress (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.game_sessions (id) on delete cascade,
  team_id bigint not null references public.room_teams (id) on delete cascade,
  stage_id bigint not null references public.story_stages (id) on delete cascade,
  revealed_pieces integer not null default 0,
  total_pieces integer not null default 1,
  correct_cards integer not null default 0,
  wrong_cards integer not null default 0,
  status public.progress_status not null default 'waiting',
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint team_stage_progress_unique unique (session_id, team_id, stage_id),
  constraint team_stage_progress_counts_valid check (
    revealed_pieces >= 0 and total_pieces > 0 and correct_cards >= 0 and wrong_cards >= 0
  )
);
create index team_stage_progress_session_idx on public.team_stage_progress (session_id);
create index team_stage_progress_team_idx on public.team_stage_progress (team_id);
create index team_stage_progress_stage_idx on public.team_stage_progress (stage_id);

-- ---------------------------------------------------------------------------
-- Card claims: one active card per team, one active claim per card
-- ---------------------------------------------------------------------------
create table public.card_claims (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.game_sessions (id) on delete cascade,
  card_id bigint not null references public.cards (id) on delete cascade,
  team_id bigint not null references public.room_teams (id) on delete cascade,
  player_id bigint not null references public.room_players (id) on delete cascade,
  status public.claim_status not null default 'claimed',
  active_card_key varchar(180) unique,
  active_team_key varchar(180) unique,
  claimed_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index card_claims_session_card_idx on public.card_claims (session_id, card_id);
create index card_claims_team_idx on public.card_claims (team_id);
create index card_claims_player_idx on public.card_claims (player_id);

-- ---------------------------------------------------------------------------
-- Authoritative score ledger
-- ---------------------------------------------------------------------------
create table public.score_ledger (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.game_sessions (id) on delete cascade,
  room_id bigint not null references public.game_rooms (id) on delete cascade,
  player_id bigint references public.room_players (id) on delete set null,
  team_id bigint references public.room_teams (id) on delete set null,
  card_id bigint references public.cards (id) on delete set null,
  stage_id bigint references public.story_stages (id) on delete set null,
  event_type public.score_event_type not null,
  points_delta integer not null,
  idempotency_key varchar(180) not null unique,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index score_ledger_session_idx on public.score_ledger (session_id);
create index score_ledger_team_idx on public.score_ledger (team_id);
create index score_ledger_player_idx on public.score_ledger (player_id);

-- ---------------------------------------------------------------------------
-- Puzzle discoveries (team-scoped, idempotent)
-- ---------------------------------------------------------------------------
create table public.team_puzzle_discoveries (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.game_sessions (id) on delete cascade,
  team_id bigint not null references public.room_teams (id) on delete cascade,
  stage_id bigint not null references public.story_stages (id) on delete cascade,
  piece_id bigint not null references public.puzzle_pieces (id) on delete cascade,
  source_claim_id bigint references public.card_claims (id) on delete set null,
  idempotency_key varchar(180) not null unique,
  discovered_at timestamptz not null default now(),
  constraint team_puzzle_discoveries_scope_piece_unique unique (session_id, team_id, stage_id, piece_id)
);
create index team_puzzle_discoveries_session_idx on public.team_puzzle_discoveries (session_id);
create index team_puzzle_discoveries_team_stage_idx on public.team_puzzle_discoveries (team_id, stage_id);

-- ---------------------------------------------------------------------------
-- Audit trail
-- ---------------------------------------------------------------------------
create table public.audit_events (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles (id) on delete set null,
  action varchar(120) not null,
  entity_type varchar(80) not null,
  entity_id varchar(80),
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index audit_events_actor_idx on public.audit_events (actor_id);
create index audit_events_entity_idx on public.audit_events (entity_type, entity_id);
