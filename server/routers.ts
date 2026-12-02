import { COOKIE_NAME } from "@shared/const";
import { roomStatuses, storyStatuses } from "../drizzle/schema";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  roleProcedure,
  router,
} from "./_core/trpc";
import {
  createCard,
  createStage,
  createStory,
  deleteCard,
  deleteStage,
  getFoundationStats,
  getStagePuzzleConfig,
  getRoleDirectory,
  getStoryWorkspace,
  getRoomByCode,
  getRoomLobby,
  createGameRoom,
  listGameRooms,
  updateGameRoom,
  findRoomPlayer,
  createRoomPlayer,
  updateRoomPlayer,
  countRoomPlayers,
  getRoomPlayer,
  updateRoomPlayers,
  createGameSession,
  getGameSessionByRoom,
  getTeamProgress,
  listTeamProgress,
  listSessionClaims,
  createCardClaim,
  getCardClaim,
  updateCardClaim,
  updateTeamProgress,
  updateGameSession,
  recordScoreLedgerEntry,
  listScoreLedger,
  listPuzzlePieces,
  listTeamPuzzleDiscoveries,
  listStoryPuzzleConfigs,
  listStories,
  recordAuditEvent,
  recordTeamPuzzleDiscovery,
  saveStagePuzzleConfig,
  updateCard,
  updateStage,
  updateStory,
} from "./db";
import { validateStoryForPublishing } from "./contentValidation";
import {
  buildGridPuzzlePieces,
  makePuzzleDiscoveryKey,
  selectNextPuzzlePiece,
} from "./puzzle";
import { toPlayerSafeCard } from "./playerCard";
import { storagePut } from "./storage";
import { hashRoomPassword, makeRoomCode, verifyRoomPassword } from "./roomSecurity";
import { JoinRateLimiter } from "./joinRateLimit";

const normalizeRole = (role: string) => {
  if (role === "admin") return "super_admin";
  if (role === "user") return "player";
  return role;
};
const legacyJoinRateLimiter = new JoinRateLimiter();

const nullableText = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const storyInput = z.object({
  title: z.string().trim().min(2).max(220),
  subtitle: z.string().trim().max(320).nullable().optional(),
  description: z.string().trim().max(10000).nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  educationalObjective: z.string().trim().max(10000).nullable().optional(),
  storyLanguage: z.string().trim().min(2).max(12).default("ar"),
  coverImageUrl: z.string().trim().max(1024).nullable().optional(),
});

const stageInput = z.object({
  storyId: z.number().int().positive(),
  stageNumber: z.number().int().positive().optional(),
  title: z.string().trim().min(2).max(220),
  subtitle: z.string().trim().max(320).nullable().optional(),
  description: z.string().trim().max(10000).nullable().optional(),
  hint: z.string().trim().max(5000).nullable().optional(),
  educationalExplanation: z.string().trim().max(10000).nullable().optional(),
  learningObjective: z.string().trim().max(10000).nullable().optional(),
  imageUrl: z.string().trim().max(1024).nullable().optional(),
  blurredImageUrl: z.string().trim().max(1024).nullable().optional(),
});

const puzzleConfigInput = z.object({
  storyId: z.number().int().positive(),
  stageId: z.number().int().positive(),
  rows: z.number().int().min(1).max(20),
  columns: z.number().int().min(1).max(20),
  totalPieces: z.number().int().min(1).max(400),
});

const cardInput = z.object({
  storyId: z.number().int().positive(),
  stageId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(2).max(220),
  body: z.string().trim().min(2).max(10000),
  detail: z.string().trim().max(10000).nullable().optional(),
  cardType: z
    .enum([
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
    ])
    .default("information"),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  isDistractor: z.boolean().default(false),
  educationalExplanation: z.string().trim().max(10000).nullable().optional(),
  biblicalReference: z.string().trim().max(220).nullable().optional(),
  question: z.string().trim().max(5000).nullable().optional(),
  answer: z.string().trim().max(5000).nullable().optional(),
  active: z.boolean().default(true),
});

async function assertStoryExists(storyId: number) {
  const workspace = await getStoryWorkspace(storyId);
  if (!workspace)
    throw new TRPCError({ code: "NOT_FOUND", message: "Story not found" });
  return workspace;
}

function canChangeStatus(role: string, status: (typeof storyStatuses)[number]) {
  if (role === "super_admin") return true;
  return status === "draft" || status === "under_review";
}

const roomCreateInput = z.object({
  name: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).nullable().optional(),
  storyId: z.number().int().positive(),
  password: z.string().trim().min(4).max(120).nullable().optional(),
  teamCount: z.number().int().min(2).max(12),
  playersPerTeam: z.number().int().min(1).max(20),
  countdownSeconds: z.number().int().min(3).max(30).default(3),
  correctPoints: z.number().int().min(0).max(100).default(1),
  wrongPenalty: z.number().int().min(0).max(100).default(1),
  completionBonus: z.number().int().min(0).max(500).default(10),
});

