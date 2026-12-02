# Supabase: required tables and what is still missing

The StoryQuest Supabase project (`zlcshyehpcybkwtxnacm`) is **partially migrated**.
The application code and every migration in `supabase/migrations/` assume the full
schema below, but the live database does not have all of it yet. This page lists
what exists, what is missing, and how to close the gap without touching data.

Live probe, 2 December 2026, using the project's own service-role key:

| Symptom | Meaning |
| --- | --- |
| `PGRST205 Could not find the table 'public.card_categories' in the schema cache` | migration `20261130140000` was never applied |
| `42501 permission denied for table profiles/stories/story_stages/cards/game_rooms/room_players` | core tables exist, but `service_role` has no grants |
| anon `select stories` → `200 []`, anon `select cards/profiles/game_rooms` → `401`, `story_stages` → `42501` | RLS is on and no published content exists |

## Tables the application requires

### Created by `20261130120000_storyquest_core_schema.sql`

`profiles`, `stories`, `story_stages`, `cards`, `stage_puzzle_configs`,
`puzzle_pieces`, `game_rooms`, `room_teams`, `room_players`, `game_sessions`,
`team_stage_progress`, `card_claims`, `score_ledger`, `team_puzzle_discoveries`.

Status live: **present**, but `service_role` is denied reads on `profiles`,
`stories`, `story_stages`, `cards`, `game_rooms` and `room_players` (see the
grants migration below).

### Missing live — required by the category-based gameplay

Created by `20261130140000_storyquest_card_categories.sql`:

| Object | Kind | Status live |
| --- | --- | --- |
| `card_categories` | table | **not created** (`PGRST205`) |
| `stage_category_limits` | table | **not created** |
| `game_stage_category_progress` | table | **not created** |
| `accepted_stage_cards` | table | **not created** |
| `cards.category_id` | column, not null | **missing** |
| `cards.puzzle_piece_id` | column | **missing** |
| `story_stages.completion_mode` | column | **missing** |
| `sq_submit_stage_card()`, `sq_stage_category_state()`, category-aware `sq_resolve_claim()` | functions | **missing** |

Until this migration is applied, every content read that selects a card's
category fails, and the gameplay functions that enforce the per-stage category
limits do not exist.

### Grants — `20261130150000_storyquest_service_role_grants.sql`

Grants `service_role` table, sequence and routine access (plus default
privileges) on the content and gameplay tables. Without it, the importer and the
export script cannot read or write content even though the keys are valid.

## Apply order

1. `supabase/migrations/20261130140000_storyquest_card_categories.sql`
2. `supabase/migrations/20261130150000_storyquest_service_role_grants.sql`
3. `supabase/seed/20261202_nahumia_cards_seed.sql` — the Nahumia content
   (6 stages, 24 per-stage category limits, 240 cards, 54 puzzle pieces).

Apply 1–2 with `supabase db push`, or paste each file into the Supabase SQL
editor in the order above. Then apply the seed the same way.

`supabase db push` needs a database password / linked project; the service-role
key cannot run DDL, so the SQL editor is the fallback. The seed requires at
least one profile, because `stories.created_by` is `NOT NULL`; sign up once and
promote that account to `content_admin` (or `super_admin`) before running it.

## Check that nothing is missing any more

```sql
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'profiles', 'stories', 'story_stages', 'cards', 'stage_puzzle_configs',
    'puzzle_pieces', 'game_rooms', 'room_teams', 'room_players', 'game_sessions',
    'team_stage_progress', 'card_claims', 'score_ledger', 'team_puzzle_discoveries',
    'card_categories', 'stage_category_limits', 'game_stage_category_progress',
    'accepted_stage_cards'
  )
order by table_name;
```

All 18 rows must be returned. Then, after the seed:

```sql
select
  (select count(*) from public.story_stages s join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as stages,
  (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia') as cards,
  (select count(*) from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as limits,
  (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.category_id is null) as cards_without_category;
```

Expected: `6 | 240 | 24 | 0`.
