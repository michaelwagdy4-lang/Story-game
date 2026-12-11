// SQL fix 4 (20261218120000): a wrong card's ledger row records the points
// actually taken, so a player's ledger always adds up to their score.
// Runs the real SQL functions on a local PostgreSQL 16.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without type declarations
import { gameplayDbAvailable, startGameplayDb } from "./lib/sql-gameplay-harness.mjs";

const available = gameplayDbAvailable();
if (!available) console.warn("[sql-wrong-card-ledger] PostgreSQL 16 not installed: SQL gameplay tests skipped");

describe.skipIf(!available)("wrong-card ledger matches the score (SQL fix 4)", () => {
  let db: any;
  beforeAll(async () => {
    db = await startGameplayDb();
  }, 180_000);
  afterAll(async () => {
    await db?.close();
  });

  async function game({ wrongPenalty = 3, correctPoints = 2 } = {}) {
    const story = await db.makeStory([{ cards: 4 }, { cards: 1 }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a", "b"] }], wrongPenalty, correctPoints });
    const session = await db.activate(room.roomId);
    return { story, room, session, team: room.teams[0], player: room.teams[0].players[0] };
  }
  const wrong = async (session: number, teamId: number, player: { id: number; hash: string }, cardId: number) => {
    const claim = await db.hold(session, teamId, player, cardId);
    const row = await db.one("select public.sq_resolve_claim($1::bigint, $2::bigint, $3, false, null) as result", [
      claim,
      player.id,
      player.hash,
    ]);
    return { claim, result: row.result };
  };
  const score = async (playerId: number) =>
    Number((await db.one("select individual_score from public.room_players where id = $1", [playerId])).individual_score);
  const ledgerSum = async (playerId: number) =>
    Number((await db.one("select coalesce(sum(points_delta), 0)::int as n from public.score_ledger where player_id = $1", [playerId])).n);

  it("a player at 0 loses nothing, and the ledger says 0 (with the nominal penalty in metadata)", async () => {
    const g = await game();
    const { claim, result } = await wrong(g.session, g.team.id, g.player, g.story.stages[0].cards[0]);
    expect(result.score).toBe(0);
    const row = await db.one("select points_delta, metadata from public.score_ledger where idempotency_key = $1", [`wrong-card:${claim}`]);
    expect(Number(row.points_delta)).toBe(0);
    expect(row.metadata).toEqual({ penalty: 3, applied: 0 });
    expect(await ledgerSum(g.player.id)).toBe(await score(g.player.id));
  });

  it("a penalty larger than the score takes only the score", async () => {
    const g = await game();
    await db.play(g.session, g.team.id, g.player, g.story.stages[0].cards[0]); // +2
    const { claim, result } = await wrong(g.session, g.team.id, g.player, g.story.stages[0].cards[1]);
    expect(result.score).toBe(0);
    const row = await db.one("select points_delta, metadata from public.score_ledger where idempotency_key = $1", [`wrong-card:${claim}`]);
    expect(Number(row.points_delta)).toBe(-2);
    expect(row.metadata).toEqual({ penalty: 3, applied: 2 });
    expect(await ledgerSum(g.player.id)).toBe(0);
  });

  it("a penalty the score can cover is taken in full, as before", async () => {
    const g = await game({ wrongPenalty: 1, correctPoints: 2 });
    await db.play(g.session, g.team.id, g.player, g.story.stages[0].cards[0]); // +2
    const { result } = await wrong(g.session, g.team.id, g.player, g.story.stages[0].cards[1]);
    expect(result.score).toBe(1);
    expect(await ledgerSum(g.player.id)).toBe(1);
  });

  it("the wrong answer is still recorded once: counters, row and replay", async () => {
    const g = await game();
    const { claim } = await wrong(g.session, g.team.id, g.player, g.story.stages[0].cards[0]);
    const progress = await db.one(
      "select wrong_cards from public.team_stage_progress where session_id = $1 and team_id = $2 and status = 'playing'",
      [g.session, g.team.id]
    );
    expect(Number(progress.wrong_cards)).toBe(1);
    // Replaying the same claim neither writes a second row nor counts again.
    await expect(
      db.q("select public.sq_resolve_claim($1::bigint, $2::bigint, $3, false, null)", [claim, g.player.id, g.player.hash])
    ).rejects.toThrow(/CLAIM_RESOLVED/);
    const rows = await db.one("select count(*)::int as n from public.score_ledger where event_type = 'wrong_card' and session_id = $1", [g.session]);
    expect(Number(rows.n)).toBe(1);
  });

  it("teammates answering wrong at the same moment each lose only what they have", async () => {
    const g = await game({ wrongPenalty: 2, correctPoints: 3 });
    const cards = g.story.stages[0].cards;
    const [a, b] = g.team.players;
    await db.play(g.session, g.team.id, a, cards[0]); // a: 3
    await db.play(g.session, g.team.id, b, cards[1]); // b: 3
    const claims = [await db.hold(g.session, g.team.id, a, cards[2]), await db.hold(g.session, g.team.id, b, cards[3])];
    await Promise.all(
      [a, b].map((player: { id: number; hash: string }, index: number) =>
        db.q("select public.sq_resolve_claim($1::bigint, $2::bigint, $3, false, null)", [claims[index], player.id, player.hash])
      )
    );
    for (const player of [a, b]) {
      expect(await score(player.id)).toBe(1);
      expect(await ledgerSum(player.id)).toBe(1);
    }
  });

  it("over a whole game, every player's ledger adds up to their score", async () => {
    const g = await game({ wrongPenalty: 2, correctPoints: 1 });
    const [a, b] = g.team.players;
    const cards = g.story.stages[0].cards;
    await wrong(g.session, g.team.id, a, cards[0]);
    await db.play(g.session, g.team.id, a, cards[0]);
    await wrong(g.session, g.team.id, b, cards[1]);
    await wrong(g.session, g.team.id, a, cards[1]);
    for (const card of cards.slice(1)) await db.play(g.session, g.team.id, b, card); // completes stage 1 (+bonus)
    await wrong(g.session, g.team.id, a, g.story.stages[1].cards[0]);
    const mismatches = await db.q(
      `select player.id from public.room_players player
        where player.room_id = $1
          and player.individual_score <> coalesce((select sum(points_delta) from public.score_ledger l where l.player_id = player.id), 0)`,
      [g.room.roomId]
    );
    expect(mismatches).toEqual([]);
  });

  it("is repeatable: applying the migration again changes nothing, and grants stay Worker-only", async () => {
    const fs = await import("node:fs/promises");
    const sql = await fs.readFile("supabase/migrations/20261218120000_wrong_card_ledger_matches_score.sql", "utf8");
    await db.q(sql);
    await db.q(sql);
    const grants = await db.one(`
      select not has_function_privilege('anon', p.oid, 'execute')
         and not has_function_privilege('authenticated', p.oid, 'execute')
         and has_function_privilege('service_role', p.oid, 'execute') as ok
      from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = 'sq_resolve_claim_team'`);
    expect(grants.ok).toBe(true);
  });
});
