// Stage-completion rewards (20261219120000): team progress is shared, the
// reward is individual and goes only to the players present at completion.
// Runs the real SQL functions on a local PostgreSQL 16.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildAchievements } from "../worker/achievements";
// @ts-expect-error plain .mjs helper without type declarations
import { gameplayDbAvailable, startGameplayDb } from "./lib/sql-gameplay-harness.mjs";

const available = gameplayDbAvailable();
if (!available) console.warn("[sql-stage-rewards] PostgreSQL 16 not installed: SQL gameplay tests skipped");

type Player = { id: number; hash: string; name: string };
type Team = { id: number; players: Player[] };

const BONUS = 10;

describe.skipIf(!available)("stage-completion rewards for present players", () => {
  let db: any;
  beforeAll(async () => {
    db = await startGameplayDb({ poolSize: 10 });
  }, 180_000);
  afterAll(async () => {
    await db?.close();
  });

  /** A running game: stage 1 needs `cards` correct cards, stage 2 one. */
  async function game(teams: { players: string[] }[], cards = 2) {
    const story = await db.makeStory([{ cards }, { cards: 1 }]);
    const room = await db.makeRoom({ storyId: story.storyId, teams, completionBonus: BONUS, correctPoints: 1 });
    const session = await db.activate(room.roomId);
    return { story, room, session, teams: room.teams as Team[], stage: story.stages[0].id as number, cards: story.stages[0].cards as number[] };
  }
  const rewards = async (session: number, stage?: number) =>
    db.q(
      `select player_id, team_id, room_id, stage_id, points_delta, metadata, idempotency_key
         from public.score_ledger
        where session_id = $1 and event_type = 'stage_completion' and ($2::bigint is null or stage_id = $2)
        order by player_id`,
      [session, stage ?? null]
    );
  const rewardedIds = async (session: number, stage?: number) =>
    (await rewards(session, stage)).map((row: { player_id: number }) => Number(row.player_id));
  const score = async (playerId: number) =>
    Number((await db.one("select individual_score from public.room_players where id = $1", [playerId])).individual_score);
  /** Completes stage 1 for a team: every card but the last, then the last; returns the final result. */
  async function completeStage(g: Awaited<ReturnType<typeof game>>, team: Team, by: Player = team.players[0]) {
    for (const card of g.cards.slice(0, -1)) await db.play(g.session, team.id, team.players[0], card);
    return db.play(g.session, team.id, by, g.cards[g.cards.length - 1]);
  }

  it("1. every player present at completion receives the reward individually; team progress is shared", async () => {
    const g = await game([{ players: ["a", "b", "c"] }, { players: ["x"] }]);
    const [team] = g.teams;
    const result = await completeStage(g, team, team.players[1]);
    expect(result.completed).toBe(true);

    expect(await rewardedIds(g.session)).toEqual(team.players.map(player => player.id));
    for (const row of await rewards(g.session)) {
      expect(Number(row.points_delta)).toBe(BONUS);
      expect(Number(row.team_id)).toBe(team.id);
      expect(Number(row.room_id)).toBe(g.room.roomId);
      expect(Number(row.stage_id)).toBe(g.stage);
      expect(row.metadata).toMatchObject({ kind: "player_reward", completedBy: team.players[1].id });
      expect(Number(row.metadata.claimId)).toBeGreaterThan(0);
    }
    // Team progress: one shared row, completed for the whole team; next stage open.
    const progress = await db.q(
      "select stage_id, status from public.team_stage_progress where session_id = $1 and team_id = $2 order by stage_id",
      [g.session, team.id]
    );
    expect(progress.map((row: { status: string }) => row.status)).toEqual(["completed", "playing"]);
  });

  it("2. a player who left before completion gets nothing: removed, or offline longer than 3 minutes", async () => {
    const g = await game([{ players: ["a", "removed", "gone", "reloading"] }, { players: ["x"] }]);
    const [team] = g.teams;
    const [a, removed, gone, reloading] = team.players;
    await db.q("update public.room_players set status = 'removed' where id = $1", [removed.id]);
    await db.q("update public.room_players set status = 'offline', last_seen_at = now() - interval '10 minutes' where id = $1", [gone.id]);
    // A page reload / short drop: offline for a few seconds still counts as present.
    await db.q("update public.room_players set status = 'offline', last_seen_at = now() - interval '20 seconds' where id = $1", [reloading.id]);

    await completeStage(g, team, a);
    expect(await rewardedIds(g.session)).toEqual([a.id, reloading.id]);
    expect(await score(removed.id)).toBe(0);
    expect(await score(gone.id)).toBe(0);
    expect(await score(reloading.id)).toBe(BONUS);
  });

  it("3. a player who joins after completion is not rewarded, by replays or by later cards", async () => {
    const g = await game([{ players: ["a"] }, { players: ["x"] }], 1);
    const [team] = g.teams;
    const claim = await db.hold(g.session, team.id, team.players[0], g.cards[0]);
    await db.place(claim, team.players[0]);
    const late = await db.one(
      `insert into public.room_players (room_id, team_id, display_name, guest_session_hash, status)
       values ($1, $2, 'late', 'hash-late-joiner', 'playing') returning id`,
      [g.room.roomId, team.id]
    );
    await db.place(claim, team.players[0]); // replay
    await db.play(g.session, team.id, { id: late.id, hash: "hash-late-joiner" }, g.story.stages[1].cards[0]); // completes stage 2
    expect(await rewardedIds(g.session, g.stage)).toEqual([team.players[0].id]);
    // Stage 2 is completed by the late player, who IS present then.
    expect((await rewardedIds(g.session, g.story.stages[1].id)).sort()).toEqual([team.players[0].id, Number(late.id)].sort());
  });

  it("4. duplicate completion requests pay once", async () => {
    const g = await game([{ players: ["a", "b"] }, { players: ["x"] }], 1);
    const [team] = g.teams;
    const claim = await db.hold(g.session, team.id, team.players[0], g.cards[0]);
    const first = await db.place(claim, team.players[0], "client-key-1");
    const second = await db.place(claim, team.players[0], "client-key-1");
    const third = await db.place(claim, team.players[0], "another-key");
    expect(first.completed).toBe(true);
    expect(second.alreadyProcessed).toBe(true);
    expect(third.alreadyProcessed).toBe(true);
    expect(await rewardedIds(g.session)).toEqual(team.players.map(player => player.id));
    expect(await score(team.players[1].id)).toBe(BONUS);
  });

  it("5. page reloads and network retries: reconnecting keeps the reward, a retried request after reconnect pays nothing more", async () => {
    const g = await game([{ players: ["a", "b"] }, { players: ["x"] }], 1);
    const [team] = g.teams;
    const [a, b] = team.players;
    // b's page reloads: the room object marks b offline, then playing again.
    await db.q("update public.room_players set status = 'offline', last_seen_at = now() where id = $1", [b.id]);
    const claim = await db.hold(g.session, team.id, a, g.cards[0]);
    const result = await db.place(claim, a, "retry-key");
    await db.q("update public.room_players set status = 'playing', last_seen_at = now() where id = $1", [b.id]);
    // The client did not see the answer (network drop) and retries.
    const retry = await db.place(claim, a, "retry-key");
    expect(result.completed).toBe(true);
    expect(retry.alreadyProcessed).toBe(true);
    expect(await rewardedIds(g.session)).toEqual([a.id, b.id]);
    expect(await score(a.id)).toBe(1 + BONUS);
    expect(await score(b.id)).toBe(BONUS);
  });

  it("6. simultaneous completion requests: the stage completes once and each present player is paid once", async () => {
    for (let round = 0; round < 6; round += 1) {
      const g = await game([{ players: ["a", "b", "c"] }, { players: ["x"] }], 3);
      const [team] = g.teams;
      const [a, b, c] = team.players;
      await db.play(g.session, team.id, a, g.cards[0]);
      // b and c hold the two last cards and place them at the same moment;
      // the same final claim is also sent twice concurrently.
      const claimB = await db.hold(g.session, team.id, b, g.cards[1]);
      const claimC = await db.hold(g.session, team.id, c, g.cards[2]);
      const results = await Promise.allSettled([
        db.place(claimB, b),
        db.place(claimC, c),
        db.place(claimC, c),
        db.place(claimB, b),
      ]);
      const values = results.filter(r => r.status === "fulfilled").map(r => (r as PromiseFulfilledResult<any>).value);
      expect(values.filter(value => value.completed === true)).toHaveLength(1);
      expect(await rewardedIds(g.session, g.stage)).toEqual([a.id, b.id, c.id]);
      for (const player of team.players) {
        const rows = await db.one(
          "select count(*)::int as n from public.score_ledger where player_id = $1 and event_type = 'stage_completion'",
          [player.id]
        );
        expect(Number(rows.n)).toBe(1);
      }
    }
  });

  it("7. players in other teams and other rooms are never rewarded for this team's stage", async () => {
    const g = await game([{ players: ["a", "b"] }, { players: ["x", "y"] }]);
    const other = await game([{ players: ["a", "b"] }, { players: ["x"] }]);
    const [team, rival] = g.teams;
    await completeStage(g, team);
    expect(await rewardedIds(g.session)).toEqual(team.players.map(player => player.id));
    for (const player of rival.players) expect(await score(player.id)).toBe(0);
    expect(await rewards(other.session)).toEqual([]);
    for (const player of other.teams.flatMap(t => t.players)) expect(await score(player.id)).toBe(0);
  });

  it("8. rewards persist correctly: scores match the ledger, history is kept, achievements are earned only where due", async () => {
    const g = await game([{ players: ["a", "b", "away"] }, { players: ["x"] }], 1);
    const [team] = g.teams;
    const [a, b, away] = team.players;
    await db.q("update public.room_players set status = 'offline', last_seen_at = now() - interval '1 hour' where id = $1", [away.id]);
    await db.play(g.session, team.id, a, g.cards[0]); // stage 1
    await db.play(g.session, team.id, b, g.story.stages[1].cards[0]); // stage 2: whole story for this team

    // Every player's score equals the sum of their ledger rows.
    const mismatches = await db.q(
      `select player.id from public.room_players player
        where player.room_id = $1
          and player.individual_score <> coalesce((select sum(points_delta) from public.score_ledger l where l.player_id = player.id), 0)`,
      [g.room.roomId]
    );
    expect(mismatches).toEqual([]);
    expect(await score(away.id)).toBe(0);

    // Achievements, computed by the Worker's own code from the stored rows.
    const ledger = await db.q(
      "select team_id, player_id, stage_id, event_type, idempotency_key, created_at::text as created_at from public.score_ledger where session_id = $1",
      [g.session]
    );
    const claims = (
      await db.q(
        "select id, team_id, player_id, status, resolved_at::text as resolved_at from public.card_claims where session_id = $1",
        [g.session]
      )
    ).map((row: any) => ({ id: Number(row.id), teamId: Number(row.team_id), playerId: Number(row.player_id), status: row.status, resolvedAt: row.resolved_at }));
    const normalized = ledger.map((row: any) => ({
      ...row,
      team_id: row.team_id === null ? null : Number(row.team_id),
      player_id: row.player_id === null ? null : Number(row.player_id),
      stage_id: row.stage_id === null ? null : Number(row.stage_id),
    }));
    const earned = (playerId: number) =>
      buildAchievements({
        playerId,
        teamId: team.id,
        teamPlayerIds: team.players.map(player => player.id),
        claims,
        ledger: normalized,
        stageCount: 2,
      })
        .filter(item => item.earned)
        .map(item => item.id);
    expect(earned(a.id)).toEqual(expect.arrayContaining(["first-light", "flawless-chapter", "journey-complete"]));
    // "away" placed no card: no player achievement they did not earn.
    expect(earned(away.id)).not.toContain("first-light");
    // Team achievements are team-wide, as before: "whole-team" needs every teammate's card.
    expect(earned(a.id)).not.toContain("whole-team");

    // Replaying everything changes nothing.
    const before = await db.one("select count(*)::int as n, sum(points_delta)::int as s from public.score_ledger where session_id = $1", [g.session]);
    const claimRows = await db.q("select id, player_id from public.card_claims where session_id = $1 and status = 'placed'", [g.session]);
    for (const row of claimRows) {
      const player = team.players.find(p => p.id === Number(row.player_id))!;
      await db.place(Number(row.id), player);
    }
    const after = await db.one("select count(*)::int as n, sum(points_delta)::int as s from public.score_ledger where session_id = $1", [g.session]);
    expect(after).toEqual(before);
  });

  it("is repeatable: applying the migration again changes nothing, and grants stay Worker-only", async () => {
    const fs = await import("node:fs/promises");
    const sql = await fs.readFile("supabase/migrations/20261219120000_stage_rewards_for_present_players.sql", "utf8");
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
