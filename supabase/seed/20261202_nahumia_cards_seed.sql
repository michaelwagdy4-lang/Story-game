-- StoryQuest — Nahumia content seed (stages, per-stage category limits, cards)
--
-- Source of truth: content/nahumia.story.json (240 cards, 6 stages, 4 categories,
-- 10 cards per category per stage). This file is the SQL-editor equivalent of
-- `node scripts/import-story-cards.mjs --apply`, for environments where the
-- service-role key cannot write (see docs/SUPABASE_MISSING_TABLES.md).
--
-- Prerequisites, in order:
--   1. Every migration in supabase/migrations/ is applied, including
--      20261130140000_storyquest_card_categories.sql (card_categories,
--      stage_category_limits, cards.category_id, stage_stages.completion_mode).
--      The block below stops with a clear message when they are missing.
--   2. At least one profile exists (sign up once, then promote it to
--      content_admin/super_admin). stories.created_by is NOT NULL.
--
-- Safe to re-run: identity is story slug `nahumia`, stage (story, stage_number),
-- limit (stage, category) and card (story, stage, title). Existing rows are
-- updated in place; the story status is never changed, so a published story
-- stays published.
--
-- Category limits: every stage requires and accepts 5 cards per category
-- (5 × 4 = 20 cards per stage). Change the two numbers in the
-- "Per-stage category limits" block to 10/10 to use all ten cards per category
-- that the bundle ships, or to any other pair with max >= required.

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
    raise exception 'stage_category_limits does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first'
      using hint = 'The live project is missing this table; see docs/SUPABASE_MISSING_TABLES.md.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cards' and column_name = 'category_id'
  ) then
    raise exception 'cards.category_id does not exist: apply supabase/migrations/20261130140000_storyquest_card_categories.sql first';
  end if;
  if (select count(*) from public.card_categories where code in ('PRAYER', 'SITUATION', 'RESPONSE', 'PRESENT')) < 4 then
    raise exception 'the four default card categories are missing; re-apply the category migration';
  end if;
end
$guard$;

-- The story needs an owner. Prefer a content administrator, then any profile.
create temporary table seed_owner on commit drop as
select id
from public.profiles
order by (role in ('super_admin', 'content_admin')) desc, id asc
limit 1;

do $guard$
begin
  if not exists (select 1 from seed_owner) then
    raise exception 'no profile exists yet: sign up one account, promote it to content_admin, then run this seed again';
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
-- 5. Cards — 240 rows, 10 per category per stage, tagged with their category.
-- ---------------------------------------------------------------------------
create temporary table seed_cards (
  stage_number integer not null,
  category_code text not null,
  title text not null,
  body text not null
) on commit drop;

