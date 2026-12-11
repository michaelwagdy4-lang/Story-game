// SQL fix 3 (20261217120000): a category stage completes only when its
// category targets are met, whatever the category of the card placed.
// Runs the real SQL functions on a local PostgreSQL 16.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without type declarations
import { gameplayDbAvailable, startGameplayDb } from "./lib/sql-gameplay-harness.mjs";

const available = gameplayDbAvailable();
if (!available) console.warn("[sql-category-stages] PostgreSQL 16 not installed: SQL gameplay tests skipped");

// Seeded categories: 1 = PRAYER, 2 = SITUATION, 3 = another category.
const PRAYER = 1;
const SITUATION = 2;
const OTHER = 3;

describe.skipIf(!available)("category stage completion (SQL fix 3)", () => {
  let db: any;
  beforeAll(async () => {
    db = await startGameplayDb();
  }, 180_000);
  afterAll(async () => {
    await db?.close();
  });

  const progress = async (session: number, team: number, stage: number) =>
    db.one(
      "select status, revealed_pieces, total_pieces from public.team_stage_progress where session_id = $1 and team_id = $2 and stage_id = $3",
      [session, team, stage]
    );
  const bonusRows = async (session: number) =>
    Number(
      (await db.one("select count(*)::int as n from public.score_ledger where session_id = $1 and event_type = 'stage_completion'", [session]))
        .n
    );

  /** Stage 1: PRAYER 2 required (max 2), SITUATION 2 required, three cards of a category without a target. Stage 2 follows. */
  async function categoryGame(limits = [
    { category: PRAYER, required: 2, max: 2 },
    { category: SITUATION, required: 2, max: 2 },
  ], mode?: string) {
    const story = await db.makeStory([
      {
        cards: [
          { category: PRAYER },
          { category: PRAYER },
          { category: PRAYER },
          { category: SITUATION },
          { category: SITUATION },
          { category: OTHER },
          { category: OTHER },
          { category: OTHER },
        ],
        limits,
        mode,
      },
      { cards: 1 },
    ]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }, { players: ["b"] }] });
    const session = await db.activate(room.roomId);
    const team = room.teams[0];
    const player = team.players[0];
    const cards = story.stages[0].cards;
    return {
      story,
      room,
      session,
      team,
      player,
      stage: story.stages[0].id,
      prayer: cards.slice(0, 3),
      situation: cards.slice(3, 5),
      other: cards.slice(5, 8),
    };
  }

  it("cards of a category without a target cannot complete the stage by revealing every piece", async () => {
    const game = await categoryGame();
    await db.play(game.session, game.team.id, game.player, game.prayer[0]);
    const before = await progress(game.session, game.team.id, game.stage);
    expect(Number(before.total_pieces)).toBe(4);

    for (const card of game.other) {
      const result = await db.play(game.session, game.team.id, game.player, card);
      expect(result.accepted).toBe(true);
      expect(result.completed).toBe(false);
    }
    const after = await progress(game.session, game.team.id, game.stage);
    expect(after.status).toBe("playing");
    expect(Number(after.revealed_pieces)).toBe(Number(before.revealed_pieces));
    expect(await bonusRows(game.session)).toBe(0);
  });

  it("an off-target card still scores like any correct card", async () => {
    const game = await categoryGame();
    await db.play(game.session, game.team.id, game.player, game.other[0]);
    const ledger = await db.one(
      "select count(*)::int as n, sum(points_delta)::int as points from public.score_ledger where session_id = $1 and event_type = 'correct_card'",
      [game.session]
    );
    expect(Number(ledger.n)).toBe(1);
    expect(Number(ledger.points)).toBe(1);
    const counters = await db.one(
      "select count(*)::int as n from public.game_stage_category_progress where game_room_id = $1",
      [game.room.roomId]
    );
    expect(Number(counters.n)).toBe(0);
  });

  it("maximum mode: once the limited cards revealed every piece, an off-target card does not complete the stage", async () => {
    const game = await categoryGame(
      [
        { category: PRAYER, required: 1, max: 3 },
        { category: SITUATION, required: 1, max: 1 },
      ],
      "maximum"
    );
    await db.play(game.session, game.team.id, game.player, game.prayer[0]);
    await db.play(game.session, game.team.id, game.player, game.prayer[1]);
    expect(Number((await progress(game.session, game.team.id, game.stage)).revealed_pieces)).toBe(2);

    const offTarget = await db.play(game.session, game.team.id, game.player, game.other[0]);
    expect(offTarget.completed).toBe(false);
    expect((await progress(game.session, game.team.id, game.stage)).status).toBe("playing");
  });

  it("the stage completes exactly when the last target is met, then the next stage opens", async () => {
    const game = await categoryGame();
    await db.play(game.session, game.team.id, game.player, game.other[0]);
    await db.play(game.session, game.team.id, game.player, game.prayer[0]);
    await db.play(game.session, game.team.id, game.player, game.prayer[1]);
    await db.play(game.session, game.team.id, game.player, game.situation[0]);
    expect((await progress(game.session, game.team.id, game.stage)).status).toBe("playing");
    const last = await db.play(game.session, game.team.id, game.player, game.situation[1]);
    expect(last.completed).toBe(true);
    const done = await progress(game.session, game.team.id, game.stage);
    expect(done.status).toBe("completed");
    expect(Number(done.revealed_pieces)).toBe(Number(done.total_pieces));
    expect((await progress(game.session, game.team.id, game.story.stages[1].id)).status).toBe("playing");
  });

  it("limited categories behave as before: a full category still rejects the card", async () => {
    const game = await categoryGame();
    await db.play(game.session, game.team.id, game.player, game.prayer[0]);
    await db.play(game.session, game.team.id, game.player, game.prayer[1]);
    const third = await db.play(game.session, game.team.id, game.player, game.prayer[2]);
    expect(third.accepted).toBe(false);
    expect(third.rejected).toBe("CATEGORY_FULL");
  });

  it("stages without limits still complete when every piece is revealed", async () => {
    const story = await db.makeStory([{ cards: [{ category: OTHER }, { category: PRAYER }] }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams: [{ players: ["a"] }] });
    const session = await db.activate(room.roomId);
    const team = room.teams[0];
    await db.play(session, team.id, team.players[0], story.stages[0].cards[0]);
    const last = await db.play(session, team.id, team.players[0], story.stages[0].cards[1]);
    expect(last.completed).toBe(true);
    expect(last.storyCompleted).toBe(true);
  });

  it("is repeatable: applying the migration again changes nothing, and grants stay Worker-only", async () => {
    const fs = await import("node:fs/promises");
    const sql = await fs.readFile("supabase/migrations/20261217120000_category_stage_completion.sql", "utf8");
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
