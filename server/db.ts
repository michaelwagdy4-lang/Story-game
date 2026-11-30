import { asc, count, desc, eq, and, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  auditEvents,
  cards,
  InsertCard,
  InsertGameSession,
  InsertTeamStageProgress,
  InsertCardClaim,
  InsertScoreLedgerEntry,
  cardClaims,
  gameSessions,
  teamStageProgress,
  gameRooms,
  InsertGameRoom,
  InsertRoomPlayer,
  InsertRoomTeam,
  InsertStory,
  InsertStoryStage,
  InsertStagePuzzleConfig,
  InsertPuzzlePiece,
  InsertUser,
  roomPlayers,
  roomTeams,
  stories,
  storyStages,
  scoreLedger,
  stagePuzzleConfigs,
  puzzlePieces,
  teamPuzzleDiscoveries,
  InsertTeamPuzzleDiscovery,
  StagePuzzleConfig,
  PuzzlePiece,
  User,
  users,
} from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;

function isMissingPuzzleSchemaError(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number; message?: string };
  const message = candidate.message ?? "";
  return (
    candidate.code === "ER_NO_SUCH_TABLE" ||
    candidate.errno === 1146 ||
    /table .*stagePuzzleConfigs.*doesn't exist/i.test(message) ||
    /table .*puzzlePieces.*doesn't exist/i.test(message) ||
    /table .*teamPuzzleDiscoveries.*doesn't exist/i.test(message)
  );
}

function throwPuzzleSchemaMigrationError(error: unknown): never {
  if (isMissingPuzzleSchemaError(error)) {
    throw new Error("Puzzle database tables are not installed. Run `pnpm db:migrate` (migration drizzle/0004_puzzle_and_claim_keys.sql) before configuring or publishing Puzzle content.");
  }
  throw error;
}

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    throw new Error("Database is not available");
  }

  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};
    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }

    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "super_admin";
      updateSet.role = "super_admin";
    } else {
      // New authenticated accounts enter as player-level users until an authorized
      // administrator promotes them.
      values.role = "player";
      updateSet.role = "player";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db
      .insert(users)
      .values(values)
      .onDuplicateKeyUpdate({ set: updateSet });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(
  openId: string
): Promise<User | undefined> {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, openId))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getFoundationStats() {
  const db = await getDb();
  if (!db) {
    return {
      users: 0,
      stories: 0,
      stages: 0,
      cards: 0,
      rooms: 0,
      activePlayers: 0,
      auditEvents: 0,
      databaseAvailable: false,
    };
  }

  const [
    userCount,
    storyCount,
    stageCount,
    cardCount,
    roomCount,
    playerCount,
    auditCount,
  ] = await Promise.all([
    db.select({ value: count() }).from(users),
    db.select({ value: count() }).from(stories),
    db.select({ value: count() }).from(storyStages),
    db.select({ value: count() }).from(cards),
    db.select({ value: count() }).from(gameRooms),
    db
      .select({ value: count() })
      .from(roomPlayers)
      .where(eq(roomPlayers.status, "online")),
    db.select({ value: count() }).from(auditEvents),
  ]);

  return {
    users: Number(userCount[0]?.value ?? 0),
    stories: Number(storyCount[0]?.value ?? 0),
    stages: Number(stageCount[0]?.value ?? 0),
    cards: Number(cardCount[0]?.value ?? 0),
    rooms: Number(roomCount[0]?.value ?? 0),
    activePlayers: Number(playerCount[0]?.value ?? 0),
    auditEvents: Number(auditCount[0]?.value ?? 0),
    databaseAvailable: true,
  };
}

