import {
  boolean,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

export const userRoles = [
  "user",
  "admin",
  "player",
  "game_host",
  "content_admin",
  "super_admin",
] as const;
export type UserRole = (typeof userRoles)[number];

export const storyStatuses = [
  "draft",
  "under_review",
  "approved",
  "published",
  "archived",
] as const;
export type StoryStatus = (typeof storyStatuses)[number];

export const roomStatuses = [
  "draft",
  "open",
  "lobby",
  "countdown",
  "active",
  "paused",
  "completed",
  "closed",
] as const;
export type RoomStatus = (typeof roomStatuses)[number];

export const users = mysqlTable(
  "users",
  {
    id: int("id").autoincrement().primaryKey(),
    openId: varchar("openId", { length: 64 }).notNull().unique(),
    name: text("name"),
    email: varchar("email", { length: 320 }),
    loginMethod: varchar("loginMethod", { length: 64 }),
    role: mysqlEnum("role", userRoles).default("player").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  },
  table => ({
    roleIdx: index("users_role_idx").on(table.role),
  })
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const stories = mysqlTable(
  "stories",
  {
    id: int("id").autoincrement().primaryKey(),
    slug: varchar("slug", { length: 120 }).notNull(),
    title: varchar("title", { length: 220 }).notNull(),
    subtitle: varchar("subtitle", { length: 320 }),
    description: text("description"),
    category: varchar("category", { length: 80 }),
    educationalObjective: text("educationalObjective"),
    storyLanguage: varchar("storyLanguage", { length: 12 }).default("ar").notNull(),
    coverImageUrl: varchar("coverImageUrl", { length: 1024 }),
    status: mysqlEnum("status", storyStatuses).default("draft").notNull(),
    version: int("version").default(1).notNull(),
    createdBy: int("createdBy").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    slugUnique: unique("stories_slug_unique").on(table.slug),
    statusIdx: index("stories_status_idx").on(table.status),
    creatorFk: foreignKey({ columns: [table.createdBy], foreignColumns: [users.id] }).onDelete("restrict"),
  })
);

export const storyStages = mysqlTable(
  "storyStages",
  {
    id: int("id").autoincrement().primaryKey(),
    storyId: int("storyId").notNull(),
    stageNumber: int("stageNumber").notNull(),
    title: varchar("title", { length: 220 }).notNull(),
    subtitle: varchar("subtitle", { length: 320 }),
    description: text("description"),
    hint: text("hint"),
    educationalExplanation: text("educationalExplanation"),
    learningObjective: text("learningObjective"),
    imageUrl: varchar("imageUrl", { length: 1024 }),
    blurredImageUrl: varchar("blurredImageUrl", { length: 1024 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    storyOrderUnique: unique("story_stages_story_order_unique").on(table.storyId, table.stageNumber),
    storyIdx: index("story_stages_story_idx").on(table.storyId),
    storyFk: foreignKey({ columns: [table.storyId], foreignColumns: [stories.id] }).onDelete("cascade"),
  })
);

export const cards = mysqlTable(
  "cards",
  {
    id: int("id").autoincrement().primaryKey(),
    storyId: int("storyId").notNull(),
    stageId: int("stageId"),
    title: varchar("title", { length: 220 }).notNull(),
    body: text("body").notNull(),
    detail: text("detail"),
    cardType: mysqlEnum("cardType", [
      "information",
      "character",
      "event",
      "location",
      "verse",
      "question",
      "context",
      "evidence",
      "challenge",
      "distractor",
    ]).default("information").notNull(),
    difficulty: mysqlEnum("difficulty", ["easy", "medium", "hard"]).default("medium").notNull(),
    isDistractor: boolean("isDistractor").default(false).notNull(),
    educationalExplanation: text("educationalExplanation"),
    biblicalReference: varchar("biblicalReference", { length: 220 }),
    question: text("question"),
    answer: text("answer"),
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    storyIdx: index("cards_story_idx").on(table.storyId),
    stageIdx: index("cards_stage_idx").on(table.stageId),
    storyFk: foreignKey({ columns: [table.storyId], foreignColumns: [stories.id] }).onDelete("cascade"),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("set null"),
  })
);

export const gameRooms = mysqlTable(
  "gameRooms",
  {
    id: int("id").autoincrement().primaryKey(),
    code: varchar("code", { length: 16 }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    description: text("description"),
    storyId: int("storyId").notNull(),
    hostUserId: int("hostUserId").notNull(),
    passwordHash: varchar("passwordHash", { length: 255 }),
    status: mysqlEnum("status", roomStatuses).default("draft").notNull(),
    maxPlayers: int("maxPlayers").default(20).notNull(),
    teamCount: int("teamCount").default(4).notNull(),
    playersPerTeam: int("playersPerTeam").default(4).notNull(),
    countdownSeconds: int("countdownSeconds").default(3).notNull(),
    correctPoints: int("correctPoints").default(1).notNull(),
    wrongPenalty: int("wrongPenalty").default(1).notNull(),
    completionBonus: int("completionBonus").default(10).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    codeUnique: unique("game_rooms_code_unique").on(table.code),
    statusIdx: index("game_rooms_status_idx").on(table.status),
    storyIdx: index("game_rooms_story_idx").on(table.storyId),
    hostIdx: index("game_rooms_host_idx").on(table.hostUserId),
    storyFk: foreignKey({ columns: [table.storyId], foreignColumns: [stories.id] }).onDelete("restrict"),
    hostFk: foreignKey({ columns: [table.hostUserId], foreignColumns: [users.id] }).onDelete("restrict"),
  })
);

export const roomTeams = mysqlTable(
  "roomTeams",
  {
    id: int("id").autoincrement().primaryKey(),
    roomId: int("roomId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    color: varchar("color", { length: 32 }).notNull(),
    maxPlayers: int("maxPlayers").notNull(),
    assignedStageId: int("assignedStageId"),
    status: mysqlEnum("status", ["waiting", "ready", "playing", "completed"]).default("waiting").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    roomNameUnique: unique("room_teams_room_name_unique").on(table.roomId, table.name),
    roomIdx: index("room_teams_room_idx").on(table.roomId),
    roomFk: foreignKey({ columns: [table.roomId], foreignColumns: [gameRooms.id] }).onDelete("cascade"),
    stageFk: foreignKey({ columns: [table.assignedStageId], foreignColumns: [storyStages.id] }).onDelete("set null"),
  })
);

export const roomPlayers = mysqlTable(
  "roomPlayers",
  {
    id: int("id").autoincrement().primaryKey(),
    roomId: int("roomId").notNull(),
    teamId: int("teamId"),
    userId: int("userId"),
    displayName: varchar("displayName", { length: 120 }).notNull(),
    guestSessionHash: varchar("guestSessionHash", { length: 128 }),
    status: mysqlEnum("status", ["online", "offline", "waiting", "playing", "completed", "removed"]).default("waiting").notNull(),
    individualScore: int("individualScore").default(0).notNull(),
    joinedAt: timestamp("joinedAt").defaultNow().notNull(),
    lastSeenAt: timestamp("lastSeenAt").defaultNow().notNull(),
  },
  table => ({
    roomPlayerUnique: unique("room_players_room_session_unique").on(table.roomId, table.guestSessionHash),
    roomIdx: index("room_players_room_idx").on(table.roomId),
    teamIdx: index("room_players_team_idx").on(table.teamId),
    roomFk: foreignKey({ columns: [table.roomId], foreignColumns: [gameRooms.id] }).onDelete("cascade"),
    teamFk: foreignKey({ columns: [table.teamId], foreignColumns: [roomTeams.id] }).onDelete("set null"),
    userFk: foreignKey({ columns: [table.userId], foreignColumns: [users.id] }).onDelete("set null"),
  })
);

export const gameSessions = mysqlTable(
  "gameSessions",
  {
    id: int("id").autoincrement().primaryKey(),
    roomId: int("roomId").notNull(),
    status: mysqlEnum("status", ["active", "completed"]).default("active").notNull(),
    startedAt: timestamp("startedAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    roomUnique: unique("game_sessions_room_unique").on(table.roomId),
    roomIdx: index("game_sessions_room_idx").on(table.roomId),
    roomFk: foreignKey({ columns: [table.roomId], foreignColumns: [gameRooms.id] }).onDelete("cascade"),
  })
);

export const teamStageProgress = mysqlTable(
  "teamStageProgress",
  {
    id: int("id").autoincrement().primaryKey(),
    sessionId: int("sessionId").notNull(),
    teamId: int("teamId").notNull(),
    stageId: int("stageId").notNull(),
    revealedPieces: int("revealedPieces").default(0).notNull(),
    totalPieces: int("totalPieces").default(1).notNull(),
    correctCards: int("correctCards").default(0).notNull(),
    wrongCards: int("wrongCards").default(0).notNull(),
    status: mysqlEnum("status", ["waiting", "playing", "completed"]).default("waiting").notNull(),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    teamStageUnique: unique("team_stage_progress_unique").on(table.sessionId, table.teamId, table.stageId),
    sessionIdx: index("team_stage_progress_session_idx").on(table.sessionId),
    teamIdx: index("team_stage_progress_team_idx").on(table.teamId),
    stageIdx: index("team_stage_progress_stage_idx").on(table.stageId),
    sessionFk: foreignKey({ columns: [table.sessionId], foreignColumns: [gameSessions.id] }).onDelete("cascade"),
    teamFk: foreignKey({ columns: [table.teamId], foreignColumns: [roomTeams.id] }).onDelete("cascade"),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("cascade"),
  })
);

