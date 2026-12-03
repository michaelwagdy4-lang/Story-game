-- Story missions, chapters and discoveries.
--
-- A story gets a mission and an ending; a stage becomes a chapter with an
-- objective and a discovery that is revealed when the team completes it.
--
--   stories.mission_brief     the opening: the mystery and the team's mission
--   stories.final_objective   what the team is ultimately trying to achieve
--   stories.conclusion_text   the ending, shown once a team finishes the story
--   stories.learning_summary  what the players learned, shown with the ending
--   story_stages.chapter_intro    shown when a team enters the chapter
--   story_stages.objective        the chapter's mission, shown while playing
--   story_stages.discovery_title  what completing the picture uncovers
--   story_stages.discovery_text   its story, revealed only after completion
--
-- Every field is optional: a story without them plays exactly as before.
-- The Worker never sends the conclusion or a discovery to a player before
-- their team has earned it.
--
-- Additive and backward compatible; no data changes.
--
-- Rollback:
--   alter table public.stories drop column if exists mission_brief,
--     drop column if exists final_objective, drop column if exists conclusion_text,
--     drop column if exists learning_summary;
--   alter table public.story_stages drop column if exists chapter_intro,
--     drop column if exists objective, drop column if exists discovery_title,
--     drop column if exists discovery_text;

alter table public.stories
  add column if not exists mission_brief text,
  add column if not exists final_objective text,
  add column if not exists conclusion_text text,
  add column if not exists learning_summary text;

alter table public.story_stages
  add column if not exists chapter_intro text,
  add column if not exists objective text,
  add column if not exists discovery_title varchar(220),
  add column if not exists discovery_text text;
