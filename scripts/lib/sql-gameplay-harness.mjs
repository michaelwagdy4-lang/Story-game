// A real PostgreSQL 16 database with every migration applied, for testing the
// game's SQL functions directly: several connections, so concurrent calls
// really run at the same time (PGlite runs one query at a time).
//
// Local only. Nothing here reaches Supabase: the server is a throwaway one
// in a temporary directory (scripts/lib/local-postgres.mjs).

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { postgresAvailable, startLocalPostgres } from "./local-postgres.mjs";
import { SUPABASE_STUBS } from "./local-supabase.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");

/**
 * True when the SQL gameplay tests can run. Where STORYQUEST_REQUIRE_PG=1
 * (CI), missing PostgreSQL 16 binaries are an error instead of a skip.
 */
export function gameplayDbAvailable() {
  const available = postgresAvailable();
  if (!available && process.env.STORYQUEST_REQUIRE_PG === "1") {
    throw new Error("STORYQUEST_REQUIRE_PG=1 but the PostgreSQL 16 server binaries are not installed");
  }
  return available;
}

export { postgresAvailable };

/** Starts PostgreSQL 16 and applies the Supabase stubs and every migration. */
export async function startGameplayDb({ poolSize = 8 } = {}) {
  const pg = await startLocalPostgres({ poolSize, maxConnections: poolSize + 10 });
  await pg.exec(SUPABASE_STUBS);
  await pg.exec("create publication supabase_realtime").catch(() => undefined);
  const files = (await readdir(MIGRATIONS)).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) await pg.exec(await readFile(path.join(MIGRATIONS, file), "utf8"));

  const q = async (sql, params = []) => (await pg.query(sql, params)).rows;
  const one = async (sql, params = []) => (await q(sql, params))[0];
  let counter = 0;
  const unique = prefix => `${prefix}${++counter}${Math.random().toString(36).slice(2, 6)}`;

  const host = await one(
    `insert into auth.users (email, raw_user_meta_data) values ($1, '{"full_name":"Host"}') returning id`,
    [`${unique("host")}@example.test`]
  );
  await q(`update public.profiles set role = 'game_host' where id = $1`, [host.id]);

  /**
   * A published story. stages: [{ cards: n | [{ category }], limits?: [{ category, required, max }],
   * mode?: 'exact' | 'maximum' }]. Returns { storyId, stages: [{ id, cards: [cardId] }] }.
   */
  async function makeStory(stages) {
    const story = await one(
      `insert into public.stories (slug, title, created_by) values ($1, 'Story', $2) returning id`,
      [unique("story-"), host.id]
    );
    const made = [];
    for (const [index, stage] of stages.entries()) {
      const row = await one(
        `insert into public.story_stages (story_id, stage_number, title) values ($1, $2, $3) returning id`,
        [story.id, index + 1, `Stage ${index + 1}`]
      );
      if (stage.mode) await q(`update public.story_stages set completion_mode = $2 where id = $1`, [row.id, stage.mode]);
      const specs = Array.isArray(stage.cards) ? stage.cards : Array.from({ length: stage.cards }, () => ({}));
      const cards = [];
      for (const [cardIndex, spec] of specs.entries()) {
        const card = await one(
          `insert into public.cards (story_id, stage_id, title, body, category_id)
           values ($1, $2, $3, 'Body', $4) returning id`,
          [story.id, row.id, `S${index + 1} card ${cardIndex + 1}`, spec.category ?? 2]
        );
        cards.push(card.id);
      }
      for (const limit of stage.limits ?? []) {
        await q(
          `insert into public.stage_category_limits (stage_id, category_id, required_count, max_count)
           values ($1, $2, $3, $4)`,
          [row.id, limit.category, limit.required, limit.max ?? limit.required]
        );
      }
      made.push({ id: row.id, cards });
    }
    await q(`update public.stories set status = 'published' where id = $1`, [story.id]);
    return { storyId: story.id, stages: made };
  }

  /**
   * A lobby room. teams: [{ players: ['name', ...], stage?: stageId }].
   * Returns { roomId, code, teams: [{ id, players: [{ id, hash, name }] }] }.
   */
  async function makeRoom({ storyId, teams, playMode = "teams", correctPoints = 1, wrongPenalty = 1, completionBonus = 10 }) {
    const code = unique("R").toUpperCase().slice(0, 12);
    const room = await one(
      `insert into public.game_rooms
         (code, name, story_id, host_id, status, team_count, players_per_team, max_players,
          correct_points, wrong_penalty, completion_bonus, play_mode)
       values ($1, 'Room', $2, $3, 'lobby', $4, 8, 40, $5, $6, $7, $8) returning id`,
      [code, storyId, host.id, Math.max(2, teams.length), correctPoints, wrongPenalty, completionBonus, playMode]
    );
    const made = [];
    for (const [index, team] of teams.entries()) {
      const row = await one(
        `insert into public.room_teams (room_id, name, color, max_players, assigned_stage_id)
         values ($1, $2, 'gold', 8, $3) returning id`,
        [room.id, `Team ${index + 1}`, team.stage ?? null]
      );
      const players = [];
      for (const name of team.players) {
        const hash = unique(`hash-${name}-`);
        const player = await one(
          `insert into public.room_players (room_id, team_id, display_name, guest_session_hash)
           values ($1, $2, $3, $4) returning id`,
          [room.id, row.id, name, hash]
        );
        players.push({ id: player.id, hash, name });
      }
      made.push({ id: row.id, players });
    }
    return { roomId: room.id, code, teams: made };
  }

  /** Starts the game as its host; returns the session id. */
  async function activate(roomId) {
    const row = await one(`select public.sq_activate_room($1::bigint, $2::uuid) as result`, [roomId, host.id]);
    return Number(row.result.sessionId);
  }

  /** Puts a specific card in a player's hand, as sq_draw_card would. */
  async function hold(sessionId, teamId, player, cardId) {
    const row = await one(
      `insert into public.card_claims
         (session_id, card_id, team_id, player_id, status, active_card_key, active_team_key)
       values ($1, $2, $3, $4, 'claimed', $5, $6) returning id`,
      [sessionId, cardId, teamId, player.id, `${sessionId}:${cardId}`, `${sessionId}:${player.id}`]
    );
    return row.id;
  }

  /** Places a held card through the public entry point (sq_place_card). */
  async function place(claimId, player, idempotencyKey = null) {
    const row = await one(`select public.sq_place_card($1::bigint, $2::bigint, $3, $4) as result`, [
      claimId,
      player.id,
      player.hash,
      idempotencyKey,
    ]);
    return row.result;
  }

  /** Holds then places a card in one step. */
  async function play(sessionId, teamId, player, cardId) {
    return place(await hold(sessionId, teamId, player, cardId), player);
  }

  return { pool: pg.pool, q, one, hostId: host.id, makeStory, makeRoom, activate, hold, place, play, close: () => pg.close() };
}
