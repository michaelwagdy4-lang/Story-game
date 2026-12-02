-- StoryQuest — Nahumia content seed (stages, per-stage category limits, cards)
--
-- GENERATED FILE — do not edit by hand. Regenerate with:
--   node scripts/generate-nahumia-seed.mjs
-- Source of truth: content/nahumia.story.json (240 cards, 6 stages, 4 categories,
-- 10 available cards per category per stage).
--
-- This is the SQL-editor equivalent of `node scripts/import-story-cards.mjs --apply`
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
-- Safe to re-run: identity is story slug `nahumia`, stage (story, stage_number),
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
select 'nahumia', 'نحميا — الحزن والبكاء حتى التجديد والفرح',
       'رحلة نحميا في ست مراحل: من الحزن إلى الفرح', 'ar', 'draft', owner.id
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
  (1, 'الحزن والبكاء', 'نحميا 1'),
  (2, 'الصلاة السهمية أمام الملك', 'نحميا 2: 1–10'),
  (3, 'التخطيط والبدء في العمل', 'نحميا 2: 11 – 3'),
  (4, 'المقاومة والتهديد', 'نحميا 4 – 6'),
  (5, 'الإصلاح الداخلي', 'نحميا 5 و7'),
  (6, 'التجديد والفرح', 'نحميا 8 – 13')
) as stage (stage_number, title, subtitle)
where story.slug = 'nahumia'
on conflict (story_id, stage_number) do update
  set title = excluded.title,
      subtitle = excluded.subtitle,
      completion_mode = excluded.completion_mode,
      updated_at = now();