export async function getRoleDirectory() {
  return [
    {
      id: "super_admin",
      label: "المشرف العام",
      labelEn: "Super administrator",
      description: "إدارة المنصة والمستخدمين وكل القصص والغرف.",
      color: "gold",
    },
    {
      id: "content_admin",
      label: "مسؤول المحتوى",
      labelEn: "Content administrator",
      description: "إنشاء القصص والمراحل والكروت وإرسالها للاعتماد.",
      color: "teal",
    },
    {
      id: "game_host",
      label: "قائد اللعبة",
      labelEn: "Game host",
      description: "إنشاء الغرف ومتابعة الفرق وتشغيل الرحلة.",
      color: "blue",
    },
    {
      id: "player",
      label: "لاعب",
      labelEn: "Player",
      description: "المشاركة في الرحلات واكتشاف القصة مع الفريق.",
      color: "ivory",
    },
  ] as const;
}

export async function listStories() {
  const db = await getDb();
  if (!db) return [];

  const storyRows = await db
    .select()
    .from(stories)
    .orderBy(desc(stories.updatedAt));
  return Promise.all(
    storyRows.map(async story => {
      const [stageCount, cardCount] = await Promise.all([
        db
          .select({ value: count() })
          .from(storyStages)
          .where(eq(storyStages.storyId, story.id)),
        db
          .select({ value: count() })
          .from(cards)
          .where(eq(cards.storyId, story.id)),
      ]);
      return {
        ...story,
        stageCount: Number(stageCount[0]?.value ?? 0),
        cardCount: Number(cardCount[0]?.value ?? 0),
      };
    })
  );
}

export async function getStoryWorkspace(storyId: number) {
  const db = await getDb();
  if (!db) return null;

  const storyRows = await db
    .select()
    .from(stories)
    .where(eq(stories.id, storyId))
    .limit(1);
  const story = storyRows[0];
  if (!story) return null;

  const [stageRows, cardRows] = await Promise.all([
    db
      .select()
      .from(storyStages)
      .where(eq(storyStages.storyId, storyId))
      .orderBy(asc(storyStages.stageNumber)),
    db
      .select()
      .from(cards)
      .where(eq(cards.storyId, storyId))
      .orderBy(desc(cards.updatedAt)),
  ]);

  return {
    story,
    stages: stageRows,
    cards: cardRows,
  };
}

export async function createStory(input: InsertStory) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(stories).values(input);
  return Number(result[0].insertId);
}

export async function updateStory(
  storyId: number,
  input: Partial<InsertStory>
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(stories).set(input).where(eq(stories.id, storyId));
}

export async function createStage(input: InsertStoryStage) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(storyStages).values(input);
  return Number(result[0].insertId);
}

export async function updateStage(
  stageId: number,
  input: Partial<InsertStoryStage>
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(storyStages).set(input).where(eq(storyStages.id, stageId));
}

export async function saveStagePuzzleConfig(
  stageId: number,
  config: Omit<InsertStagePuzzleConfig, "stageId">,
  pieces: InsertPuzzlePiece[]
): Promise<{ config: StagePuzzleConfig; pieceCount: number }> {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");

  try {
    await db.transaction(async tx => {
      const existing = await tx
        .select({ id: stagePuzzleConfigs.id })
        .from(stagePuzzleConfigs)
        .where(eq(stagePuzzleConfigs.stageId, stageId));

      if (existing[0]) {
        await tx
          .update(stagePuzzleConfigs)
          .set(config)
          .where(eq(stagePuzzleConfigs.id, existing[0].id));
      } else {
        await tx.insert(stagePuzzleConfigs).values({ stageId, ...config });
      }

      await tx.delete(puzzlePieces).where(eq(puzzlePieces.stageId, stageId));
      if (pieces.length) await tx.insert(puzzlePieces).values(pieces);
    });
  } catch (error) {
    throwPuzzleSchemaMigrationError(error);
  }

  const saved = await getStagePuzzleConfig(stageId);
  if (!saved) throw new Error("Puzzle configuration was not saved");
  return { config: saved, pieceCount: pieces.length };
}

export async function deleteStage(stageId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.delete(storyStages).where(eq(storyStages.id, stageId));
}

export async function createCard(input: InsertCard) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(cards).values(input);
  return Number(result[0].insertId);
}

export async function updateCard(cardId: number, input: Partial<InsertCard>) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(cards).set(input).where(eq(cards.id, cardId));
}