const roomCodeInput = z.object({ code: z.string().trim().min(4).max(16) });
const guestInput = z.object({
  guestSession: z.string().trim().min(16).max(200),
  displayName: z.string().trim().min(2).max(120),
});
const hashGuest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const teamColors = [
  "gold",
  "teal",
  "blue",
  "coral",
  "purple",
  "green",
  "orange",
  "pink",
  "indigo",
  "lime",
  "cyan",
  "rose",
];
const teamNames = [
  "الفريق الذهبي",
  "الفريق الفيروزي",
  "الفريق الأزرق",
  "الفريق المرجاني",
  "الفريق البنفسجي",
  "الفريق الأخضر",
  "الفريق البرتقالي",
  "الفريق الوردي",
  "الفريق النيلي",
  "الفريق الليموني",
  "الفريق السماوي",
  "الفريق الوردي الداكن",
];

function canManageRoom(userId: number, role: string, hostUserId: number) {
  return (
    role === "super_admin" || (role === "game_host" && userId === hostUserId)
  );
}

async function buildLeaderboard(roomId: number, sessionId: number) {
  const lobby = await getRoomLobby(roomId);
  const session = await getGameSessionByRoom(roomId);
  const sessionProgress = await listTeamProgress(sessionId);
  const ledger = await listScoreLedger(sessionId);
  if (!lobby) return { teams: [], players: [], stages: [] };

  const playerPoints = new Map<number, number>();
  const teamPoints = new Map<number, number>();
  const stageStats = new Map<number, { correct: number; wrong: number; points: number }>();
  for (const player of lobby.players) playerPoints.set(player.id, 0);
  for (const team of lobby.teams) teamPoints.set(team.id, 0);
  for (const entry of ledger) {
    if (entry.playerId) playerPoints.set(entry.playerId, (playerPoints.get(entry.playerId) ?? 0) + entry.pointsDelta);
    if (entry.teamId) teamPoints.set(entry.teamId, (teamPoints.get(entry.teamId) ?? 0) + entry.pointsDelta);
    if (entry.stageId) {
      const current = stageStats.get(entry.stageId) ?? { correct: 0, wrong: 0, points: 0 };
      if (entry.eventType === "correct_card") current.correct += 1;
      if (entry.eventType === "wrong_card") current.wrong += 1;
      current.points += entry.pointsDelta;
      stageStats.set(entry.stageId, current);
    }
  }
  // Preserve visibility for sessions created before the ledger migration.
  if (!ledger.length) {
    for (const player of lobby.players) playerPoints.set(player.id, player.individualScore);
    for (const team of lobby.teams) teamPoints.set(team.id, lobby.players.filter(player => player.teamId === team.id).reduce((sum, player) => sum + player.individualScore, 0));
  }
  const teamCompletion = new Map<number, Date>();
  for (const progress of sessionProgress) {
    if (progress.status === "completed" && progress.completedAt) {
      const current = teamCompletion.get(progress.teamId);
      if (!current || current < progress.completedAt) teamCompletion.set(progress.teamId, progress.completedAt);
    }
  }
  const teams = lobby.teams
    .map(team => ({
      id: team.id,
      name: team.name,
      color: team.color,
      score: teamPoints.get(team.id) ?? 0,
      completedStages: sessionProgress.filter(progress => progress.teamId === team.id && progress.status === "completed").length,
      totalStages: sessionProgress.filter(progress => progress.teamId === team.id).length,
      completedAt: teamCompletion.get(team.id)?.toISOString() ?? null,
      completionSeconds: teamCompletion.has(team.id) && session ? Math.max(0, Math.round((teamCompletion.get(team.id)!.getTime() - session.startedAt.getTime()) / 1000)) : null,
      players: lobby.players.filter(player => player.teamId === team.id).length,
    }))
    .sort((a, b) => b.score - a.score || b.completedStages - a.completedStages || a.id - b.id)
    .map((team, index) => ({ ...team, rank: index + 1 }));
  const players = lobby.players
    .map(player => ({ id: player.id, displayName: player.displayName, teamId: player.teamId, score: playerPoints.get(player.id) ?? 0 }))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .map((player, index) => ({ ...player, rank: index + 1 }));
  const stages = sessionProgress
    .filter((progress, index, rows) => rows.findIndex(row => row.stageId === progress.stageId) === index)
    .map(progress => ({ stageId: progress.stageId, stageNumber: progress.stage.stageNumber, title: progress.stage.title, correct: stageStats.get(progress.stageId)?.correct ?? 0, wrong: stageStats.get(progress.stageId)?.wrong ?? 0, points: stageStats.get(progress.stageId)?.points ?? 0 }));
  return { teams, players, stages, eventCount: ledger.length };
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  foundation: router({
    bootstrap: protectedProcedure.query(async ({ ctx }) => {
      const role = normalizeRole(ctx.user.role);
      const canManageContent = ["super_admin", "content_admin"].includes(role);
      const canManageRooms = ["super_admin", "game_host"].includes(role);
      const canManageUsers = role === "super_admin";
      const stats =
        canManageContent || canManageRooms ? await getFoundationStats() : null;

      return {
        user: {
          id: ctx.user.id,
          name: ctx.user.name,
          email: ctx.user.email,
          role,
          lastSignedIn: ctx.user.lastSignedIn,
        },
        permissions: {
          canManageContent,
          canManageRooms,
          canManageUsers,
          canPlay: true,
        },
        stats,
        roles: await getRoleDirectory(),
      };
    }),
    roleDirectory: protectedProcedure.query(() => getRoleDirectory()),
    stats: adminProcedure.query(() => getFoundationStats()),
    contentAccess: roleProcedure("super_admin", "content_admin").query(() => ({
      allowed: true,
      nextRoute: "/workspace/content",
    })),
  }),

  content: router({
    listStories: adminProcedure.query(() => listStories()),
    getStory: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(({ input }) => assertStoryExists(input.id)),
    validateStory: adminProcedure
      .input(z.object({ id: z.number().int().positive(), target: z.enum(["approved", "published"]) }))
      .query(async ({ input }) => {
        const workspace = await assertStoryExists(input.id);
        const configs = await listStoryPuzzleConfigs(input.id);
        return validateStoryForPublishing(workspace, configs, input.target);
      }),
    uploadImage: adminProcedure
      .input(z.object({
        fileName: z.string().trim().min(1).max(180),
        contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
        dataBase64: z.string().min(1).max(14_000_000),
      }))
      .mutation(async ({ input }) => {
        const data = Buffer.from(input.dataBase64, "base64");
        if (data.length < 1 || data.length > 10 * 1024 * 1024) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "حجم الصورة يجب أن يكون بين 1 بايت و10 ميجابايت." });
        }
        const extension = input.fileName.toLowerCase().match(/\.(jpe?g|png|webp|gif)$/)?.[1] || "bin";
        const { url } = await storagePut(`storyquest/content/${Date.now()}-${randomUUID()}.${extension}`, data, input.contentType);
        return { url };
      }),
    createStory: adminProcedure
      .input(storyInput)
      .mutation(async ({ ctx, input }) => {
        const slugBase = input.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        const slug = `${slugBase || "story"}-${Date.now().toString(36)}`;
        const id = await createStory({
          slug,
          title: input.title,
          subtitle: nullableText(input.subtitle),
          description: nullableText(input.description),
          category: nullableText(input.category),
          educationalObjective: nullableText(input.educationalObjective),
          storyLanguage: input.storyLanguage,
          coverImageUrl: nullableText(input.coverImageUrl),
          status: "draft",
          version: 1,
          createdBy: ctx.user.id,
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "story.created",
          entityType: "story",
          entityId: String(id),
        });
        return { id };
      }),
    updateStory: adminProcedure
      .input(
        storyInput.partial().extend({
          id: z.number().int().positive(),
          status: z.enum(storyStatuses).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.id);
        const role = normalizeRole(ctx.user.role);
        if (input.status && !canChangeStatus(role, input.status)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only super administrators can approve or publish stories",
          });
        }
        if (input.status === "approved" || input.status === "published") {
          const configs = await listStoryPuzzleConfigs(input.id);
          const validation = validateStoryForPublishing(current, configs, input.status);
          if (!validation.valid) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: validation.issues.slice(0, 4).map(issue => issue.message).join(" "),
            });
          }
        }
        const { id, status, ...values } = input;
        await updateStory(input.id, {
          ...values,
          subtitle:
            values.subtitle === undefined
              ? undefined
              : nullableText(values.subtitle),
          description:
            values.description === undefined
              ? undefined
              : nullableText(values.description),
          category:
            values.category === undefined
              ? undefined
              : nullableText(values.category),
          educationalObjective:
            values.educationalObjective === undefined
              ? undefined
              : nullableText(values.educationalObjective),
          coverImageUrl:
            values.coverImageUrl === undefined
              ? undefined
              : nullableText(values.coverImageUrl),
          status,
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: status ? `story.status.${status}` : "story.updated",
          entityType: "story",
          entityId: String(id),
        });
        return { success: true } as const;
      }),
    archiveStory: roleProcedure("super_admin")
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        await assertStoryExists(input.id);
        await updateStory(input.id, { status: "archived" });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "story.archived",
          entityType: "story",
          entityId: String(input.id),
        });
        return { success: true } as const;
      }),
    createStage: adminProcedure
      .input(stageInput)
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        const stageNumber = input.stageNumber ?? current.stages.length + 1;
        if (current.stages.some(stage => stage.stageNumber === stageNumber)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Stage number already exists in this story",
          });
        }
        const id = await createStage({
          storyId: input.storyId,
          stageNumber,
          title: input.title,
          subtitle: nullableText(input.subtitle),
          description: nullableText(input.description),
          hint: nullableText(input.hint),
          educationalExplanation: nullableText(input.educationalExplanation),
          learningObjective: nullableText(input.learningObjective),
          imageUrl: nullableText(input.imageUrl),
          blurredImageUrl: nullableText(input.blurredImageUrl),
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "stage.created",
          entityType: "stage",
          entityId: String(id),
          metadata: JSON.stringify({ storyId: input.storyId }),
        });
        return { id };
      }),
    updateStage: adminProcedure
      .input(
        stageInput.partial().extend({
          id: z.number().int().positive(),
          storyId: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        const existing = current.stages.find(stage => stage.id === input.id);
        if (!existing)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Stage not found in this story",
          });
        if (
          input.stageNumber &&
          current.stages.some(
            stage =>
              stage.id !== input.id && stage.stageNumber === input.stageNumber
          )
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Stage number already exists in this story",
          });
        }
        const { id, storyId, ...values } = input;
        await updateStage(id, {
          ...values,
          storyId,
          subtitle:
            values.subtitle === undefined
              ? undefined
              : nullableText(values.subtitle),
          description:
            values.description === undefined
              ? undefined
              : nullableText(values.description),
          hint:
            values.hint === undefined ? undefined : nullableText(values.hint),
          educationalExplanation:
            values.educationalExplanation === undefined
              ? undefined
              : nullableText(values.educationalExplanation),
          learningObjective:
            values.learningObjective === undefined
              ? undefined
              : nullableText(values.learningObjective),
          imageUrl:
            values.imageUrl === undefined
              ? undefined
              : nullableText(values.imageUrl),
          blurredImageUrl:
            values.blurredImageUrl === undefined
              ? undefined
              : nullableText(values.blurredImageUrl),
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "stage.updated",
          entityType: "stage",
          entityId: String(id),
        });
        return { success: true } as const;
      }),
    getPuzzleConfig: adminProcedure
      .input(z.object({ storyId: z.number().int().positive(), stageId: z.number().int().positive() }))
      .query(async ({ input }) => {
        const workspace = await assertStoryExists(input.storyId);
        if (!workspace.stages.some(stage => stage.id === input.stageId)) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
        }
        return {
          config: await getStagePuzzleConfig(input.stageId),
          pieces: await listPuzzlePieces(input.stageId),
        };
      }),
    savePuzzleConfig: adminProcedure
      .input(puzzleConfigInput)
      .mutation(async ({ ctx, input }) => {
        const workspace = await assertStoryExists(input.storyId);
        if (!workspace.stages.some(stage => stage.id === input.stageId)) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
        }
        if (input.totalPieces !== input.rows * input.columns) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "عدد القطع يجب أن يساوي حاصل ضرب الصفوف في الأعمدة",
          });
        }
        const pieces = buildGridPuzzlePieces(input.stageId, {
          puzzleType: "grid",
          rows: input.rows,
          columns: input.columns,
          totalPieces: input.totalPieces,
        });
        const result = await saveStagePuzzleConfig(
          input.stageId,
          {
            puzzleType: "grid",
            rows: input.rows,
            columns: input.columns,
            totalPieces: input.totalPieces,
            revealStrategy: "one_per_correct_card",
            difficulty: "medium",
            aspectRatio: "16:9",
            focalPointX: 50,
            focalPointY: 50,
          },
          pieces
        );
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "stage.puzzle_configured",
          entityType: "stage",
          entityId: String(input.stageId),
          metadata: JSON.stringify({ storyId: input.storyId, pieceCount: pieces.length }),
        });
        return result;
      }),
    deleteStage: adminProcedure
      .input(
        z.object({
          storyId: z.number().int().positive(),
          id: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        if (!current.stages.some(stage => stage.id === input.id))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Stage not found in this story",
          });
        await deleteStage(input.id);
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "stage.deleted",
          entityType: "stage",
          entityId: String(input.id),
        });
        return { success: true } as const;
      }),
    createCard: adminProcedure
      .input(cardInput)
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        if (
          input.stageId &&
          !current.stages.some(stage => stage.id === input.stageId)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Card stage must belong to the selected story",
          });
        const id = await createCard({
          storyId: input.storyId,
          stageId: input.stageId ?? null,
          title: input.title,
          body: input.body,
          detail: nullableText(input.detail),
          cardType: input.cardType,
          difficulty: input.difficulty,
          isDistractor: input.isDistractor,
          educationalExplanation: nullableText(input.educationalExplanation),
          biblicalReference: nullableText(input.biblicalReference),
          question: nullableText(input.question),
          answer: nullableText(input.answer),
          active: input.active,
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "card.created",
          entityType: "card",
          entityId: String(id),
          metadata: JSON.stringify({ storyId: input.storyId }),
        });
        return { id };
      }),
    updateCard: adminProcedure
      .input(
        cardInput.partial().extend({
          id: z.number().int().positive(),
          storyId: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        const existing = current.cards.find(card => card.id === input.id);
        if (!existing)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Card not found in this story",
          });
        if (
          input.stageId &&
          !current.stages.some(stage => stage.id === input.stageId)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Card stage must belong to the selected story",
          });
        const { id, storyId, ...values } = input;
        await updateCard(id, {
          ...values,
          storyId,
          stageId: values.stageId === undefined ? undefined : values.stageId,
          detail:
            values.detail === undefined
              ? undefined
              : nullableText(values.detail),
          educationalExplanation:
            values.educationalExplanation === undefined
              ? undefined
              : nullableText(values.educationalExplanation),
          biblicalReference:
            values.biblicalReference === undefined
              ? undefined
              : nullableText(values.biblicalReference),
          question:
            values.question === undefined
              ? undefined
              : nullableText(values.question),
          answer:
            values.answer === undefined
              ? undefined
              : nullableText(values.answer),
        });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "card.updated",
          entityType: "card",
          entityId: String(id),
        });
        return { success: true } as const;
      }),
    deleteCard: adminProcedure
      .input(
        z.object({
          storyId: z.number().int().positive(),
          id: z.number().int().positive(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const current = await assertStoryExists(input.storyId);
        if (!current.cards.some(card => card.id === input.id))
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Card not found in this story",
          });
        await deleteCard(input.id);
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "card.deleted",
          entityType: "card",
          entityId: String(input.id),
        });
        return { success: true } as const;
      }),
  }),

  rooms: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const role = normalizeRole(ctx.user.role);
      if (!["super_admin", "game_host"].includes(role)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Room management is not allowed for this role",
        });
      }
      return listGameRooms(role === "super_admin" ? undefined : ctx.user.id);
    }),
    getLobby: publicProcedure.input(roomCodeInput).query(async ({ input }) => {
      const found = await getRoomByCode(input.code);
      if (!found)
        throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
      const lobby = await getRoomLobby(found.room.id);
      if (!lobby)
        throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
      const { passwordHash: _passwordHash, ...safeRoom } = lobby.room;
      return {
        ...lobby,
        room: { ...safeRoom, requiresPassword: Boolean(_passwordHash) },
      };
    }),
    create: roleProcedure("super_admin", "game_host")
      .input(roomCreateInput)
      .mutation(async ({ ctx, input }) => {
        const workspace = await assertStoryExists(input.storyId);
        if (workspace.story.status !== "published") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Only published stories can be used for a room",
          });
        }
        const maxPlayers = input.teamCount * input.playersPerTeam;
        const code = makeRoomCode();
        const passwordHash = input.password ? hashRoomPassword(input.password) : null;
        const roomId = await createGameRoom(
          {
            code,
            name: input.name,
            description: nullableText(input.description),
            storyId: input.storyId,
            hostUserId: ctx.user.id,
            passwordHash,
            status: "open",
            maxPlayers,
            teamCount: input.teamCount,
            playersPerTeam: input.playersPerTeam,
            countdownSeconds: input.countdownSeconds,
            correctPoints: input.correctPoints,
            wrongPenalty: input.wrongPenalty,
            completionBonus: input.completionBonus,
          },
          Array.from({ length: input.teamCount }, (_, index) => ({
            roomId: 0,
            name: teamNames[index],
            color: teamColors[index],
            maxPlayers: input.playersPerTeam,
            assignedStageId: null,
            status: "waiting" as const,
          }))
        );
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "room.created",
          entityType: "room",
          entityId: String(roomId),
          metadata: JSON.stringify({ storyId: input.storyId }),
        });
        return { id: roomId, code };
      }),
    updateStatus: roleProcedure("super_admin", "game_host")
      .input(
        z.object({
          roomId: z.number().int().positive(),
          status: z.enum(roomStatuses),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const lobby = await getRoomLobby(input.roomId);
        if (!lobby)
          throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const role = normalizeRole(ctx.user.role);
        if (!canManageRoom(ctx.user.id, role, lobby.room.hostUserId))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You do not own this room",
          });
        await updateGameRoom(input.roomId, { status: input.status });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: `room.status.${input.status}`,
          entityType: "room",
          entityId: String(input.roomId),
        });
        return { success: true } as const;
      }),
    join: publicProcedure
      .input(
        roomCodeInput
          .merge(guestInput)
          .extend({
            password: z.string().trim().max(120).optional(),
            teamId: z.number().int().positive().optional(),
          })
      )
      .mutation(async ({ ctx, input }) => {
        const joinKey = `${ctx.req.ip ?? ctx.req.socket.remoteAddress ?? "unknown"}:${input.code.trim().toUpperCase()}`;
        const retryAfter = legacyJoinRateLimiter.admit(joinKey);
        if (retryAfter > 0) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `Too many join attempts; retry in ${retryAfter}s` });
        }
        const found = await getRoomByCode(input.code);
        if (!found) {
          legacyJoinRateLimiter.failure(joinKey);
          throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        }
        if (!["open", "lobby"].includes(found.room.status))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This room is no longer accepting players",
          });
        const verification = found.room.passwordHash
          ? verifyRoomPassword(input.password ?? "", found.room.passwordHash)
          : { valid: true, needsUpgrade: false };
        if (!verification.valid) {
          legacyJoinRateLimiter.failure(joinKey);
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Incorrect room password",
          });
        }
        if (found.room.passwordHash && verification.needsUpgrade) {
          await updateGameRoom(found.room.id, { passwordHash: hashRoomPassword(input.password ?? "") });
        }
        const guestSessionHash = hashGuest(input.guestSession);
        const existing = await findRoomPlayer(found.room.id, guestSessionHash);
        if (existing) {
          legacyJoinRateLimiter.reset(joinKey);
          return {
            playerId: existing.id,
            roomCode: found.room.code,
            teamId: existing.teamId,
          };
        }
        const currentCount = await countRoomPlayers(found.room.id);
        if (currentCount >= found.room.maxPlayers)
          throw new TRPCError({
            code: "CONFLICT",
            message: "This room is full",
          });
        const lobby = await getRoomLobby(found.room.id);
        if (!lobby)
          throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const team = input.teamId
          ? lobby.teams.find(item => item.id === input.teamId)
          : lobby.teams
              .map(item => ({
                ...item,
                load: lobby.players.filter(player => player.teamId === item.id)
                  .length,
              }))
              .sort((a, b) => a.load - b.load)[0];
        if (
          !team ||
          lobby.players.filter(player => player.teamId === team.id).length >=
            team.maxPlayers
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "No team has an available seat",
          });
        const playerId = await createRoomPlayer({
          roomId: found.room.id,
          teamId: team.id,
          displayName: input.displayName,
          guestSessionHash,
          status: "waiting",
          individualScore: 0,
        });
        await updateGameRoom(found.room.id, { status: "lobby" });
        legacyJoinRateLimiter.reset(joinKey);
        return { playerId, roomCode: found.room.code, teamId: team.id };
      }),
    ready: publicProcedure
      .input(
        z.object({
          playerId: z.number().int().positive(),
          guestSession: z.string().trim().min(16).max(200),
          ready: z.boolean(),
        })
      )
      .mutation(async ({ input }) => {
        const player = await getRoomPlayer(input.playerId);
        if (
          !player ||
          player.guestSessionHash !== hashGuest(input.guestSession) ||
          player.status === "removed"
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Player session is invalid",
          });
        await updateRoomPlayer(player.id, {
          status: input.ready ? "online" : "waiting",
          lastSeenAt: new Date(),
        });
        return { success: true } as const;
      }),
    start: roleProcedure("super_admin", "game_host")
      .input(z.object({ roomId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const lobby = await getRoomLobby(input.roomId);
        if (!lobby)
          throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const role = normalizeRole(ctx.user.role);
        if (!canManageRoom(ctx.user.id, role, lobby.room.hostUserId))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You do not own this room",
          });
        if (!["open", "lobby"].includes(lobby.room.status))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Room cannot be started from its current state",
          });
        if (
          !lobby.players.length ||
          lobby.players.some(player => player.status !== "online")
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "All players must be ready before starting",
          });
        if (
          lobby.teams.some(
            team => !lobby.players.some(player => player.teamId === team.id)
          )
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Every team needs at least one player",
          });
        await updateGameRoom(input.roomId, { status: "countdown" });
        await recordAuditEvent({
          actorUserId: ctx.user.id,
          action: "room.started",
          entityType: "room",
          entityId: String(input.roomId),
        });
        return { countdownSeconds: lobby.room.countdownSeconds };
      }),
    activate: roleProcedure("super_admin", "game_host")
      .input(z.object({ roomId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const lobby = await getRoomLobby(input.roomId);
        if (!lobby)
          throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const role = normalizeRole(ctx.user.role);
        if (!canManageRoom(ctx.user.id, role, lobby.room.hostUserId))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You do not own this room",
          });
        const workspace = await assertStoryExists(lobby.room.storyId);
        if (!workspace.stages.length)
          throw new TRPCError({ code: "BAD_REQUEST", message: "The story has no playable stages" });
        const validation = validateStoryForPublishing(
          workspace,
          await listStoryPuzzleConfigs(lobby.room.storyId),
          "published"
        );
        if (!validation.valid) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: validation.issues.slice(0, 4).map(issue => issue.message).join(" "),
          });
        }
        const existingSession = await getGameSessionByRoom(input.roomId);
        if (!existingSession) {
          const firstStageNumber = workspace.stages[0].stageNumber;
          const progressRows = workspace.stages.flatMap(stage =>
            lobby.teams.map(team => ({
              sessionId: 0,
              teamId: team.id,
              stageId: stage.id,
              revealedPieces: 0,
              totalPieces: Math.max(1, workspace.cards.filter(card => card.stageId === stage.id && !card.isDistractor).length),
              status: stage.stageNumber === firstStageNumber ? "playing" as const : "waiting" as const,
            }))
          );
          await createGameSession({ roomId: input.roomId, status: "active" }, progressRows);
        }
        await updateGameRoom(input.roomId, { status: "active" });
        await updateRoomPlayers(input.roomId, {
          status: "playing",
          lastSeenAt: new Date(),
        });
        return { success: true } as const;
      }),
  }),

  game: router({
    state: publicProcedure
      .input(roomCodeInput.extend({ playerId: z.number().int().positive(), guestSession: z.string().trim().min(16).max(200) }))
      .query(async ({ input }) => {
        const found = await getRoomByCode(input.code);
        if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const player = await getRoomPlayer(input.playerId);
        if (!player || player.roomId !== found.room.id || player.guestSessionHash !== hashGuest(input.guestSession) || player.status === "removed") throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
        const session = await getGameSessionByRoom(found.room.id);
        if (!session) throw new TRPCError({ code: "BAD_REQUEST", message: "The game has not started yet" });
        const workspace = await assertStoryExists(found.room.storyId);
        const progress = await getTeamProgress(session.id, player.teamId ?? 0);
        const claims = await listSessionClaims(session.id);
        const puzzlePiecesForStage = progress ? await listPuzzlePieces(progress.stageId) : [];
        const discoveredPuzzlePieces = progress && player.teamId
          ? await listTeamPuzzleDiscoveries(session.id, player.teamId, progress.stageId)
          : [];
        const leaderboard = await buildLeaderboard(found.room.id, session.id);
        const activeTeamClaims = claims.filter(claim => claim.status === "claimed" && claim.teamId === player.teamId);
        const placedCardIds = new Set(claims.filter(claim => claim.status === "placed").map(claim => claim.cardId));
        const claimedCardIds = new Set(claims.filter(claim => claim.status === "claimed").map(claim => claim.cardId));
        const deckCards = workspace.cards.filter(card => card.active && !placedCardIds.has(card.id) && !claimedCardIds.has(card.id) && (!progress || card.stageId === null || card.stageId === progress.stageId));
        const lobby = await getRoomLobby(found.room.id);
        const teamScore = leaderboard.teams.find(team => team.id === player.teamId)?.score ?? lobby?.players.filter(item => item.teamId === player.teamId).reduce((sum, item) => sum + item.individualScore, 0) ?? 0;
        return {
          room: { id: found.room.id, code: found.room.code, name: found.room.name, status: found.room.status, storyId: found.room.storyId, correctPoints: found.room.correctPoints, wrongPenalty: found.room.wrongPenalty, completionBonus: found.room.completionBonus },
          story: workspace.story,
          player: { id: player.id, displayName: player.displayName, teamId: player.teamId, individualScore: player.individualScore },
          teamScore,
          progress,
          puzzle: {
            pieces: puzzlePiecesForStage,
            discoveredPieceIds: discoveredPuzzlePieces.map(discovery => discovery.pieceId),
            discoveredPieces: discoveredPuzzlePieces,
            discoveredCount: discoveredPuzzlePieces.length,
            totalPieces: progress?.totalPieces ?? puzzlePiecesForStage.length,
            completed: Boolean(progress && progress.totalPieces > 0 && progress.revealedPieces >= progress.totalPieces),
          },
          deckCount: deckCards.length,
          leaderboard,
          activeTeamClaims: activeTeamClaims.map(claim => ({ id: claim.id, card: toPlayerSafeCard(claim.card), playerId: claim.playerId, claimedAt: claim.claimedAt })),
        };
      }),
    leaderboard: publicProcedure
      .input(roomCodeInput.extend({ playerId: z.number().int().positive(), guestSession: z.string().trim().min(16).max(200) }))
      .query(async ({ input }) => {
        const found = await getRoomByCode(input.code);
        if (!found) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const player = await getRoomPlayer(input.playerId);
        if (!player || player.roomId !== found.room.id || player.guestSessionHash !== hashGuest(input.guestSession) || player.status === "removed") throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
        const session = await getGameSessionByRoom(found.room.id);
        if (!session) throw new TRPCError({ code: "BAD_REQUEST", message: "The game has not started yet" });
        return buildLeaderboard(found.room.id, session.id);
      }),
    drawCard: publicProcedure
      .input(roomCodeInput.extend({ playerId: z.number().int().positive(), guestSession: z.string().trim().min(16).max(200) }))
      .mutation(async ({ input }) => {
        const found = await getRoomByCode(input.code);
        if (!found || found.room.status !== "active") throw new TRPCError({ code: "BAD_REQUEST", message: "The game is not active" });
        const player = await getRoomPlayer(input.playerId);
        if (!player || player.roomId !== found.room.id || player.guestSessionHash !== hashGuest(input.guestSession) || player.status === "removed") throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
        const session = await getGameSessionByRoom(found.room.id);
        const progress = session && player.teamId ? await getTeamProgress(session.id, player.teamId) : null;
        if (!session || !progress) throw new TRPCError({ code: "BAD_REQUEST", message: "Your team has completed the story" });
        const claims = await listSessionClaims(session.id);
        if (claims.some(claim => claim.status === "claimed" && claim.teamId === player.teamId)) throw new TRPCError({ code: "CONFLICT", message: "Return or place your team's current card first" });
        const workspace = await assertStoryExists(found.room.storyId);
        const unavailable = new Set(claims.filter(claim => claim.status === "claimed" || claim.status === "placed").map(claim => claim.cardId));
        const available = workspace.cards.filter(card => card.active && !unavailable.has(card.id) && (card.stageId === null || card.stageId === progress.stageId));
        if (!available.length) throw new TRPCError({ code: "CONFLICT", message: "The deck is empty" });
        const card = available[Math.floor(Math.random() * available.length)];
        let claimId: number;
        try {
          claimId = await createCardClaim({
            sessionId: session.id,
            cardId: card.id,
            teamId: player.teamId!,
            playerId: player.id,
            status: "claimed",
            activeCardKey: `session:${session.id}:card:${card.id}`,
            activeTeamKey: `session:${session.id}:team:${player.teamId}`,
          });
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code === "ER_DUP_ENTRY") {
            throw new TRPCError({ code: "CONFLICT", message: "The card or team claim was taken concurrently" });
          }
          throw error;
        }
        return { claimId, card: toPlayerSafeCard(card) };
      }),
    returnCard: publicProcedure
      .input(z.object({ claimId: z.number().int().positive(), playerId: z.number().int().positive(), guestSession: z.string().trim().min(16).max(200) }))
      .mutation(async ({ input }) => {
        const claim = await getCardClaim(input.claimId);
        const player = await getRoomPlayer(input.playerId);
        if (!claim || !player || player.guestSessionHash !== hashGuest(input.guestSession) || player.teamId !== claim.teamId || claim.status !== "claimed") throw new TRPCError({ code: "FORBIDDEN", message: "This card cannot be returned by your team" });
        await updateCardClaim(claim.id, { status: "returned", activeCardKey: null, activeTeamKey: null, resolvedAt: new Date() });
        return { success: true } as const;
      }),
    placeCard: publicProcedure
      .input(z.object({ claimId: z.number().int().positive(), playerId: z.number().int().positive(), guestSession: z.string().trim().min(16).max(200) }))
      .mutation(async ({ input }) => {
        const claim = await getCardClaim(input.claimId);
        const player = await getRoomPlayer(input.playerId);
        if (!claim || !player || player.guestSessionHash !== hashGuest(input.guestSession) || player.teamId !== claim.teamId || claim.status !== "claimed") throw new TRPCError({ code: "FORBIDDEN", message: "This card cannot be placed by your team" });
        const found = await getRoomLobby(player.roomId);
        const session = await getGameSessionByRoom(player.roomId);
        const progress = session && player.teamId ? await getTeamProgress(session.id, player.teamId) : null;
        if (!found || !session || !progress) throw new TRPCError({ code: "BAD_REQUEST", message: "Your team has no active stage" });
        const correct = claim.card.stageId === progress.stageId && !claim.card.isDistractor;
        if (!correct) {
          await recordScoreLedgerEntry({
            sessionId: session.id,
            roomId: player.roomId,
            playerId: player.id,
            teamId: claim.teamId,
            cardId: claim.cardId,
            stageId: progress.stageId,
            eventType: "wrong_card",
            pointsDelta: -found.room.wrongPenalty,
            idempotencyKey: `wrong-card:${claim.id}`,
          });
          await updateCardClaim(claim.id, { status: "returned", activeCardKey: null, activeTeamKey: null, resolvedAt: new Date() });
          await updateTeamProgress(progress.id, { wrongCards: progress.wrongCards + 1 });
          await updateRoomPlayer(player.id, { individualScore: Math.max(0, player.individualScore - found.room.wrongPenalty), lastSeenAt: new Date() });
          return { correct: false, score: Math.max(0, player.individualScore - found.room.wrongPenalty), completed: false };
        }
        const puzzlePiecesForStage = await listPuzzlePieces(progress.stageId);
        if (!puzzlePiecesForStage.length) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "لا توجد قطع Puzzle مُولدة لهذه المرحلة",
          });
        }
        const discoveredPuzzlePieces = await listTeamPuzzleDiscoveries(
          session.id,
          claim.teamId,
          progress.stageId
        );
        const nextPuzzlePiece = selectNextPuzzlePiece(
          puzzlePiecesForStage,
          new Set(discoveredPuzzlePieces.map(discovery => discovery.pieceId))
        );
        if (!nextPuzzlePiece) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "اكتملت قطع Puzzle لهذه المرحلة بالفعل",
          });
        }
        const discovery = await recordTeamPuzzleDiscovery({
          sessionId: session.id,
          teamId: claim.teamId,
          stageId: progress.stageId,
          pieceId: nextPuzzlePiece.id,
          sourceClaimId: claim.id,
          idempotencyKey: makePuzzleDiscoveryKey(
            session.id,
            claim.teamId,
            progress.stageId,
            claim.id
          ),
        });
        if (!discovery) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "تعذر تسجيل قطعة Puzzle المكتشفة",
          });
        }
        const revealedPieces = Math.min(
          progress.totalPieces,
          discoveredPuzzlePieces.length + 1
        );
        const completed = revealedPieces >= progress.totalPieces;
        await recordScoreLedgerEntry({
          sessionId: session.id,
          roomId: player.roomId,
          playerId: player.id,
          teamId: claim.teamId,
          cardId: claim.cardId,
          stageId: progress.stageId,
          eventType: "correct_card",
          pointsDelta: found.room.correctPoints,
          idempotencyKey: `correct-card:${claim.id}`,
        });
        await updateCardClaim(claim.id, { status: "placed", activeCardKey: null, activeTeamKey: null, resolvedAt: new Date() });
        await updateTeamProgress(progress.id, { revealedPieces, correctCards: progress.correctCards + 1, status: completed ? "completed" : "playing", completedAt: completed ? new Date() : null });
        await updateRoomPlayer(player.id, { individualScore: player.individualScore + found.room.correctPoints, lastSeenAt: new Date() });
        if (completed && session) {
          const stageBonus = found.room.completionBonus;
          for (const teammate of found.players.filter(item => item.teamId === player.teamId)) {
            await recordScoreLedgerEntry({
              sessionId: session.id,
              roomId: player.roomId,
              playerId: teammate.id,
              teamId: claim.teamId,
              stageId: progress.stageId,
              eventType: "stage_completion",
              pointsDelta: stageBonus,
              idempotencyKey: `stage-completion:${session.id}:${claim.teamId}:${progress.stageId}:player:${teammate.id}`,
            });
            const teammateScore = teammate.individualScore + (teammate.id === player.id ? found.room.correctPoints : 0);
            await updateRoomPlayer(teammate.id, { individualScore: teammateScore + stageBonus, lastSeenAt: new Date() });
          }
          const allProgress = await listTeamProgress(session.id);
          const next = allProgress.find(item => item.teamId === player.teamId && item.status === "waiting");
          if (next) await updateTeamProgress(next.id, { status: "playing" });
          const remaining = allProgress.some(item => item.status !== "completed" && item.id !== progress.id);
          if (!remaining && !next) {
            for (const finisher of found.players) {
              await recordScoreLedgerEntry({
                sessionId: session.id,
                roomId: player.roomId,
                playerId: finisher.id,
                teamId: finisher.teamId,
                eventType: "story_completion",
                pointsDelta: 0,
                idempotencyKey: `story-completion:${session.id}:player:${finisher.id}`,
              });
            }
            await updateGameSession(session.id, { status: "completed", completedAt: new Date() });
            await updateGameRoom(player.roomId, { status: "completed" });
          }
        }
        return {
          correct: true,
          score: player.individualScore + found.room.correctPoints + (completed ? found.room.completionBonus : 0),
          completed,
          puzzlePiece: nextPuzzlePiece,
        };
      }),
  }),
});

export type AppRouter = typeof appRouter;