export const stagePuzzleConfigs = mysqlTable(
  "stagePuzzleConfigs",
  {
    id: int("id").autoincrement().primaryKey(),
    stageId: int("stageId").notNull(),
    puzzleType: mysqlEnum("puzzleType", ["grid"]).default("grid").notNull(),
    rows: int("rows").default(3).notNull(),
    columns: int("columns").default(3).notNull(),
    totalPieces: int("totalPieces").default(9).notNull(),
    revealStrategy: mysqlEnum("revealStrategy", ["one_per_correct_card"]).default("one_per_correct_card").notNull(),
    difficulty: mysqlEnum("difficulty", ["easy", "medium", "hard"]).default("medium").notNull(),
    aspectRatio: varchar("aspectRatio", { length: 24 }).default("16:9").notNull(),
    focalPointX: int("focalPointX").default(50).notNull(),
    focalPointY: int("focalPointY").default(50).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => ({
    stageUnique: unique("stage_puzzle_configs_stage_unique").on(table.stageId),
    stageIdx: index("stage_puzzle_configs_stage_idx").on(table.stageId),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("cascade"),
  })
);

export const puzzlePieces = mysqlTable(
  "puzzlePieces",
  {
    id: int("id").autoincrement().primaryKey(),
    stageId: int("stageId").notNull(),
    pieceIndex: int("pieceIndex").notNull(),
    rowIndex: int("rowIndex").notNull(),
    columnIndex: int("columnIndex").notNull(),
    xPercent: int("xPercent").notNull(),
    yPercent: int("yPercent").notNull(),
    widthPercent: int("widthPercent").notNull(),
    heightPercent: int("heightPercent").notNull(),
    shapeData: text("shapeData"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    stagePieceUnique: unique("puzzle_pieces_stage_piece_unique").on(table.stageId, table.pieceIndex),
    stageCellUnique: unique("puzzle_pieces_stage_cell_unique").on(table.stageId, table.rowIndex, table.columnIndex),
    stageIdx: index("puzzle_pieces_stage_idx").on(table.stageId),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("cascade"),
  })
);

export const cardClaims = mysqlTable(
  "cardClaims",
  {
    id: int("id").autoincrement().primaryKey(),
    sessionId: int("sessionId").notNull(),
    cardId: int("cardId").notNull(),
    teamId: int("teamId").notNull(),
    playerId: int("playerId").notNull(),
    status: mysqlEnum("status", ["claimed", "placed", "returned"]).default("claimed").notNull(),
    activeCardKey: varchar("activeCardKey", { length: 180 }),
    activeTeamKey: varchar("activeTeamKey", { length: 180 }),
    claimedAt: timestamp("claimedAt").defaultNow().notNull(),
    resolvedAt: timestamp("resolvedAt"),
  },
  table => ({
    sessionCardIdx: index("card_claims_session_card_idx").on(table.sessionId, table.cardId),
    teamIdx: index("card_claims_team_idx").on(table.teamId),
    playerIdx: index("card_claims_player_idx").on(table.playerId),
    activeCardUnique: unique("card_claims_active_card_unique").on(table.activeCardKey),
    activeTeamUnique: unique("card_claims_active_team_unique").on(table.activeTeamKey),
    sessionFk: foreignKey({ columns: [table.sessionId], foreignColumns: [gameSessions.id] }).onDelete("cascade"),
    cardFk: foreignKey({ columns: [table.cardId], foreignColumns: [cards.id] }).onDelete("cascade"),
    teamFk: foreignKey({ columns: [table.teamId], foreignColumns: [roomTeams.id] }).onDelete("cascade"),
    playerFk: foreignKey({ columns: [table.playerId], foreignColumns: [roomPlayers.id] }).onDelete("cascade"),
  })
);

export const scoreLedger = mysqlTable(
  "scoreLedger",
  {
    id: int("id").autoincrement().primaryKey(),
    sessionId: int("sessionId").notNull(),
    roomId: int("roomId").notNull(),
    playerId: int("playerId"),
    teamId: int("teamId"),
    cardId: int("cardId"),
    stageId: int("stageId"),
    eventType: mysqlEnum("eventType", [
      "correct_card",
      "wrong_card",
      "stage_completion",
      "story_completion",
      "finish_bonus",
    ]).notNull(),
    pointsDelta: int("pointsDelta").notNull(),
    idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
    metadata: text("metadata"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    idempotencyUnique: unique("score_ledger_idempotency_unique").on(table.idempotencyKey),
    sessionIdx: index("score_ledger_session_idx").on(table.sessionId),
    teamIdx: index("score_ledger_team_idx").on(table.teamId),
    playerIdx: index("score_ledger_player_idx").on(table.playerId),
    sessionFk: foreignKey({ columns: [table.sessionId], foreignColumns: [gameSessions.id] }).onDelete("cascade"),
    roomFk: foreignKey({ columns: [table.roomId], foreignColumns: [gameRooms.id] }).onDelete("cascade"),
    playerFk: foreignKey({ columns: [table.playerId], foreignColumns: [roomPlayers.id] }).onDelete("set null"),
    teamFk: foreignKey({ columns: [table.teamId], foreignColumns: [roomTeams.id] }).onDelete("set null"),
    cardFk: foreignKey({ columns: [table.cardId], foreignColumns: [cards.id] }).onDelete("set null"),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("set null"),
  })
);

export const teamPuzzleDiscoveries = mysqlTable(
  "teamPuzzleDiscoveries",
  {
    id: int("id").autoincrement().primaryKey(),
    sessionId: int("sessionId").notNull(),
    teamId: int("teamId").notNull(),
    stageId: int("stageId").notNull(),
    pieceId: int("pieceId").notNull(),
    sourceClaimId: int("sourceClaimId"),
    idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
    discoveredAt: timestamp("discoveredAt").defaultNow().notNull(),
  },
  table => ({
    scopePieceUnique: unique("team_puzzle_discoveries_scope_piece_unique").on(table.sessionId, table.teamId, table.stageId, table.pieceId),
    idempotencyUnique: unique("team_puzzle_discoveries_idempotency_unique").on(table.idempotencyKey),
    sessionIdx: index("team_puzzle_discoveries_session_idx").on(table.sessionId),
    teamStageIdx: index("team_puzzle_discoveries_team_stage_idx").on(table.teamId, table.stageId),
    sessionFk: foreignKey({ columns: [table.sessionId], foreignColumns: [gameSessions.id] }).onDelete("cascade"),
    teamFk: foreignKey({ columns: [table.teamId], foreignColumns: [roomTeams.id] }).onDelete("cascade"),
    stageFk: foreignKey({ columns: [table.stageId], foreignColumns: [storyStages.id] }).onDelete("cascade"),
    pieceFk: foreignKey({ columns: [table.pieceId], foreignColumns: [puzzlePieces.id] }).onDelete("cascade"),
    sourceClaimFk: foreignKey({ columns: [table.sourceClaimId], foreignColumns: [cardClaims.id] }).onDelete("set null"),
  })
);

export const auditEvents = mysqlTable(
  "auditEvents",
  {
    id: int("id").autoincrement().primaryKey(),
    actorUserId: int("actorUserId"),
    action: varchar("action", { length: 120 }).notNull(),
    entityType: varchar("entityType", { length: 80 }).notNull(),
    entityId: varchar("entityId", { length: 80 }),
    metadata: text("metadata"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    actorIdx: index("audit_events_actor_idx").on(table.actorUserId),
    entityIdx: index("audit_events_entity_idx").on(table.entityType, table.entityId),
    actorFk: foreignKey({ columns: [table.actorUserId], foreignColumns: [users.id] }).onDelete("set null"),
  })
);

export type Story = typeof stories.$inferSelect;
export type InsertStory = typeof stories.$inferInsert;
export type StoryStage = typeof storyStages.$inferSelect;
export type InsertStoryStage = typeof storyStages.$inferInsert;
export type Card = typeof cards.$inferSelect;
export type InsertCard = typeof cards.$inferInsert;
export type GameRoom = typeof gameRooms.$inferSelect;
export type InsertGameRoom = typeof gameRooms.$inferInsert;
export type RoomTeam = typeof roomTeams.$inferSelect;
export type InsertRoomTeam = typeof roomTeams.$inferInsert;
export type RoomPlayer = typeof roomPlayers.$inferSelect;
export type InsertRoomPlayer = typeof roomPlayers.$inferInsert;
export type GameSession = typeof gameSessions.$inferSelect;
export type InsertGameSession = typeof gameSessions.$inferInsert;
export type TeamStageProgress = typeof teamStageProgress.$inferSelect;
export type InsertTeamStageProgress = typeof teamStageProgress.$inferInsert;
export type StagePuzzleConfig = typeof stagePuzzleConfigs.$inferSelect;
export type InsertStagePuzzleConfig = typeof stagePuzzleConfigs.$inferInsert;
export type PuzzlePiece = typeof puzzlePieces.$inferSelect;
export type InsertPuzzlePiece = typeof puzzlePieces.$inferInsert;
export type CardClaim = typeof cardClaims.$inferSelect;
export type InsertCardClaim = typeof cardClaims.$inferInsert;
export type TeamPuzzleDiscovery = typeof teamPuzzleDiscoveries.$inferSelect;
export type InsertTeamPuzzleDiscovery = typeof teamPuzzleDiscoveries.$inferInsert;
export type ScoreLedgerEntry = typeof scoreLedger.$inferSelect;
export type InsertScoreLedgerEntry = typeof scoreLedger.$inferInsert;
export type AuditEvent = typeof auditEvents.$inferSelect;
export type InsertAuditEvent = typeof auditEvents.$inferInsert;
