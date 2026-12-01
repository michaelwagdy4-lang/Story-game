import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  cards,
  gameRooms,
  gameSessions,
  roomPlayers,
  roomTeams,
  stories,
  storyStages,
  puzzlePieces,
  stagePuzzleConfigs,
  teamPuzzleDiscoveries,
  teamStageProgress,
  users,
} from "../drizzle/schema";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const isSafeTestDatabase = Boolean(
  testDatabaseUrl &&
    /(?:test|testing|ci|sandbox)/i.test(testDatabaseUrl) &&
    !/(?:prod|production)/i.test(testDatabaseUrl)
);

const suite = describe.skipIf(!isSafeTestDatabase);

type Fixture = {
  db: ReturnType<typeof drizzle>;
  roomCode: string;
  players: [number, number];
  sessions: [string, string];
  roomId: number;
  teamId: number;
  sessionId: number;
  storyId: number;
  stageId: number;
  userId: number;
};

function insertedId(result: unknown) {
  return Number((result as { [key: number]: { insertId: number } })[0].insertId);
}

async function createFixture(): Promise<Fixture> {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required");
  process.env.DATABASE_URL = testDatabaseUrl;
  const db = drizzle(testDatabaseUrl);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const sessions: [string, string] = [`phase6-session-one-${suffix}`, `phase6-session-two-${suffix}`];
  const hashSession = (value: string) => createHash("sha256").update(value).digest("hex");

  const userResult = await db.insert(users).values({
    openId: `phase6-${suffix}`,
    name: "Phase 6 Test Host",
    role: "super_admin",
  });
  const userId = insertedId(userResult);
  const storyResult = await db.insert(stories).values({
    slug: `phase-6-${suffix}`,
    title: "Phase 6 Integration Story",
    storyLanguage: "en",
    status: "published",
    createdBy: userId,
  });
  const storyId = insertedId(storyResult);
  const stageResult = await db.insert(storyStages).values({
    storyId,
    stageNumber: 1,
    title: "Integration Stage",
    description: "Safe database fixture",
  });
  const stageId = insertedId(stageResult);
  await db.insert(stagePuzzleConfigs).values({
    stageId,
    puzzleType: "grid",
    rows: 1,
    columns: 1,
    totalPieces: 1,
    revealStrategy: "one_per_correct_card",
    difficulty: "easy",
    aspectRatio: "16:9",
    focalPointX: 50,
    focalPointY: 50,
  });
  await db.insert(puzzlePieces).values({
    stageId,
    pieceIndex: 0,
    rowIndex: 0,
    columnIndex: 0,
    xPercent: 0,
    yPercent: 0,
    widthPercent: 100,
    heightPercent: 100,
    shapeData: null,
  });
  const cardResult = await db.insert(cards).values([
    {
      storyId,
      stageId,
      title: "Correct card",
      body: "The expected answer",
      active: true,
      isDistractor: false,
      cardType: "information",
      difficulty: "easy",
    },
    {
      storyId,
      stageId,
      title: "Distractor card",
      body: "An incorrect answer",
      active: true,
      isDistractor: true,
      cardType: "distractor",
      difficulty: "easy",
    },
  ]);
  const correctCardId = insertedId(cardResult);
  const roomCode = `P6${suffix.replace(/[^A-Z0-9]/gi, "").slice(-10).toUpperCase()}`;
  const roomResult = await db.insert(gameRooms).values({
    code: roomCode,
    name: "Phase 6 Safe Room",
    storyId,
    hostUserId: userId,
    status: "active",
    maxPlayers: 2,
    teamCount: 1,
    playersPerTeam: 2,
    correctPoints: 3,
    wrongPenalty: 2,
    completionBonus: 10,
  });
  const roomId = insertedId(roomResult);
  const teamResult = await db.insert(roomTeams).values({
    roomId,
    name: `Test Team ${suffix}`,
    color: "teal",
    maxPlayers: 2,
    status: "playing",
  });
  const teamId = insertedId(teamResult);
  const playerResult = await db.insert(roomPlayers).values([
    {
      roomId,
      teamId,
      displayName: "Test Player One",
      guestSessionHash: hashSession(sessions[0]),
      status: "playing",
      individualScore: 0,
    },
    {
      roomId,
      teamId,
      displayName: "Test Player Two",
      guestSessionHash: hashSession(sessions[1]),
      status: "playing",
      individualScore: 0,
    },
  ]);
  const firstPlayerId = insertedId(playerResult);
  const secondPlayerId = firstPlayerId + 1;
  const sessionResult = await db.insert(gameSessions).values({ roomId, status: "active" });
  const sessionId = insertedId(sessionResult);
  await db.insert(teamStageProgress).values({
    sessionId,
    teamId,
    stageId,
    revealedPieces: 0,
    totalPieces: 1,
    correctCards: 0,
    wrongCards: 0,
    status: "playing",
  });

  // Keep this reference so the test can verify that a valid card was consumed.
  expect(correctCardId).toBeGreaterThan(0);
  return {
    db,
    roomCode,
    players: [firstPlayerId, secondPlayerId],
    sessions,
    roomId,
    teamId,
    sessionId,
    storyId,
    stageId,
    userId,
  };
}