insert into seed_cards (stage_number, category_code, title, body) values
  (1, 'PRAYER', 'صلاة · 1', 'مز 137: 1، البكاء على صهيون'),
  (1, 'PRAYER', 'صلاة · 2', 'مز 42: 3، الدموع خبز الليل والنهار'),
  (1, 'PRAYER', 'صلاة · 3', 'مز 51: 1–2، «ارحمني يا الله»'),
  (1, 'PRAYER', 'صلاة · 4', 'مز 130: 1–2، الصراخ من الأعماق'),
  (1, 'PRAYER', 'صلاة · 5', 'مز 106: 6، «أخطأنا مع آبائنا»'),
  (1, 'PRAYER', 'صلاة · 6', 'مز 79: 8–9، «لا تذكر علينا ذنوب الأولين»'),
  (1, 'PRAYER', 'صلاة · 7', 'مز 119: 49، «اذكر الكلام لعبدك»'),
  (1, 'PRAYER', 'صلاة · 8', 'مز 102: 13–14، الرب يقوم ويرحم صهيون'),
  (1, 'PRAYER', 'صلاة · 9', 'مز 122: 6، «اسألوا سلامة أورشليم»'),
  (1, 'PRAYER', 'صلاة · 10', 'مز 25: 11، «لأجل اسمك اغفر إثمي»'),
  (1, 'SITUATION', 'موقف · 1', 'يسأل نحميا عن اليهود والأسوار (1: 2)'),
  (1, 'SITUATION', 'موقف · 2', 'يسمع أن الباقين في شدة وعار (1: 3)'),
  (1, 'SITUATION', 'موقف · 3', 'يجلس ويبكي وينوح أياماً (1: 4)'),
  (1, 'SITUATION', 'موقف · 4', 'يصوم ويصلي أمام إله السماء (1: 4)'),
  (1, 'SITUATION', 'موقف · 5', 'يعظّم الله ويذكر عهده ورحمته (1: 5)'),
  (1, 'SITUATION', 'موقف · 6', 'يعترف بخطاياه وخطايا بيت أبيه (1: 6–7)'),
  (1, 'SITUATION', 'موقف · 7', 'يذكّر الله بوعده بجمع المشتتين (1: 8–9)'),
  (1, 'SITUATION', 'موقف · 8', 'يتشفع بـ«عبيدك وشعبك» (1: 10)'),
  (1, 'SITUATION', 'موقف · 9', 'يطلب نجاحاً «أمام هذا الرجل» (1: 11)'),
  (1, 'SITUATION', 'موقف · 10', 'يعمل ساقياً للملك، وهو في موقع مؤثر (1: 11)'),
  (1, 'RESPONSE', 'استجابة · 1', 'وضع في قلبه رؤية البناء (2: 12)'),
  (1, 'RESPONSE', 'استجابة · 2', 'أبقاه ساقياً للملك في موضع تأثير (1: 11)'),
  (1, 'RESPONSE', 'استجابة · 3', 'علّمه الانتظار أربعة أشهر حتى انفتح الباب (1: 1؛ 2: 1)'),
  (1, 'RESPONSE', 'استجابة · 4', 'سمح أن يلاحظ الملك حزنه (2: 2)'),
  (1, 'RESPONSE', 'استجابة · 5', 'أعطاه نعمة أمام الملك (2: 4–6)'),
  (1, 'RESPONSE', 'استجابة · 6', 'أعطاه الكلام المناسب في اللحظة المناسبة (2: 4–5)'),
  (1, 'RESPONSE', 'استجابة · 7', 'حرّك قلب الملك ليعطيه رسائل للولاة (2: 7–8)'),
  (1, 'RESPONSE', 'استجابة · 8', 'حوّل دموعه إلى عمل ملموس (2: 17–18)'),
  (1, 'RESPONSE', 'استجابة · 9', 'أرسل معه ضباطاً وفرساناً (2: 9)'),
  (1, 'RESPONSE', 'استجابة · 10', 'أكمل السور رغم المقاومة (6: 15)'),
  (1, 'PRESENT', 'حاضرا · 1', 'تسمع خبراً مؤلماً عن كنيستك أو بلدك وتكتفي بتعليق ساخر'),
  (1, 'PRESENT', 'حاضرا · 2', 'صديق يبتعد عن الكنيسة ويحزنك ذلك، لكنك لا تصلي من أجله'),
  (1, 'PRESENT', 'حاضرا · 3', 'تكتشف تقصيراً في صلاتك ومطالعتك للكتاب'),
  (1, 'PRESENT', 'حاضرا · 4', 'يتألم قلبك من خلافات أو تفكك في أسرتك'),
  (1, 'PRESENT', 'حاضرا · 5', 'تعرف احتياج إنسان حولك (مادياً أو نفسياً) ولا تتحرك'),
  (1, 'PRESENT', 'حاضرا · 6', 'تقع في خطية متكررة وتخجل من الاعتراف'),
  (1, 'PRESENT', 'حاضرا · 7', 'تشعر بثقل خدمة أو مسئولية وتحتاج لقرار'),
  (1, 'PRESENT', 'حاضرا · 8', 'بعد فقدان عزيز تسأل: هل يهتم الله؟'),
  (1, 'PRESENT', 'حاضرا · 9', 'أمامك قرار مصيري (دراسة، عمل، ارتباط)'),
  (1, 'PRESENT', 'حاضرا · 10', 'تصوم لأول مرة بجدية من أجل مشكلة خاصة'),
  (2, 'PRAYER', 'صلاة · 1', 'مز 5: 3، «باكراً أوجه صلاتي إليك»'),
  (2, 'PRAYER', 'صلاة · 2', 'مز 62: 5، «انتظري الله يا نفسي»'),
  (2, 'PRAYER', 'صلاة · 3', 'مز 31: 14–15، «في يدك أوقاتي»'),
  (2, 'PRAYER', 'صلاة · 4', 'مز 25: 1–2، «إليك يا رب أرفع نفسي»'),
  (2, 'PRAYER', 'صلاة · 5', 'مز 32: 8، «أعلّمك وأرشدك الطريق»'),
  (2, 'PRAYER', 'صلاة · 6', 'مز 20: 4، «يعطيك حسب قلبك»'),
  (2, 'PRAYER', 'صلاة · 7', 'مز 37: 7، «انتظر الرب واصبر له»'),
  (2, 'PRAYER', 'صلاة · 8', 'مز 33: 18–19، عين الرب على خائفيه'),
  (2, 'PRAYER', 'صلاة · 9', 'مز 106: 46، «أعطاهم نعمة أمام الذين سبوهم»'),
  (2, 'PRAYER', 'صلاة · 10', 'مز 75: 6–7، الله هو القاضي والرافع'),
  (2, 'SITUATION', 'موقف · 1', 'يمرّ شهران بعد الصلاة، من كسلو إلى نيسان (1: 1؛ 2: 1)'),
  (2, 'SITUATION', 'موقف · 2', 'يظهر الحزن على وجهه وهو لم يحزن قبلاً (2: 1)'),
  (2, 'SITUATION', 'موقف · 3', 'يخاف جداً (2: 2)'),
  (2, 'SITUATION', 'موقف · 4', 'يصلي إلى إله السماء قبل أن يجيب (2: 4)'),
  (2, 'SITUATION', 'موقف · 5', 'يطلب أن يُرسل إلى مدينة قبور آبائه (2: 5)'),
  (2, 'SITUATION', 'موقف · 6', 'يضع خطة محددة: مدة وطريق (2: 6–7)'),
  (2, 'SITUATION', 'موقف · 7', 'يطلب رسائل للولاة وخشباً (2: 7–8)'),
  (2, 'SITUATION', 'موقف · 8', 'يسافر مع ضباط جيش وفرسان (2: 9)'),
  (2, 'SITUATION', 'موقف · 9', 'يصل إلى الولاة ويسلّمهم الرسائل (2: 9)'),
  (2, 'SITUATION', 'موقف · 10', 'يغتاظ سنبلط وطوبيا من مجيئه (2: 10)'),
  (2, 'RESPONSE', 'استجابة · 1', 'الملك يلاحظ حزنه ويسأله (2: 2)'),
  (2, 'RESPONSE', 'استجابة · 2', 'الملك يسأله: «ما حاجتك؟» (2: 4)'),
  (2, 'RESPONSE', 'استجابة · 3', 'تكون الملكة جالسة بجانب الملك، فيتهيأ جو الطلب (2: 6)'),
  (2, 'RESPONSE', 'استجابة · 4', 'الملك يأذن له ويحدد معه مدة الرحلة (2: 6)'),
  (2, 'RESPONSE', 'استجابة · 5', 'يعطيه رسائل للولاة ليعبر بسلام (2: 7)'),
  (2, 'RESPONSE', 'استجابة · 6', 'يعطيه خشباً لبناء الأبواب من آساف حارس الفردوس (2: 8)'),
  (2, 'RESPONSE', 'استجابة · 7', '«حسب يد إلهي الصالحة عليّ» (2: 8)'),
  (2, 'RESPONSE', 'استجابة · 8', 'ينجح الطلب بالكامل، فلم يُرفض شيء (2: 8–9)'),
  (2, 'RESPONSE', 'استجابة · 9', 'وصل بسلام إلى أورشليم (2: 11)'),
  (2, 'RESPONSE', 'استجابة · 10', 'أمّن الله له الطريق بالرغم من الاعتراض'),
  (2, 'PRESENT', 'حاضرا · 1', 'تنتظر نتيجة امتحان أو مقابلة وأنت قلق'),
  (2, 'PRESENT', 'حاضرا · 2', 'يسألك مديرك أو مدرسك سؤالاً مفاجئاً أمام الجميع'),
  (2, 'PRESENT', 'حاضرا · 3', 'تخاف من مواجهة أو من قول الحق'),
  (2, 'PRESENT', 'حاضرا · 4', 'تصلي صلاة قصيرة في المواصلات أو قبل الامتحان'),
  (2, 'PRESENT', 'حاضرا · 5', 'تطلب مساعدة أو إذناً من شخص أكبر منك'),
  (2, 'PRESENT', 'حاضرا · 6', 'تخطط لمشروع (خدمة، دراسة) وتضع الله أولاً'),
  (2, 'PRESENT', 'حاضرا · 7', 'تتأخر استجابة صلاتك فتشك'),
  (2, 'PRESENT', 'حاضرا · 8', 'تنجح في أمر لم تتوقعه وتنسب الفضل لنفسك'),
  (2, 'PRESENT', 'حاضرا · 9', 'تدخل بيئة جديدة (جامعة، عمل) وتحتاج حماية'),
  (2, 'PRESENT', 'حاضرا · 10', 'يغار منك زميل أو يعارضك أحد لنجاحك'),
  (3, 'PRAYER', 'صلاة · 1', 'مز 127: 1، «إن لم يبنِ الرب البيت»'),
  (3, 'PRAYER', 'صلاة · 2', 'مز 90: 17، «عمل أيدينا ثبته»'),
  (3, 'PRAYER', 'صلاة · 3', 'مز 37: 5، «سلّم للرب طريقك»'),
  (3, 'PRAYER', 'صلاة · 4', 'مز 119: 105، «سراج لرجلي كلامك»'),
  (3, 'PRAYER', 'صلاة · 5', 'مز 118: 25، «يا رب خلّص، يا رب أنجح»'),
  (3, 'PRAYER', 'صلاة · 6', 'مز 133: 1، «ما أحسن أن يسكن الإخوة معاً»'),
  (3, 'PRAYER', 'صلاة · 7', 'مز 16: 8، «جعلت الرب أمامي في كل حين»'),
  (3, 'PRAYER', 'صلاة · 8', 'مز 84: 7، «من قوة إلى قوة»'),
  (3, 'PRAYER', 'صلاة · 9', 'مز 20: 5، «باسم إلهنا نرفع رايتنا»'),
  (3, 'PRAYER', 'صلاة · 10', 'مز 78: 72، رعاية بكمال القلب'),
  (3, 'SITUATION', 'موقف · 1', 'يصل أورشليم ويمكث ثلاثة أيام (2: 11)'),
  (3, 'SITUATION', 'موقف · 2', 'يقوم ليلاً مع نفر قليل (2: 12)'),
  (3, 'SITUATION', 'موقف · 3', 'لا يخبر أحداً بما وضعه الله في قلبه (2: 12)'),
  (3, 'SITUATION', 'موقف · 4', 'يفحص الأسوار المهدومة ليلاً (2: 13–15)'),
  (3, 'SITUATION', 'موقف · 5', 'لا يعرف الولاة بتحركه (2: 16)'),
  (3, 'SITUATION', 'موقف · 6', 'يقول للشعب: «أنتم ترون المصيبة» (2: 17)'),
  (3, 'SITUATION', 'موقف · 7', 'يحكي عن يد الله الصالحة عليه (2: 18)'),
  (3, 'SITUATION', 'موقف · 8', 'كل واحد يبني أمام بيته (3: 10، 28–30)'),
  (3, 'SITUATION', 'موقف · 9', 'رؤساء التقوعيين لم يخضعوا للعمل (3: 5)'),
  (3, 'SITUATION', 'موقف · 10', 'تُبنى أبواب الأسوار الواحد تلو الآخر (ص 3)'),
  (3, 'RESPONSE', 'استجابة · 1', '«لنقم ونبنِ» فاستجاب الشعب (2: 18)'),
  (3, 'RESPONSE', 'استجابة · 2', 'تشددت أيدي الشعب للخير (2: 18)'),
  (3, 'RESPONSE', 'استجابة · 3', 'وضع في قلبه رؤية يشاركها الآخرون (2: 17)'),
  (3, 'RESPONSE', 'استجابة · 4', 'الله أعطاه حكمة في التخطيط'),
  (3, 'RESPONSE', 'استجابة · 5', 'أيّد الشعب كلمات نحميا بتجاوب سريع'),
  (3, 'RESPONSE', 'استجابة · 6', 'تقسيم العمل بين مئات الأيدي (ص 3)'),
  (3, 'RESPONSE', 'استجابة · 7', 'بدأ رئيس الكهنة العمل بنفسه (3: 1)'),
  (3, 'RESPONSE', 'استجابة · 8', 'تنوع الفئات: صواغ، عطارون، بنات (3: 8، 12)'),
  (3, 'RESPONSE', 'استجابة · 9', 'سجل الله أسماء كل من عمل في السفر'),
  (3, 'RESPONSE', 'استجابة · 10', 'كل بابٍ أُنجز في موعده'),
  (3, 'PRESENT', 'حاضرا · 1', 'تبدأ مشروعاً جديداً (خدمة، دراسة) وتتسرع'),
  (3, 'PRESENT', 'حاضرا · 2', 'تحتاج لحظة هدوء لتفكر قبل أن تتكلم'),
  (3, 'PRESENT', 'حاضرا · 3', 'لديك فكرة جيدة لكن تحتاج حكمة في توقيت إعلانها'),
  (3, 'PRESENT', 'حاضرا · 4', 'تقيّم نقاط ضعفك بصدق قبل أن تضع هدفاً'),
  (3, 'PRESENT', 'حاضرا · 5', 'تحتاج أن تشرك الآخرين في مشروعك'),
  (3, 'PRESENT', 'حاضرا · 6', 'تعمل في فريق وتشعر أن الآخرين لا يقدّرون جهدك'),
  (3, 'PRESENT', 'حاضرا · 7', 'قائد في خدمتك يعطي القدوة أو لا يعطيها'),
  (3, 'PRESENT', 'حاضرا · 8', 'تظن أن موهبتك صغيرة ولا فائدة منها'),
  (3, 'PRESENT', 'حاضرا · 9', 'تتكاسل عن الخدمة وتبرر لنفسك'),
  (3, 'PRESENT', 'حاضرا · 10', 'تعمل في صمت دون أن يشكرك أحد'),
  (4, 'PRAYER', 'صلاة · 1', 'مز 3: 1–3، «كثيرون قائمون عليّ»'),
  (4, 'PRAYER', 'صلاة · 2', 'مز 27: 1–3، «الرب نوري وخلاصي»'),
  (4, 'PRAYER', 'صلاة · 3', 'مز 121: 1–2، «معونتي من عند الرب»'),
  (4, 'PRAYER', 'صلاة · 4', 'مز 46: 1–3، «الله لنا ملجأ وقوة»'),
  (4, 'PRAYER', 'صلاة · 5', 'مز 56: 3–4، «في يوم خوفي أنا عليك أتكل»'),
  (4, 'PRAYER', 'صلاة · 6', 'مز 18: 2، «الرب صخرتي وحصني»'),
  (4, 'PRAYER', 'صلاة · 7', 'مز 35: 1، «خاصم يا رب مخاصميّ»'),
  (4, 'PRAYER', 'صلاة · 8', 'مز 118: 6، «الرب لي فلا أخاف»'),
  (4, 'PRAYER', 'صلاة · 9', 'مز 144: 1، «مبارك الرب الذي يعلّم يدي القتال»'),
  (4, 'PRAYER', 'صلاة · 10', 'مز 23: 4، «لا أخاف شراً لأنك معي»'),
  (4, 'SITUATION', 'موقف · 1', 'سنبلط وطوبيا يسخران من العمل (4: 1–3)'),
  (4, 'SITUATION', 'موقف · 2', 'يصلي: «اسمع يا إلهنا لأننا صرنا احتقاراً» (4: 4–5)'),
  (4, 'SITUATION', 'موقف · 3', 'الأعداء يتآمرون على الحرب (4: 7–8)'),
  (4, 'SITUATION', 'موقف · 4', 'يصلون ويقيمون حرساً (4: 9)'),
  (4, 'SITUATION', 'موقف · 5', 'يقول الشعب: «قد فشلت قوة الحمّالين» (4: 10)'),
  (4, 'SITUATION', 'موقف · 6', 'نصف الرجال يعمل ونصفهم يحمل السلاح (4: 16–18)'),
  (4, 'SITUATION', 'موقف · 7', 'البوق بجانب نحميا للنداء (4: 18–20)'),
  (4, 'SITUATION', 'موقف · 8', 'يدعونه للقاء في أونو، وهو مكيدة (6: 2–4)'),
  (4, 'SITUATION', 'موقف · 9', 'يقول: «أنا عامل عملاً عظيماً فلا أقدر أن أنزل» (6: 3)'),
  (4, 'SITUATION', 'موقف · 10', 'شمعيا يغريه بالهروب إلى الهيكل: «رجل مثلي يهرب؟» (6: 10–11)'),
  (4, 'RESPONSE', 'استجابة · 1', 'جعل للشعب قلباً للعمل (4: 6)'),
  (4, 'RESPONSE', 'استجابة · 2', 'أبطل مشورة الأعداء (4: 15)'),
  (4, 'RESPONSE', 'استجابة · 3', 'رجع الجميع إلى السور (4: 15)'),
  (4, 'RESPONSE', 'استجابة · 4', '«إلهنا يحارب عنا» (4: 20)'),
  (4, 'RESPONSE', 'استجابة · 5', 'شدد الله يدي نحميا (6: 9)'),
  (4, 'RESPONSE', 'استجابة · 6', 'حفظ الله الجميع من الأذى'),
  (4, 'RESPONSE', 'استجابة · 7', 'افتضحت مؤامرة أونو قبل أن تنفذ (6: 2–4)'),
  (4, 'RESPONSE', 'استجابة · 8', 'تعرّف على الرسائل المزيّفة (6: 5–9)'),
  (4, 'RESPONSE', 'استجابة · 9', 'كشف شمعيا النبي الكاذب (6: 12)'),
  (4, 'RESPONSE', 'استجابة · 10', 'اكتمل السور في 52 يوماً، وخاف الأعداء (6: 15–16)'),
  (4, 'PRESENT', 'حاضرا · 1', 'يسخر زملاؤك من التزامك الكنسي'),
  (4, 'PRESENT', 'حاضرا · 2', 'تتعرض لتنمر أو شائعة كاذبة'),
  (4, 'PRESENT', 'حاضرا · 3', 'تتعرض لضغط يهددك بترك الصلاة أو الخدمة'),
  (4, 'PRESENT', 'حاضرا · 4', 'تواجه تهديداً حقيقياً (دراسة، أسرة، مرض)'),
  (4, 'PRESENT', 'حاضرا · 5', 'تشعر بإنهاك وتفكر أن تترك ما بدأت'),
  (4, 'PRESENT', 'حاضرا · 6', 'تجمع بين الدراسة والخدمة والصلاة في وقت واحد'),
  (4, 'PRESENT', 'حاضرا · 7', 'تدعوك جماعة لشيء يبدو لطيفاً لكنه يضر روحياً'),
  (4, 'PRESENT', 'حاضرا · 8', 'تصلك رسالة مغرضة على السوشيال ميديا'),
  (4, 'PRESENT', 'حاضرا · 9', 'يقترح عليك أحدهم «حلاً سهلاً» بدل المواجهة الصحيحة'),
  (4, 'PRESENT', 'حاضرا · 10', 'تصمد في موقف صعب بدل الهروب'),
  (5, 'PRAYER', 'صلاة · 1', 'مز 12: 5، «لأجل شقاء المساكين الآن أقوم»'),
  (5, 'PRAYER', 'صلاة · 2', 'مز 82: 3–4، «اقضوا للذليل واليتيم»'),
  (5, 'PRAYER', 'صلاة · 3', 'مز 15: 5، «فضته لم يعطها بالربا»'),
  (5, 'PRAYER', 'صلاة · 4', 'مز 41: 1، «طوبى للذي ينظر إلى المسكين»'),
  (5, 'PRAYER', 'صلاة · 5', 'مز 146: 7، «المجري حكماً للمظلومين»'),
  (5, 'PRAYER', 'صلاة · 6', 'مز 112: 5، 9، «فرّق، أعطى المساكين»'),
  (5, 'PRAYER', 'صلاة · 7', 'مز 101: 2، «أسلك بالكمال في وسط بيتي»'),
  (5, 'PRAYER', 'صلاة · 8', 'مز 34: 14، «حِدْ عن الشر واصنع الخير»'),
  (5, 'PRAYER', 'صلاة · 9', 'مز 26: 1، «اقضِ لي يا رب لأني بكمالي سلكت»'),
  (5, 'PRAYER', 'صلاة · 10', 'مز 140: 12، الرب يقيم دعوى المسكين'),
  (5, 'SITUATION', 'موقف · 1', 'صراخ الشعب ونسائهم من الجوع (5: 1–3)'),
  (5, 'SITUATION', 'موقف · 2', 'رهن الحقول والكروم لشراء القمح (5: 3)'),
  (5, 'SITUATION', 'موقف · 3', 'بيع الأبناء والبنات عبيداً (5: 5)'),
  (5, 'SITUATION', 'موقف · 4', 'يغضب نحميا جداً من الظلم (5: 6)'),
  (5, 'SITUATION', 'موقف · 5', 'يشاور نفسه ثم يوبخ الأشراف (5: 7)'),
  (5, 'SITUATION', 'موقف · 6', 'يجمع جماعة عظيمة عليهم (5: 7)'),
  (5, 'SITUATION', 'موقف · 7', 'يسأل: «أما كان ينبغي أن تسيروا في خوف إلهنا؟» (5: 9)'),
  (5, 'SITUATION', 'موقف · 8', 'يطلب رد الحقول والكروم والفوائد (5: 11)'),
  (5, 'SITUATION', 'موقف · 9', 'لا يأكل خبز الوالي ويطعم 150 على مائدته (5: 14–18)'),
  (5, 'SITUATION', 'موقف · 10', 'يصلي: «اذكر لي يا إلهي للخير» (5: 19)'),
  (5, 'RESPONSE', 'استجابة · 1', 'حرّك ضمير الأشراف ليردوا (5: 12)'),
  (5, 'RESPONSE', 'استجابة · 2', 'قالوا: «نرد ولا نطلب منهم» (5: 12)'),
  (5, 'RESPONSE', 'استجابة · 3', 'قال كل الجماعة «آمين» وسبحوا الرب (5: 13)'),
  (5, 'RESPONSE', 'استجابة · 4', 'أعطاه الله قبولاً وسلطة أدبية عند الشعب'),
  (5, 'RESPONSE', 'استجابة · 5', 'تفاعل الجماعة معه بتوبة حقيقية (5: 12–13)'),
  (5, 'RESPONSE', 'استجابة · 6', 'تمت الإصلاحات بلا حرب أهلية'),
  (5, 'RESPONSE', 'استجابة · 7', 'قيادته الصالحة جعلت الشعب يقتدي'),
  (5, 'RESPONSE', 'استجابة · 8', 'عاد الشعب بحقوقهم'),
  (5, 'RESPONSE', 'استجابة · 9', 'حفظه الله من التهمة، وباركه في عطائه'),
  (5, 'RESPONSE', 'استجابة · 10', 'يعيّن حنانيا لأنه خائف الله (7: 2)'),
  (5, 'PRESENT', 'حاضرا · 1', 'تلاحظ ظلماً في عائلتك أو مكان عملك'),
  (5, 'PRESENT', 'حاضرا · 2', 'تشتري كل شيء جديد، بينما صديقك يحتاج'),
  (5, 'PRESENT', 'حاضرا · 3', 'تستغل ضعف صديق لمصلحتك'),
  (5, 'PRESENT', 'حاضرا · 4', 'تغضب غضباً مقدساً من الظلم لكنك تصمت'),
  (5, 'PRESENT', 'حاضرا · 5', 'تواجه أحداً بمحبة بعد تفكير وصلاة'),
  (5, 'PRESENT', 'حاضرا · 6', 'تنظم عملاً جماعياً لمساعدة محتاجين'),
  (5, 'PRESENT', 'حاضرا · 7', 'تتساءل هل سلوكك في البيت يطابق صلاتك'),
  (5, 'PRESENT', 'حاضرا · 8', 'تعيد شيئاً أخذته أو تعتذر عن خطأ'),
  (5, 'PRESENT', 'حاضرا · 9', 'لا تستغل منصبك أو خدمتك لمنفعتك الشخصية'),
  (5, 'PRESENT', 'حاضرا · 10', 'تعمل الخير دون انتظار مديح من أحد'),
  (6, 'PRAYER', 'صلاة · 1', 'مز 122: 1، «فرحتُ بالقائلين لنذهب إلى بيت الرب»'),
  (6, 'PRAYER', 'صلاة · 2', 'مز 119: 103، «ما أحلى قولك لحنكي»'),
  (6, 'PRAYER', 'صلاة · 3', 'مز 119: 18، «اكشف عن عينيّ»'),
  (6, 'PRAYER', 'صلاة · 4', 'مز 51: 10، «قلباً نقياً اخلق فيّ»'),
  (6, 'PRAYER', 'صلاة · 5', 'مز 30: 11، «حوّلت نوحي إلى رقص»'),
  (6, 'PRAYER', 'صلاة · 6', 'مز 118: 24، «هذا هو اليوم الذي صنعه الرب»'),
  (6, 'PRAYER', 'صلاة · 7', 'مز 106: 1–6، اعتراف الجماعة'),
  (6, 'PRAYER', 'صلاة · 8', 'مز 119: 11، «خبأت كلامك في قلبي»'),
  (6, 'PRAYER', 'صلاة · 9', 'مز 147: 2، «الرب يبني أورشليم»'),
  (6, 'PRAYER', 'صلاة · 10', 'مز 126: 1–3، «عظّم الرب أن يصنع معنا»'),
  (6, 'SITUATION', 'موقف · 1', 'الشعب كله «كرجل واحد» في الساحة (8: 1)'),
  (6, 'SITUATION', 'موقف · 2', 'قراءة الناموس من الصباح للظهر (8: 3)'),
  (6, 'SITUATION', 'موقف · 3', 'اللاويون يفسّرون ويفهّمون الشعب (8: 7–8)'),
  (6, 'SITUATION', 'موقف · 4', 'الشعب يبكي عند سماع الناموس (8: 9)'),
  (6, 'SITUATION', 'موقف · 5', 'يقول نحميا: «لا تحزنوا» (8: 10)'),
  (6, 'SITUATION', 'موقف · 6', 'عيد المظال: يبنون مظالّ ويفرحون (8: 14–17)'),
  (6, 'SITUATION', 'موقف · 7', 'صلاة اعتراف جماعي طويلة (ص 9)'),
  (6, 'SITUATION', 'موقف · 8', 'يوقّع الشعب على ميثاق (ص 10)'),
  (6, 'SITUATION', 'موقف · 9', 'تدشين السور بجوقتين تسبّحان (12: 27–43)'),
  (6, 'SITUATION', 'موقف · 10', 'يعود نحميا فيصلح السبت والهيكل وطوبيا (ص 13)'),
  (6, 'RESPONSE', 'استجابة · 1', 'فرح عظيم في كل أورشليم (8: 12)'),
  (6, 'RESPONSE', 'استجابة · 2', 'فهم الشعب معنى الكلمة (8: 8، 12)'),
  (6, 'RESPONSE', 'استجابة · 3', 'رجع الشعب إلى الاحتفال بعيد المظال (8: 14–17)'),
  (6, 'RESPONSE', 'استجابة · 4', '«فرح الرب هو قوتكم» (8: 10)'),
  (6, 'RESPONSE', 'استجابة · 5', 'بهجة عظيمة بعد البكاء (8: 12)'),
  (6, 'RESPONSE', 'استجابة · 6', 'استمر الفرح أسبوعاً كاملاً مع قراءة الكلمة'),
  (6, 'RESPONSE', 'استجابة · 7', 'تجديد العهد مع الله (ص 10)'),
  (6, 'RESPONSE', 'استجابة · 8', 'حفظ الله شعبه في الأمانة'),
  (6, 'RESPONSE', 'استجابة · 9', 'سُمع صوت فرح أورشليم من بعيد (12: 43)'),
  (6, 'RESPONSE', 'استجابة · 10', 'خُتمت قصته بـ«اذكرني يا إلهي للخير» (13: 31)'),
  (6, 'PRESENT', 'حاضرا · 1', 'تذهب إلى الكنيسة بلا حماس أو بروتين'),
  (6, 'PRESENT', 'حاضرا · 2', 'تقرأ الكتاب المقدس قراءة سريعة دون تأمل'),
  (6, 'PRESENT', 'حاضرا · 3', 'تحتاج أب اعتراف أو مرشداً ليفسّر لك ما لا تفهمه'),
  (6, 'PRESENT', 'حاضرا · 4', 'تشعر بالذنب لكنك لا تعرف كيف تبدأ من جديد'),
  (6, 'PRESENT', 'حاضرا · 5', 'بعد فترة حزن، تستعيد فرحك في الله'),
  (6, 'PRESENT', 'حاضرا · 6', 'تقضي أياماً بدون «احتفال» روحي في حياتك'),
  (6, 'PRESENT', 'حاضرا · 7', 'تشارك في صلاة جماعية أو قداس بقلب حاضر'),
  (6, 'PRESENT', 'حاضرا · 8', 'تضع قراراً روحياً (صلاة، سجود، قراءة) وتلتزم به'),
  (6, 'PRESENT', 'حاضرا · 9', 'تشارك في تسبحة أو ألحان في الكنيسة'),
  (6, 'PRESENT', 'حاضرا · 10', 'تجد نفسك بعد النجاح أمام اختبار جديد للاستمرار');