-- ---------------------------------------------------------------------------
-- 3. Per-stage category limits: 5 required, 5 maximum, per category.
--    (completion_mode = 'exact' completes the stage at required_count.)
-- ---------------------------------------------------------------------------
insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
select stage.id, category.id, 5, 5
from public.story_stages stage
join public.stories story on story.id = stage.story_id and story.slug = 'nahumia'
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
join public.stories story on story.id = stage.story_id and story.slug = 'nahumia'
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
join public.stories story on story.id = stage.story_id and story.slug = 'nahumia'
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
--    card id (`S1-prayer-01`), and legacy_title upgrades rows created by the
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
  ('S1-prayer-01', 1, 'PRAYER',
   'مز 137: 1، البكاء على صهيون', 'مز 137: 1، البكاء على صهيون', 'صلاة · 1'),
  ('S1-prayer-02', 1, 'PRAYER',
   'مز 42: 3، الدموع خبز الليل والنهار', 'مز 42: 3، الدموع خبز الليل والنهار', 'صلاة · 2'),
  ('S1-prayer-03', 1, 'PRAYER',
   'مز 51: 1–2، «ارحمني يا الله»', 'مز 51: 1–2، «ارحمني يا الله»', 'صلاة · 3'),
  ('S1-prayer-04', 1, 'PRAYER',
   'مز 130: 1–2، الصراخ من الأعماق', 'مز 130: 1–2، الصراخ من الأعماق', 'صلاة · 4'),
  ('S1-prayer-05', 1, 'PRAYER',
   'مز 106: 6، «أخطأنا مع آبائنا»', 'مز 106: 6، «أخطأنا مع آبائنا»', 'صلاة · 5'),
  ('S1-prayer-06', 1, 'PRAYER',
   'مز 79: 8–9، «لا تذكر علينا ذنوب الأولين»', 'مز 79: 8–9، «لا تذكر علينا ذنوب الأولين»', 'صلاة · 6'),
  ('S1-prayer-07', 1, 'PRAYER',
   'مز 119: 49، «اذكر الكلام لعبدك»', 'مز 119: 49، «اذكر الكلام لعبدك»', 'صلاة · 7'),
  ('S1-prayer-08', 1, 'PRAYER',
   'مز 102: 13–14، الرب يقوم ويرحم صهيون', 'مز 102: 13–14، الرب يقوم ويرحم صهيون', 'صلاة · 8'),
  ('S1-prayer-09', 1, 'PRAYER',
   'مز 122: 6، «اسألوا سلامة أورشليم»', 'مز 122: 6، «اسألوا سلامة أورشليم»', 'صلاة · 9'),
  ('S1-prayer-10', 1, 'PRAYER',
   'مز 25: 11، «لأجل اسمك اغفر إثمي»', 'مز 25: 11، «لأجل اسمك اغفر إثمي»', 'صلاة · 10'),
  ('S1-situation-01', 1, 'SITUATION',
   'يسأل نحميا عن اليهود والأسوار (1: 2)', 'يسأل نحميا عن اليهود والأسوار (1: 2)', 'موقف · 1'),
  ('S1-situation-02', 1, 'SITUATION',
   'يسمع أن الباقين في شدة وعار (1: 3)', 'يسمع أن الباقين في شدة وعار (1: 3)', 'موقف · 2'),
  ('S1-situation-03', 1, 'SITUATION',
   'يجلس ويبكي وينوح أياماً (1: 4)', 'يجلس ويبكي وينوح أياماً (1: 4)', 'موقف · 3'),
  ('S1-situation-04', 1, 'SITUATION',
   'يصوم ويصلي أمام إله السماء (1: 4)', 'يصوم ويصلي أمام إله السماء (1: 4)', 'موقف · 4'),
  ('S1-situation-05', 1, 'SITUATION',
   'يعظّم الله ويذكر عهده ورحمته (1: 5)', 'يعظّم الله ويذكر عهده ورحمته (1: 5)', 'موقف · 5'),
  ('S1-situation-06', 1, 'SITUATION',
   'يعترف بخطاياه وخطايا بيت أبيه (1: 6–7)', 'يعترف بخطاياه وخطايا بيت أبيه (1: 6–7)', 'موقف · 6'),
  ('S1-situation-07', 1, 'SITUATION',
   'يذكّر الله بوعده بجمع المشتتين (1: 8–9)', 'يذكّر الله بوعده بجمع المشتتين (1: 8–9)', 'موقف · 7'),
  ('S1-situation-08', 1, 'SITUATION',
   'يتشفع بـ«عبيدك وشعبك» (1: 10)', 'يتشفع بـ«عبيدك وشعبك» (1: 10)', 'موقف · 8'),
  ('S1-situation-09', 1, 'SITUATION',
   'يطلب نجاحاً «أمام هذا الرجل» (1: 11)', 'يطلب نجاحاً «أمام هذا الرجل» (1: 11)', 'موقف · 9'),
  ('S1-situation-10', 1, 'SITUATION',
   'يعمل ساقياً للملك، وهو في موقع مؤثر (1: 11)', 'يعمل ساقياً للملك، وهو في موقع مؤثر (1: 11)', 'موقف · 10'),
  ('S1-response-01', 1, 'RESPONSE',
   'وضع في قلبه رؤية البناء (2: 12)', 'وضع في قلبه رؤية البناء (2: 12)', 'استجابة · 1'),
  ('S1-response-02', 1, 'RESPONSE',
   'أبقاه ساقياً للملك في موضع تأثير (1: 11)', 'أبقاه ساقياً للملك في موضع تأثير (1: 11)', 'استجابة · 2'),
  ('S1-response-03', 1, 'RESPONSE',
   'علّمه الانتظار أربعة أشهر حتى انفتح الباب (1: 1؛ 2: 1)', 'علّمه الانتظار أربعة أشهر حتى انفتح الباب (1: 1؛ 2: 1)', 'استجابة · 3'),
  ('S1-response-04', 1, 'RESPONSE',
   'سمح أن يلاحظ الملك حزنه (2: 2)', 'سمح أن يلاحظ الملك حزنه (2: 2)', 'استجابة · 4'),
  ('S1-response-05', 1, 'RESPONSE',
   'أعطاه نعمة أمام الملك (2: 4–6)', 'أعطاه نعمة أمام الملك (2: 4–6)', 'استجابة · 5'),
  ('S1-response-06', 1, 'RESPONSE',
   'أعطاه الكلام المناسب في اللحظة المناسبة (2: 4–5)', 'أعطاه الكلام المناسب في اللحظة المناسبة (2: 4–5)', 'استجابة · 6'),
  ('S1-response-07', 1, 'RESPONSE',
   'حرّك قلب الملك ليعطيه رسائل للولاة (2: 7–8)', 'حرّك قلب الملك ليعطيه رسائل للولاة (2: 7–8)', 'استجابة · 7'),
  ('S1-response-08', 1, 'RESPONSE',
   'حوّل دموعه إلى عمل ملموس (2: 17–18)', 'حوّل دموعه إلى عمل ملموس (2: 17–18)', 'استجابة · 8'),
  ('S1-response-09', 1, 'RESPONSE',
   'أرسل معه ضباطاً وفرساناً (2: 9)', 'أرسل معه ضباطاً وفرساناً (2: 9)', 'استجابة · 9'),
  ('S1-response-10', 1, 'RESPONSE',
   'أكمل السور رغم المقاومة (6: 15)', 'أكمل السور رغم المقاومة (6: 15)', 'استجابة · 10'),
  ('S1-PRESENT-01', 1, 'PRESENT',
   'تسمع خبراً مؤلماً عن كنيستك أو بلدك وتكتفي بتعليق ساخر', 'تسمع خبراً مؤلماً عن كنيستك أو بلدك وتكتفي بتعليق ساخر', 'حاضرا · 1'),
  ('S1-PRESENT-02', 1, 'PRESENT',
   'صديق يبتعد عن الكنيسة ويحزنك ذلك، لكنك لا تصلي من أجله', 'صديق يبتعد عن الكنيسة ويحزنك ذلك، لكنك لا تصلي من أجله', 'حاضرا · 2'),
  ('S1-PRESENT-03', 1, 'PRESENT',
   'تكتشف تقصيراً في صلاتك ومطالعتك للكتاب', 'تكتشف تقصيراً في صلاتك ومطالعتك للكتاب', 'حاضرا · 3'),
  ('S1-PRESENT-04', 1, 'PRESENT',
   'يتألم قلبك من خلافات أو تفكك في أسرتك', 'يتألم قلبك من خلافات أو تفكك في أسرتك', 'حاضرا · 4'),
  ('S1-PRESENT-05', 1, 'PRESENT',
   'تعرف احتياج إنسان حولك (مادياً أو نفسياً) ولا تتحرك', 'تعرف احتياج إنسان حولك (مادياً أو نفسياً) ولا تتحرك', 'حاضرا · 5'),
  ('S1-PRESENT-06', 1, 'PRESENT',
   'تقع في خطية متكررة وتخجل من الاعتراف', 'تقع في خطية متكررة وتخجل من الاعتراف', 'حاضرا · 6'),
  ('S1-PRESENT-07', 1, 'PRESENT',
   'تشعر بثقل خدمة أو مسئولية وتحتاج لقرار', 'تشعر بثقل خدمة أو مسئولية وتحتاج لقرار', 'حاضرا · 7'),
  ('S1-PRESENT-08', 1, 'PRESENT',
   'بعد فقدان عزيز تسأل: هل يهتم الله؟', 'بعد فقدان عزيز تسأل: هل يهتم الله؟', 'حاضرا · 8'),
  ('S1-PRESENT-09', 1, 'PRESENT',
   'أمامك قرار مصيري (دراسة، عمل، ارتباط)', 'أمامك قرار مصيري (دراسة، عمل، ارتباط)', 'حاضرا · 9'),
  ('S1-PRESENT-10', 1, 'PRESENT',
   'تصوم لأول مرة بجدية من أجل مشكلة خاصة', 'تصوم لأول مرة بجدية من أجل مشكلة خاصة', 'حاضرا · 10'),
  ('S2-prayer-01', 2, 'PRAYER',
   'مز 5: 3، «باكراً أوجه صلاتي إليك»', 'مز 5: 3، «باكراً أوجه صلاتي إليك»', 'صلاة · 1'),
  ('S2-prayer-02', 2, 'PRAYER',
   'مز 62: 5، «انتظري الله يا نفسي»', 'مز 62: 5، «انتظري الله يا نفسي»', 'صلاة · 2'),
  ('S2-prayer-03', 2, 'PRAYER',
   'مز 31: 14–15، «في يدك أوقاتي»', 'مز 31: 14–15، «في يدك أوقاتي»', 'صلاة · 3'),
  ('S2-prayer-04', 2, 'PRAYER',
   'مز 25: 1–2، «إليك يا رب أرفع نفسي»', 'مز 25: 1–2، «إليك يا رب أرفع نفسي»', 'صلاة · 4'),
  ('S2-prayer-05', 2, 'PRAYER',
   'مز 32: 8، «أعلّمك وأرشدك الطريق»', 'مز 32: 8، «أعلّمك وأرشدك الطريق»', 'صلاة · 5'),
  ('S2-prayer-06', 2, 'PRAYER',
   'مز 20: 4، «يعطيك حسب قلبك»', 'مز 20: 4، «يعطيك حسب قلبك»', 'صلاة · 6'),
  ('S2-prayer-07', 2, 'PRAYER',
   'مز 37: 7، «انتظر الرب واصبر له»', 'مز 37: 7، «انتظر الرب واصبر له»', 'صلاة · 7'),
  ('S2-prayer-08', 2, 'PRAYER',
   'مز 33: 18–19، عين الرب على خائفيه', 'مز 33: 18–19، عين الرب على خائفيه', 'صلاة · 8'),
  ('S2-prayer-09', 2, 'PRAYER',
   'مز 106: 46، «أعطاهم نعمة أمام الذين سبوهم»', 'مز 106: 46، «أعطاهم نعمة أمام الذين سبوهم»', 'صلاة · 9'),
  ('S2-prayer-10', 2, 'PRAYER',
   'مز 75: 6–7، الله هو القاضي والرافع', 'مز 75: 6–7، الله هو القاضي والرافع', 'صلاة · 10'),
  ('S2-situation-01', 2, 'SITUATION',
   'يمرّ شهران بعد الصلاة، من كسلو إلى نيسان (1: 1؛ 2: 1)', 'يمرّ شهران بعد الصلاة، من كسلو إلى نيسان (1: 1؛ 2: 1)', 'موقف · 1'),
  ('S2-situation-02', 2, 'SITUATION',
   'يظهر الحزن على وجهه وهو لم يحزن قبلاً (2: 1)', 'يظهر الحزن على وجهه وهو لم يحزن قبلاً (2: 1)', 'موقف · 2'),
  ('S2-situation-03', 2, 'SITUATION',
   'يخاف جداً (2: 2)', 'يخاف جداً (2: 2)', 'موقف · 3'),
  ('S2-situation-04', 2, 'SITUATION',
   'يصلي إلى إله السماء قبل أن يجيب (2: 4)', 'يصلي إلى إله السماء قبل أن يجيب (2: 4)', 'موقف · 4'),
  ('S2-situation-05', 2, 'SITUATION',
   'يطلب أن يُرسل إلى مدينة قبور آبائه (2: 5)', 'يطلب أن يُرسل إلى مدينة قبور آبائه (2: 5)', 'موقف · 5'),
  ('S2-situation-06', 2, 'SITUATION',
   'يضع خطة محددة: مدة وطريق (2: 6–7)', 'يضع خطة محددة: مدة وطريق (2: 6–7)', 'موقف · 6'),
  ('S2-situation-07', 2, 'SITUATION',
   'يطلب رسائل للولاة وخشباً (2: 7–8)', 'يطلب رسائل للولاة وخشباً (2: 7–8)', 'موقف · 7'),
  ('S2-situation-08', 2, 'SITUATION',
   'يسافر مع ضباط جيش وفرسان (2: 9)', 'يسافر مع ضباط جيش وفرسان (2: 9)', 'موقف · 8'),
  ('S2-situation-09', 2, 'SITUATION',
   'يصل إلى الولاة ويسلّمهم الرسائل (2: 9)', 'يصل إلى الولاة ويسلّمهم الرسائل (2: 9)', 'موقف · 9'),
  ('S2-situation-10', 2, 'SITUATION',
   'يغتاظ سنبلط وطوبيا من مجيئه (2: 10)', 'يغتاظ سنبلط وطوبيا من مجيئه (2: 10)', 'موقف · 10'),
  ('S2-response-01', 2, 'RESPONSE',
   'الملك يلاحظ حزنه ويسأله (2: 2)', 'الملك يلاحظ حزنه ويسأله (2: 2)', 'استجابة · 1'),
  ('S2-response-02', 2, 'RESPONSE',
   'الملك يسأله: «ما حاجتك؟» (2: 4)', 'الملك يسأله: «ما حاجتك؟» (2: 4)', 'استجابة · 2'),
  ('S2-response-03', 2, 'RESPONSE',
   'تكون الملكة جالسة بجانب الملك، فيتهيأ جو الطلب (2: 6)', 'تكون الملكة جالسة بجانب الملك، فيتهيأ جو الطلب (2: 6)', 'استجابة · 3'),
  ('S2-response-04', 2, 'RESPONSE',
   'الملك يأذن له ويحدد معه مدة الرحلة (2: 6)', 'الملك يأذن له ويحدد معه مدة الرحلة (2: 6)', 'استجابة · 4'),
  ('S2-response-05', 2, 'RESPONSE',
   'يعطيه رسائل للولاة ليعبر بسلام (2: 7)', 'يعطيه رسائل للولاة ليعبر بسلام (2: 7)', 'استجابة · 5'),
  ('S2-response-06', 2, 'RESPONSE',
   'يعطيه خشباً لبناء الأبواب من آساف حارس الفردوس (2: 8)', 'يعطيه خشباً لبناء الأبواب من آساف حارس الفردوس (2: 8)', 'استجابة · 6'),
  ('S2-response-07', 2, 'RESPONSE',
   '«حسب يد إلهي الصالحة عليّ» (2: 8)', '«حسب يد إلهي الصالحة عليّ» (2: 8)', 'استجابة · 7'),
  ('S2-response-08', 2, 'RESPONSE',
   'ينجح الطلب بالكامل، فلم يُرفض شيء (2: 8–9)', 'ينجح الطلب بالكامل، فلم يُرفض شيء (2: 8–9)', 'استجابة · 8'),
  ('S2-response-09', 2, 'RESPONSE',
   'وصل بسلام إلى أورشليم (2: 11)', 'وصل بسلام إلى أورشليم (2: 11)', 'استجابة · 9'),
  ('S2-response-10', 2, 'RESPONSE',
   'أمّن الله له الطريق بالرغم من الاعتراض', 'أمّن الله له الطريق بالرغم من الاعتراض', 'استجابة · 10'),
  ('S2-PRESENT-01', 2, 'PRESENT',
   'تنتظر نتيجة امتحان أو مقابلة وأنت قلق', 'تنتظر نتيجة امتحان أو مقابلة وأنت قلق', 'حاضرا · 1'),
  ('S2-PRESENT-02', 2, 'PRESENT',
   'يسألك مديرك أو مدرسك سؤالاً مفاجئاً أمام الجميع', 'يسألك مديرك أو مدرسك سؤالاً مفاجئاً أمام الجميع', 'حاضرا · 2'),
  ('S2-PRESENT-03', 2, 'PRESENT',
   'تخاف من مواجهة أو من قول الحق', 'تخاف من مواجهة أو من قول الحق', 'حاضرا · 3'),
  ('S2-PRESENT-04', 2, 'PRESENT',
   'تصلي صلاة قصيرة في المواصلات أو قبل الامتحان', 'تصلي صلاة قصيرة في المواصلات أو قبل الامتحان', 'حاضرا · 4'),
  ('S2-PRESENT-05', 2, 'PRESENT',
   'تطلب مساعدة أو إذناً من شخص أكبر منك', 'تطلب مساعدة أو إذناً من شخص أكبر منك', 'حاضرا · 5'),
  ('S2-PRESENT-06', 2, 'PRESENT',
   'تخطط لمشروع (خدمة، دراسة) وتضع الله أولاً', 'تخطط لمشروع (خدمة، دراسة) وتضع الله أولاً', 'حاضرا · 6'),
  ('S2-PRESENT-07', 2, 'PRESENT',
   'تتأخر استجابة صلاتك فتشك', 'تتأخر استجابة صلاتك فتشك', 'حاضرا · 7'),
  ('S2-PRESENT-08', 2, 'PRESENT',
   'تنجح في أمر لم تتوقعه وتنسب الفضل لنفسك', 'تنجح في أمر لم تتوقعه وتنسب الفضل لنفسك', 'حاضرا · 8'),
  ('S2-PRESENT-09', 2, 'PRESENT',
   'تدخل بيئة جديدة (جامعة، عمل) وتحتاج حماية', 'تدخل بيئة جديدة (جامعة، عمل) وتحتاج حماية', 'حاضرا · 9'),
  ('S2-PRESENT-10', 2, 'PRESENT',
   'يغار منك زميل أو يعارضك أحد لنجاحك', 'يغار منك زميل أو يعارضك أحد لنجاحك', 'حاضرا · 10'),
  ('S3-prayer-01', 3, 'PRAYER',
   'مز 127: 1، «إن لم يبنِ الرب البيت»', 'مز 127: 1، «إن لم يبنِ الرب البيت»', 'صلاة · 1'),
  ('S3-prayer-02', 3, 'PRAYER',
   'مز 90: 17، «عمل أيدينا ثبته»', 'مز 90: 17، «عمل أيدينا ثبته»', 'صلاة · 2'),
  ('S3-prayer-03', 3, 'PRAYER',
   'مز 37: 5، «سلّم للرب طريقك»', 'مز 37: 5، «سلّم للرب طريقك»', 'صلاة · 3'),
  ('S3-prayer-04', 3, 'PRAYER',
   'مز 119: 105، «سراج لرجلي كلامك»', 'مز 119: 105، «سراج لرجلي كلامك»', 'صلاة · 4'),
  ('S3-prayer-05', 3, 'PRAYER',
   'مز 118: 25، «يا رب خلّص، يا رب أنجح»', 'مز 118: 25، «يا رب خلّص، يا رب أنجح»', 'صلاة · 5'),
  ('S3-prayer-06', 3, 'PRAYER',
   'مز 133: 1، «ما أحسن أن يسكن الإخوة معاً»', 'مز 133: 1، «ما أحسن أن يسكن الإخوة معاً»', 'صلاة · 6'),
  ('S3-prayer-07', 3, 'PRAYER',
   'مز 16: 8، «جعلت الرب أمامي في كل حين»', 'مز 16: 8، «جعلت الرب أمامي في كل حين»', 'صلاة · 7'),
  ('S3-prayer-08', 3, 'PRAYER',
   'مز 84: 7، «من قوة إلى قوة»', 'مز 84: 7، «من قوة إلى قوة»', 'صلاة · 8'),
  ('S3-prayer-09', 3, 'PRAYER',
   'مز 20: 5، «باسم إلهنا نرفع رايتنا»', 'مز 20: 5، «باسم إلهنا نرفع رايتنا»', 'صلاة · 9'),
  ('S3-prayer-10', 3, 'PRAYER',
   'مز 78: 72، رعاية بكمال القلب', 'مز 78: 72، رعاية بكمال القلب', 'صلاة · 10'),
  ('S3-situation-01', 3, 'SITUATION',
   'يصل أورشليم ويمكث ثلاثة أيام (2: 11)', 'يصل أورشليم ويمكث ثلاثة أيام (2: 11)', 'موقف · 1'),
  ('S3-situation-02', 3, 'SITUATION',
   'يقوم ليلاً مع نفر قليل (2: 12)', 'يقوم ليلاً مع نفر قليل (2: 12)', 'موقف · 2'),
  ('S3-situation-03', 3, 'SITUATION',
   'لا يخبر أحداً بما وضعه الله في قلبه (2: 12)', 'لا يخبر أحداً بما وضعه الله في قلبه (2: 12)', 'موقف · 3'),
  ('S3-situation-04', 3, 'SITUATION',
   'يفحص الأسوار المهدومة ليلاً (2: 13–15)', 'يفحص الأسوار المهدومة ليلاً (2: 13–15)', 'موقف · 4'),
  ('S3-situation-05', 3, 'SITUATION',
   'لا يعرف الولاة بتحركه (2: 16)', 'لا يعرف الولاة بتحركه (2: 16)', 'موقف · 5'),
  ('S3-situation-06', 3, 'SITUATION',
   'يقول للشعب: «أنتم ترون المصيبة» (2: 17)', 'يقول للشعب: «أنتم ترون المصيبة» (2: 17)', 'موقف · 6'),
  ('S3-situation-07', 3, 'SITUATION',
   'يحكي عن يد الله الصالحة عليه (2: 18)', 'يحكي عن يد الله الصالحة عليه (2: 18)', 'موقف · 7'),
  ('S3-situation-08', 3, 'SITUATION',
   'كل واحد يبني أمام بيته (3: 10، 28–30)', 'كل واحد يبني أمام بيته (3: 10، 28–30)', 'موقف · 8'),
  ('S3-situation-09', 3, 'SITUATION',
   'رؤساء التقوعيين لم يخضعوا للعمل (3: 5)', 'رؤساء التقوعيين لم يخضعوا للعمل (3: 5)', 'موقف · 9'),
  ('S3-situation-10', 3, 'SITUATION',
   'تُبنى أبواب الأسوار الواحد تلو الآخر (ص 3)', 'تُبنى أبواب الأسوار الواحد تلو الآخر (ص 3)', 'موقف · 10'),
  ('S3-response-01', 3, 'RESPONSE',
   '«لنقم ونبنِ» فاستجاب الشعب (2: 18)', '«لنقم ونبنِ» فاستجاب الشعب (2: 18)', 'استجابة · 1'),
  ('S3-response-02', 3, 'RESPONSE',
   'تشددت أيدي الشعب للخير (2: 18)', 'تشددت أيدي الشعب للخير (2: 18)', 'استجابة · 2'),
  ('S3-response-03', 3, 'RESPONSE',
   'وضع في قلبه رؤية يشاركها الآخرون (2: 17)', 'وضع في قلبه رؤية يشاركها الآخرون (2: 17)', 'استجابة · 3'),
  ('S3-response-04', 3, 'RESPONSE',
   'الله أعطاه حكمة في التخطيط', 'الله أعطاه حكمة في التخطيط', 'استجابة · 4'),
  ('S3-response-05', 3, 'RESPONSE',
   'أيّد الشعب كلمات نحميا بتجاوب سريع', 'أيّد الشعب كلمات نحميا بتجاوب سريع', 'استجابة · 5'),
  ('S3-response-06', 3, 'RESPONSE',
   'تقسيم العمل بين مئات الأيدي (ص 3)', 'تقسيم العمل بين مئات الأيدي (ص 3)', 'استجابة · 6'),
  ('S3-response-07', 3, 'RESPONSE',
   'بدأ رئيس الكهنة العمل بنفسه (3: 1)', 'بدأ رئيس الكهنة العمل بنفسه (3: 1)', 'استجابة · 7'),
  ('S3-response-08', 3, 'RESPONSE',
   'تنوع الفئات: صواغ، عطارون، بنات (3: 8، 12)', 'تنوع الفئات: صواغ، عطارون، بنات (3: 8، 12)', 'استجابة · 8'),
  ('S3-response-09', 3, 'RESPONSE',
   'سجل الله أسماء كل من عمل في السفر', 'سجل الله أسماء كل من عمل في السفر', 'استجابة · 9'),
  ('S3-response-10', 3, 'RESPONSE',
   'كل بابٍ أُنجز في موعده', 'كل بابٍ أُنجز في موعده', 'استجابة · 10'),
  ('S3-PRESENT-01', 3, 'PRESENT',
   'تبدأ مشروعاً جديداً (خدمة، دراسة) وتتسرع', 'تبدأ مشروعاً جديداً (خدمة، دراسة) وتتسرع', 'حاضرا · 1'),
  ('S3-PRESENT-02', 3, 'PRESENT',
   'تحتاج لحظة هدوء لتفكر قبل أن تتكلم', 'تحتاج لحظة هدوء لتفكر قبل أن تتكلم', 'حاضرا · 2'),
  ('S3-PRESENT-03', 3, 'PRESENT',
   'لديك فكرة جيدة لكن تحتاج حكمة في توقيت إعلانها', 'لديك فكرة جيدة لكن تحتاج حكمة في توقيت إعلانها', 'حاضرا · 3'),
  ('S3-PRESENT-04', 3, 'PRESENT',
   'تقيّم نقاط ضعفك بصدق قبل أن تضع هدفاً', 'تقيّم نقاط ضعفك بصدق قبل أن تضع هدفاً', 'حاضرا · 4'),
  ('S3-PRESENT-05', 3, 'PRESENT',
   'تحتاج أن تشرك الآخرين في مشروعك', 'تحتاج أن تشرك الآخرين في مشروعك', 'حاضرا · 5'),
  ('S3-PRESENT-06', 3, 'PRESENT',
   'تعمل في فريق وتشعر أن الآخرين لا يقدّرون جهدك', 'تعمل في فريق وتشعر أن الآخرين لا يقدّرون جهدك', 'حاضرا · 6'),
  ('S3-PRESENT-07', 3, 'PRESENT',
   'قائد في خدمتك يعطي القدوة أو لا يعطيها', 'قائد في خدمتك يعطي القدوة أو لا يعطيها', 'حاضرا · 7'),
  ('S3-PRESENT-08', 3, 'PRESENT',
   'تظن أن موهبتك صغيرة ولا فائدة منها', 'تظن أن موهبتك صغيرة ولا فائدة منها', 'حاضرا · 8'),
  ('S3-PRESENT-09', 3, 'PRESENT',
   'تتكاسل عن الخدمة وتبرر لنفسك', 'تتكاسل عن الخدمة وتبرر لنفسك', 'حاضرا · 9'),
  ('S3-PRESENT-10', 3, 'PRESENT',
   'تعمل في صمت دون أن يشكرك أحد', 'تعمل في صمت دون أن يشكرك أحد', 'حاضرا · 10'),
  ('S4-prayer-01', 4, 'PRAYER',
   'مز 3: 1–3، «كثيرون قائمون عليّ»', 'مز 3: 1–3، «كثيرون قائمون عليّ»', 'صلاة · 1'),
  ('S4-prayer-02', 4, 'PRAYER',
   'مز 27: 1–3، «الرب نوري وخلاصي»', 'مز 27: 1–3، «الرب نوري وخلاصي»', 'صلاة · 2'),
  ('S4-prayer-03', 4, 'PRAYER',
   'مز 121: 1–2، «معونتي من عند الرب»', 'مز 121: 1–2، «معونتي من عند الرب»', 'صلاة · 3'),
  ('S4-prayer-04', 4, 'PRAYER',
   'مز 46: 1–3، «الله لنا ملجأ وقوة»', 'مز 46: 1–3، «الله لنا ملجأ وقوة»', 'صلاة · 4'),
  ('S4-prayer-05', 4, 'PRAYER',
   'مز 56: 3–4، «في يوم خوفي أنا عليك أتكل»', 'مز 56: 3–4، «في يوم خوفي أنا عليك أتكل»', 'صلاة · 5'),
  ('S4-prayer-06', 4, 'PRAYER',
   'مز 18: 2، «الرب صخرتي وحصني»', 'مز 18: 2، «الرب صخرتي وحصني»', 'صلاة · 6'),
  ('S4-prayer-07', 4, 'PRAYER',
   'مز 35: 1، «خاصم يا رب مخاصميّ»', 'مز 35: 1، «خاصم يا رب مخاصميّ»', 'صلاة · 7'),
  ('S4-prayer-08', 4, 'PRAYER',
   'مز 118: 6، «الرب لي فلا أخاف»', 'مز 118: 6، «الرب لي فلا أخاف»', 'صلاة · 8'),
  ('S4-prayer-09', 4, 'PRAYER',
   'مز 144: 1، «مبارك الرب الذي يعلّم يدي القتال»', 'مز 144: 1، «مبارك الرب الذي يعلّم يدي القتال»', 'صلاة · 9'),
  ('S4-prayer-10', 4, 'PRAYER',
   'مز 23: 4، «لا أخاف شراً لأنك معي»', 'مز 23: 4، «لا أخاف شراً لأنك معي»', 'صلاة · 10'),
  ('S4-situation-01', 4, 'SITUATION',
   'سنبلط وطوبيا يسخران من العمل (4: 1–3)', 'سنبلط وطوبيا يسخران من العمل (4: 1–3)', 'موقف · 1'),
  ('S4-situation-02', 4, 'SITUATION',
   'يصلي: «اسمع يا إلهنا لأننا صرنا احتقاراً» (4: 4–5)', 'يصلي: «اسمع يا إلهنا لأننا صرنا احتقاراً» (4: 4–5)', 'موقف · 2'),
  ('S4-situation-03', 4, 'SITUATION',
   'الأعداء يتآمرون على الحرب (4: 7–8)', 'الأعداء يتآمرون على الحرب (4: 7–8)', 'موقف · 3'),
  ('S4-situation-04', 4, 'SITUATION',
   'يصلون ويقيمون حرساً (4: 9)', 'يصلون ويقيمون حرساً (4: 9)', 'موقف · 4'),
  ('S4-situation-05', 4, 'SITUATION',
   'يقول الشعب: «قد فشلت قوة الحمّالين» (4: 10)', 'يقول الشعب: «قد فشلت قوة الحمّالين» (4: 10)', 'موقف · 5'),
  ('S4-situation-06', 4, 'SITUATION',
   'نصف الرجال يعمل ونصفهم يحمل السلاح (4: 16–18)', 'نصف الرجال يعمل ونصفهم يحمل السلاح (4: 16–18)', 'موقف · 6'),
  ('S4-situation-07', 4, 'SITUATION',
   'البوق بجانب نحميا للنداء (4: 18–20)', 'البوق بجانب نحميا للنداء (4: 18–20)', 'موقف · 7'),
  ('S4-situation-08', 4, 'SITUATION',
   'يدعونه للقاء في أونو، وهو مكيدة (6: 2–4)', 'يدعونه للقاء في أونو، وهو مكيدة (6: 2–4)', 'موقف · 8'),
  ('S4-situation-09', 4, 'SITUATION',
   'يقول: «أنا عامل عملاً عظيماً فلا أقدر أن أنزل» (6: 3)', 'يقول: «أنا عامل عملاً عظيماً فلا أقدر أن أنزل» (6: 3)', 'موقف · 9'),
  ('S4-situation-10', 4, 'SITUATION',
   'شمعيا يغريه بالهروب إلى الهيكل: «رجل مثلي يهرب؟» (6: 10–11)', 'شمعيا يغريه بالهروب إلى الهيكل: «رجل مثلي يهرب؟» (6: 10–11)', 'موقف · 10'),
  ('S4-response-01', 4, 'RESPONSE',
   'جعل للشعب قلباً للعمل (4: 6)', 'جعل للشعب قلباً للعمل (4: 6)', 'استجابة · 1'),
  ('S4-response-02', 4, 'RESPONSE',
   'أبطل مشورة الأعداء (4: 15)', 'أبطل مشورة الأعداء (4: 15)', 'استجابة · 2'),
  ('S4-response-03', 4, 'RESPONSE',
   'رجع الجميع إلى السور (4: 15)', 'رجع الجميع إلى السور (4: 15)', 'استجابة · 3'),
  ('S4-response-04', 4, 'RESPONSE',
   '«إلهنا يحارب عنا» (4: 20)', '«إلهنا يحارب عنا» (4: 20)', 'استجابة · 4'),
  ('S4-response-05', 4, 'RESPONSE',
   'شدد الله يدي نحميا (6: 9)', 'شدد الله يدي نحميا (6: 9)', 'استجابة · 5'),
  ('S4-response-06', 4, 'RESPONSE',
   'حفظ الله الجميع من الأذى', 'حفظ الله الجميع من الأذى', 'استجابة · 6'),
  ('S4-response-07', 4, 'RESPONSE',
   'افتضحت مؤامرة أونو قبل أن تنفذ (6: 2–4)', 'افتضحت مؤامرة أونو قبل أن تنفذ (6: 2–4)', 'استجابة · 7'),
  ('S4-response-08', 4, 'RESPONSE',
   'تعرّف على الرسائل المزيّفة (6: 5–9)', 'تعرّف على الرسائل المزيّفة (6: 5–9)', 'استجابة · 8'),
  ('S4-response-09', 4, 'RESPONSE',
   'كشف شمعيا النبي الكاذب (6: 12)', 'كشف شمعيا النبي الكاذب (6: 12)', 'استجابة · 9'),
  ('S4-response-10', 4, 'RESPONSE',
   'اكتمل السور في 52 يوماً، وخاف الأعداء (6: 15–16)', 'اكتمل السور في 52 يوماً، وخاف الأعداء (6: 15–16)', 'استجابة · 10'),
  ('S4-PRESENT-01', 4, 'PRESENT',
   'يسخر زملاؤك من التزامك الكنسي', 'يسخر زملاؤك من التزامك الكنسي', 'حاضرا · 1'),
  ('S4-PRESENT-02', 4, 'PRESENT',
   'تتعرض لتنمر أو شائعة كاذبة', 'تتعرض لتنمر أو شائعة كاذبة', 'حاضرا · 2'),
  ('S4-PRESENT-03', 4, 'PRESENT',
   'تتعرض لضغط يهددك بترك الصلاة أو الخدمة', 'تتعرض لضغط يهددك بترك الصلاة أو الخدمة', 'حاضرا · 3'),
  ('S4-PRESENT-04', 4, 'PRESENT',
   'تواجه تهديداً حقيقياً (دراسة، أسرة، مرض)', 'تواجه تهديداً حقيقياً (دراسة، أسرة، مرض)', 'حاضرا · 4'),
  ('S4-PRESENT-05', 4, 'PRESENT',
   'تشعر بإنهاك وتفكر أن تترك ما بدأت', 'تشعر بإنهاك وتفكر أن تترك ما بدأت', 'حاضرا · 5'),
  ('S4-PRESENT-06', 4, 'PRESENT',
   'تجمع بين الدراسة والخدمة والصلاة في وقت واحد', 'تجمع بين الدراسة والخدمة والصلاة في وقت واحد', 'حاضرا · 6'),
  ('S4-PRESENT-07', 4, 'PRESENT',
   'تدعوك جماعة لشيء يبدو لطيفاً لكنه يضر روحياً', 'تدعوك جماعة لشيء يبدو لطيفاً لكنه يضر روحياً', 'حاضرا · 7'),
  ('S4-PRESENT-08', 4, 'PRESENT',
   'تصلك رسالة مغرضة على السوشيال ميديا', 'تصلك رسالة مغرضة على السوشيال ميديا', 'حاضرا · 8'),
  ('S4-PRESENT-09', 4, 'PRESENT',
   'يقترح عليك أحدهم «حلاً سهلاً» بدل المواجهة الصحيحة', 'يقترح عليك أحدهم «حلاً سهلاً» بدل المواجهة الصحيحة', 'حاضرا · 9'),
  ('S4-PRESENT-10', 4, 'PRESENT',
   'تصمد في موقف صعب بدل الهروب', 'تصمد في موقف صعب بدل الهروب', 'حاضرا · 10'),
  ('S5-prayer-01', 5, 'PRAYER',
   'مز 12: 5، «لأجل شقاء المساكين الآن أقوم»', 'مز 12: 5، «لأجل شقاء المساكين الآن أقوم»', 'صلاة · 1'),
  ('S5-prayer-02', 5, 'PRAYER',
   'مز 82: 3–4، «اقضوا للذليل واليتيم»', 'مز 82: 3–4، «اقضوا للذليل واليتيم»', 'صلاة · 2'),
  ('S5-prayer-03', 5, 'PRAYER',
   'مز 15: 5، «فضته لم يعطها بالربا»', 'مز 15: 5، «فضته لم يعطها بالربا»', 'صلاة · 3'),
  ('S5-prayer-04', 5, 'PRAYER',
   'مز 41: 1، «طوبى للذي ينظر إلى المسكين»', 'مز 41: 1، «طوبى للذي ينظر إلى المسكين»', 'صلاة · 4'),
  ('S5-prayer-05', 5, 'PRAYER',
   'مز 146: 7، «المجري حكماً للمظلومين»', 'مز 146: 7، «المجري حكماً للمظلومين»', 'صلاة · 5'),
  ('S5-prayer-06', 5, 'PRAYER',
   'مز 112: 5، 9، «فرّق، أعطى المساكين»', 'مز 112: 5، 9، «فرّق، أعطى المساكين»', 'صلاة · 6'),
  ('S5-prayer-07', 5, 'PRAYER',
   'مز 101: 2، «أسلك بالكمال في وسط بيتي»', 'مز 101: 2، «أسلك بالكمال في وسط بيتي»', 'صلاة · 7'),
  ('S5-prayer-08', 5, 'PRAYER',
   'مز 34: 14، «حِدْ عن الشر واصنع الخير»', 'مز 34: 14، «حِدْ عن الشر واصنع الخير»', 'صلاة · 8'),
  ('S5-prayer-09', 5, 'PRAYER',
   'مز 26: 1، «اقضِ لي يا رب لأني بكمالي سلكت»', 'مز 26: 1، «اقضِ لي يا رب لأني بكمالي سلكت»', 'صلاة · 9'),
  ('S5-prayer-10', 5, 'PRAYER',
   'مز 140: 12، الرب يقيم دعوى المسكين', 'مز 140: 12، الرب يقيم دعوى المسكين', 'صلاة · 10'),
  ('S5-situation-01', 5, 'SITUATION',
   'صراخ الشعب ونسائهم من الجوع (5: 1–3)', 'صراخ الشعب ونسائهم من الجوع (5: 1–3)', 'موقف · 1'),
  ('S5-situation-02', 5, 'SITUATION',
   'رهن الحقول والكروم لشراء القمح (5: 3)', 'رهن الحقول والكروم لشراء القمح (5: 3)', 'موقف · 2'),
  ('S5-situation-03', 5, 'SITUATION',
   'بيع الأبناء والبنات عبيداً (5: 5)', 'بيع الأبناء والبنات عبيداً (5: 5)', 'موقف · 3'),
  ('S5-situation-04', 5, 'SITUATION',
   'يغضب نحميا جداً من الظلم (5: 6)', 'يغضب نحميا جداً من الظلم (5: 6)', 'موقف · 4'),
  ('S5-situation-05', 5, 'SITUATION',
   'يشاور نفسه ثم يوبخ الأشراف (5: 7)', 'يشاور نفسه ثم يوبخ الأشراف (5: 7)', 'موقف · 5'),
  ('S5-situation-06', 5, 'SITUATION',
   'يجمع جماعة عظيمة عليهم (5: 7)', 'يجمع جماعة عظيمة عليهم (5: 7)', 'موقف · 6'),
  ('S5-situation-07', 5, 'SITUATION',
   'يسأل: «أما كان ينبغي أن تسيروا في خوف إلهنا؟» (5: 9)', 'يسأل: «أما كان ينبغي أن تسيروا في خوف إلهنا؟» (5: 9)', 'موقف · 7'),
  ('S5-situation-08', 5, 'SITUATION',
   'يطلب رد الحقول والكروم والفوائد (5: 11)', 'يطلب رد الحقول والكروم والفوائد (5: 11)', 'موقف · 8'),
  ('S5-situation-09', 5, 'SITUATION',
   'لا يأكل خبز الوالي ويطعم 150 على مائدته (5: 14–18)', 'لا يأكل خبز الوالي ويطعم 150 على مائدته (5: 14–18)', 'موقف · 9'),
  ('S5-situation-10', 5, 'SITUATION',
   'يصلي: «اذكر لي يا إلهي للخير» (5: 19)', 'يصلي: «اذكر لي يا إلهي للخير» (5: 19)', 'موقف · 10'),
  ('S5-response-01', 5, 'RESPONSE',
   'حرّك ضمير الأشراف ليردوا (5: 12)', 'حرّك ضمير الأشراف ليردوا (5: 12)', 'استجابة · 1'),
  ('S5-response-02', 5, 'RESPONSE',
   'قالوا: «نرد ولا نطلب منهم» (5: 12)', 'قالوا: «نرد ولا نطلب منهم» (5: 12)', 'استجابة · 2'),
  ('S5-response-03', 5, 'RESPONSE',
   'قال كل الجماعة «آمين» وسبحوا الرب (5: 13)', 'قال كل الجماعة «آمين» وسبحوا الرب (5: 13)', 'استجابة · 3'),
  ('S5-response-04', 5, 'RESPONSE',
   'أعطاه الله قبولاً وسلطة أدبية عند الشعب', 'أعطاه الله قبولاً وسلطة أدبية عند الشعب', 'استجابة · 4'),
  ('S5-response-05', 5, 'RESPONSE',
   'تفاعل الجماعة معه بتوبة حقيقية (5: 12–13)', 'تفاعل الجماعة معه بتوبة حقيقية (5: 12–13)', 'استجابة · 5'),
  ('S5-response-06', 5, 'RESPONSE',
   'تمت الإصلاحات بلا حرب أهلية', 'تمت الإصلاحات بلا حرب أهلية', 'استجابة · 6'),
  ('S5-response-07', 5, 'RESPONSE',
   'قيادته الصالحة جعلت الشعب يقتدي', 'قيادته الصالحة جعلت الشعب يقتدي', 'استجابة · 7'),
  ('S5-response-08', 5, 'RESPONSE',
   'عاد الشعب بحقوقهم', 'عاد الشعب بحقوقهم', 'استجابة · 8'),
  ('S5-response-09', 5, 'RESPONSE',
   'حفظه الله من التهمة، وباركه في عطائه', 'حفظه الله من التهمة، وباركه في عطائه', 'استجابة · 9'),
  ('S5-response-10', 5, 'RESPONSE',
   'يعيّن حنانيا لأنه خائف الله (7: 2)', 'يعيّن حنانيا لأنه خائف الله (7: 2)', 'استجابة · 10'),
  ('S5-PRESENT-01', 5, 'PRESENT',
   'تلاحظ ظلماً في عائلتك أو مكان عملك', 'تلاحظ ظلماً في عائلتك أو مكان عملك', 'حاضرا · 1'),
  ('S5-PRESENT-02', 5, 'PRESENT',
   'تشتري كل شيء جديد، بينما صديقك يحتاج', 'تشتري كل شيء جديد، بينما صديقك يحتاج', 'حاضرا · 2'),
  ('S5-PRESENT-03', 5, 'PRESENT',
   'تستغل ضعف صديق لمصلحتك', 'تستغل ضعف صديق لمصلحتك', 'حاضرا · 3'),
  ('S5-PRESENT-04', 5, 'PRESENT',
   'تغضب غضباً مقدساً من الظلم لكنك تصمت', 'تغضب غضباً مقدساً من الظلم لكنك تصمت', 'حاضرا · 4'),
  ('S5-PRESENT-05', 5, 'PRESENT',
   'تواجه أحداً بمحبة بعد تفكير وصلاة', 'تواجه أحداً بمحبة بعد تفكير وصلاة', 'حاضرا · 5'),
  ('S5-PRESENT-06', 5, 'PRESENT',
   'تنظم عملاً جماعياً لمساعدة محتاجين', 'تنظم عملاً جماعياً لمساعدة محتاجين', 'حاضرا · 6'),
  ('S5-PRESENT-07', 5, 'PRESENT',
   'تتساءل هل سلوكك في البيت يطابق صلاتك', 'تتساءل هل سلوكك في البيت يطابق صلاتك', 'حاضرا · 7'),
  ('S5-PRESENT-08', 5, 'PRESENT',
   'تعيد شيئاً أخذته أو تعتذر عن خطأ', 'تعيد شيئاً أخذته أو تعتذر عن خطأ', 'حاضرا · 8'),
  ('S5-PRESENT-09', 5, 'PRESENT',
   'لا تستغل منصبك أو خدمتك لمنفعتك الشخصية', 'لا تستغل منصبك أو خدمتك لمنفعتك الشخصية', 'حاضرا · 9'),
  ('S5-PRESENT-10', 5, 'PRESENT',
   'تعمل الخير دون انتظار مديح من أحد', 'تعمل الخير دون انتظار مديح من أحد', 'حاضرا · 10'),
  ('S6-prayer-01', 6, 'PRAYER',
   'مز 122: 1، «فرحتُ بالقائلين لنذهب إلى بيت الرب»', 'مز 122: 1، «فرحتُ بالقائلين لنذهب إلى بيت الرب»', 'صلاة · 1'),
  ('S6-prayer-02', 6, 'PRAYER',
   'مز 119: 103، «ما أحلى قولك لحنكي»', 'مز 119: 103، «ما أحلى قولك لحنكي»', 'صلاة · 2'),
  ('S6-prayer-03', 6, 'PRAYER',
   'مز 119: 18، «اكشف عن عينيّ»', 'مز 119: 18، «اكشف عن عينيّ»', 'صلاة · 3'),
  ('S6-prayer-04', 6, 'PRAYER',
   'مز 51: 10، «قلباً نقياً اخلق فيّ»', 'مز 51: 10، «قلباً نقياً اخلق فيّ»', 'صلاة · 4'),
  ('S6-prayer-05', 6, 'PRAYER',
   'مز 30: 11، «حوّلت نوحي إلى رقص»', 'مز 30: 11، «حوّلت نوحي إلى رقص»', 'صلاة · 5'),
  ('S6-prayer-06', 6, 'PRAYER',
   'مز 118: 24، «هذا هو اليوم الذي صنعه الرب»', 'مز 118: 24، «هذا هو اليوم الذي صنعه الرب»', 'صلاة · 6'),
  ('S6-prayer-07', 6, 'PRAYER',
   'مز 106: 1–6، اعتراف الجماعة', 'مز 106: 1–6، اعتراف الجماعة', 'صلاة · 7'),
  ('S6-prayer-08', 6, 'PRAYER',
   'مز 119: 11، «خبأت كلامك في قلبي»', 'مز 119: 11، «خبأت كلامك في قلبي»', 'صلاة · 8'),
  ('S6-prayer-09', 6, 'PRAYER',
   'مز 147: 2، «الرب يبني أورشليم»', 'مز 147: 2، «الرب يبني أورشليم»', 'صلاة · 9'),
  ('S6-prayer-10', 6, 'PRAYER',
   'مز 126: 1–3، «عظّم الرب أن يصنع معنا»', 'مز 126: 1–3، «عظّم الرب أن يصنع معنا»', 'صلاة · 10'),
  ('S6-situation-01', 6, 'SITUATION',
   'الشعب كله «كرجل واحد» في الساحة (8: 1)', 'الشعب كله «كرجل واحد» في الساحة (8: 1)', 'موقف · 1'),
  ('S6-situation-02', 6, 'SITUATION',
   'قراءة الناموس من الصباح للظهر (8: 3)', 'قراءة الناموس من الصباح للظهر (8: 3)', 'موقف · 2'),
  ('S6-situation-03', 6, 'SITUATION',
   'اللاويون يفسّرون ويفهّمون الشعب (8: 7–8)', 'اللاويون يفسّرون ويفهّمون الشعب (8: 7–8)', 'موقف · 3'),
  ('S6-situation-04', 6, 'SITUATION',
   'الشعب يبكي عند سماع الناموس (8: 9)', 'الشعب يبكي عند سماع الناموس (8: 9)', 'موقف · 4'),
  ('S6-situation-05', 6, 'SITUATION',
   'يقول نحميا: «لا تحزنوا» (8: 10)', 'يقول نحميا: «لا تحزنوا» (8: 10)', 'موقف · 5'),
  ('S6-situation-06', 6, 'SITUATION',
   'عيد المظال: يبنون مظالّ ويفرحون (8: 14–17)', 'عيد المظال: يبنون مظالّ ويفرحون (8: 14–17)', 'موقف · 6'),
  ('S6-situation-07', 6, 'SITUATION',
   'صلاة اعتراف جماعي طويلة (ص 9)', 'صلاة اعتراف جماعي طويلة (ص 9)', 'موقف · 7'),
  ('S6-situation-08', 6, 'SITUATION',
   'يوقّع الشعب على ميثاق (ص 10)', 'يوقّع الشعب على ميثاق (ص 10)', 'موقف · 8'),
  ('S6-situation-09', 6, 'SITUATION',
   'تدشين السور بجوقتين تسبّحان (12: 27–43)', 'تدشين السور بجوقتين تسبّحان (12: 27–43)', 'موقف · 9'),
  ('S6-situation-10', 6, 'SITUATION',
   'يعود نحميا فيصلح السبت والهيكل وطوبيا (ص 13)', 'يعود نحميا فيصلح السبت والهيكل وطوبيا (ص 13)', 'موقف · 10'),
  ('S6-response-01', 6, 'RESPONSE',
   'فرح عظيم في كل أورشليم (8: 12)', 'فرح عظيم في كل أورشليم (8: 12)', 'استجابة · 1'),
  ('S6-response-02', 6, 'RESPONSE',
   'فهم الشعب معنى الكلمة (8: 8، 12)', 'فهم الشعب معنى الكلمة (8: 8، 12)', 'استجابة · 2'),
  ('S6-response-03', 6, 'RESPONSE',
   'رجع الشعب إلى الاحتفال بعيد المظال (8: 14–17)', 'رجع الشعب إلى الاحتفال بعيد المظال (8: 14–17)', 'استجابة · 3'),
  ('S6-response-04', 6, 'RESPONSE',
   '«فرح الرب هو قوتكم» (8: 10)', '«فرح الرب هو قوتكم» (8: 10)', 'استجابة · 4'),
  ('S6-response-05', 6, 'RESPONSE',
   'بهجة عظيمة بعد البكاء (8: 12)', 'بهجة عظيمة بعد البكاء (8: 12)', 'استجابة · 5'),
  ('S6-response-06', 6, 'RESPONSE',
   'استمر الفرح أسبوعاً كاملاً مع قراءة الكلمة', 'استمر الفرح أسبوعاً كاملاً مع قراءة الكلمة', 'استجابة · 6'),
  ('S6-response-07', 6, 'RESPONSE',
   'تجديد العهد مع الله (ص 10)', 'تجديد العهد مع الله (ص 10)', 'استجابة · 7'),
  ('S6-response-08', 6, 'RESPONSE',
   'حفظ الله شعبه في الأمانة', 'حفظ الله شعبه في الأمانة', 'استجابة · 8'),
  ('S6-response-09', 6, 'RESPONSE',
   'سُمع صوت فرح أورشليم من بعيد (12: 43)', 'سُمع صوت فرح أورشليم من بعيد (12: 43)', 'استجابة · 9'),
  ('S6-response-10', 6, 'RESPONSE',
   'خُتمت قصته بـ«اذكرني يا إلهي للخير» (13: 31)', 'خُتمت قصته بـ«اذكرني يا إلهي للخير» (13: 31)', 'استجابة · 10'),
  ('S6-PRESENT-01', 6, 'PRESENT',
   'تذهب إلى الكنيسة بلا حماس أو بروتين', 'تذهب إلى الكنيسة بلا حماس أو بروتين', 'حاضرا · 1'),
  ('S6-PRESENT-02', 6, 'PRESENT',
   'تقرأ الكتاب المقدس قراءة سريعة دون تأمل', 'تقرأ الكتاب المقدس قراءة سريعة دون تأمل', 'حاضرا · 2'),
  ('S6-PRESENT-03', 6, 'PRESENT',
   'تحتاج أب اعتراف أو مرشداً ليفسّر لك ما لا تفهمه', 'تحتاج أب اعتراف أو مرشداً ليفسّر لك ما لا تفهمه', 'حاضرا · 3'),
  ('S6-PRESENT-04', 6, 'PRESENT',
   'تشعر بالذنب لكنك لا تعرف كيف تبدأ من جديد', 'تشعر بالذنب لكنك لا تعرف كيف تبدأ من جديد', 'حاضرا · 4'),
  ('S6-PRESENT-05', 6, 'PRESENT',
   'بعد فترة حزن، تستعيد فرحك في الله', 'بعد فترة حزن، تستعيد فرحك في الله', 'حاضرا · 5'),
  ('S6-PRESENT-06', 6, 'PRESENT',
   'تقضي أياماً بدون «احتفال» روحي في حياتك', 'تقضي أياماً بدون «احتفال» روحي في حياتك', 'حاضرا · 6'),
  ('S6-PRESENT-07', 6, 'PRESENT',
   'تشارك في صلاة جماعية أو قداس بقلب حاضر', 'تشارك في صلاة جماعية أو قداس بقلب حاضر', 'حاضرا · 7'),
  ('S6-PRESENT-08', 6, 'PRESENT',
   'تضع قراراً روحياً (صلاة، سجود، قراءة) وتلتزم به', 'تضع قراراً روحياً (صلاة، سجود، قراءة) وتلتزم به', 'حاضرا · 8'),
  ('S6-PRESENT-09', 6, 'PRESENT',
   'تشارك في تسبحة أو ألحان في الكنيسة', 'تشارك في تسبحة أو ألحان في الكنيسة', 'حاضرا · 9'),
  ('S6-PRESENT-10', 6, 'PRESENT',
   'تجد نفسك بعد النجاح أمام اختبار جديد للاستمرار', 'تجد نفسك بعد النجاح أمام اختبار جديد للاستمرار', 'حاضرا · 10');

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
join public.stories story on story.slug = 'nahumia'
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
join public.stories story on story.slug = 'nahumia'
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