async function cleanupFixture(fixture: Fixture) {
  await fixture.db.delete(gameRooms).where(eq(gameRooms.id, fixture.roomId));
  await fixture.db.delete(stories).where(eq(stories.id, fixture.storyId));
  await fixture.db.delete(users).where(eq(users.id, fixture.userId));
}

suite("Phase 6 database-backed gameplay", () => {
  let fixture: Fixture;
  let caller: any;

  beforeEach(async () => {
    fixture = await createFixture();
    const { appRouter } = await import("./routers");
    caller = appRouter.createCaller({
      req: {} as never,
      res: { clearCookie() {} } as never,
      user: { id: fixture.userId, role: "super_admin" } as never,
    });
  });

  afterEach(async () => {
    await cleanupFixture(fixture);
  });

  afterAll(() => {
    delete process.env.DATABASE_URL;
  });

  it("allows only one concurrent active claim and releases the team lock on return", async () => {
    const input = {
      code: fixture.roomCode,
      playerId: fixture.players[0],
      guestSession: fixture.sessions[0],
    };
    const otherInput = { ...input, playerId: fixture.players[1], guestSession: fixture.sessions[1] };
    const results = await Promise.allSettled([caller.game.drawCard(input), caller.game.drawCard(otherInput)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    const claim = results.find(result => result.status === "fulfilled");
    if (!claim || claim.status !== "fulfilled") throw new Error("Expected one successful claim");
    const otherStateWhileClaimed = await caller.game.state({
      code: fixture.roomCode,
      playerId: input.playerId === fixture.players[0] ? fixture.players[1] : fixture.players[0],
      guestSession: input.guestSession === fixture.sessions[0] ? fixture.sessions[1] : fixture.sessions[0],
    });
    expect(otherStateWhileClaimed.deckCount).toBe(1);
    expect(otherStateWhileClaimed.activeTeamClaims).toHaveLength(0);
    await caller.game.returnCard({
      claimId: claim.value.claimId,
      playerId: input.playerId,
      guestSession: input.guestSession,
    });
    const otherStateAfterReturn = await caller.game.state({
      code: fixture.roomCode,
      playerId: input.playerId === fixture.players[0] ? fixture.players[1] : fixture.players[0],
      guestSession: input.guestSession === fixture.sessions[0] ? fixture.sessions[1] : fixture.sessions[0],
    });
    expect(otherStateAfterReturn.deckCount).toBe(2);
    await expect(caller.game.drawCard(otherInput)).resolves.toMatchObject({ card: { id: expect.any(Number), title: expect.any(String) } });
    const originalPlayerState = await caller.game.state(input);
    expect(originalPlayerState.deckCount).toBe(1);
  });

  it("keeps answer keys and correctness metadata out of player card responses", async () => {
    const input = {
      code: fixture.roomCode,
      playerId: fixture.players[0],
      guestSession: fixture.sessions[0],
    };
    const claim = await caller.game.drawCard(input);
    const state = await caller.game.state(input);

    for (const card of [claim.card, state.activeTeamClaims[0].card]) {
      expect(card).toMatchObject({ id: expect.any(Number), title: expect.any(String), body: expect.any(String) });
      expect(card).not.toHaveProperty("answer");
      expect(card).not.toHaveProperty("question");
      expect(card).not.toHaveProperty("educationalExplanation");
      expect(card).not.toHaveProperty("isDistractor");
      expect(card).not.toHaveProperty("stageId");
    }
  });

  it("records correct scoring once and exposes final leaderboard results", async () => {
    const input = {
      code: fixture.roomCode,
      playerId: fixture.players[0],
      guestSession: fixture.sessions[0],
    };
    const claim = await caller.game.drawCard(input);
    const placed = await caller.game.placeCard({
      claimId: claim.claimId,
      playerId: input.playerId,
      guestSession: input.guestSession,
    });
    expect(placed).toMatchObject({ correct: true, completed: true });
    expect(placed.puzzlePiece).toMatchObject({
      stageId: fixture.stageId,
      pieceIndex: 0,
      rowIndex: 0,
      columnIndex: 0,
    });
    const discoveries = await fixture.db
      .select({ pieceId: teamPuzzleDiscoveries.pieceId, sourceClaimId: teamPuzzleDiscoveries.sourceClaimId })
      .from(teamPuzzleDiscoveries)
      .where(eq(teamPuzzleDiscoveries.sessionId, fixture.sessionId));
    expect(discoveries).toEqual([{ pieceId: placed.puzzlePiece.id, sourceClaimId: claim.claimId }]);
    await expect(caller.game.placeCard({
      claimId: claim.claimId,
      playerId: input.playerId,
      guestSession: input.guestSession,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const leaderboard = await caller.game.leaderboard(input);
    expect(leaderboard.eventCount).toBe(3);
    expect(leaderboard.teams[0]).toMatchObject({ score: 16, completedStages: 1, rank: 1 });
    expect(leaderboard.players[0]).toMatchObject({ score: 13, rank: 1 });
    expect(leaderboard.players[1]).toMatchObject({ score: 10, rank: 2 });
  });

  it("saves a puzzle grid, regenerates pieces atomically, and rejects invalid dimensions", async () => {
    const first = await caller.content.savePuzzleConfig({
      storyId: fixture.storyId,
      stageId: fixture.stageId,
      rows: 3,
      columns: 4,
      totalPieces: 12,
    });
    expect(first).toMatchObject({ pieceCount: 12, config: { rows: 3, columns: 4, totalPieces: 12 } });

    const firstConfig = await fixture.db
      .select({ rows: stagePuzzleConfigs.rows, columns: stagePuzzleConfigs.columns, totalPieces: stagePuzzleConfigs.totalPieces })
      .from(stagePuzzleConfigs)
      .where(eq(stagePuzzleConfigs.stageId, fixture.stageId));
    const firstPieces = await fixture.db
      .select({ pieceIndex: puzzlePieces.pieceIndex, rowIndex: puzzlePieces.rowIndex, columnIndex: puzzlePieces.columnIndex })
      .from(puzzlePieces)
      .where(eq(puzzlePieces.stageId, fixture.stageId));
    expect(firstConfig).toEqual([{ rows: 3, columns: 4, totalPieces: 12 }]);
    expect(firstPieces).toHaveLength(12);
    expect(firstPieces.at(-1)).toMatchObject({ pieceIndex: 11, rowIndex: 2, columnIndex: 3 });

    const second = await caller.content.savePuzzleConfig({
      storyId: fixture.storyId,
      stageId: fixture.stageId,
      rows: 2,
      columns: 2,
      totalPieces: 4,
    });
    expect(second).toMatchObject({ pieceCount: 4, config: { rows: 2, columns: 2, totalPieces: 4 } });

    const secondPieces = await fixture.db
      .select({ pieceIndex: puzzlePieces.pieceIndex })
      .from(puzzlePieces)
      .where(eq(puzzlePieces.stageId, fixture.stageId));
    expect(secondPieces.map(piece => piece.pieceIndex)).toEqual([0, 1, 2, 3]);

    await expect(
      caller.content.savePuzzleConfig({
        storyId: fixture.storyId,
        stageId: fixture.stageId,
        rows: 2,
        columns: 3,
        totalPieces: 5,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

if (!isSafeTestDatabase) {
  it("documents the safe opt-in integration gate", () => {
    expect(testDatabaseUrl ?? "").not.toMatch(/(?:prod|production)/i);
  });
}