update public.cards card
set body = seed.body,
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
  and card.title = seed.title;

insert into public.cards
  (story_id, stage_id, category_id, title, body, card_type, difficulty, is_distractor, active)
select story.id, stage.id, category.id, seed.title, seed.body, 'information', 'medium', false, true
from seed_cards seed
join public.stories story on story.slug = 'nahumia'
join public.story_stages stage on stage.story_id = story.id and stage.stage_number = seed.stage_number
join public.card_categories category on category.code = seed.category_code
where not exists (
  select 1 from public.cards existing
  where existing.story_id = story.id
    and existing.stage_id = stage.id
    and existing.title = seed.title
);

commit;

-- ---------------------------------------------------------------------------
-- Verification (run after the commit; all four rows must be non-zero/empty):
--
--   select (select count(*) from public.story_stages s join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as stages,
--          (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia') as cards,
--          (select count(*) from public.stage_category_limits l join public.story_stages s on s.id = l.stage_id join public.stories t on t.id = s.story_id where t.slug = 'nahumia') as limits,
--          (select count(*) from public.cards c join public.stories t on t.id = c.story_id where t.slug = 'nahumia' and c.category_id is null) as cards_without_category;
--
-- Expected: 6 stages, 240 cards, 24 limits, 0 cards_without_category.
-- Per-stage distribution:  select s.stage_number, cat.code, count(*), l.required_count, l.max_count
--   from public.cards c join public.story_stages s on s.id = c.stage_id
--   join public.stories t on t.id = c.story_id and t.slug = 'nahumia'
--   join public.card_categories cat on cat.id = c.category_id
--   join public.stage_category_limits l on l.stage_id = s.id and l.category_id = c.category_id
--   group by s.stage_number, cat.code, l.required_count, l.max_count order by 1, 2;
-- ---------------------------------------------------------------------------