export async function deleteCard(cardId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.delete(cards).where(eq(cards.id, cardId));
}

export async function recordAuditEvent(input: {
  actorUserId?: number;
  action: string;
  entityType: string;
  entityId?: string;
  metadata?: string;
}) {
  const db = await getDb();
  if (!db) return;
  await db.insert(auditEvents).values({
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    metadata: input.metadata ?? null,
  });
}

export async function getStoryCounts(storyId: number) {
  const db = await getDb();
  if (!db) return { stages: 0, cards: 0 };
  const [stageCount, cardCount] = await Promise.all([
    db
      .select({ value: count() })
      .from(storyStages)
      .where(eq(storyStages.storyId, storyId)),
    db.select({ value: count() }).from(cards).where(eq(cards.storyId, storyId)),
  ]);
  return {
    stages: Number(stageCount[0]?.value ?? 0),
    cards: Number(cardCount[0]?.value ?? 0),
  };
}

export type StoryWorkspace = NonNullable<
  Awaited<ReturnType<typeof getStoryWorkspace>>
>;
export type StoryWithCounts = Awaited<ReturnType<typeof listStories>>[number];

export async function listGameRooms(hostUserId?: number) {
  const db = await getDb();
  if (!db) return [];
  const roomRows = await db
    .select({ room: gameRooms, storyTitle: stories.title })
    .from(gameRooms)
    .innerJoin(stories, eq(gameRooms.storyId, stories.id))
    .where(hostUserId ? eq(gameRooms.hostUserId, hostUserId) : undefined)
    .orderBy(desc(gameRooms.updatedAt));
  return Promise.all(
    roomRows.map(async ({ room, storyTitle }) => {
      const [playerCount, teamCount] = await Promise.all([
        db
          .select({ value: count() })
          .from(roomPlayers)
          .where(
            and(
              eq(roomPlayers.roomId, room.id),
              ne(roomPlayers.status, "removed")
            )
          ),
        db
          .select({ value: count() })
          .from(roomTeams)
          .where(eq(roomTeams.roomId, room.id)),
      ]);
      return {
        ...room,
        storyTitle,
        playerCount: Number(playerCount[0]?.value ?? 0),
        teamCount: Number(teamCount[0]?.value ?? 0),
      };
    })
  );
}

export async function getRoomLobby(roomId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ room: gameRooms, storyTitle: stories.title })
    .from(gameRooms)
    .innerJoin(stories, eq(gameRooms.storyId, stories.id))
    .where(eq(gameRooms.id, roomId))
    .limit(1);
  if (!rows[0]) return null;
  const [teams, players] = await Promise.all([
    db
      .select()
      .from(roomTeams)
      .where(eq(roomTeams.roomId, roomId))
      .orderBy(asc(roomTeams.id)),
    db
      .select()
      .from(roomPlayers)
      .where(
        and(eq(roomPlayers.roomId, roomId), ne(roomPlayers.status, "removed"))
      )
      .orderBy(asc(roomPlayers.joinedAt)),
  ]);
  return { ...rows[0], teams, players };
}

export async function getRoomByCode(code: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ room: gameRooms, storyTitle: stories.title })
    .from(gameRooms)
    .innerJoin(stories, eq(gameRooms.storyId, stories.id))
    .where(eq(gameRooms.code, code.toUpperCase()))
    .limit(1);
  return rows[0] ?? null;
}

export async function createGameRoom(
  input: InsertGameRoom,
  teams: InsertRoomTeam[]
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  return db.transaction(async tx => {
    const result = await tx.insert(gameRooms).values(input);
    const roomId = Number(result[0].insertId);
    if (teams.length)
      await tx
        .insert(roomTeams)
        .values(teams.map(team => ({ ...team, roomId })));
    return roomId;
  });
}

export async function updateGameRoom(
  roomId: number,
  input: Partial<InsertGameRoom>
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(gameRooms).set(input).where(eq(gameRooms.id, roomId));
}

