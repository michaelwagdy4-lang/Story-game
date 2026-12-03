-- Independent player cards, shared team progress.
--
-- Every member of a team plays at the same time: each one draws, holds and
-- resolves their OWN card from the shared story-wide deck, while the team
-- shares its stage progress, puzzle, category counters and score.
--
-- 1. sq_draw_card: one active card per PLAYER (was: per team). The unique
--    `active_team_key` column now holds `session:S:player:P`, so the database
--    itself refuses a second active card for the same player; `active_card_key`
--    still refuses the same card for two players. Draws by teammates are
--    serialized by the team lock and the session lock (short critical
--    sections), so they never block each other for longer than one draw.
-- 2. Abandoned cards return to the deck: a removed player's cards, and the
--    cards of a player who has been disconnected for more than three minutes,
--    are released (no penalty) by the next draw in the room.
-- 3. sq_resolve_claim: only the player who drew a card can place it or answer
--    it. The scoring resolver itself is unchanged (renamed
--    sq_resolve_claim_team and wrapped).
-- 4. When a team's stage completes and it has no stage left to play, the
--    cards its other members still hold go back to the deck (and every held
--    card when the whole game completes).
--
-- Backward compatible: no table or column changes; existing rows keep working
-- (a card drawn before this migration keeps its old team key until it is
-- placed or returned).
--
-- Rollback:
--   drop function public.sq_resolve_claim(bigint, bigint, text, boolean, text);
--   alter function public.sq_resolve_claim_team(bigint, bigint, text, boolean, text)
--     rename to sq_resolve_claim;
--   re-run sq_draw_card from 20261209120000 and the grants at its end.

-- ---------------------------------------------------------------------------
-- 3. Ownership wrapper around the unchanged resolver.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'sq_resolve_claim_team'
  ) then
    alter function public.sq_resolve_claim(bigint, bigint, text, boolean, text)
      rename to sq_resolve_claim_team;
  end if;
end;
$$;

revoke all on function public.sq_resolve_claim_team(bigint, bigint, text, boolean, text) from public;
grant execute on function public.sq_resolve_claim_team(bigint, bigint, text, boolean, text) to service_role;

