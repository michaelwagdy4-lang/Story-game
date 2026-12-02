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

### Category-based gameplay — `20261130140000_storyquest_card_categories.sql`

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

### Content identity — `20261202120000_storyquest_card_source_keys.sql`

| Object | Kind | Status live |
| --- | --- | --- |
| `cards.source_key` | column | **missing** |
| `cards_story_source_key_unique` | unique index, `(story_id, source_key)` where not null | **missing** |

`source_key` holds the publisher's own card id (for the Nahumia bundle,
`S1-prayer-01`). Card titles are player-facing text and can change, so they cannot
be the import identity; the key lets a re-import repair a card in place instead of
duplicating it. Cards created by hand in the Content Studio keep `source_key` null.

### Stage completion — `20261202121000_storyquest_stage_completion_after_puzzle.sql`

Replaces `sq_resolve_claim()` with one change: once the puzzle is fully revealed,
a correct card is still accepted, scored and counted towards its category target
instead of raising `PUZZLE_COMPLETE`. A Nahumia stage needs 20 accepted cards
(5 in each of four categories) against a 3×3 puzzle of 9 pieces, so without this
fix cards 10–20 cannot be accepted and the stage can never be completed.

### Grants — `20261130150000_storyquest_service_role_grants.sql`

Grants `service_role` table, sequence and routine access (plus default
privileges) on the content and gameplay tables. Without it, the importer and the
export script cannot read or write content even though the keys are valid.

## Apply order

1. `supabase/migrations/20261130140000_storyquest_card_categories.sql`
2. `supabase/migrations/20261130150000_storyquest_service_role_grants.sql`
3. `supabase/migrations/20261202120000_storyquest_card_source_keys.sql`
4. `supabase/migrations/20261202121000_storyquest_stage_completion_after_puzzle.sql`
5. `supabase/seed/20261202_nahumia_cards_seed.sql`

Apply 1–4 with `supabase db push`, or paste each file into the Supabase SQL
editor in the order above. Then apply the seed the same way.

`supabase db push` needs a database password / linked project; the service-role
key cannot run DDL, so the SQL editor is the fallback.

### Story ownership

`stories.created_by` is `NOT NULL`, so the seed needs an owner, and it must be an
authorised content administrator — never an arbitrary profile:

- with exactly one `super_admin`/`content_admin` profile, the seed uses it;
- with several, authorise one in the same SQL session before running the seed:
  `select set_config('storyquest.seed_owner_id', '<profile-uuid>', false);`
- with none, promote an account to `content_admin` first.

If none or several administrators exist and no owner is configured, the seed stops
with an actionable message. A plain `player` profile is never used as a fallback.

### Category limits

Each Nahumia stage has 10 available cards per category and a limit row of
`required_count = 5`, `max_count = 5`, with `completion_mode = 'exact'`:

- players can draw from all 10 cards in a category;
- the stage accepts at most 5 cards from that category (a sixth is rejected with
  `CATEGORY_FULL` and returned to the deck, unscored);
- the stage completes when all four categories reach 5 accepted cards, not when
  the 9-piece puzzle is finished.

To use the whole bundle in one stage instead, change both numbers to `10/10` in
the seed's per-stage limits block (and note that `exact` mode caps acceptance at
`required_count`).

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

All 18 rows must be returned. Then check columns and functions:

```sql
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and (table_name, column_name) in (
    ('cards', 'category_id'), ('cards', 'source_key'),
    ('cards', 'puzzle_piece_id'), ('story_stages', 'completion_mode')
  )
order by 1, 2;

select proname, pg_get_function_identity_arguments(oid) as args
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('sq_resolve_claim', 'sq_submit_stage_card', 'sq_stage_category_state')
order by 1, 2;
```

After the seed:

```sql
select
  (select count(*) from public.story_stages s join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as stages,
  (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.source_key is not null) as cards,
  (select count(*) from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as limits,
  (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.category_id is null) as cards_without_category;
```

Expected: `6 | 240 | 24 | 0`.

Per-stage distribution (24 rows, each 10 cards at 5/5):

```sql
select s.stage_number, cat.code, count(*) as cards, l.required_count, l.max_count
from public.cards c
join public.story_stages s on s.id = c.stage_id
join public.stories t on t.id = c.story_id and t.slug = 'nahumia'
join public.card_categories cat on cat.id = c.category_id
join public.stage_category_limits l on l.stage_id = s.id and l.category_id = c.category_id
where c.source_key is not null
group by s.stage_number, cat.code, l.required_count, l.max_count
order by 1, 2;
```