export async function findRoomPlayer(roomId: number, guestSessionHash: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(roomPlayers)
    .where(
      and(
        eq(roomPlayers.roomId, roomId),
        eq(roomPlayers.guestSessionHash, guestSessionHash),
        ne(roomPlayers.status, "removed")
      )
    )
    .limit(1);
  return rows[0];
}

export async function createRoomPlayer(input: InsertRoomPlayer) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(roomPlayers).values(input);
  return Number(result[0].insertId);
}

export async function updateRoomPlayer(
  playerId: number,
  input: Partial<InsertRoomPlayer>
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(roomPlayers).set(input).where(eq(roomPlayers.id, playerId));
}

export async function countRoomPlayers(roomId: number) {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db
    .select({ value: count() })
    .from(roomPlayers)
    .where(
      and(eq(roomPlayers.roomId, roomId), ne(roomPlayers.status, "removed"))
    );
  return Number(rows[0]?.value ?? 0);
}

export async function getRoomPlayer(playerId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(roomPlayers)
    .where(eq(roomPlayers.id, playerId))
    .limit(1);
  return rows[0];
}

export async function updateRoomPlayers(
  roomId: number,
  input: Partial<InsertRoomPlayer>
) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db
    .update(roomPlayers)
    .set(input)
    .where(
      and(eq(roomPlayers.roomId, roomId), ne(roomPlayers.status, "removed"))
    );
}


export async function createGameSession(input: InsertGameSession, progressRows: InsertTeamStageProgress[]) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  return db.transaction(async tx => {
    const result = await tx.insert(gameSessions).values(input);
    const sessionId = Number(result[0].insertId);
    if (progressRows.length) await tx.insert(teamStageProgress).values(progressRows.map(row => ({ ...row, sessionId })));
    return sessionId;
  });
}

export async function getGameSessionByRoom(roomId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(gameSessions).where(eq(gameSessions.roomId, roomId)).limit(1);
  return rows[0] ?? null;
}

export async function getTeamProgress(sessionId: number, teamId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select({ progress: teamStageProgress, stage: storyStages })
    .from(teamStageProgress)
    .innerJoin(storyStages, eq(teamStageProgress.stageId, storyStages.id))
    .where(and(eq(teamStageProgress.sessionId, sessionId), eq(teamStageProgress.teamId, teamId), ne(teamStageProgress.status, "completed")))
    .orderBy(asc(storyStages.stageNumber));
  return rows[0] ? { ...rows[0].progress, stage: rows[0].stage } : null;
}

export async function listTeamProgress(sessionId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ progress: teamStageProgress, stage: storyStages })
    .from(teamStageProgress)
    .innerJoin(storyStages, eq(teamStageProgress.stageId, storyStages.id))
    .where(eq(teamStageProgress.sessionId, sessionId))
    .orderBy(asc(teamStageProgress.teamId), asc(storyStages.stageNumber));
  return rows.map(row => ({ ...row.progress, stage: row.stage }));
}

export async function listSessionClaims(sessionId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ claim: cardClaims, card: cards })
    .from(cardClaims)
    .innerJoin(cards, eq(cardClaims.cardId, cards.id))
    .where(eq(cardClaims.sessionId, sessionId));
  return rows.map(row => ({ ...row.claim, card: row.card }));
}

export async function createCardClaim(input: InsertCardClaim) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(cardClaims).values(input);
  return Number(result[0].insertId);
}

export async function getCardClaim(claimId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select({ claim: cardClaims, card: cards }).from(cardClaims).innerJoin(cards, eq(cardClaims.cardId, cards.id)).where(eq(cardClaims.id, claimId)).limit(1);
  return rows[0] ? { ...rows[0].claim, card: rows[0].card } : null;
}

export async function updateCardClaim(claimId: number, input: Partial<InsertCardClaim>) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(cardClaims).set(input).where(eq(cardClaims.id, claimId));
}

export async function updateTeamProgress(progressId: number, input: Partial<InsertTeamStageProgress>) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(teamStageProgress).set(input).where(eq(teamStageProgress.id, progressId));
}


