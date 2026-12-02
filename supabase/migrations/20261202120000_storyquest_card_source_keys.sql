-- Stable source identifiers for imported cards
--
-- A card's title is player-facing content and can legitimately change (the
-- Nahumia seed now uses the real card text as the title), so it cannot double as
-- the import identity. `source_key` stores the publisher's own card id (for the
-- Nahumia bundle: `S1-prayer-01`), which makes re-imports exact and lets a
-- mis-categorised or re-titled card be repaired in place instead of duplicated.
--
-- Nullable on purpose: cards created by hand in the Content Studio, and every
-- card that existed before this migration, keep working unchanged. Only imported
-- cards get a key, and only within their own story.
--
-- Idempotent: safe to apply to a database that already has the column.

alter table public.cards
  add column if not exists source_key varchar(128);

comment on column public.cards.source_key is
  'Publisher card identifier from an imported bundle (unique per story).';

create unique index if not exists cards_story_source_key_unique
  on public.cards (story_id, source_key)
  where source_key is not null;