create or replace function public.sq_resolve_claim(
  p_claim_id bigint,
  p_player_id bigint,
  p_guest_session_hash text,
  p_correct boolean,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim public.card_claims%rowtype;
  v_result jsonb;
begin
  select * into v_claim from public.card_claims where id = p_claim_id;
  if found and v_claim.player_id is distinct from p_player_id then
    perform public.sq_raise('CLAIM_FORBIDDEN', 'This card belongs to another player');
  end if;

  v_result := public.sq_resolve_claim_team(
    p_claim_id, p_player_id, p_guest_session_hash, p_correct, p_idempotency_key
  );

  -- The team finished its last stage: its members' other cards are moot.
  if coalesce((v_result ->> 'completed')::boolean, false)
     and not exists (
       select 1 from public.team_stage_progress
       where session_id = v_claim.session_id and team_id = v_claim.team_id and status = 'playing'
     ) then
    update public.card_claims
      set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
      where session_id = v_claim.session_id
        and team_id = v_claim.team_id
        and status = 'claimed';
  end if;

  -- The whole game is over: nobody's card is in play any more.
  if coalesce((v_result ->> 'storyCompleted')::boolean, false) then
    update public.card_claims
      set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
      where session_id = v_claim.session_id
        and status = 'claimed';
  end if;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1 and 2. Draw (20261209120000): one active card per player, abandoned
-- cards released first.
-- ---------------------------------------------------------------------------
create or replace function public.sq_draw_card(
  p_code text,
  p_player_id bigint,
  p_guest_session_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.game_rooms%rowtype;
  v_player public.room_players%rowtype;
  v_session public.game_sessions%rowtype;
  v_progress public.team_stage_progress%rowtype;
  v_card public.cards%rowtype;
  v_claim_id bigint;
  v_stage_mode boolean;
begin
  select * into v_room from public.game_rooms where code = upper(btrim(p_code));
  if not found then
    perform public.sq_raise('ROOM_NOT_FOUND', 'Room not found');
  end if;
  if v_room.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;
  v_stage_mode := v_room.play_mode = 'stages';

  select * into v_player from public.room_players
  where id = p_player_id and room_id = v_room.id;
  if not found
     or v_player.guest_session_hash is distinct from p_guest_session_hash
     or v_player.status = 'removed' then
    perform public.sq_raise('INVALID_PLAYER_SESSION', 'Player session is invalid');
  end if;
  if v_player.team_id is null then
    perform public.sq_raise('NO_TEAM', 'You are not assigned to a team');
  end if;

  select * into v_session from public.game_sessions where room_id = v_room.id;
  if not found or v_session.status <> 'active' then
    perform public.sq_raise('GAME_NOT_ACTIVE', 'The game is not active');
  end if;

  -- One draw at a time per team (the resolver takes the same lock), then one
  -- draw at a time in the whole room: the deck is shared. Always this order.
  perform pg_advisory_xact_lock(hashtext('sq:team:' || v_player.team_id::text));
  perform pg_advisory_xact_lock(hashtext('sq:session:' || v_session.id::text));

  select * into v_progress from public.team_stage_progress
  where session_id = v_session.id and team_id = v_player.team_id and status = 'playing'
  order by stage_id asc
  limit 1;
  if not found then
    perform public.sq_raise('TEAM_COMPLETED', 'Your team has completed the story');
  end if;

  -- Abandoned cards go back to the deck before anyone draws: the cards of a
  -- removed player, and of a player disconnected for more than three minutes.
  update public.card_claims claim
    set status = 'returned', active_card_key = null, active_team_key = null, resolved_at = now()
  from public.room_players holder
  where claim.session_id = v_session.id
    and claim.status = 'claimed'
    and holder.id = claim.player_id
    and holder.id <> v_player.id
    and (
      holder.status = 'removed'
      or (holder.status = 'offline' and holder.last_seen_at < now() - interval '3 minutes')
    );

  -- One active card per PLAYER: teammates play side by side.
  if exists (
    select 1 from public.card_claims
    where session_id = v_session.id and player_id = v_player.id and status = 'claimed'
  ) then
    perform public.sq_raise('CLAIM_ACTIVE', 'Return or place your current card first');
  end if;

  select c.* into v_card
  from public.cards c
  where c.active
    and c.story_id = v_room.story_id
    -- Held by any team: out of everyone's reach until it is returned.
    and not exists (
      select 1 from public.card_claims held
      where held.session_id = v_session.id
        and held.card_id = c.id
        and held.status = 'claimed'
    )
    -- Placed: by this team in a 'teams' room (every team builds its own
    -- pictures), by anyone in a 'stages' room (the card found its stage).
    and not exists (
      select 1 from public.card_claims placed
      where placed.session_id = v_session.id
        and (v_stage_mode or placed.team_id = v_player.team_id)
        and placed.card_id = c.id
        and placed.status = 'placed'
    )
    -- A category this group's stage has filled leaves its library.
    and not (
      v_stage_mode
      and exists (
        select 1
        from public.stage_category_limits limits
        join public.story_stages stage on stage.id = limits.stage_id
        join public.game_stage_category_progress progress
          on progress.game_room_id = v_room.id
         and progress.team_id = v_player.team_id
         and progress.stage_id = limits.stage_id
         and progress.category_id = limits.category_id
        where limits.stage_id = v_progress.stage_id
          and limits.category_id = c.category_id
          and progress.accepted_count >= case
            when stage.completion_mode = 'exact' then limits.required_count
            else limits.max_count
          end
      )
    )
  order by random()
  limit 1;

  if not found then
    perform public.sq_raise('DECK_EMPTY', 'The deck is empty');
  end if;

  insert into public.card_claims
    (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
  values
    (v_session.id, v_card.id, v_player.team_id, v_player.id, 'claimed',
     'session:' || v_session.id || ':card:' || v_card.id,
     'session:' || v_session.id || ':player:' || v_player.id)
  returning id into v_claim_id;

  update public.room_players set last_seen_at = now() where id = v_player.id;

  return jsonb_build_object(
    'claimId', v_claim_id,
    'card', public.sq_public_card(v_card)
  );
end;
$$;

revoke all on function public.sq_draw_card(text, bigint, text) from public;
revoke all on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) from public;
grant execute on function public.sq_draw_card(text, bigint, text) to service_role;
grant execute on function public.sq_resolve_claim(bigint, bigint, text, boolean, text) to service_role;
