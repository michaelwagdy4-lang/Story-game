#!/usr/bin/env node
// Generates supabase/seed/20261202_nahumia_cards_seed.sql from
// content/nahumia.story.json, so the SQL that is pasted into the Supabase SQL
// editor is always the bundle itself — never a hand-copied transcription.
//
//   node scripts/generate-nahumia-seed.mjs
//
// The generator is deterministic: the same bundle always produces the same file.
// scripts/nahumia-seed.test.ts checks the generated database content against the
// bundle, so a mismatch fails the test suite rather than reaching players.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const bundlePath = path.join(root, "content", "nahumia.story.json");
const outputPath = path.join(root, "supabase", "seed", "20261202_nahumia_cards_seed.sql");

const STORY = {
  slug: "nahumia",
  title: "نحميا — الحزن والبكاء حتى التجديد والفرح",
  subtitle: "رحلة نحميا في ست مراحل: من الحزن إلى الفرح",
  language: "ar",
};

// Four categories, ten available cards each, five required and five accepted
// per stage. `completion_mode = 'exact'` completes a stage when every category
// reaches `required_count`, so the effective acceptance cap is 5; `max_count` is
// the documented ceiling and stays equal to it.
const LIMITS = { required: 5, max: 5 };
const CATEGORY_CODES = {
  prayer: "PRAYER",
  situation: "SITUATION",
  response: "RESPONSE",
  PRESENT: "PRESENT",
};
const REQUIRED_FIELDS = [
  "id",
  "stage_number",
  "stage_name",
  "stage_chapters",
  "category",
  "category_name",
  "order_in_stage",
  "text",
];

const quote = value => `'${String(value).replace(/'/g, "''")}'`;

function loadBundle(raw) {
  const bundle = JSON.parse(raw);
  if (!Array.isArray(bundle?.cards) || bundle.cards.length === 0) {
    throw new Error("content/nahumia.story.json must contain a non-empty `cards` array");
  }

  const ids = new Set();
  const stages = new Map();
  for (const [index, card] of bundle.cards.entries()) {
    const where = `cards[${index}]`;
    for (const field of REQUIRED_FIELDS) {
      if (card[field] === undefined || card[field] === null || card[field] === "") {
        throw new Error(`${where} is missing required field \`${field}\``);
      }
    }
    if (typeof card.text !== "string" || card.text.trim() === "") {
      throw new Error(`${where}.text is empty`);
    }
    if (card.text.length > 220) {
      throw new Error(`${where}.text is longer than cards.title allows (220)`);
    }
    if (!CATEGORY_CODES[card.category]) {
      throw new Error(`${where}.category "${card.category}" is not a known category`);
    }
    if (!Number.isInteger(card.stage_number) || card.stage_number < 1) {
      throw new Error(`${where}.stage_number must be a positive integer`);
    }
    if (!Number.isInteger(card.order_in_stage) || card.order_in_stage < 1) {
      throw new Error(`${where}.order_in_stage must be a positive integer`);
    }
    if (ids.has(card.id)) throw new Error(`duplicate card id "${card.id}"`);
    ids.add(card.id);

    const stage = stages.get(card.stage_number) ?? {
      number: card.stage_number,
      title: card.stage_name,
      chapters: card.stage_chapters,
      cards: [],
    };
    if (stage.title !== card.stage_name) {
      throw new Error(`stage ${card.stage_number} has two different names`);
    }
    if (stage.chapters !== card.stage_chapters) {
      throw new Error(`stage ${card.stage_number} has two different chapter ranges`);
    }
    stage.cards.push(card);
    stages.set(card.stage_number, stage);
  }

  const ordered = [...stages.values()].sort((a, b) => a.number - b.number);
  ordered.forEach((stage, index) => {
    if (stage.number !== index + 1) {
      throw new Error(`stage numbers must be consecutive from 1; found ${stage.number} at position ${index + 1}`);
    }
    const labels = new Set();
    const categoryCounts = new Map();
    for (const card of stage.cards) {
      const code = CATEGORY_CODES[card.category];
      categoryCounts.set(code, (categoryCounts.get(code) ?? 0) + 1);
      const legacyLabel = legacyTitle(card);
      if (labels.has(legacyLabel)) {
        throw new Error(`stage ${stage.number} has two cards labelled "${legacyLabel}"`);
      }
      labels.add(legacyLabel);
    }
    for (const code of Object.values(CATEGORY_CODES)) {
      if (categoryCounts.get(code) !== 10) {
        throw new Error(
          `stage ${stage.number} has ${categoryCounts.get(code) ?? 0} ${code} cards, expected 10`
        );
      }
    }
  });

  if (ordered.length !== 6) throw new Error(`expected 6 stages, found ${ordered.length}`);
  if (bundle.cards.length !== 240) throw new Error(`expected 240 cards, found ${bundle.cards.length}`);
  return { cards: bundle.cards, stages: ordered };
}

