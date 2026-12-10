-- Saving a stage's puzzle layout without erasing game history.
--
-- content.savePuzzleConfig used to DELETE every piece of the stage and insert
-- a new grid. team_puzzle_discoveries.piece_id is `on delete cascade`, so that
-- erased the discovered pieces of every game ever played on the stage, and of
-- a game still running on it. It also ran as separate, unchecked requests.
--
-- sq_replace_stage_puzzle does the same job in one transaction, the way
-- sq_sync_stage_puzzle already reshapes pieces:
--   * refuses (STAGE_IN_PLAY) while a game of the story is running, the rule
--     sq_sync_stage_puzzle uses ("a running game keeps the board it started
--     with");
--   * retires the current pieces (parked out of the unique keys) instead of
--     deleting them, so finished games keep their history;
--   * upserts the config and inserts the new pieces.
--
-- Backward compatible: a new function only. The Worker falls back to its old
-- path (now with the in-play check) until this is applied.
--
-- Rollback: drop function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb);

create or replace function public.sq_replace_stage_puzzle(
  p_stage_id bigint,
  p_config jsonb,
  p_pieces jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_story_id bigint;
  v_count integer;
begin
  select story_id into v_story_id from public.story_stages where id = p_stage_id;
  if not found then
    perform public.sq_raise('STAGE_NOT_FOUND', 'Stage not found');
  end if;

  -- The same lock sq_sync_stage_puzzle takes.
  perform pg_advisory_xact_lock(hashtext('sq:puzzle:' || p_stage_id::text));

  if exists (
    select 1 from public.game_sessions s
    join public.game_rooms r on r.id = s.room_id
    where s.status = 'active'
      and r.story_id = v_story_id
      and r.status in ('active', 'paused', 'countdown')
  ) then
    perform public.sq_raise('STAGE_IN_PLAY', 'A game of this story is running; change the puzzle after it ends');
  end if;

  insert into public.stage_puzzle_configs
    (stage_id, puzzle_type, grid_rows, grid_columns, total_pieces, reveal_strategy, difficulty,
     aspect_ratio, focal_point_x, focal_point_y)
  values (
    p_stage_id,
    coalesce(p_config ->> 'puzzle_type', 'grid')::public.puzzle_type,
    (p_config ->> 'grid_rows')::integer,
    (p_config ->> 'grid_columns')::integer,
    (p_config ->> 'total_pieces')::integer,
    coalesce(p_config ->> 'reveal_strategy', 'one_per_correct_card')::public.reveal_strategy,
    coalesce(p_config ->> 'difficulty', 'medium')::public.difficulty,
    coalesce(p_config ->> 'aspect_ratio', '16:9'),
    coalesce((p_config ->> 'focal_point_x')::integer, 50),
    coalesce((p_config ->> 'focal_point_y')::integer, 50)
  )
  on conflict (stage_id) do update
    set puzzle_type = excluded.puzzle_type,
        grid_rows = excluded.grid_rows,
        grid_columns = excluded.grid_columns,
        total_pieces = excluded.total_pieces,
        reveal_strategy = excluded.reveal_strategy,
        difficulty = excluded.difficulty,
        aspect_ratio = excluded.aspect_ratio,
        focal_point_x = excluded.focal_point_x,
        focal_point_y = excluded.focal_point_y,
        updated_at = now();

  -- Retire, never delete: discoveries of past games point at these pieces.
  update public.puzzle_pieces
    set retired_at = now(),
        piece_index = -id::integer, row_index = -id::integer, column_index = -id::integer
    where stage_id = p_stage_id and retired_at is null;

  insert into public.puzzle_pieces
    (stage_id, piece_index, row_index, column_index, x_percent, y_percent, width_percent, height_percent)
  select p_stage_id,
         (piece ->> 'piece_index')::integer,
         (piece ->> 'row_index')::integer,
         (piece ->> 'column_index')::integer,
         (piece ->> 'x_percent')::numeric,
         (piece ->> 'y_percent')::numeric,
         (piece ->> 'width_percent')::numeric,
         (piece ->> 'height_percent')::numeric
  from jsonb_array_elements(coalesce(p_pieces, '[]'::jsonb)) piece;
  get diagnostics v_count = row_count;

  return v_count;
end;
$$;

revoke all on function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb) from public;
grant execute on function public.sq_replace_stage_puzzle(bigint, jsonb, jsonb) to service_role;
