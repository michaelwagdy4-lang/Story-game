// SQL fix 1 (20261215120000): empty or abandoned teams never keep a game
// running. Runs the real SQL functions on a local PostgreSQL 16; skipped
// (and says so) where the PostgreSQL 16 binaries are not installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without type declarations
import { gameplayDbAvailable, startGameplayDb } from "./lib/sql-gameplay-harness.mjs";

const available = gameplayDbAvailable();
if (!available) console.warn("[sql-empty-teams] PostgreSQL 16 not installed: SQL gameplay tests skipped");

describe.skipIf(!available)("empty and abandoned teams (SQL fix 1)", () => {
  let db: any;
  beforeAll(async () => {
    db = await startGameplayDb();
  }, 180_000);
  afterAll(async () => {
    await db?.close();
  });

  async function finishAll(sessionId: number, team: { id: number; players: { id: number }[] }, stages: { cards: number[] }[]) {
    let last;
    for (const stage of stages) for (const card of stage.cards) last = await db.play(sessionId, team.id, team.players[0], card);
    return last;
  }
  const roomStatus = async (roomId: number) => (await db.one("select status from public.game_rooms where id = $1", [roomId])).status;

  it("a team nobody joined is not waited for: the game ends when the playing teams finish", async () => {
    const story = await db.makeStory([{ cards: 2 }, { cards: 1 }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }, { players: ["b"] }, { players: [] }] });
    const session = await db.activate(room.roomId);

    const seeded = await db.q("select distinct team_id from public.team_stage_progress where session_id = $1 order by 1", [session]);
    // Activation is unchanged: the empty team still gets its progress rows.
    expect(seeded.map((row: { team_id: number }) => Number(row.team_id))).toEqual(room.teams.map(team => team.id));

    await finishAll(session, room.teams[0], story.stages);
    expect(await roomStatus(room.roomId)).toBe("active");
    const result = await finishAll(session, room.teams[1], story.stages);
    expect(result.storyCompleted).toBe(true);
    expect(await roomStatus(room.roomId)).toBe("completed");
    expect((await db.one("select status from public.game_sessions where id = $1", [session])).status).toBe("completed");
  });

  it("a team whose players were all removed during the game is not waited for", async () => {
    const story = await db.makeStory([{ cards: 1 }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }, { players: ["b", "c"] }] });
    const session = await db.activate(room.roomId);
    await db.q("update public.room_players set status = 'removed' where team_id = $1", [room.teams[1].id]);

    const result = await finishAll(session, room.teams[0], story.stages);
    expect(result.storyCompleted).toBe(true);
    expect(await roomStatus(room.roomId)).toBe("completed");
  });

  it("a team that still has one player is waited for", async () => {
    const story = await db.makeStory([{ cards: 1 }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }, { players: ["b", "c"] }] });
    const session = await db.activate(room.roomId);
    await db.q("update public.room_players set status = 'removed' where id = $1", [room.teams[1].players[0].id]);

    await finishAll(session, room.teams[0], story.stages);
    expect(await roomStatus(room.roomId)).toBe("active");
  });

  it("stage rooms: an emptied group does not count as still playing for the finish bonus", async () => {
    const story = await db.makeStory([{ cards: 1 }, { cards: 1 }, { cards: 1 }]);
    const room = await db.makeRoom({
      storyId: story.storyId,
      playMode: "stages",
      teams: [
        { players: ["a"], stage: story.stages[0].id },
        { players: ["b"], stage: story.stages[1].id },
        { players: ["c"], stage: story.stages[2].id },
      ],
    });
    const session = await db.activate(room.roomId);
    // Group 3 is emptied; group 2 still plays.
    await db.q("update public.room_players set status = 'removed' where team_id = $1", [room.teams[2].id]);
    await db.play(session, room.teams[0].id, room.teams[0].players[0], story.stages[0].cards[0]);

    const bonus = await db.one(
      "select points_delta from public.score_ledger where session_id = $1 and event_type = 'finish_bonus' and team_id = $2",
      [session, room.teams[0].id]
    );
    expect(Number(bonus.points_delta)).toBe(1);

    const last = await db.play(session, room.teams[1].id, room.teams[1].players[0], story.stages[1].cards[0]);
    expect(last.storyCompleted).toBe(true);
  });

  it("is repeatable: applying the migration again changes nothing", async () => {
    const fs = await import("node:fs/promises");
    const sql = await fs.readFile("supabase/migrations/20261215120000_empty_teams_do_not_block_game_end.sql", "utf8");
    await db.q(sql);
    await db.q(sql);
    const grants = await db.one(`
      select bool_and(not has_function_privilege('anon', p.oid, 'execute')
                  and not has_function_privilege('authenticated', p.oid, 'execute')
                  and has_function_privilege('service_role', p.oid, 'execute')) as ok
      from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('sq_activate_room', 'sq_resolve_claim', 'sq_award_finish_bonus')`);
    expect(grants.ok).toBe(true);
  });
});