export async function updateGameSession(sessionId: number, input: Partial<InsertGameSession>) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(gameSessions).set(input).where(eq(gameSessions.id, sessionId));
}

export async function recordScoreLedgerEntry(input: InsertScoreLedgerEntry) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const existing = await db
    .select()
    .from(scoreLedger)
    .where(eq(scoreLedger.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing[0]) return existing[0];
  const result = await db.insert(scoreLedger).values(input);
  const rows = await db
    .select()
    .from(scoreLedger)
    .where(eq(scoreLedger.id, Number(result[0].insertId)))
    .limit(1);
  return rows[0];
}

export async function listScoreLedger(sessionId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(scoreLedger)
    .where(eq(scoreLedger.sessionId, sessionId))
    .orderBy(asc(scoreLedger.createdAt), asc(scoreLedger.id));
}

export async function getStagePuzzleConfig(stageId: number): Promise<StagePuzzleConfig | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  try {
    const rows = await db
      .select()
      .from(stagePuzzleConfigs)
      .where(eq(stagePuzzleConfigs.stageId, stageId))
      .limit(1);
    return rows[0];
  } catch (error) {
    if (isMissingPuzzleSchemaError(error)) return undefined;
    throw error;
  }
}

export async function listStoryPuzzleConfigs(storyId: number): Promise<StagePuzzleConfig[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    const rows = await db
      .select({ config: stagePuzzleConfigs })
      .from(stagePuzzleConfigs)
      .innerJoin(storyStages, eq(stagePuzzleConfigs.stageId, storyStages.id))
      .where(eq(storyStages.storyId, storyId));
    return rows.map(row => row.config);
  } catch (error) {
    if (isMissingPuzzleSchemaError(error)) return [];
    throw error;
  }
}

export async function listPuzzlePieces(stageId: number): Promise<PuzzlePiece[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    return await db
      .select()
      .from(puzzlePieces)
      .where(eq(puzzlePieces.stageId, stageId))
      .orderBy(asc(puzzlePieces.pieceIndex));
  } catch (error) {
    if (isMissingPuzzleSchemaError(error)) return [];
    throw error;
  }
}

export async function listTeamPuzzleDiscoveries(
  sessionId: number,
  teamId: number,
  stageId: number
) {
  const db = await getDb();
  if (!db) return [];
  try {
    return await db
      .select()
      .from(teamPuzzleDiscoveries)
      .where(
        and(
          eq(teamPuzzleDiscoveries.sessionId, sessionId),
          eq(teamPuzzleDiscoveries.teamId, teamId),
          eq(teamPuzzleDiscoveries.stageId, stageId)
        )
      )
      .orderBy(asc(teamPuzzleDiscoveries.discoveredAt), asc(teamPuzzleDiscoveries.id));
  } catch (error) {
    if (isMissingPuzzleSchemaError(error)) return [];
    throw error;
  }
}

export async function recordTeamPuzzleDiscovery(input: InsertTeamPuzzleDiscovery) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  let existing;
  try {
    existing = await db
      .select()
      .from(teamPuzzleDiscoveries)
      .where(eq(teamPuzzleDiscoveries.idempotencyKey, input.idempotencyKey))
      .limit(1);
  } catch (error) {
    throwPuzzleSchemaMigrationError(error);
  }
  if (existing[0]) return existing[0];
  try {
    const result = await db.insert(teamPuzzleDiscoveries).values(input);
    const rows = await db
      .select()
      .from(teamPuzzleDiscoveries)
      .where(eq(teamPuzzleDiscoveries.id, Number(result[0].insertId)))
      .limit(1);
    return rows[0];
  } catch (error) {
    if (isMissingPuzzleSchemaError(error)) throwPuzzleSchemaMigrationError(error);
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    const rows = await db
      .select()
      .from(teamPuzzleDiscoveries)
      .where(eq(teamPuzzleDiscoveries.idempotencyKey, input.idempotencyKey))
      .limit(1);
    return rows[0];
  }
}