/** The title the first version of this seed used; only for in-place upgrades. */
function legacyTitle(card) {
  return `${card.category_name} · ${card.order_in_stage}`;
}

function renderSeed({ cards, stages }) {
  const stageValues = stages
    .map(stage => `  (${stage.number}, ${quote(stage.title)}, ${quote(stage.chapters)})`)
    .join(",\n");

  const cardValues = cards
    .map(card =>
      [
        `  (${quote(card.id)}, ${card.stage_number}, ${quote(CATEGORY_CODES[card.category])}`,
        `   ${quote(card.text)}, ${quote(card.text)}, ${quote(legacyTitle(card))})`,
      ].join(",\n")
    )
    .join(",\n");

  return `-- StoryQuest — Nahumia content seed (stages, per-stage category limits, cards)
--
-- GENERATED FILE — do not edit by hand. Regenerate with:
--   node scripts/generate-nahumia-seed.mjs
-- Source of truth: content/nahumia.story.json (240 cards, 6 stages, 4 categories,
-- 10 available cards per category per stage).
--
-- This is the SQL-editor equivalent of \`node scripts/import-story-cards.mjs --apply\`
-- for environments where the service-role key cannot write.
--
-- Prerequisites, in order (all of supabase/migrations/):
--   20261130120000 … 20261130130000   core schema and atomic gameplay
--   20261130140000                    card categories, per-stage limits, category-aware scoring
--   20261130150000                    service-role grants
--   20261202120000                    cards.source_key (this seed stores the bundle card id)
--   20261202121000                    stage completion after the puzzle is fully revealed
-- The guard below stops with the exact migration to apply when something is missing.
--
-- Story owner — explicit, never an arbitrary profile:
--   stories.created_by is NOT NULL and must be a real content administrator.
--   * With exactly one super_admin/content_admin profile, that profile is used.
--   * With several, set the one you authorise in the same SQL session first:
--       select set_config('storyquest.seed_owner_id', '<profile-uuid>', false);
--   * With none, promote an account (or create one) to content_admin first.
--   A plain player profile is never used as a fallback.
--
-- Category limits (per stage, per category):
--   10 cards are available in the deck; 5 are required to complete the category;
--   5 is also the maximum that can be accepted. completion_mode = 'exact' means a
--   stage completes when every category reaches 5, so a sixth card from the same
--   category is rejected by sq_resolve_claim() and returned to the deck.
--
-- Safe to re-run: identity is story slug \`nahumia\`, stage (story, stage_number),
-- limit (stage, category), and card (story, source_key). Cards from the previous
-- generic-title version of this seed are upgraded in place by matching their old
-- title, so no duplicate rows are created. The story status is never changed and
-- custom categories, cards and puzzle configurations are never touched.

begin;

-- ---------------------------------------------------------------------------
-- 0. Prerequisites
-- ---------------------------------------------------------------------------
do $guard$
begin
  if to_regclass('public.card_categories') is null then
    raise exception 'card_categories does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first'
      using hint = 'The live project is missing this table; see docs/SUPABASE_MISSING_TABLES.md.';
  end if;
  if to_regclass('public.stage_category_limits') is null then
    raise exception 'stage_category_limits does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cards' and column_name = 'category_id'
  ) then
    raise exception 'cards.category_id does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cards' and column_name = 'source_key'
  ) then
    raise exception 'cards.source_key does not exist: apply supabase/migrations/20261202120000_storyquest_card_source_keys.sql first';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'story_stages' and column_name = 'completion_mode'
  ) then
    raise exception 'story_stages.completion_mode does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first';
  end if;
  if (select count(*) from public.card_categories where code in ('PRAYER', 'SITUATION', 'RESPONSE', 'PRESENT')) < 4 then
    raise exception 'the four default card categories are missing; re-apply the category migration';
  end if;
end
$guard$;

-- Authorised owner: the configured profile, or the single existing content
-- administrator. Never falls back to an arbitrary player profile.
create temporary table seed_owner (
  id uuid primary key,
  role public.user_role not null
) on commit drop;

do $guard$
declare
  v_configured uuid := nullif(current_setting('storyquest.seed_owner_id', true), '')::uuid;
  v_admin_count integer;
  v_admin_id uuid;
begin
  if v_configured is not null then
    if not exists (select 1 from public.profiles where id = v_configured) then
      raise exception 'storyquest.seed_owner_id (%) does not match any profile', v_configured;
    end if;
    if not exists (
      select 1 from public.profiles
      where id = v_configured and role in ('super_admin', 'content_admin')
    ) then
      raise exception 'profile % is not a content administrator; promote it to content_admin or choose an authorised owner', v_configured;
    end if;
    insert into seed_owner (id, role)
    select id, role from public.profiles where id = v_configured;
  else
    select count(*) into v_admin_count
    from public.profiles
    where role in ('super_admin', 'content_admin');

    if v_admin_count = 0 then
      raise exception 'no content administrator profile exists yet: promote one account to content_admin, then run this seed again'
        using hint = 'A plain player profile is never used as the story owner.';
    end if;
    if v_admin_count > 1 then
      raise exception 'there are % content administrator profiles; choose the authorised story owner explicitly', v_admin_count
        using hint = 'Run select set_config(''storyquest.seed_owner_id'', ''<profile-uuid>'', false); in this session, then run the seed again.';
    end if;

    select id into v_admin_id
    from public.profiles
    where role in ('super_admin', 'content_admin')
    order by id
    limit 1;

    insert into seed_owner (id, role)
    select id, role from public.profiles where id = v_admin_id;
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. Story (draft — publishing stays a Content Studio decision)
-- ---------------------------------------------------------------------------
insert into public.stories (slug, title, subtitle, story_language, status, created_by)
select ${quote(STORY.slug)}, ${quote(STORY.title)},
       ${quote(STORY.subtitle)}, ${quote(STORY.language)}, 'draft', owner.id
from seed_owner owner
on conflict (slug) do update
  set title = excluded.title,
      subtitle = excluded.subtitle,
      story_language = excluded.story_language,
      updated_at = now();
-- An existing story keeps its created_by: re-running never re-assigns ownership.

-- ---------------------------------------------------------------------------
-- 2. Stages — six stages, in order
-- ---------------------------------------------------------------------------
insert into public.story_stages (story_id, stage_number, title, subtitle, completion_mode)
select story.id, stage.stage_number, stage.title, stage.subtitle, 'exact'
from public.stories story
cross join (values
${stageValues}
) as stage (stage_number, title, subtitle)
where story.slug = ${quote(STORY.slug)}
on conflict (story_id, stage_number) do update
  set title = excluded.title,
      subtitle = excluded.subtitle,
      completion_mode = excluded.completion_mode,
      updated_at = now();

-- ---------------------------------------------------------------------------
-- 3. Per-stage category limits: ${LIMITS.required} required, ${LIMITS.max} maximum, per category.
--    (completion_mode = 'exact' completes the stage at required_count.)
-- ---------------------------------------------------------------------------
insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
select stage.id, category.id, ${LIMITS.required}, ${LIMITS.max}
from public.story_stages stage
join public.stories story on story.id = stage.story_id and story.slug = ${quote(STORY.slug)}
join public.card_categories category on category.code in ('PRAYER', 'SITUATION', 'RESPONSE', 'PRESENT')
on conflict (stage_id, category_id) do update
  set required_count = excluded.required_count,
      max_count = excluded.max_count,
      updated_at = now();
-- Limits for custom categories on these stages are left untouched.

-- ---------------------------------------------------------------------------
-- 4. Puzzle geometry, so every seeded stage is playable (3 × 3 = 9 pieces).
-- ---------------------------------------------------------------------------
insert into public.stage_puzzle_configs (stage_id, grid_rows, grid_columns, total_pieces)
select stage.id, 3, 3, 9
from public.story_stages stage
join public.stories story on story.id = stage.story_id and story.slug = ${quote(STORY.slug)}
on conflict (stage_id) do nothing;

insert into public.puzzle_pieces
  (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
select config.stage_id,
       grid.piece_index,
       grid.row_index,
       grid.column_index,
       round((grid.column_index - 1) * 100.0 / config.grid_columns, 2),
       round((grid.row_index - 1) * 100.0 / config.grid_rows, 2),
       round(100.0 / config.grid_columns, 2),
       round(100.0 / config.grid_rows, 2)
from public.stage_puzzle_configs config
join public.story_stages stage on stage.id = config.stage_id
join public.stories story on story.id = stage.story_id and story.slug = ${quote(STORY.slug)}
cross join lateral (
  select (row_index - 1) * config.grid_columns + column_index as piece_index, row_index, column_index
  from generate_series(1, config.grid_rows) as row_index
  cross join generate_series(1, config.grid_columns) as column_index
) grid
where not exists (
  select 1 from public.puzzle_pieces piece
  where piece.stage_id = config.stage_id and piece.piece_index = grid.piece_index
);

-- ---------------------------------------------------------------------------
-- 5. Cards — 240 rows, 10 per category per stage.
--    title and body both carry the real card text from the bundle, so the
--    player-facing title is meaningful; source_key preserves the bundle's own
--    card id (\`S1-prayer-01\`), and legacy_title upgrades rows created by the
--    earlier version of this seed without duplicating them.
-- ---------------------------------------------------------------------------
create temporary table seed_cards (
  source_key text primary key,
  stage_number integer not null,
  category_code text not null,
  title text not null,
  body text not null,
  legacy_title text not null
) on commit drop;

insert into seed_cards (source_key, stage_number, category_code, title, body, legacy_title) values
${cardValues};

-- Upgrade rows written by the previous generic-title seed (and refresh any row
-- this seed already created), preserving the row id and its history.
update public.cards card
set source_key = seed.source_key,
    title = seed.title,
    body = seed.body,
    category_id = category.id,
    active = true,
    is_distractor = false,
    updated_at = now()
from seed_cards seed
join public.stories story on story.slug = ${quote(STORY.slug)}
join public.story_stages stage on stage.story_id = story.id and stage.stage_number = seed.stage_number
join public.card_categories category on category.code = seed.category_code
where card.story_id = story.id
  and card.stage_id = stage.id
  and (
    card.source_key = seed.source_key
    or (card.source_key is null and card.title = seed.legacy_title)
  );

insert into public.cards
  (story_id, stage_id, category_id, source_key, title, body, card_type, difficulty, is_distractor, active)
select story.id, stage.id, category.id, seed.source_key, seed.title, seed.body,
       'information', 'medium', false, true
from seed_cards seed
join public.stories story on story.slug = ${quote(STORY.slug)}
join public.story_stages stage on stage.story_id = story.id and stage.stage_number = seed.stage_number
join public.card_categories category on category.code = seed.category_code
where not exists (
  select 1 from public.cards existing
  where existing.story_id = story.id and existing.source_key = seed.source_key
);

commit;

-- ---------------------------------------------------------------------------
-- Verification (run after the commit):
--
--   select (select count(*) from public.story_stages s join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as stages,
--          (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.source_key is not null) as cards,
--          (select count(*) from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as limits,
--          (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.category_id is null) as cards_without_category;
--
-- Expected: 6 stages, 240 cards, 24 limits, 0 cards_without_category.
-- Per-stage distribution (24 rows, every one 10 cards at 5 required / 5 maximum):
--   select s.stage_number, cat.code, count(*), l.required_count, l.max_count
--   from public.cards c join public.story_stages s on s.id = c.stage_id
--   join public.stories t on t.id = c.story_id and t.slug = 'nahumia'
--   join public.card_categories cat on cat.id = c.category_id
--   join public.stage_category_limits l on l.stage_id = s.id and l.category_id = c.category_id
--   where c.source_key is not null
--   group by s.stage_number, cat.code, l.required_count, l.max_count order by 1, 2;
-- ---------------------------------------------------------------------------
`;
}

const raw = await readFile(bundlePath, "utf8");
const bundle = loadBundle(raw);
const sql = renderSeed(bundle);
await writeFile(outputPath, sql);
console.log(
  `wrote ${path.relative(root, outputPath)} (${sql.length} bytes): ` +
    `${bundle.stages.length} stages, ${bundle.cards.length} cards, ${bundle.stages.length * 4} limits`
);
