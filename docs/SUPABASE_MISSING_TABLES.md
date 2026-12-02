# Supabase schema and Nahumia content status (verified)

Project: **`zlcshyehpcybkwtxnacm`** (`https://zlcshyehpcybkwtxnacm.supabase.co`).

This page used to warn that the live database was only partially migrated. That
warning was accurate when it was written (2 December 2026, before
`20261130140000` etc. had run) and stayed in the repository after the gap was
closed, so it disagreed with later release reports. **It is now a record of the
verified state, not a to-do list.** Re-verify with the queries at the bottom
before trusting it again.

## Verified 2 December 2026 (live probes, not migration records)

| Check | Result |
| --- | --- |
| Migration records in `supabase_migrations.schema_migrations` | **10 of 10** repo migrations: `20261130120000`, `20261130120100`, `20261130120200`, `20261130120300`, `20261130130000`, `20261130140000`, `20261130150000`, `20261202120000`, `20261202121000`, `20261202190000` |
| Public tables / columns / indexes | 19 / 206 / 76 |
| RLS | enabled on all 19 tables, 28 policies |
| `sq_*` RPCs | 10, including `sq_resolve_claim(p_claim_id,p_player_id,p_guest_session_hash,p_correct,p_idempotency_key)`, `sq_submit_stage_card`, `sq_stage_category_state` |
| `cards.source_key` + `cards_story_source_key_unique` | present (`(story_id, source_key) WHERE source_key IS NOT NULL`) |
| `cards.category_id`, `cards.puzzle_piece_id`, `story_stages.completion_mode` | present |
| Category tables | `card_categories`, `stage_category_limits`, `game_stage_category_progress`, `accepted_stage_cards` all present |
| Seed | `supabase/seed/20261202_nahumia_cards_seed.sql` executed against this project |

### Grants actually in force

| Role | Verified privileges |
| --- | --- |
| `anon` | `SELECT` on `stories` only — cannot read `cards` or `profiles` |
| `authenticated` | `SELECT` on public content, `INSERT/UPDATE/DELETE` only where an RLS policy allows a content administrator |
| `service_role` | `SELECT, INSERT, UPDATE, DELETE, MAINTAIN` on every public table (used by the Worker) |
| all three | `TRUNCATE` denied (privilege hardening, `20261202190000`) |

Default privileges for new tables: `anon=MAINTAIN`, `authenticated=MAINTAIN`,
`service_role=arwdm` — so a new table is not silently readable by `anon`.

## Content in production

| Object | Count |
| --- | --- |
| Stories | 1 (`nahumia`, **status `draft`**) |
| Stages | 6 |
| Card categories | 4 (`PRAYER`, `SITUATION`, `RESPONSE`, `PRESENT`) |
| Cards | 240 (40 per stage, 10 per category per stage) |
| Category limits | 24 (each: 10 available, 5 required, 5 maximum, `completion_mode='exact'`) |
| Puzzle configs / pieces | 6 / 54 |

The live text is identical to `content/nahumia.story.json`: the per-stage md5 of
`string_agg(title, '|' ORDER BY source_key)` matches the md5 of the same fields
taken from the JSON for all six stages. The JSON plus the generated seed are the
recovery point — the content can be rebuilt without a dump.

**Still missing before players can see it:** each stage needs artwork
(`story_stages.image_path`). `validateStoryForPublishing` rejects a published or
approved story whose stage has no image, so the story stays `draft` and cannot be
chosen for a room until six stage images are uploaded and the story is published
from the Content Studio.

## Story ownership

`stories.created_by` is `NOT NULL`, so the seed needs an owner, and it must be an
authorised content administrator — never an arbitrary profile:

- with exactly one `super_admin`/`content_admin` profile, the seed uses it;
- with several, authorise one in the same SQL session before running the seed:
  `select set_config('storyquest.seed_owner_id', '<profile-uuid>', false);`
- with none, promote an account to `content_admin` first.

If none or several administrators exist and no owner is configured, the seed stops
with an actionable message. A plain `player` profile is never used as a fallback.

## Category limits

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

## Re-verification queries

```sql
-- migrations
select version from supabase_migrations.schema_migrations order by version;

-- required objects
select table_name from information_schema.tables
where table_schema='public' and table_name in (
  'profiles','stories','story_stages','cards','stage_puzzle_configs','puzzle_pieces',
  'game_rooms','room_teams','room_players','game_sessions','team_stage_progress',
  'card_claims','score_ledger','team_puzzle_discoveries','card_categories',
  'stage_category_limits','game_stage_category_progress','accepted_stage_cards'
) order by 1;

-- content counts (expected 6 | 240 | 24 | 0)
select
  (select count(*) from public.story_stages s join public.stories t on t.id=s.story_id where t.slug='nahumia') as stages,
  (select count(*) from public.cards c join public.stories t on t.id=c.story_id where t.slug='nahumia' and c.source_key is not null) as cards,
  (select count(*) from public.stage_category_limits l join public.story_stages s on s.id=l.stage_id join public.stories t on t.id=s.story_id where t.slug='nahumia') as limits,
  (select count(*) from public.cards c join public.stories t on t.id=c.story_id where t.slug='nahumia' and c.category_id is null) as cards_without_category;

-- publish readiness
select s.stage_number, s.image_path is not null as has_artwork
from public.story_stages s join public.stories t on t.id=s.story_id
where t.slug='nahumia' order by s.stage_number;
```
