// SQL fix 2 (20261216120000): gameplay functions respect the room's status.
// Runs the real SQL functions on a local PostgreSQL 16; skipped (and says so)
// where the PostgreSQL 16 binaries are not installed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without type declarations
import { gameplayDbAvailable, startGameplayDb } from "./lib/sql-gameplay-harness.mjs";

const available = gameplayDbAvailable();
if (!available) console.warn("[sql-room-status] PostgreSQL 16 not installed: SQL gameplay tests skipped");

describe.skipIf(!available)("room status guards (SQL fix 2)", () => {
  let db: any;
  beforeAll(async () => {
    db = await startGameplayDb();
  }, 180_000);
  afterAll(async () => {
    await db?.close();
  });

  const roomStatus = async (roomId: number) => (await db.one("select status from public.game_rooms where id = $1", [roomId])).status;
  const setRoomStatus = (roomId: number, status: string) =>
    db.q("update public.game_rooms set status = $2 where id = $1", [roomId, status]);
  const claimStatus = async (claimId: number) => (await db.one("select status from public.card_claims where id = $1", [claimId])).status;
  const ledgerCount = async (sessionId: number) =>
    Number((await db.one("select count(*)::int as n from public.score_ledger where session_id = $1", [sessionId])).n);

  async function startedGame(teams = [{ players: ["a"] }, { players: ["b"] }], stages = [{ cards: 2 }]) {
    const story = await db.makeStory(stages);
    const room = await db.makeRoom({ storyId: story.storyId, teams });
    const session = await db.activate(room.roomId);
    return { story, room, session };
  }

  describe("sq_activate_room", () => {
    for (const status of ["closed", "completed", "paused", "draft"]) {
      it(`refuses a ${status} room and changes nothing`, async () => {
        const story = await db.makeStory([{ cards: 1 }]);
        const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }] });
        await setRoomStatus(room.roomId, status);
        await db.q("update public.room_players set status = 'offline' where room_id = $1", [room.roomId]);

        await expect(db.activate(room.roomId)).rejects.toThrow(/ROOM_NOT_STARTABLE/);
        expect(await roomStatus(room.roomId)).toBe(status);
        const players = await db.q("select status from public.room_players where room_id = $1", [room.roomId]);
        expect(players.map((row: { status: string }) => row.status)).toEqual(["offline"]);
        const sessions = await db.one("select count(*)::int as n from public.game_sessions where room_id = $1", [room.roomId]);
        expect(Number(sessions.n)).toBe(0);
      });
    }

    it("starts open, lobby and countdown rooms as before", async () => {
      for (const status of ["open", "lobby", "countdown"]) {
        const story = await db.makeStory([{ cards: 1 }]);
        const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }] });
        await setRoomStatus(room.roomId, status);
        expect(await db.activate(room.roomId)).toBeGreaterThan(0);
        expect(await roomStatus(room.roomId)).toBe("active");
      }
    });

    it("a second call for an active room returns the same session and changes nothing", async () => {
      const { room, session } = await startedGame();
      const offline = room.teams[1].players[0];
      await db.q("update public.room_players set status = 'offline' where id = $1", [offline.id]);
      const progressBefore = await db.q("select id, status from public.team_stage_progress where session_id = $1 order by id", [session]);

      const again = await db.one("select public.sq_activate_room($1::bigint, $2::uuid) as result", [room.roomId, db.hostId]);
      expect(Number(again.result.sessionId)).toBe(session);
      expect(again.result.alreadyActive).toBe(true);
      expect((await db.one("select status from public.room_players where id = $1", [offline.id])).status).toBe("offline");
      expect(await db.q("select id, status from public.team_stage_progress where session_id = $1 order by id", [session])).toEqual(
        progressBefore
      );
    });
  });

  describe("placing a card", () => {
    for (const status of ["paused", "closed", "completed"]) {
      it(`is refused while the room is ${status}; the card stays in the hand and nothing scores`, async () => {
        const { story, room, session } = await startedGame();
        const player = room.teams[0].players[0];
        const claim = await db.hold(session, room.teams[0].id, player, story.stages[0].cards[0]);
        await setRoomStatus(room.roomId, status);

        await expect(db.place(claim, player)).rejects.toThrow(/GAME_NOT_ACTIVE/);
        expect(await claimStatus(claim)).toBe("claimed");
        expect(await ledgerCount(session)).toBe(0);
        expect(Number((await db.one("select individual_score from public.room_players where id = $1", [player.id])).individual_score)).toBe(0);
        expect(await roomStatus(room.roomId)).toBe(status);
      });
    }

    it("a wrong answer is refused the same way while paused", async () => {
      const { story, room, session } = await startedGame();
      const player = room.teams[0].players[0];
      const claim = await db.hold(session, room.teams[0].id, player, story.stages[0].cards[0]);
      await setRoomStatus(room.roomId, "paused");
      await expect(
        db.q("select public.sq_resolve_claim($1::bigint, $2::bigint, $3, false, null)", [claim, player.id, player.hash])
      ).rejects.toThrow(/GAME_NOT_ACTIVE/);
      expect(await ledgerCount(session)).toBe(0);
    });

    it("works again once the host resumes", async () => {
      const { story, room, session } = await startedGame();
      const player = room.teams[0].players[0];
      const claim = await db.hold(session, room.teams[0].id, player, story.stages[0].cards[0]);
      await setRoomStatus(room.roomId, "paused");
      await expect(db.place(claim, player)).rejects.toThrow(/GAME_NOT_ACTIVE/);
      await setRoomStatus(room.roomId, "active");
      const result = await db.place(claim, player);
      expect(result.accepted).toBe(true);
      expect(await claimStatus(claim)).toBe("placed");
    });

    it("a replay of a card already placed is still answered while paused", async () => {
      const { story, room, session } = await startedGame();
      const player = room.teams[0].players[0];
      const claim = await db.hold(session, room.teams[0].id, player, story.stages[0].cards[0]);
      await db.place(claim, player);
      await setRoomStatus(room.roomId, "paused");
      const replay = await db.place(claim, player);
      expect(replay.alreadyProcessed).toBe(true);
      expect(await ledgerCount(session)).toBe(1);
    });

    it("the last card cannot turn a closed room into a completed one", async () => {
      const { story, room, session } = await startedGame([{ players: ["a"] }], [{ cards: 1 }]);
      const player = room.teams[0].players[0];
      const claim = await db.hold(session, room.teams[0].id, player, story.stages[0].cards[0]);
      await setRoomStatus(room.roomId, "closed");
      await expect(db.place(claim, player)).rejects.toThrow(/GAME_NOT_ACTIVE/);
      expect(await roomStatus(room.roomId)).toBe("closed");
      expect((await db.one("select status from public.game_sessions where id = $1", [session])).status).toBe("active");
    });
  });

  describe("end of game, now decided by the wrapper only", () => {
    it("still ends the game when every team finishes, with one story_completion row per player", async () => {
      const { story, room, session } = await startedGame([{ players: ["a", "a2"] }, { players: ["b"] }], [{ cards: 1 }, { cards: 1 }]);
      for (const team of room.teams) for (const stage of story.stages) await db.play(session, team.id, team.players[0], stage.cards[0]);
      expect(await roomStatus(room.roomId)).toBe("completed");
      const rows = await db.one(
        "select count(*)::int as n, count(distinct player_id)::int as players from public.score_ledger where session_id = $1 and event_type = 'story_completion'",
        [session]
      );
      expect(Number(rows.n)).toBe(3);
      expect(Number(rows.players)).toBe(3);
    });

    it("two teams placing their last card at the same moment end the game exactly once", async () => {
      for (let round = 0; round < 5; round += 1) {
        // A card is in one hand at a time, so each team first places the card
        // the other one will finish with.
        const { story, room, session } = await startedGame([{ players: ["a"] }, { players: ["b"] }], [{ cards: 2 }]);
        const [first, second] = story.stages[0].cards;
        const [teamA, teamB] = room.teams;
        await db.play(session, teamA.id, teamA.players[0], first);
        await db.play(session, teamB.id, teamB.players[0], second);
        const claims = [
          await db.hold(session, teamA.id, teamA.players[0], second),
          await db.hold(session, teamB.id, teamB.players[0], first),
        ];
        const results = await Promise.all(
          room.teams.map((team: { players: { id: number; hash: string }[] }, index: number) => db.place(claims[index], team.players[0]))
        );
        expect(results.every((result: { accepted: boolean }) => result.accepted)).toBe(true);
        expect(results.filter((result: { storyCompleted: boolean }) => result.storyCompleted)).toHaveLength(1);
        expect(await roomStatus(room.roomId)).toBe("completed");
        const rows = await db.one(
          "select count(*)::int as n from public.score_ledger where session_id = $1 and event_type = 'story_completion'",
          [session]
        );
        expect(Number(rows.n)).toBe(2);
      }
    });
  });

  it("is repeatable: applying the migration again changes nothing, and grants stay Worker-only", async () => {
    const fs = await import("node:fs/promises");
    const sql = await fs.readFile("supabase/migrations/20261216120000_room_status_guards.sql", "utf8");
    await db.q(sql);
    await db.q(sql);
    const grants = await db.one(`
      select count(*)::int as n,
             bool_and(not has_function_privilege('anon', p.oid, 'execute')
                  and not has_function_privilege('authenticated', p.oid, 'execute')
                  and has_function_privilege('service_role', p.oid, 'execute')) as ok
      from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('sq_activate_room', 'sq_resolve_claim', 'sq_resolve_claim_team')`);
    expect(Number(grants.n)).toBe(3);
    expect(grants.ok).toBe(true);
  });
});
