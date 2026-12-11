// The StoryQuest Worker API.
//
// This router replaces `server/routers.ts` (Express + MySQL + Manus auth) while
// keeping the same tRPC procedure names and payload shapes, so the existing
// React screens run unchanged against the new backend.
//
// Layer responsibilities:
//   * zod           — input validation
//   * repo.ts       — SQL, always through DTO serialisers
//   * supabase.rpc  — every authoritative game mutation (atomic, H3)
//   * this file     — authorisation, error mapping, orchestration

import { TRPCError, initTRPC } from "@trpc/server";
import superjson from "superjson";
import { ZodError, z } from "zod";
import type { Db } from "./repo";
import type { AuthUser } from "./auth";
import {
  ROLE_DIRECTORY,
  savePlayerAvatar,
  buildLeaderboard,
  createCardRow,
  createRoom,
  createStageRow,
  createStoryRow,
  duplicateStory,
  listRoomStories,
  deleteCardRow,
  deleteStageRow,
  foundationStats,
  getLobby,
  autoAssignPlayers,
  normalizePlayMode,
  setPlayerTeam,
  setTeamLocked,
  TEAM_ASSIGNMENT_MODES,
  getPlayableStory,
  listCompletedStageIds,
  getPlayer,
  listAcceptedCards,
  listCategories,
  listCategoryProgress,
  listStageCategoryLimits,
  saveStageCategoryLimits,
  updateCategoryRow,
  getPuzzleConfig,
  getRoomByCode,
  getRoomById,
  getSessionByRoom,
  getStoryWorkspace,
  getTeamProgress,
  listDiscoveries,
  listPuzzlePieces,
  listRooms,
  listGameStateClaims,
  listSessionScores,
  listStories,
  recordAuditEvent,
  listAuditEvents,
  listUsers,
  listPendingRoleRequests,
  getRoleRequest,
  getLatestRoleRequest,
  createRoleRequest,
  decideRoleRequest,
  countUsersByRole,
  getProfileRole,
  updateProfileRole,
  canHostTransition,
  closeRoomRecorded,
  reopenRoomRecorded,
  roomClosureDto,
  transitionRoom,
  completeSession,
  removeRoomPlayer,
  buildRoomReport,
  linkPlayerProfile,
  savePuzzleConfig,
  updateCardRow,
  updatePlayer,
  updateRoom,
  updateStageRow,
  updateStoryRow,
  uploadArtwork,
  findPlayerBySession,
  isMissingFunction,
} from "./repo";
import { buildTeamActivity } from "./activity";
import { buildAchievements } from "./achievements";
import { buildGridPuzzlePieces, validateStoryForPublishing } from "./validation";
import { ROLE_CAPABILITIES, can, hasRole } from "./auth";
import type { Env } from "./env";
import { loadDashboard } from "./dashboard";
import { contentCache } from "./contentCache";
import { moveUpdate, notifyRoom, startRoomCountdown } from "./notify";
import { AVATAR_KEY_MAX_LENGTH, isValidAvatarKey } from "../shared/avatar";
import { maskUnrevealedStageImages, publicCard, publicStage, publicStory } from "./dto";
import { DbError, toDbError } from "./supabase";
import {
  createWithRoomCodeRetries,
  hashRoomPassword,
  RoomCodeCollisionError,
  verifyRoomPassword,
} from "./roomSecurity";
import { JoinRateLimiter } from "./joinRateLimit";

/**
 * Self-service sign-ups per client address and isolate. A class often signs
 * up from one school network, so the budget is generous; it stops a script
 * that floods the auth table, while Cloudflare's edge rules stay the global
 * control. Every attempt counts, so a script cannot probe addresses freely.
 */
const SIGNUP_LIMIT = { attempts: 20, windowMs: 3_600_000 } as const;
const defaultSignupRateLimiter = new JoinRateLimiter({
  maxAttemptsPerWindow: SIGNUP_LIMIT.attempts,
  windowMs: SIGNUP_LIMIT.windowMs,
});

export type Context = {
  db: Db;
  user: AuthUser | null;
  /** Present on the Worker; omitted by unit tests that build a caller directly. */
  env?: Env;
  clientIp?: string;
  joinRateLimiter?: JoinRateLimiter;
  /** Limits self-service sign-ups per client address; tests pass their own. */
  signupRateLimiter?: JoinRateLimiter;
  /**
   * Puzzle layouts the client already holds (`x-sq-known-pieces`, see
   * piecesKey): game.state then omits that stage's pieces, which are by far
   * the largest part of a snapshot and do not change during a game.
   */
  knownPieces?: readonly string[];
};

/** Identifies one cut of a stage's picture: a recut retires every piece and inserts new ones. */
export function piecesKey(stageId: number, pieces: readonly { id: number }[]) {
  if (pieces.length === 0) return null;
  let low = pieces[0].id;
  let high = pieces[0].id;
  for (const piece of pieces) {
    if (piece.id < low) low = piece.id;
    if (piece.id > high) high = piece.id;
  }
  return `${stageId}.${pieces.length}.${low}.${high}`;
}

/** Parses the `x-sq-known-pieces` header: at most 20 well-formed keys. */
export function parseKnownPieces(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map(item => item.trim())
    .filter(item => /^\d{1,12}\.\d{1,4}\.\d{1,15}\.\d{1,15}$/.test(item))
    .slice(0, 20);
}

/**
 * A stage room whose story starts by itself (stories.auto_start): once every
 * group is full or closed by the host, and nobody but the host waits without
 * a stage, the countdown starts as if the host had pressed start. Best effort:
 * a failure only leaves the start to the host.
 */
async function maybeAutoStart(ctx: Context, roomId: number) {
  try {
    const lobby = await getLobby(ctx.db, roomId);
    if (!lobby || lobby.room.playMode !== "stages" || !lobby.autoStart) return false;
    if (!["open", "lobby"].includes(lobby.room.status)) return false;
    const seated = (teamId: number) => lobby.players.filter(player => player.teamId === teamId).length;
    if (!lobby.teams.length || !lobby.players.some(player => player.teamId !== null)) return false;
    if (lobby.players.some(player => player.teamId === null && !player.isHost)) return false;
    if (!lobby.teams.every(team => team.locked || seated(team.id) >= team.maxPlayers)) return false;

    const room = await getRoomById(ctx.db, roomId);
    if (!room) return false;
    const startedAt = await startRoomCountdown(ctx.env, {
      roomCode: room.code,
      hostProfileId: room.host_id,
      allowUnready: true,
    });
    if (startedAt && startedAt.ok === false) return false;
    if (!startedAt) await updateRoom(ctx.db, roomId, { status: "countdown" });
    await recordAuditEvent(ctx.db, {
      actorId: room.host_id,
      action: "room.auto_started",
      entityType: "room",
      entityId: String(roomId),
    });
    return true;
  } catch (error) {
    console.warn("[rooms] auto start failed", roomId, (error as Error)?.message);
    return false;
  }
}

/** Room code for a player, used to address the realtime channel. */
async function roomCodeForPlayer(db: Db, playerId: number): Promise<string | null> {
  const player = await getPlayer(db, playerId);
  if (!player) return null;
  const room = await getRoomById(db, player.room_id);
  return room?.code ?? null;
}

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  // Every error carries a stable machine code (`appCode`) so clients can show
  // a localized message instead of the raw server text.
  errorFormatter({ shape, error }) {
    // Input that fails validation names its fields, so the app can say which
    // one is wrong instead of a generic error.
    const invalidFields =
      error.cause instanceof ZodError
        ? [...new Set(error.cause.issues.map(issue => issue.path.map(String).join(".")).filter(Boolean))]
        : undefined;
    // Never send the server's stack trace (file paths, line numbers) to a
    // client, and keep an unexpected failure's text (which can carry database
    // detail) in the server log only: fail() logs it before it gets here.
    const { stack: _stack, ...data } = shape.data;
    const internal = data.code === "INTERNAL_SERVER_ERROR";
    return {
      ...shape,
      message: internal ? "Internal server error" : shape.message,
      data: {
        ...data,
        // An internal failure's code is a database detail (PGRST202, 42501, ...).
        appCode: invalidFields ? "INVALID_INPUT" : internal ? null : appCodeOf(error),
        ...(invalidFields ? { invalidFields } : {}),
      },
    };
  },
  // Workers have no NODE_ENV, so tRPC would otherwise treat production as dev.
  isDev: false,
});

/** The machine code of an error: the SQL RPC code, or a `CODE:` message prefix. */
export function appCodeOf(error: TRPCError): string | null {
  const cause = error.cause;
  if (cause instanceof DbError && /^[A-Z][A-Z0-9_]{2,40}$/.test(cause.code)) return cause.code;
  return /^([A-Z][A-Z0-9_]{2,40}):/.exec(error.message)?.[1] ?? null;
}

export const router = t.router;
export const publicProcedure = t.procedure;

const requireUser = t.middleware(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Please login (10001)" });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const protectedProcedure = t.procedure.use(requireUser);

function roleProcedure(...allowed: AuthUser["role"][]) {
  return t.procedure.use(({ ctx, next }) => {
    if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Please login (10001)" });
    if (!hasRole(ctx.user, ...allowed)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "You do not have required permission (10002)" });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

export const adminProcedure = roleProcedure(...ROLE_CAPABILITIES.manageContent);
const hostProcedure = roleProcedure(...ROLE_CAPABILITIES.hostRooms);
const userAdminProcedure = roleProcedure(...ROLE_CAPABILITIES.manageUsers);
const auditProcedure = roleProcedure(...ROLE_CAPABILITIES.viewAuditLog);

// ---------------------------------------------------------------------------
// Error mapping: SQL RPC codes → tRPC codes
// ---------------------------------------------------------------------------

/** Rooms that are waiting for their players and may start. */
const ACTIVATABLE_ROOM_STATUSES = new Set(["open", "lobby", "countdown"]);

const NOT_FOUND_CODES = new Set(["ROOM_NOT_FOUND", "CLAIM_NOT_FOUND", "STORY_NOT_FOUND", "PLAYER_NOT_FOUND", "TEAM_NOT_FOUND"]);
const FORBIDDEN_CODES = new Set([
  "ROOM_PASSWORD",
  "CLAIM_FORBIDDEN",
  "INVALID_PLAYER_SESSION",
  "ROOM_FORBIDDEN",
  "P0001_FORBIDDEN",
  "PLAYER_REMOVED",
  "TEAM_CHOICE_DISABLED",
  "TEAM_SWITCH_DISABLED",
  "TEAM_LOCKED",
]);
const CONFLICT_CODES = new Set([
  "STAGE_IN_PLAY",
  "ROOM_FULL",
  "NO_SEAT",
  "CLAIM_ACTIVE",
  "DECK_EMPTY",
  "CLAIM_RESOLVED",
  "PUZZLE_COMPLETE",
  "TEAM_COMPLETED",
  "ROOM_CLOSED",
  "LAST_SUPER_ADMIN",
  "TEAM_FULL",
  "TEAMS_LOCKED",
]);

/** Wraps a handler so database/SQL failures become typed tRPC errors. */
function fail(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  const dbError = error instanceof DbError ? error : null;
  const code = dbError?.code ?? "INTERNAL_SERVER_ERROR";
  const message = dbError?.message ?? (error as Error)?.message ?? "Unexpected server error";

  const cause = dbError ?? undefined;
  if (NOT_FOUND_CODES.has(code)) throw new TRPCError({ code: "NOT_FOUND", message, cause });
  if (FORBIDDEN_CODES.has(code)) throw new TRPCError({ code: "FORBIDDEN", message, cause });
  if (CONFLICT_CODES.has(code)) throw new TRPCError({ code: "CONFLICT", message, cause });
  if (
    code === "GAME_NOT_ACTIVE" ||
    code === "NO_ACTIVE_STAGE" ||
    code === "STORY_NOT_PLAYABLE" ||
    code === "NO_TEAM" ||
    code === "BAD_REQUEST"
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message, cause });
  }
  console.error("[worker] unhandled error", code, message);
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message, cause });
}

async function rpc<T>(db: Db, name: string, args: Record<string, unknown>): Promise<T> {
  try {
    const { data, error } = await db.rpc(name, args);
    // PostgreSQL raises `P0001` with a `CODE: message` prefix; toDbError turns
    // that into a stable machine code the router can map to a tRPC error.
    if (error) throw toDbError(error);
    return data as T;
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Shared input schemas
// ---------------------------------------------------------------------------

const roomCodeInput = z.object({ code: z.string().trim().min(4).max(16) });
const guestInput = z.object({
  guestSession: z.string().trim().min(16).max(200),
  displayName: z.string().trim().min(2).max(120),
});
const avatarKeyInput = z
  .string()
  .max(AVATAR_KEY_MAX_LENGTH)
  .refine(isValidAvatarKey, { message: "Unknown avatar" });
const playerSessionInput = roomCodeInput.extend({
  playerId: z.number().int().positive(),
  guestSession: z.string().trim().min(16).max(200),
});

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
  missionBrief: z.string().trim().max(10000).nullable().optional(),
  finalObjective: z.string().trim().max(2000).nullable().optional(),
  conclusionText: z.string().trim().max(10000).nullable().optional(),
  learningSummary: z.string().trim().max(10000).nullable().optional(),
  storyLanguage: z.string().trim().min(2).max(12).default("ar"),
  coverImageUrl: z.string().trim().max(1024).nullable().optional(),
  /** A stage room starts by itself once every group is full or closed. */
  autoStart: z.boolean().optional(),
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
  chapterIntro: z.string().trim().max(10000).nullable().optional(),
  objective: z.string().trim().max(2000).nullable().optional(),
  discoveryTitle: z.string().trim().max(220).nullable().optional(),
  discoveryText: z.string().trim().max(10000).nullable().optional(),
  imageUrl: z.string().trim().max(1024).nullable().optional(),
  blurredImageUrl: z.string().trim().max(1024).nullable().optional(),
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
  /** Mandatory: every card belongs to exactly one of the four categories. */
  categoryId: z.number().int().positive(),
  puzzlePieceId: z.number().int().positive().nullable().optional(),
});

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
  teamAssignmentMode: z.enum(TEAM_ASSIGNMENT_MODES).default("auto"),
  allowTeamSwitch: z.boolean().default(true),
  /**
   * 'teams': every team plays every stage. 'stages': one group per stage of
   * the story; teamCount is then the story's stage count and players choose
   * their stage in the lobby.
   */
  playMode: z.enum(["teams", "stages"]).default("teams"),
});

/** A stage room has one group per stage; the database allows up to 40. */
const MAX_STAGE_GROUPS = 40;

const TEAM_COLORS = ["gold", "teal", "blue", "coral", "purple", "green", "orange", "pink", "indigo", "lime", "cyan", "rose"];
const TEAM_NAMES = [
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

/**
 * Story-mission columns (migration 20261207120000) are written only when they
 * carry text or clear text that is already stored, so a Worker deployed ahead
 * of the migration keeps saving stories that do not use them.
 */
function narrativeColumns(fields: Record<string, string | null | undefined>) {
  const columns: Record<string, string> = {};
  for (const [column, value] of Object.entries(fields)) {
    const text = nullableText(value);
    if (text !== null) columns[column] = text;
  }
  return columns;
}

function addNarrative(
  patch: Record<string, unknown>,
  fields: Record<string, [string | null | undefined, string | null | undefined]>
) {
  for (const [column, [next, current]] of Object.entries(fields)) {
    if (next === undefined) continue;
    const value = nullableText(next);
    if (value !== null || (current ?? null) !== null) patch[column] = value;
  }
}

async function assertStoryExists(db: Db, storyId: number) {
  const workspace = await getStoryWorkspace(db, storyId);
  if (!workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Story not found" });
  return workspace;
}

function canManageRoom(user: AuthUser, roomHostId: string) {
  return can(user, "manageAllRooms") || (can(user, "hostRooms") && user.id === roomHostId);
}

/**
 * Draws are refused by sq_draw_card unless the room is active, but resolving
 * a card already in hand is not. The Worker is the only caller of those
 * functions, so it enforces a host's pause for every gameplay action here.
 */
async function assertPlayerRoomActive(db: Db, playerId: number) {
  const player = await getPlayer(db, playerId);
  if (!player) throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
  if (player.status === "removed") {
    throw new TRPCError({ code: "FORBIDDEN", message: "PLAYER_REMOVED: The host removed you from this room" });
  }
  const room = await getRoomById(db, Number(player.room_id));
  if (room?.status === "paused") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "GAME_PAUSED: The host paused the game" });
  }
  if (room?.status === "closed") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "GAME_ROOM_CLOSED: The room is closed" });
  }
  if (room && room.status !== "active") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "GAME_NOT_ACTIVE: The game is not active" });
  }
}

/**
 * Decodes base64 with a plain loop. `Uint8Array.from(atob(x), fn)` calls a
 * function per byte, which on a multi-megabyte photo can exceed the Worker's
 * CPU limit — the platform then answers with an HTML error page.
 */
export function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Checks the file signature, so a renamed non-image is not stored as one. */
export function matchesImageSignature(bytes: Uint8Array, contentType: string) {
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  switch (contentType) {
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/gif":
      return starts(0x47, 0x49, 0x46, 0x38);
    case "image/webp":
      return starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    default:
      return false;
  }
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export const appRouter = router({
  system: router({
    health: publicProcedure.query(() => ({ ok: true, backend: "cloudflare-worker", database: "supabase" })),
  }),

  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user),
    /**
     * Self-service sign-up without any e-mail. The account is created on the
     * server, already confirmed, so the person signs in straight away and no
     * SMTP server is needed. It is ALWAYS a player: the profile role comes
     * from the column default and nothing in the input can change it. A
     * supervisor wish only files a request that a super admin decides.
     * `app_metadata.self_registered` (which a user cannot edit) marks that
     * nobody has verified the address, so the admin console can say so.
     */
    register: publicProcedure
      .input(
        z.object({
          email: z.string().trim().toLowerCase().email().max(254),
          password: z.string().min(8).max(72),
          name: z.string().trim().max(80).optional(),
          requestSupervisor: z.boolean().default(false),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const limiter = ctx.signupRateLimiter ?? defaultSignupRateLimiter;
          const admission = limiter.recordAttempt(`signup:${ctx.clientIp ?? "unknown"}`);
          if (!admission.allowed) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: `Too many sign-ups from this network; retry in ${admission.retryAfterSeconds}s`,
            });
          }
          const name = input.name || input.email.split("@")[0];
          const { data, error } = await ctx.db.auth.admin.createUser({
            email: input.email,
            password: input.password,
            email_confirm: true,
            user_metadata: {
              full_name: name,
              // Only a request: the auth trigger files it, a super admin decides.
              ...(input.requestSupervisor ? { requested_role: "game_host" } : {}),
            },
            app_metadata: { self_registered: true },
          });
          if (error || !data?.user) {
            const message = error?.message ?? "";
            if (/already|registered|exists/i.test(message) || error?.status === 422) {
              throw new TRPCError({ code: "CONFLICT", message: "EMAIL_TAKEN: This e-mail already has an account" });
            }
            console.error("[worker] self sign-up failed", error?.status ?? "");
            throw new TRPCError({ code: "BAD_REQUEST", message: "Could not create the account" });
          }
          const userId = data.user.id;
          // The auth trigger inserts the profile; this sets the name, and
          // inserts the row itself if the trigger is missing. `role` is never
          // written, so the row keeps the column default: player.
          const named = await ctx.db.from("profiles").update({ display_name: name }).eq("id", userId).select("id");
          let profileError = named.error;
          if (!profileError && !(named.data ?? []).length) {
            ({ error: profileError } = await ctx.db
              .from("profiles")
              .insert({ id: userId, email: input.email, display_name: name }));
          }
          if (profileError) {
            await ctx.db.auth.admin.deleteUser(userId).catch(() => undefined);
            throw toDbError(profileError);
          }
          // The trigger files the request too; this is a no-op when it did.
          if (input.requestSupervisor) await createRoleRequest(ctx.db, userId);
          await recordAuditEvent(ctx.db, {
            actorId: userId,
            action: "user.self_registered",
            entityType: "user",
            entityId: userId,
            metadata: { requestedSupervisor: input.requestSupervisor },
          });
          return { success: true as const };
        } catch (error) {
          return fail(error);
        }
      }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      // Supabase sessions live in the browser; the server has no cookie to clear.
      if (ctx.user) {
        await ctx.db
          .from("profiles")
          .update({ last_signed_in: new Date().toISOString() })
          .eq("id", ctx.user.id);
      }
      return { success: true } as const;
    }),
  }),

  foundation: router({
    /**
     * A signed-in player asks to become a supervisor; a super admin decides
     * (users.decideRequest). One pending request at a time, and not again
     * within a day of a rejection.
     */
    requestSupervisor: protectedProcedure.mutation(async ({ ctx }) => {
      try {
        if (ctx.user.role !== "player") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Your account already has a staff role" });
        }
        const latest = await getLatestRoleRequest(ctx.db, ctx.user.id);
        if (latest?.status === "pending") return { success: true as const, status: "pending" as const };
        if (latest?.status === "rejected" && latest.decided_at && Date.now() - Date.parse(latest.decided_at) < 24 * 3600_000) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Your last request was declined; try again tomorrow" });
        }
        const created = await createRoleRequest(ctx.db, ctx.user.id);
        if (!created && !(await getLatestRoleRequest(ctx.db, ctx.user.id))) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Supervisor requests are not available yet" });
        }
        return { success: true as const, status: "pending" as const };
      } catch (error) {
        return fail(error);
      }
    }),

    bootstrap: protectedProcedure.query(async ({ ctx }) => {
      try {
        const canManageContent = can(ctx.user, "manageContent");
        const canManageRooms = can(ctx.user, "hostRooms");
        const canManageUsers = can(ctx.user, "manageUsers");
        const canViewAuditLog = can(ctx.user, "viewAuditLog");
        const [stats, latestRequest] = await Promise.all([
          canManageContent || canManageRooms ? foundationStats(ctx.db) : Promise.resolve(null),
          // A player sees where their supervisor request stands.
          ctx.user.role === "player" ? getLatestRoleRequest(ctx.db, ctx.user.id) : Promise.resolve(null),
        ]);
        return {
          roleRequest: latestRequest
            ? { status: latestRequest.status, createdAt: latestRequest.created_at, decidedAt: latestRequest.decided_at }
            : null,
          // A player may ask to supervise only once requests are installed.
          supervisorRequests: ctx.user.role === "player" && latestRequest !== undefined,
          user: ctx.user,
          permissions: { canManageContent, canManageRooms, canManageUsers, canViewAuditLog, canPlay: true },
          stats,
          roles: ROLE_DIRECTORY,
        };
      } catch (error) {
        return fail(error);
      }
    }),
    /**
     * The admin dashboard. Content admins and hosts only; rooms, players and
     * scores are limited to the viewer's own rooms unless they may manage
     * every room, and the user count needs the user-management capability.
     */
    dashboard: protectedProcedure.query(async ({ ctx }) => {
      try {
        if (!can(ctx.user, "manageContent") && !can(ctx.user, "hostRooms")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "You do not have required permission" });
        }
        return await loadDashboard(ctx.db, {
          hostId: can(ctx.user, "manageAllRooms") ? undefined : ctx.user.id,
          includeUsers: can(ctx.user, "manageUsers"),
        });
      } catch (error) {
        return fail(error);
      }
    }),
    roleDirectory: protectedProcedure.query(() => ROLE_DIRECTORY),
    stats: adminProcedure.query(async ({ ctx }) => {
      try {
        return await foundationStats(ctx.db);
      } catch (error) {
        return fail(error);
      }
    }),
    contentAccess: roleProcedure(...ROLE_CAPABILITIES.manageContent).query(() => ({
      allowed: true,
      nextRoute: "/workspace/content",
    })),
  }),

  admin: router({
    /** The permission matrix as enforced by the procedures in this file. */
    capabilities: userAdminProcedure.query(() =>
      Object.entries(ROLE_CAPABILITIES).map(([id, roles]) => ({ id, roles: [...roles] }))
    ),

    auditLog: auditProcedure
      .input(
        z
          .object({
            cursor: z.number().int().positive().nullish(),
            limit: z.number().int().min(1).max(100).default(50),
            action: z.string().trim().min(1).max(120).optional(),
            entityType: z.string().trim().min(1).max(80).optional(),
            actorId: z.string().uuid().optional(),
          })
          .default({ limit: 50 })
      )
      .query(async ({ ctx, input }) => {
        try {
          const { cursor, ...filter } = input;
          return await listAuditEvents(ctx.db, { ...filter, before: cursor ?? undefined });
        } catch (error) {
          return fail(error);
        }
      }),
  }),

  users: router({
    list: userAdminProcedure
      .input(
        z
          .object({
            search: z.string().max(80).optional(),
            role: z.enum(["player", "game_host", "content_admin", "super_admin"]).optional(),
            page: z.number().int().min(1).max(10_000).default(1),
            pageSize: z.number().int().min(5).max(100).default(25),
          })
          .default({ page: 1, pageSize: 25 })
      )
      .query(async ({ ctx, input }) => {
        try {
          const [list, roleCounts] = await Promise.all([listUsers(ctx.db, input), countUsersByRole(ctx.db)]);
          return { ...list, page: input.page, pageSize: input.pageSize, roleCounts };
        } catch (error) {
          return fail(error);
        }
      }),

    setRole: userAdminProcedure
      .input(
        z.object({
          userId: z.string().uuid(),
          role: z.enum(["player", "game_host", "content_admin", "super_admin"]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          if (input.userId === ctx.user.id) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You cannot change your own role" });
          }
          const current = await getProfileRole(ctx.db, input.userId);
          if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
          if (current === input.role) return { success: true as const, role: current, changed: false };

          if (current === "super_admin") {
            const { count, error } = await ctx.db
              .from("profiles")
              .select("id", { count: "exact", head: true })
              .eq("role", "super_admin");
            if (error) throw toDbError(error);
            if ((count ?? 0) <= 1) {
              throw new TRPCError({ code: "CONFLICT", message: "At least one super administrator must remain" });
            }
          }

          const updated = await updateProfileRole(ctx.db, input.userId, current, input.role);
          if (!updated) {
            throw new TRPCError({ code: "CONFLICT", message: "This user's role changed meanwhile. Reload and try again." });
          }
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "user.role_changed",
            entityType: "user",
            entityId: input.userId,
            metadata: { from: current, to: input.role },
          });
          return { success: true as const, role: input.role, changed: true };
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * A super admin creates an account with a password they choose and hands it
     * over; the person signs in with it and can change it from "My account".
     * The e-mail is confirmed on creation, so no confirmation mail is needed.
     */
    create: userAdminProcedure
      .input(
        z.object({
          email: z.string().trim().toLowerCase().email().max(254),
          name: z.string().trim().min(1).max(80),
          password: z.string().min(8).max(72),
          role: z.enum(["player", "game_host", "content_admin", "super_admin"]),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const { data, error } = await ctx.db.auth.admin.createUser({
            email: input.email,
            password: input.password,
            email_confirm: true,
            user_metadata: { full_name: input.name },
          });
          if (error || !data?.user) {
            const message = error?.message ?? "";
            if (/already|registered|exists/i.test(message) || error?.status === 422) {
              throw new TRPCError({ code: "CONFLICT", message: "A user with this e-mail already exists" });
            }
            throw new TRPCError({ code: "BAD_REQUEST", message: "Could not create the user" });
          }
          const userId = data.user.id;
          // The auth trigger inserts the profile; upsert keeps this working even
          // if the trigger is missing, and sets the chosen role and name.
          const { error: profileError } = await ctx.db
            .from("profiles")
            .upsert({ id: userId, email: input.email, display_name: input.name, role: input.role }, { onConflict: "id" });
          if (profileError) {
            // Without a profile the account has no role and cannot be managed
            // here; remove the login so the admin can simply try again.
            await ctx.db.auth.admin.deleteUser(userId).catch(() => undefined);
            throw toDbError(profileError);
          }
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "user.created",
            entityType: "user",
            entityId: userId,
            metadata: { role: input.role },
          });
          return { success: true as const, userId };
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Supervisor requests waiting for a decision, oldest first. `available`
     * is false until migration 20261213130000 is applied.
     */
    requests: userAdminProcedure.query(async ({ ctx }) => {
      try {
        const pending = await listPendingRoleRequests(ctx.db);
        if (!pending) return { available: false as const, requests: [] };
        const requests = await Promise.all(
          pending.map(async request => {
            // Whether the person confirmed the e-mail; unknown if the lookup fails.
            const { data } = await ctx.db.auth.admin.getUserById(request.user_id).catch(() => ({ data: null }));
            // A self-registered account is confirmed on creation without any
            // mail, so nobody has verified that address.
            const confirmedAt = data?.user
              ? data.user.app_metadata?.self_registered === true
                ? null
                : (data.user.email_confirmed_at ?? null)
              : undefined;
            return {
              id: Number(request.id),
              userId: request.user_id,
              name: request.profile.display_name,
              email: request.profile.email,
              currentRole: request.profile.role,
              requestedRole: request.requested_role,
              createdAt: request.created_at,
              emailConfirmed: confirmedAt === undefined ? null : Boolean(confirmedAt),
            };
          })
        );
        return { available: true as const, requests };
      } catch (error) {
        return fail(error);
      }
    }),

    /**
     * Approves a supervisor request with the role the admin chooses, or
     * rejects it. Approving also confirms the person's e-mail, so they can
     * sign in even if the confirmation mail never reached them: the admin
     * vouches for the account. A person who already has a staff role keeps it.
     */
    decideRequest: userAdminProcedure
      .input(
        z.object({
          requestId: z.number().int().positive(),
          decision: z.enum(["approve", "reject"]),
          role: z.enum(["game_host", "content_admin"]).default("game_host"),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const request = await getRoleRequest(ctx.db, input.requestId);
          if (!request) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
          if (request.status !== "pending") {
            throw new TRPCError({ code: "CONFLICT", message: "This request was already decided" });
          }
          if (request.user_id === ctx.user.id) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You cannot decide your own request" });
          }
          const current = await getProfileRole(ctx.db, request.user_id);
          if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });

          if (input.decision === "reject") {
            const decided = await decideRoleRequest(ctx.db, input.requestId, {
              status: "rejected",
              grantedRole: null,
              decidedBy: ctx.user.id,
            });
            if (!decided) throw new TRPCError({ code: "CONFLICT", message: "This request was already decided" });
            await recordAuditEvent(ctx.db, {
              actorId: ctx.user.id,
              action: "user.role_request_rejected",
              entityType: "user",
              entityId: request.user_id,
              metadata: { requestId: input.requestId },
            });
            return { success: true as const, status: "rejected" as const, role: current };
          }

          // Never lower an existing staff role through a request.
          const granted = current === "player" ? input.role : current;
          const decided = await decideRoleRequest(ctx.db, input.requestId, {
            status: "approved",
            grantedRole: granted,
            decidedBy: ctx.user.id,
          });
          if (!decided) throw new TRPCError({ code: "CONFLICT", message: "This request was already decided" });
          if (granted !== current && !(await updateProfileRole(ctx.db, request.user_id, current, granted))) {
            throw new TRPCError({ code: "CONFLICT", message: "This user's role changed meanwhile. Reload and try again." });
          }
          const { error: confirmError } = await ctx.db.auth.admin.updateUserById(request.user_id, { email_confirm: true });
          if (confirmError) console.error("[worker] could not confirm the e-mail of an approved user", confirmError.status ?? "");
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "user.role_request_approved",
            entityType: "user",
            entityId: request.user_id,
            metadata: { requestId: input.requestId, from: current, to: granted, emailConfirmed: !confirmError },
          });
          return { success: true as const, status: "approved" as const, role: granted, emailConfirmed: !confirmError };
        } catch (error) {
          return fail(error);
        }
      }),

    /** A super admin sets a new password for someone else (e.g. they forgot it). */
    setPassword: userAdminProcedure
      .input(z.object({ userId: z.string().uuid(), password: z.string().min(8).max(72) }))
      .mutation(async ({ ctx, input }) => {
        try {
          if (input.userId === ctx.user.id) {
            throw new TRPCError({ code: "FORBIDDEN", message: "Change your own password from My account" });
          }
          const current = await getProfileRole(ctx.db, input.userId);
          if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
          // Confirming the e-mail too activates an account that signed up when a
          // confirmation mail was still required and never arrived: the admin
          // who hands over the password vouches for it.
          const { error } = await ctx.db.auth.admin.updateUserById(input.userId, {
            password: input.password,
            email_confirm: true,
          });
          if (error) throw new TRPCError({ code: "BAD_REQUEST", message: "Could not set the password" });
          // Sign the user out everywhere, so a reset locks out whoever had the
          // old password. Before migration 20261212150000 the function is
          // missing; the password is still changed.
          const revoked = await ctx.db.rpc("sq_revoke_user_sessions", { p_user_id: input.userId });
          if (revoked.error && !isMissingFunction(revoked.error)) {
            console.error("[worker] could not sign the user out after a password reset", revoked.error.code ?? "");
          }
          const signedOut = !revoked.error;
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "user.password_reset",
            entityType: "user",
            entityId: input.userId,
            metadata: { signedOut },
          });
          return { success: true as const, signedOut };
        } catch (error) {
          return fail(error);
        }
      }),
  }),

  content: router({
    listStories: adminProcedure.query(async ({ ctx }) => {
      try {
        return await listStories(ctx.db);
      } catch (error) {
        return fail(error);
      }
    }),

    getStory: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ ctx, input }) => {
        try {
          return await assertStoryExists(ctx.db, input.id);
        } catch (error) {
          return fail(error);
        }
      }),

    listCategories: adminProcedure.query(async ({ ctx }) => {
      try {
        return await listCategories(ctx.db, { includeInactive: true });
      } catch (error) {
        return fail(error);
      }
    }),

    /** Colours are configurable; the four default categories always remain. */
    updateCategory: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          nameAr: z.string().trim().min(1).max(80).optional(),
          nameEn: z.string().trim().min(1).max(80).optional(),
          color: z
            .string()
            .trim()
            .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a hex value like #8B5CF6")
            .optional(),
          icon: z.string().trim().max(64).nullable().optional(),
          description: z.string().trim().max(2000).nullable().optional(),
          displayOrder: z.number().int().min(0).max(999).optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const patch: Record<string, unknown> = {};
          if (input.nameAr !== undefined) patch.name_ar = input.nameAr;
          if (input.nameEn !== undefined) patch.name_en = input.nameEn;
          if (input.color !== undefined) patch.color = input.color;
          if (input.icon !== undefined) patch.icon = input.icon;
          if (input.description !== undefined) patch.description = input.description;
          if (input.displayOrder !== undefined) patch.display_order = input.displayOrder;
          if (input.isActive !== undefined) patch.is_active = input.isActive;
          if (Object.keys(patch).length) await updateCategoryRow(ctx.db, input.id, patch);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "category.updated",
            entityType: "card_category",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Per-stage category configuration. Each stage owns its own numbers; nothing
     * here is global. The database enforces required <= max as a second line.
     */
    saveStageCategoryLimits: adminProcedure
      .input(
        z.object({
          storyId: z.number().int().positive(),
          stageId: z.number().int().positive(),
          completionMode: z.enum(["exact", "maximum"]),
          limits: z.array(
            z.object({
              categoryId: z.number().int().positive(),
              requiredCount: z.number().int().min(0).max(500),
              maxCount: z.number().int().min(0).max(500),
            })
          ),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const workspace = await assertStoryExists(ctx.db, input.storyId);
          if (!workspace.stages.some(stage => stage.id === input.stageId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          const categories = await listCategories(ctx.db, { includeInactive: true });
          const known = new Set(categories.map(category => category.id));
          const seen = new Set<number>();
          for (const limit of input.limits) {
            if (!known.has(limit.categoryId)) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown card category" });
            }
            if (seen.has(limit.categoryId)) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "A category is configured twice for this stage" });
            }
            if (limit.maxCount < limit.requiredCount) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "الحد الأقصى يجب أن يكون أكبر من أو يساوي العدد المطلوب.",
              });
            }
            seen.add(limit.categoryId);
          }
          if (input.limits.reduce((sum, limit) => sum + limit.requiredCount, 0) <= 0 && input.limits.length) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "أضف عددًا مطلوبًا أكبر من صفر لفئة واحدة على الأقل." });
          }
          const saved = await saveStageCategoryLimits(
            ctx.db,
            input.stageId,
            input.completionMode,
            input.limits
          );
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "stage.category_limits_saved",
            entityType: "stage",
            entityId: String(input.stageId),
            metadata: { storyId: input.storyId, mode: input.completionMode, limits: input.limits },
          });
          return { success: true as const, limits: saved };
        } catch (error) {
          return fail(error);
        }
      }),

    validateStory: adminProcedure
      .input(z.object({ id: z.number().int().positive(), target: z.enum(["approved", "published"]) }))
      .query(async ({ ctx, input }) => {
        try {
          const workspace = await assertStoryExists(ctx.db, input.id);
          return validateStoryForPublishing(
            {
              stages: workspace.stages.map(stage => ({
                id: stage.id,
                stageNumber: stage.stageNumber,
                title: stage.title,
                imageUrl: stage.imageUrl,
              })),
              cards: workspace.cards.map(card => ({
                id: card.id,
                title: card.title,
                stageId: card.stageId,
                active: card.active,
                isDistractor: card.isDistractor,
                cardType: card.cardType,
                categoryId: card.categoryId,
              })),
            },
            workspace.puzzleConfigs,
            input.target,
            { categories: workspace.categories, limits: workspace.categoryLimits }
          );
        } catch (error) {
          return fail(error);
        }
      }),

    uploadImage: adminProcedure
      .input(
        z.object({
          fileName: z.string().trim().min(1).max(180),
          contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
          dataBase64: z.string().min(1).max(14_000_000),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const bytes = decodeBase64(input.dataBase64);
          if (!matchesImageSignature(bytes, input.contentType)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "الملف ليس صورة صالحة من النوع المحدد." });
          }
          if (bytes.length < 1 || bytes.length > 10 * 1024 * 1024) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "حجم الصورة يجب أن يكون بين 1 بايت و10 ميجابايت.",
            });
          }
          const extension = input.fileName.toLowerCase().match(/\.(jpe?g|png|webp|gif)$/)?.[1] ?? "bin";
          const path = `content/${Date.now()}-${crypto.randomUUID()}.${extension}`;
          return { url: await uploadArtwork(ctx.db, path, bytes, input.contentType) };
        } catch (error) {
          return fail(error);
        }
      }),

    createStory: adminProcedure.input(storyInput).mutation(async ({ ctx, input }) => {
      try {
        const slugBase = input.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        const id = await createStoryRow(ctx.db, {
          slug: `${slugBase || "story"}-${Date.now().toString(36)}`,
          title: input.title,
          subtitle: nullableText(input.subtitle),
          description: nullableText(input.description),
          category: nullableText(input.category),
          educational_objective: nullableText(input.educationalObjective),
          story_language: input.storyLanguage,
          cover_image_path: nullableText(input.coverImageUrl),
          // Written only when set, so a Worker ahead of 20261209120000 still saves.
          ...(input.autoStart ? { auto_start: true } : {}),
          status: "draft",
          version: 1,
          created_by: ctx.user.id,
          ...narrativeColumns({
            mission_brief: input.missionBrief,
            final_objective: input.finalObjective,
            conclusion_text: input.conclusionText,
            learning_summary: input.learningSummary,
          }),
        });
        await recordAuditEvent(ctx.db, {
          actorId: ctx.user.id,
          action: "story.created",
          entityType: "story",
          entityId: String(id),
        });
        return { id };
      } catch (error) {
        return fail(error);
      }
    }),

    updateStory: adminProcedure
      .input(
        storyInput.partial().extend({
          id: z.number().int().positive(),
          status: z.enum(["draft", "under_review", "approved", "published", "archived"]).optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const current = await assertStoryExists(ctx.db, input.id);
          if (input.status && current.story.status !== input.status) {
            if (input.status === "archived" && !can(ctx.user, "publishContent")) {
              throw new TRPCError({ code: "FORBIDDEN", message: "Only super administrators can archive stories" });
            }
            if (!["draft", "under_review"].includes(input.status) && !can(ctx.user, "publishContent")) {
              throw new TRPCError({
                code: "FORBIDDEN",
                message: "Only super administrators can approve or publish stories",
              });
            }
            if (input.status === "approved" || input.status === "published") {
              const validation = validateStoryForPublishing(
                {
                  stages: current.stages.map(stage => ({
                    id: stage.id,
                    stageNumber: stage.stageNumber,
                    title: stage.title,
                    imageUrl: stage.imageUrl,
                  })),
                  cards: current.cards.map(card => ({
                    id: card.id,
                    title: card.title,
                    stageId: card.stageId,
                    active: card.active,
                    isDistractor: card.isDistractor,
                    cardType: card.cardType,
                    categoryId: card.categoryId,
                  })),
                },
                current.puzzleConfigs,
                input.status,
                { categories: current.categories, limits: current.categoryLimits }
              );
              if (!validation.valid) {
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: validation.issues.slice(0, 4).map(issue => issue.message).join(" "),
                });
              }
            }
          }

          const { id, status, ...values } = input;
          const patch: Record<string, unknown> = {};
          if (values.title !== undefined) patch.title = values.title;
          if (values.subtitle !== undefined) patch.subtitle = nullableText(values.subtitle);
          if (values.description !== undefined) patch.description = nullableText(values.description);
          if (values.category !== undefined) patch.category = nullableText(values.category);
          if (values.educationalObjective !== undefined) {
            patch.educational_objective = nullableText(values.educationalObjective);
          }
          if (values.storyLanguage !== undefined) patch.story_language = values.storyLanguage;
          if (values.coverImageUrl !== undefined) patch.cover_image_path = nullableText(values.coverImageUrl);
          if (values.autoStart !== undefined && values.autoStart !== current.story.autoStart) {
            patch.auto_start = values.autoStart;
          }
          addNarrative(patch, {
            mission_brief: [values.missionBrief, current.story.missionBrief],
            final_objective: [values.finalObjective, current.story.finalObjective],
            conclusion_text: [values.conclusionText, current.story.conclusionText],
            learning_summary: [values.learningSummary, current.story.learningSummary],
          });
          if (status !== undefined) patch.status = status;

          if (Object.keys(patch).length) await updateStoryRow(ctx.db, id, patch);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: status ? `story.status.${status}` : "story.updated",
            entityType: "story",
            entityId: String(id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Copies a story (stages, cards, puzzle settings and pieces, category
     * limits) into a new draft, e.g. to adapt a published story without
     * touching the one rooms are playing. The original is only read.
     */
    duplicateStory: adminProcedure
      .input(z.object({ id: z.number().int().positive(), title: z.string().trim().min(1).max(220).optional() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const id = await duplicateStory(ctx.db, input.id, ctx.user.id, input.title);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "story.duplicated",
            entityType: "story",
            entityId: String(id),
            metadata: { from: input.id },
          });
          return { id };
        } catch (error) {
          return fail(error);
        }
      }),

    archiveStory: roleProcedure(...ROLE_CAPABILITIES.publishContent)
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          await assertStoryExists(ctx.db, input.id);
          await updateStoryRow(ctx.db, input.id, { status: "archived" });
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "story.archived",
            entityType: "story",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    createStage: adminProcedure.input(stageInput).mutation(async ({ ctx, input }) => {
      try {
        const current = await assertStoryExists(ctx.db, input.storyId);
        const stageNumber = input.stageNumber ?? current.stages.length + 1;
        if (current.stages.some(stage => stage.stageNumber === stageNumber)) {
          throw new TRPCError({ code: "CONFLICT", message: "Stage number already exists in this story" });
        }
        const id = await createStageRow(ctx.db, {
          story_id: input.storyId,
          stage_number: stageNumber,
          title: input.title,
          subtitle: nullableText(input.subtitle),
          description: nullableText(input.description),
          hint: nullableText(input.hint),
          educational_explanation: nullableText(input.educationalExplanation),
          learning_objective: nullableText(input.learningObjective),
          image_path: nullableText(input.imageUrl),
          blurred_image_path: nullableText(input.blurredImageUrl),
          ...narrativeColumns({
            chapter_intro: input.chapterIntro,
            objective: input.objective,
            discovery_title: input.discoveryTitle,
            discovery_text: input.discoveryText,
          }),
        });
        await recordAuditEvent(ctx.db, {
          actorId: ctx.user.id,
          action: "stage.created",
          entityType: "stage",
          entityId: String(id),
          metadata: { storyId: input.storyId },
        });
        return { id };
      } catch (error) {
        return fail(error);
      }
    }),

    updateStage: adminProcedure
      .input(stageInput.partial().extend({ id: z.number().int().positive(), storyId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const current = await assertStoryExists(ctx.db, input.storyId);
          if (!current.stages.some(stage => stage.id === input.id)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          if (
            input.stageNumber &&
            current.stages.some(stage => stage.id !== input.id && stage.stageNumber === input.stageNumber)
          ) {
            throw new TRPCError({ code: "CONFLICT", message: "Stage number already exists in this story" });
          }
          const patch: Record<string, unknown> = {};
          if (input.stageNumber !== undefined) patch.stage_number = input.stageNumber;
          if (input.title !== undefined) patch.title = input.title;
          if (input.subtitle !== undefined) patch.subtitle = nullableText(input.subtitle);
          if (input.description !== undefined) patch.description = nullableText(input.description);
          if (input.hint !== undefined) patch.hint = nullableText(input.hint);
          if (input.educationalExplanation !== undefined) {
            patch.educational_explanation = nullableText(input.educationalExplanation);
          }
          if (input.learningObjective !== undefined) patch.learning_objective = nullableText(input.learningObjective);
          if (input.imageUrl !== undefined) patch.image_path = nullableText(input.imageUrl);
          if (input.blurredImageUrl !== undefined) patch.blurred_image_path = nullableText(input.blurredImageUrl);
          const stored = current.stages.find(stage => stage.id === input.id)!;
          addNarrative(patch, {
            chapter_intro: [input.chapterIntro, stored.chapterIntro],
            objective: [input.objective, stored.objective],
            discovery_title: [input.discoveryTitle, stored.discoveryTitle],
            discovery_text: [input.discoveryText, stored.discoveryText],
          });
          if (Object.keys(patch).length) await updateStageRow(ctx.db, input.id, patch);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "stage.updated",
            entityType: "stage",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    deleteStage: adminProcedure
      .input(z.object({ storyId: z.number().int().positive(), id: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const current = await assertStoryExists(ctx.db, input.storyId);
          if (!current.stages.some(stage => stage.id === input.id)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          await deleteStageRow(ctx.db, input.id);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "stage.deleted",
            entityType: "stage",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    getPuzzleConfig: adminProcedure
      .input(z.object({ storyId: z.number().int().positive(), stageId: z.number().int().positive() }))
      .query(async ({ ctx, input }) => {
        try {
          const workspace = await assertStoryExists(ctx.db, input.storyId);
          if (!workspace.stages.some(stage => stage.id === input.stageId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          const [config, pieces, target] = await Promise.all([
            getPuzzleConfig(ctx.db, input.stageId),
            listPuzzlePieces(ctx.db, input.stageId),
            rpc<number | null>(ctx.db, "sq_stage_target_pieces", { p_stage_id: input.stageId }),
          ]);
          // One piece per correct card: the picture is cut to this when a game
          // starts (sq_activate_room), or now with cutPuzzle.
          return { config, pieces, targetPieces: Number(target ?? pieces.length) };
        } catch (error) {
          return fail(error);
        }
      }),

    savePuzzleConfig: adminProcedure
      .input(
        z.object({
          storyId: z.number().int().positive(),
          stageId: z.number().int().positive(),
          rows: z.number().int().min(1).max(20),
          columns: z.number().int().min(1).max(20),
          totalPieces: z.number().int().min(1).max(400),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const workspace = await assertStoryExists(ctx.db, input.storyId);
          if (!workspace.stages.some(stage => stage.id === input.stageId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          if (input.totalPieces !== input.rows * input.columns) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "عدد القطع يجب أن يساوي حاصل ضرب الصفوف في الأعمدة",
            });
          }
          const pieces = buildGridPuzzlePieces(input.stageId, input);
          const result = await savePuzzleConfig(
            ctx.db,
            input.stageId,
            {
              puzzle_type: "grid",
              grid_rows: input.rows,
              grid_columns: input.columns,
              total_pieces: input.totalPieces,
              reveal_strategy: "one_per_correct_card",
              difficulty: "medium",
              aspect_ratio: "16:9",
              focal_point_x: 50,
              focal_point_y: 50,
            },
            pieces
          );
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "stage.puzzle_configured",
            entityType: "stage",
            entityId: String(input.stageId),
            metadata: { storyId: input.storyId, pieceCount: pieces.length },
          });
          return result;
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Cut the stage's picture into one piece per correct card now, instead of
     * waiting for the next game to start. Leaves a running game's board alone
     * (deferred) and never deletes a piece a finished game discovered.
     */
    cutPuzzle: adminProcedure
      .input(z.object({ storyId: z.number().int().positive(), stageId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const workspace = await assertStoryExists(ctx.db, input.storyId);
          if (!workspace.stages.some(stage => stage.id === input.stageId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Stage not found in this story" });
          }
          const pieceCount = Number(await rpc<number>(ctx.db, "sq_sync_stage_puzzle", { p_stage_id: input.stageId }));
          const targetPieces = Number(
            await rpc<number>(ctx.db, "sq_stage_target_pieces", { p_stage_id: input.stageId })
          );
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "stage.puzzle_cut",
            entityType: "stage",
            entityId: String(input.stageId),
            metadata: { storyId: input.storyId, pieceCount, targetPieces },
          });
          return { pieceCount, targetPieces, deferred: pieceCount !== targetPieces };
        } catch (error) {
          return fail(error);
        }
      }),

    createCard: adminProcedure.input(cardInput).mutation(async ({ ctx, input }) => {
      try {
        const current = await assertStoryExists(ctx.db, input.storyId);
        if (input.stageId && !current.stages.some(stage => stage.id === input.stageId)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Card stage must belong to the selected story",
          });
        }
        const id = await createCardRow(ctx.db, {
          story_id: input.storyId,
          stage_id: input.stageId ?? null,
          title: input.title,
          body: input.body,
          detail: nullableText(input.detail),
          card_type: input.cardType,
          difficulty: input.difficulty,
          is_distractor: input.isDistractor,
          educational_explanation: nullableText(input.educationalExplanation),
          biblical_reference: nullableText(input.biblicalReference),
          question: nullableText(input.question),
          answer: nullableText(input.answer),
          active: input.active,
          category_id: input.categoryId,
          puzzle_piece_id: input.puzzlePieceId ?? null,
        });
        await recordAuditEvent(ctx.db, {
          actorId: ctx.user.id,
          action: "card.created",
          entityType: "card",
          entityId: String(id),
          metadata: { storyId: input.storyId },
        });
        return { id };
      } catch (error) {
        return fail(error);
      }
    }),

    updateCard: adminProcedure
      .input(cardInput.partial().extend({ id: z.number().int().positive(), storyId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const current = await assertStoryExists(ctx.db, input.storyId);
          if (!current.cards.some(card => card.id === input.id)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Card not found in this story" });
          }
          if (input.stageId && !current.stages.some(stage => stage.id === input.stageId)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Card stage must belong to the selected story",
            });
          }
          const patch: Record<string, unknown> = {};
          if (input.stageId !== undefined) patch.stage_id = input.stageId;
          if (input.title !== undefined) patch.title = input.title;
          if (input.body !== undefined) patch.body = input.body;
          if (input.detail !== undefined) patch.detail = nullableText(input.detail);
          if (input.cardType !== undefined) patch.card_type = input.cardType;
          if (input.difficulty !== undefined) patch.difficulty = input.difficulty;
          if (input.isDistractor !== undefined) patch.is_distractor = input.isDistractor;
          if (input.educationalExplanation !== undefined) {
            patch.educational_explanation = nullableText(input.educationalExplanation);
          }
          if (input.biblicalReference !== undefined) {
            patch.biblical_reference = nullableText(input.biblicalReference);
          }
          if (input.question !== undefined) patch.question = nullableText(input.question);
          if (input.answer !== undefined) patch.answer = nullableText(input.answer);
          if (input.active !== undefined) patch.active = input.active;
          if (input.categoryId !== undefined) patch.category_id = input.categoryId;
          if (input.puzzlePieceId !== undefined) patch.puzzle_piece_id = input.puzzlePieceId;
          if (Object.keys(patch).length) await updateCardRow(ctx.db, input.id, patch);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "card.updated",
            entityType: "card",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    deleteCard: adminProcedure
      .input(z.object({ storyId: z.number().int().positive(), id: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const current = await assertStoryExists(ctx.db, input.storyId);
          if (!current.cards.some(card => card.id === input.id)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Card not found in this story" });
          }
          await deleteCardRow(ctx.db, input.id);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "card.deleted",
            entityType: "card",
            entityId: String(input.id),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),
  }),

  rooms: router({
    /**
     * Published stories for the room form. A game host cannot read the
     * content studio's list (content.listStories needs manageContent), so
     * this is the host's own, read-only view of what can be played.
     */
    stories: hostProcedure.query(async ({ ctx }) => {
      try {
        return await listRoomStories(ctx.db);
      } catch (error) {
        return fail(error);
      }
    }),
    list: hostProcedure.query(async ({ ctx }) => {
      try {
        return await listRooms(ctx.db, can(ctx.user, "manageAllRooms") ? undefined : ctx.user.id);
      } catch (error) {
        return fail(error);
      }
    }),

    getLobby: publicProcedure.input(roomCodeInput).query(async ({ ctx, input }) => {
      try {
        const room = await getRoomByCode(ctx.db, input.code);
        if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const lobby = await getLobby(ctx.db, room.id);
        if (!lobby) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        return lobby;
      } catch (error) {
        return fail(error);
      }
    }),

    /**
     * The seat this device already holds in a room, found by its guest session
     * (only its hash is stored). Lets a player who refreshed, lost the play
     * link or relaunched the app return to their own seat, even after the
     * game started (a new join is refused then). Reveals nothing to a device
     * without a seat: the answer is simply null.
     */
    mySeat: publicProcedure
      .input(roomCodeInput.extend({ guestSession: z.string().trim().min(16).max(200) }))
      .query(async ({ ctx, input }) => {
        try {
          const [room, hash] = await Promise.all([getRoomByCode(ctx.db, input.code), sha256(input.guestSession)]);
          if (!room) return null;
          const player = await findPlayerBySession(ctx.db, Number(room.id), hash);
          if (!player || player.status === "removed") return null;
          return {
            playerId: Number(player.id),
            roomCode: room.code,
            roomStatus: room.status,
            teamId: player.team_id === null ? null : Number(player.team_id),
          };
        } catch (error) {
          return fail(error);
        }
      }),

    create: hostProcedure.input(roomCreateInput).mutation(async ({ ctx, input }) => {
      try {
        const workspace = await assertStoryExists(ctx.db, input.storyId);
        if (workspace.story.status !== "published") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Only published stories can be used for a room" });
        }
        const stageMode = input.playMode === "stages";
        const stages = [...workspace.stages].sort((a, b) => a.stageNumber - b.stageNumber);
        if (stageMode && stages.length === 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "The story has no stages" });
        }
        if (stageMode && stages.length > MAX_STAGE_GROUPS) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `A stage room supports up to ${MAX_STAGE_GROUPS} stages` });
        }
        const teams = stageMode
          ? stages.map((stage, index) => ({
              // Unique within the room even when two stages share a title.
              name: `${stage.stageNumber}. ${stage.title}`.slice(0, 120),
              color: TEAM_COLORS[index % TEAM_COLORS.length],
              maxPlayers: input.playersPerTeam,
              assignedStageId: stage.id,
            }))
          : Array.from({ length: input.teamCount }, (_, index) => ({
              name: TEAM_NAMES[index],
              color: TEAM_COLORS[index],
              maxPlayers: input.playersPerTeam,
            }));
        const passwordHash = input.password ? await hashRoomPassword(input.password) : null;
        let created: { code: string; value: number };
        try {
          created = await createWithRoomCodeRetries(code =>
            createRoom(
              ctx.db,
              {
                code,
                name: input.name,
                description: nullableText(input.description),
                storyId: input.storyId,
                hostId: ctx.user.id,
                passwordHash,
                teamCount: teams.length,
                playersPerTeam: input.playersPerTeam,
                countdownSeconds: input.countdownSeconds,
                correctPoints: input.correctPoints,
                wrongPenalty: input.wrongPenalty,
                completionBonus: input.completionBonus,
                // Each player picks the stage they play.
                teamAssignmentMode: stageMode ? "choose" : input.teamAssignmentMode,
                allowTeamSwitch: input.allowTeamSwitch,
                playMode: input.playMode,
              },
              teams
            )
          );
        } catch (error) {
          if (error instanceof RoomCodeCollisionError) {
            throw new TRPCError({ code: "CONFLICT", message: "Could not allocate a unique room code; please try again" });
          }
          throw error;
        }
        await recordAuditEvent(ctx.db, {
          actorId: ctx.user.id,
          action: "room.created",
          entityType: "room",
          entityId: String(created.value),
          metadata: { storyId: input.storyId, playMode: input.playMode },
        });
        return { id: created.value, code: created.code };
      } catch (error) {
        return fail(error);
      }
    }),

    updateStatus: hostProcedure
      .input(z.object({
        roomId: z.number().int().positive(),
        status: z.enum(["draft", "open", "lobby", "countdown", "active", "paused", "completed", "closed"]),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          if (room.status === input.status) return { success: true, status: room.status, changed: false } as const;
          if (!canHostTransition(room.status, input.status)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `A host cannot move a room from ${room.status} to ${input.status}`,
            });
          }
          const moved =
            input.status === "closed"
              ? await closeRoomRecorded(ctx.db, input.roomId, room.status, "manual", ctx.user.id)
              : await transitionRoom(ctx.db, input.roomId, room.status, input.status);
          if (!moved) {
            throw new TRPCError({ code: "CONFLICT", message: "The room changed meanwhile. Reload and try again." });
          }
          if (input.status === "completed") await completeSession(ctx.db, input.roomId);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: `room.status.${input.status}`,
            entityType: "room",
            entityId: String(input.roomId),
            metadata: { from: room.status, to: input.status },
          });
          await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "room:status" });
          return { success: true, status: input.status, changed: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Reopens a closed room in the status it was closed from. Only the room's
     * host or a super admin: the same rule as every other room control, checked
     * here, not by hiding the button. Players never reopen a room, and a
     * reconnect never does either.
     */
    reopen: hostProcedure
      .input(z.object({ roomId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          // Idempotent: a room that is already open again is a success.
          if (room.status !== "closed") return { success: true, status: room.status, changed: false } as const;
          const result = await reopenRoomRecorded(ctx.db, room, ctx.user.id);
          if (!result.reopened) {
            if (result.code === "CONFLICT") {
              const latest = await getRoomById(ctx.db, input.roomId);
              if (latest && latest.status !== "closed") {
                return { success: true, status: latest.status, changed: false } as const;
              }
              throw new TRPCError({ code: "CONFLICT", message: "The room changed meanwhile. Reload and try again." });
            }
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                result.code === "UNSUPPORTED"
                  ? "ROOM_REOPEN_UNAVAILABLE: Reopening needs the room-closure database update"
                  : "ROOM_NOT_REOPENABLE: This room was closed before reopening was recorded",
            });
          }
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "room.reopened",
            entityType: "room",
            entityId: String(room.id),
            metadata: { to: result.status, closedReason: result.from.reason, closedAt: result.from.closedAt },
          });
          await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "room:reopen" });
          return { success: true, status: result.status, changed: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    removePlayer: hostProcedure
      .input(z.object({ roomId: z.number().int().positive(), playerId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || Number(player.room_id) !== Number(room.id)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Player not found in this room" });
          }
          if (player.profile_id && player.profile_id === room.host_id) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "The host cannot remove themselves" });
          }
          if (["completed", "closed"].includes(room.status)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "The session has ended" });
          }
          const result = await removeRoomPlayer(ctx.db, room.id, player.id);
          if (result.removed) {
            await recordAuditEvent(ctx.db, {
              actorId: ctx.user.id,
              action: "room.player_removed",
              entityType: "room",
              entityId: String(room.id),
              metadata: { playerId: player.id, teamId: player.team_id, returnedCards: result.returnedCards },
            });
            await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "player:remove", playerId: player.id });
          }
          return { success: true as const, ...result };
        } catch (error) {
          return fail(error);
        }
      }),

    report: hostProcedure
      .input(z.object({ roomId: z.number().int().positive() }))
      .query(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          const report = await buildRoomReport(ctx.db, room.id);
          if (!report) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          return report;
        } catch (error) {
          return fail(error);
        }
      }),

    join: publicProcedure
      .input(
        roomCodeInput
          .merge(guestInput)
          .extend({
            password: z.string().trim().max(120).optional(),
            teamId: z.number().int().positive().optional(),
            avatarKey: avatarKeyInput.optional(),
          })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const joinKey = `${ctx.clientIp ?? "unknown"}:${input.code.trim().toUpperCase()}`;
          const limiter = ctx.joinRateLimiter;
          const admission = limiter?.recordAttempt(joinKey);
          if (admission && !admission.allowed) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: `Too many join attempts; retry in ${admission.retryAfterSeconds}s`,
            });
          }
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const room = await getRoomByCode(ctx.db, input.code);
            if (!room) {
              limiter?.recordFailure(joinKey);
              throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
            }
            const storedHash = room.password_hash;
            const verification = storedHash
              ? await verifyRoomPassword(input.password ?? "", storedHash)
              : { valid: true, needsUpgrade: false };
            if (!verification.valid) {
              limiter?.recordFailure(joinKey);
              throw new TRPCError({ code: "FORBIDDEN", message: "Incorrect room password" });
            }

            // Generate the replacement before joining, but persist it only after
            // the SQL transaction validates the original stored value. This keeps
            // the existing sq_join_room contract and makes upgrades race-safe.
            const upgradedHash =
              storedHash && verification.needsUpgrade ? await hashRoomPassword(input.password ?? "") : null;
            let result: { playerId: number; roomCode: string; teamId: number | null; rejoined: boolean };
            try {
              result = await rpc(ctx.db, "sq_join_room", {
                p_code: input.code,
                p_guest_session_hash: await sha256(input.guestSession),
                p_display_name: input.displayName,
                // SQL compares this only to the value currently stored; the
                // plaintext password has already been checked by the Worker.
                p_password_hash: storedHash,
                p_team_id: input.teamId ?? null,
              });
            } catch (error) {
              // If another request upgraded the legacy hash while this request
              // waited on the SQL row lock, re-read and verify the new format.
              if (
                attempt === 0 &&
                error instanceof TRPCError &&
                error.code === "FORBIDDEN" &&
                error.message === "Incorrect room password"
              ) {
                continue;
              }
              throw error;
            }

            if (result.rejoined) {
              const existing = await getPlayer(ctx.db, Number(result.playerId));
              if (existing?.status === "removed") {
                throw new TRPCError({ code: "FORBIDDEN", message: "The host removed this player from the room" });
              }
            }

            // A signed-in user (the host joining their own room, for example) is
            // linked to the player row so the host console can recognise them.
            // Best effort: a failure here must not undo a completed join.
            if (ctx.user) {
              await linkPlayerProfile(ctx.db, Number(result.playerId), ctx.user.id).catch(() => undefined);
            }

            if (storedHash && upgradedHash) {
              // Failure to persist the best-effort migration does not undo a
              // completed join; legacy verification remains safe and functional.
              await ctx.db
                .from("game_rooms")
                .update({ password_hash: upgradedHash })
                .eq("id", room.id)
                .eq("password_hash", storedHash);
            }
            limiter?.reset(joinKey);
            // Best effort: an avatar that cannot be stored never blocks the join.
            let avatarSaved = false;
            if (input.avatarKey) {
              avatarSaved = await savePlayerAvatar(ctx.db, Number(result.playerId), input.avatarKey).catch(error => {
                console.warn("[rooms.join] avatar not saved", (error as Error)?.message);
                return false;
              });
            }
            const autoStarted = result.teamId ? await maybeAutoStart(ctx, room.id) : false;
            return {
              playerId: Number(result.playerId),
              roomCode: result.roomCode,
              teamId: result.teamId,
              avatarSaved,
              autoStarted,
            };
          }
          throw new TRPCError({ code: "CONFLICT", message: "Room credentials changed; please retry joining" });
        } catch (error) {
          return fail(error);
        }
      }),

    chooseTeam: publicProcedure
      .input(z.object({
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
        teamId: z.number().int().positive(),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || player.guest_session_hash !== (await sha256(input.guestSession)) || player.status === "removed") {
            throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
          }
          // Mode, switch rule, capacity and room status are all enforced inside
          // the RPC under the room lock; nothing here relies on the UI.
          const result = await setPlayerTeam(ctx.db, player.id, input.teamId, false);
          if (result.changed) {
            await notifyRoom(ctx.env, await roomCodeForPlayer(ctx.db, player.id), {
              type: "game:update",
              reason: "player:team",
              playerId: player.id,
            });
          }
          const autoStarted = result.changed ? await maybeAutoStart(ctx, Number(player.room_id)) : false;
          return { teamId: result.teamId, changed: result.changed, autoStarted };
        } catch (error) {
          return fail(error);
        }
      }),

    movePlayer: hostProcedure
      .input(z.object({
        roomId: z.number().int().positive(),
        playerId: z.number().int().positive(),
        teamId: z.number().int().positive(),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || Number(player.room_id) !== room.id) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Player not found in this room" });
          }
          const result = await setPlayerTeam(ctx.db, player.id, input.teamId, true);
          if (result.changed) {
            await recordAuditEvent(ctx.db, {
              actorId: ctx.user.id,
              action: "room.player_moved",
              entityType: "room",
              entityId: String(room.id),
              metadata: { playerId: player.id, fromTeamId: result.previousTeamId, toTeamId: result.teamId },
            });
            await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "player:team", playerId: player.id });
          }
          return { teamId: result.teamId, changed: result.changed };
        } catch (error) {
          return fail(error);
        }
      }),

    /** Close a team (nobody joins, leaves or is moved) or reopen it. */
    setTeamLocked: hostProcedure
      .input(z.object({
        roomId: z.number().int().positive(),
        teamId: z.number().int().positive(),
        locked: z.boolean(),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          const lobby = await getLobby(ctx.db, room.id);
          if (!lobby?.teams.some(team => team.id === input.teamId)) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Team not found in this room" });
          }
          const result = await setTeamLocked(ctx.db, input.teamId, input.locked);
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: input.locked ? "room.team_locked" : "room.team_unlocked",
            entityType: "room",
            entityId: String(room.id),
            metadata: { teamId: input.teamId },
          });
          await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "player:team" });
          const autoStarted = input.locked ? await maybeAutoStart(ctx, room.id) : false;
          return { ...result, autoStarted };
        } catch (error) {
          return fail(error);
        }
      }),

    setAvatar: publicProcedure
      .input(z.object({
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
        avatarKey: avatarKeyInput,
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || player.guest_session_hash !== (await sha256(input.guestSession)) || player.status === "removed") {
            throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
          }
          const saved = await savePlayerAvatar(ctx.db, player.id, input.avatarKey);
          if (!saved) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Avatar choice is not available yet" });
          }
          return { success: true, avatarKey: input.avatarKey } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    ready: publicProcedure
      .input(z.object({
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
        ready: z.boolean(),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || player.guest_session_hash !== (await sha256(input.guestSession)) || player.status === "removed") {
            throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
          }
          await updatePlayer(ctx.db, player.id, {
            status: input.ready ? "online" : "waiting",
            last_seen_at: new Date().toISOString(),
          });
          // The live lobby must hear it too: a socket that connected while
          // this request was in flight would otherwise keep showing "not ready".
          await notifyRoom(ctx.env, await roomCodeForPlayer(ctx.db, player.id), {
            type: "game:update",
            reason: "player:ready",
            playerId: player.id,
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    start: hostProcedure
      // force: the host saw what is missing (players not ready, empty teams)
      // and chose to start anyway.
      .input(z.object({ roomId: z.number().int().positive(), force: z.boolean().default(false) }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!canManageRoom(ctx.user, room.host_id)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          const lobby = await getLobby(ctx.db, input.roomId);
          if (!lobby) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!["open", "lobby"].includes(room.status)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Room cannot be started from its current state" });
          }
          if (!lobby.players.length) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "At least one player must join before starting" });
          }
          // What a full start would still be waiting for. The host may start
          // anyway, but only after confirming it (force).
          const notReady = lobby.players.filter(player => player.status !== "online").length;
          const seatedTeams = new Set(
            lobby.players.map(player => player.teamId).filter((id): id is number => id !== null)
          );
          const unseated = lobby.players.filter(player => player.teamId === null).length;
          const emptyTeams = lobby.teams
            .filter(team => !seatedTeams.has(team.id))
            .map(team => ({ id: team.id, name: team.name }));
          const openSeats = lobby.teams.reduce((sum, team) => sum + Math.max(0, team.maxPlayers - lobby.players.filter(player => player.teamId === team.id).length), 0);
          // Players without a team will be seated, so a team is only certainly
          // empty when there are not enough unseated players to fill it.
          const likelyEmpty = unseated > 0 ? emptyTeams.slice(unseated) : emptyTeams;
          if (!input.force && (notReady > 0 || likelyEmpty.length > 0)) {
            return {
              started: false as const,
              needsConfirmation: true as const,
              notReady,
              players: lobby.players.length,
              emptyTeams: likelyEmpty,
              openSeats,
            };
          }
          // Players who never picked a team (a 'choose' room) are seated now,
          // least-loaded team first, so nobody enters the game without one.
          if (lobby.players.some(player => player.teamId === null)) {
            await autoAssignPlayers(ctx.db, room.id);
            await notifyRoom(ctx.env, room.code, { type: "game:update", reason: "player:team" });
            const seated = await getLobby(ctx.db, input.roomId);
            if (seated) lobby.players = seated.players;
          }
          const emptyAtStart = lobby.teams.filter(team => !lobby.players.some(player => player.teamId === team.id));
          if (emptyAtStart.length === lobby.teams.length) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Every team is empty" });
          }
          // The countdown belongs to the Durable Object so every client sees the
          // same deadline. Without the binding (unit tests) fall back to the
          // previous status flip.
          const startedAt = await startRoomCountdown(ctx.env, {
            roomCode: room.code,
            hostProfileId: room.host_id,
            // Unready players were reported and the host confirmed (force).
            allowUnready: input.force,
          });
          if (startedAt && startedAt.ok === false) {
            throw new TRPCError({ code: "CONFLICT", message: startedAt.message });
          }
          if (!startedAt) {
            await updateRoom(ctx.db, input.roomId, { status: "countdown" });
          }
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "room.started",
            entityType: "room",
            entityId: String(input.roomId),
            metadata: input.force ? { forced: true, notReady, emptyTeams: emptyAtStart.map(team => team.id) } : undefined,
          });
          return {
            started: true as const,
            needsConfirmation: false as const,
            countdownSeconds:
              startedAt && startedAt.ok ? startedAt.seconds : room.countdown_seconds,
          };
        } catch (error) {
          return fail(error);
        }
      }),

    activate: hostProcedure
      .input(z.object({ roomId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const room = await getRoomById(ctx.db, input.roomId);
          if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
          if (!can(ctx.user, "manageAllRooms") && room.host_id !== ctx.user.id) {
            throw new TRPCError({ code: "FORBIDDEN", message: "You do not own this room" });
          }
          // Only a room waiting for its players starts. A closed, completed or
          // paused room goes through reopen / resume instead.
          if (room.status === "active") return { success: true } as const;
          if (!ACTIVATABLE_ROOM_STATUSES.has(room.status)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `ROOM_NOT_STARTABLE: A ${room.status} room cannot be started` });
          }
          // With realtime, rooms.start always moves the room to 'countdown'
          // and the room object puts it back to 'lobby' if the countdown is
          // cancelled (a player left). The host page's own timer must not
          // start the game over that cancellation.
          if (ctx.env?.ROOM_COORDINATOR && room.status !== "countdown") {
            throw new TRPCError({
              code: "CONFLICT",
              message: "COUNTDOWN_CANCELLED: The countdown was cancelled; start the room again",
            });
          }
          // The SQL function checks the room's host; a super admin starts any
          // room (authorised above), so it acts for the host.
          await rpc(ctx.db, "sq_activate_room", {
            p_room_id: input.roomId,
            p_actor: room.host_id === ctx.user.id ? ctx.user.id : room.host_id,
          });
          await recordAuditEvent(ctx.db, {
            actorId: ctx.user.id,
            action: "room.activated",
            entityType: "room",
            entityId: String(input.roomId),
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),
  }),

  game: router({
    state: publicProcedure.input(playerSessionInput).query(async ({ ctx, input }) => {
      try {
        // Every move of every player refetches this snapshot, so the reads run
        // in as few sequential round trips to the database as possible:
        // 1) room + player, 2) session + content + the room-wide reads,
        // 3) the team's progress and the session's records, 4) the stage's
        // pieces. Static content is memoised briefly (see contentCache).
        const cache = ctx.env ? contentCache : null;
        const [room, player, sessionHash] = await Promise.all([
          getRoomByCode(ctx.db, input.code),
          getPlayer(ctx.db, input.playerId),
          sha256(input.guestSession),
        ]);
        if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        if (!player || player.room_id !== room.id || player.guest_session_hash !== sessionHash) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
        }
        if (player.status === "removed") {
          throw new TRPCError({ code: "FORBIDDEN", message: "PLAYER_REMOVED: The host removed you from this room" });
        }
        const storyRead = cache
          ? cache.get(`story:${room.story_id}`, () => getPlayableStory(ctx.db, room.story_id))
          : getPlayableStory(ctx.db, room.story_id);
        const categoriesRead = cache ? cache.get("categories", () => listCategories(ctx.db)) : listCategories(ctx.db);
        const lobbyRead = getLobby(ctx.db, room.id);
        const acceptedRead = player.team_id ? listAcceptedCards(ctx.db, room.id, player.team_id) : Promise.resolve([]);
        // Started together; awaited below. A rejection is handled where awaited.
        for (const pending of [storyRead, categoriesRead, lobbyRead, acceptedRead]) pending.catch(() => undefined);
        const [session, story] = await Promise.all([getSessionByRoom(ctx.db, room.id), storyRead]);
        if (!session) throw new TRPCError({ code: "BAD_REQUEST", message: "The game has not started yet" });
        if (!story) throw new TRPCError({ code: "NOT_FOUND", message: "Story not found" });
        const stageIds = story.stages.map(stage => stage.id);
        const sessionRead = Promise.resolve(session);
        // A stage room: a group plays one stage, and the story ends for all
        // when the last group finishes (the room is then completed).
        const stageRoom = normalizePlayMode(room.play_mode) === "stages";
        // The leaderboard needs only totals; the team's feed and achievements
        // its own ledger rows. Neither reads the whole session's history,
        // which would grow with every move of every team.
        const scoresRead = listSessionScores(ctx.db, session.id, player.team_id);
        scoresRead.catch(() => undefined);
        const totalsRead = scoresRead.then(scores => scores.totals);
        totalsRead.catch(() => undefined);

        const [progress, completedStageIds, claims, leaderboard, lobby, categories, categoryLimits, acceptedCards, teamLedger] =
          await Promise.all([
            player.team_id ? getTeamProgress(ctx.db, session.id, player.team_id) : Promise.resolve(null),
            player.team_id ? listCompletedStageIds(ctx.db, session.id, player.team_id) : Promise.resolve([] as number[]),
            listGameStateClaims(ctx.db, session.id, player.team_id, stageRoom),
            buildLeaderboard(ctx.db, room.id, session.id, { lobby: lobbyRead, totals: totalsRead, session: sessionRead }),
            lobbyRead,
            categoriesRead,
            listStageCategoryLimits(ctx.db, stageIds),
            acceptedRead,
            scoresRead.then(scores => scores.ledger),
          ]);
        // Discoveries and the ending are earned: only chapters this team
        // completed, and the ending once it completed every chapter.
        const finishedStory = stageRoom
          ? room.status === "completed"
          : story.stages.length > 0 && story.stages.every(stage => completedStageIds.includes(stage.id));
        const [pieces, discoveries, categoryProgress] = await Promise.all([
          // Pieces do not change while a game runs (sq_replace_stage_puzzle
          // refuses STAGE_IN_PLAY), so a short content-cache entry is safe.
          progress
            ? cache
              ? cache.get(`pieces:${progress.stageId}`, () => listPuzzlePieces(ctx.db, progress.stageId))
              : listPuzzlePieces(ctx.db, progress.stageId)
            : Promise.resolve([]),
          progress && player.team_id
            ? listDiscoveries(ctx.db, session.id, player.team_id, progress.stageId)
            : Promise.resolve([]),
          progress && player.team_id
            ? listCategoryProgress(ctx.db, room.id, player.team_id, progress.stageId)
            : Promise.resolve([]),
        ]);
        const currentPiecesKey = progress ? piecesKey(progress.stageId, pieces) : null;
        // Team activity and achievements only concern a player on a team.
        const ledger = teamLedger;

        // One shared deck for the whole story (see sq_draw_card): a card held
        // by any team is out of reach, and a card this team placed is gone
        // from its deck; cards of every stage stay in it.
        // A stage room: a placed card is gone for every group, and a category
        // the group's stage has filled leaves its library.
        const placedCardIds = new Set(
          claims
            .filter(claim => (stageRoom || claim.teamId === player.team_id) && claim.status === "placed")
            .map(claim => claim.cardId)
        );
        const heldCardIds = new Set(claims.filter(claim => claim.status === "claimed").map(claim => claim.cardId));
        const filledCategoryIds = new Set<number>();
        if (stageRoom && progress) {
          const exact = progress.stage?.completionMode !== "maximum";
          for (const limit of categoryLimits.filter(item => item.stageId === progress.stageId)) {
            const accepted = categoryProgress.find(item => item.categoryId === limit.categoryId)?.acceptedCount ?? 0;
            if (accepted >= (exact ? limit.requiredCount : limit.maxCount)) filledCategoryIds.add(limit.categoryId);
          }
        }
        const deckCount = progress
          ? story.cards.filter(
              card =>
                card.active &&
                !placedCardIds.has(card.id) &&
                !heldCardIds.has(card.id) &&
                !(card.categoryId !== null && filledCategoryIds.has(card.categoryId))
            ).length
          : 0;

        // Every player holds their own card. Only the holder sees its content;
        // teammates only learn that someone is holding a card.
        const ownClaim = claims.find(
          claim => claim.status === "claimed" && claim.playerId === player.id && claim.card
        );
        const activeClaim = ownClaim
          ? { id: ownClaim.id, card: ownClaim.card!, playerId: ownClaim.playerId, claimedAt: ownClaim.claimedAt }
          : null;
        const teammateClaims = claims
          .filter(claim => claim.status === "claimed" && claim.teamId === player.team_id && claim.playerId !== player.id)
          .map(claim => ({ playerId: claim.playerId, claimedAt: claim.claimedAt }));

        const teamScore =
          leaderboard.teams.find(team => team.id === player.team_id)?.score ??
          (lobby?.players
            .filter(item => item.teamId === player.team_id)
            .reduce((sum, item) => sum + item.individualScore, 0) ?? 0);

        return {
          room: {
            id: room.id,
            code: room.code,
            name: room.name,
            status: room.status,
            storyId: room.story_id,
            correctPoints: room.correct_points,
            wrongPenalty: room.wrong_penalty,
            completionBonus: room.completion_bonus,
            playMode: normalizePlayMode(room.play_mode),
            closure: roomClosureDto(room),
          },
          story: story.story,
          stages: maskUnrevealedStageImages(
            story.stages,
            progress ? [...completedStageIds, progress.stageId] : completedStageIds,
            finishedStory
          ),
          player: {
            id: player.id,
            displayName: player.display_name,
            teamId: player.team_id,
            individualScore: player.individual_score,
            avatarKey: player.avatar_key ?? null,
          },
          teamScore,
          progress,
          puzzle: {
            // null when the client already holds this layout (same key).
            pieces: currentPiecesKey && ctx.knownPieces?.includes(currentPiecesKey) ? null : pieces,
            piecesKey: currentPiecesKey,
            discoveredPieceIds: discoveries.map(discovery => Number(discovery.piece_id)),
            discoveredPieces: discoveries.map(discovery => ({
              id: Number(discovery.id),
              pieceId: Number(discovery.piece_id),
              discoveredAt: discovery.discovered_at,
            })),
            discoveredCount: discoveries.length,
            totalPieces: progress?.totalPieces ?? pieces.length,
            completed: Boolean(progress && progress.totalPieces > 0 && progress.revealedPieces >= progress.totalPieces),
          },
          deckCount,
          leaderboard,
          activeClaim,
          teammateClaims,
          // Category extension: the four categories, this stage's configured
          // limits, the team's authoritative counters and its accepted cards.
          categories,
          categoryLimits: categoryLimits.filter(limit => limit.stageId === progress?.stageId),
          allCategoryLimits: categoryLimits,
          categoryProgress,
          acceptedCards,
          narrative: {
            completedStageIds,
            // At the end of a stage room every group sees every stage.
            discoveries: (stageRoom && finishedStory ? stageIds : completedStageIds)
              .map(stageId => story.discoveries.get(stageId))
              .filter(discovery => discovery !== undefined),
            ending: finishedStory ? story.ending : null,
          },
          teamActivity: buildTeamActivity({
            teamId: player.team_id,
            claims,
            ledger,
            players: lobby?.players ?? [],
            stages: story.stages,
          }),
          achievements: buildAchievements({
            playerId: player.id,
            teamId: player.team_id,
            teamPlayerIds: (lobby?.players ?? []).filter(item => item.teamId === player.team_id).map(item => item.id),
            claims,
            ledger,
            // A group of a stage room plays a single stage.
            stageCount: stageRoom ? Math.min(1, story.stages.length) : story.stages.length,
          }),
        };
      } catch (error) {
        return fail(error);
      }
    }),

    leaderboard: publicProcedure.input(playerSessionInput).query(async ({ ctx, input }) => {
      try {
        const room = await getRoomByCode(ctx.db, input.code);
        if (!room) throw new TRPCError({ code: "NOT_FOUND", message: "Room not found" });
        const player = await getPlayer(ctx.db, input.playerId);
        if (
          !player ||
          player.room_id !== room.id ||
          player.guest_session_hash !== (await sha256(input.guestSession))
        ) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
        }
        if (player.status === "removed") {
          throw new TRPCError({ code: "FORBIDDEN", message: "PLAYER_REMOVED: The host removed you from this room" });
        }
        const session = await getSessionByRoom(ctx.db, room.id);
        if (!session) throw new TRPCError({ code: "BAD_REQUEST", message: "The game has not started yet" });
        return await buildLeaderboard(ctx.db, room.id, session.id);
      } catch (error) {
        return fail(error);
      }
    }),

    drawCard: publicProcedure.input(playerSessionInput).mutation(async ({ ctx, input }) => {
      try {
        const result = await rpc<{ claimId: number; card: Record<string, unknown> }>(ctx.db, "sq_draw_card", {
          p_code: input.code,
          p_player_id: input.playerId,
          p_guest_session_hash: await sha256(input.guestSession),
        });
        await notifyRoom(ctx.env, input.code, {
          type: "game:update",
          reason: "drawCard",
          playerId: input.playerId,
          claimId: Number(result.claimId),
        });
        // Belt and braces: the SQL function already projects through
        // sq_public_card, and the DTO re-projects through PUBLIC_CARD_FIELDS.
        return { claimId: Number(result.claimId), card: publicCard(result.card as never) };
      } catch (error) {
        return fail(error);
      }
    }),

    returnCard: publicProcedure
      .input(z.object({
        claimId: z.number().int().positive(),
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          const player = await getPlayer(ctx.db, input.playerId);
          if (!player || player.guest_session_hash !== (await sha256(input.guestSession)) || player.status === "removed") {
            throw new TRPCError({ code: "FORBIDDEN", message: "Player session is invalid" });
          }
          await assertPlayerRoomActive(ctx.db, input.playerId);
          // sq_return_card (20261212120000) returns under the team lock, so a
          // return can never race a placement of the same card, and a retry
          // after a lost response succeeds instead of failing.
          const atomic = await ctx.db.rpc("sq_return_card", {
            p_claim_id: input.claimId,
            p_player_id: input.playerId,
            p_guest_session_hash: await sha256(input.guestSession),
          });
          if (atomic.error && !isMissingFunction(atomic.error)) throw toDbError(atomic.error);
          if (atomic.error) {
            // Database not migrated yet: the previous, unlocked return.
            const claim = await ctx.db
              .from("card_claims")
              .select("id, team_id, player_id, status")
              .eq("id", input.claimId)
              .maybeSingle();
            if (claim.error) throw new DbError(claim.error.code ?? "CLAIM_ERROR", claim.error.message);
            // Only the player who drew a card can return it.
            if (!claim.data || claim.data.player_id !== player.id || claim.data.status !== "claimed") {
              throw new TRPCError({ code: "FORBIDDEN", message: "CLAIM_FORBIDDEN: This card belongs to another player" });
            }
            const { error } = await ctx.db
              .from("card_claims")
              .update({
                status: "returned",
                active_card_key: null,
                active_team_key: null,
                resolved_at: new Date().toISOString(),
              })
              .eq("id", input.claimId)
              .eq("status", "claimed");
            if (error) throw new DbError(error.code ?? "CLAIM_ERROR", error.message);
          }
          await notifyRoom(ctx.env, await roomCodeForPlayer(ctx.db, input.playerId), {
            type: "game:update",
            reason: "returnCard",
            playerId: input.playerId,
            claimId: input.claimId,
          });
          return { success: true } as const;
        } catch (error) {
          return fail(error);
        }
      }),

    placeCard: publicProcedure
      .input(z.object({
        claimId: z.number().int().positive(),
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          await assertPlayerRoomActive(ctx.db, input.playerId);
          const result = await rpc<{
            alreadyProcessed: boolean;
            correct: boolean;
            score: number;
            completed: boolean;
            puzzlePiece?: unknown;
          }>(ctx.db, "sq_place_card", {
            p_claim_id: input.claimId,
            p_player_id: input.playerId,
            p_guest_session_hash: await sha256(input.guestSession),
          });
          // A rejected card still went back to the shared deck, so the room
          // hears about it either way.
          await notifyRoom(
            ctx.env,
            await roomCodeForPlayer(ctx.db, input.playerId),
            moveUpdate("placeCard", input.playerId, input.claimId, result as { storyCompleted?: unknown })
          );
          if ((result as { rejected?: string }).rejected === "CATEGORY_FULL") {
            throw new TRPCError({
              code: "CONFLICT",
              message: "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.",
            });
          }
          if ((result as { rejected?: string }).rejected === "CARD_ALREADY_ACCEPTED") {
            throw new TRPCError({ code: "CONFLICT", message: "تم قبول هذا الكارت مسبقًا في هذه الغرفة." });
          }
          return {
            correct: result.correct,
            score: Number(result.score),
            completed: Boolean(result.completed),
            puzzlePiece: result.puzzlePiece ?? null,
            categoryId: (result as { categoryId?: number }).categoryId ?? null,
            acceptedCount: (result as { acceptedCount?: number }).acceptedCount ?? null,
            requiredCount: (result as { requiredCount?: number }).requiredCount ?? null,
            maxCount: (result as { maxCount?: number }).maxCount ?? null,
          };
        } catch (error) {
          return fail(error);
        }
      }),

    /**
     * Typed answer validation. Scores through the same atomic resolver as a
     * placement and only then returns the stored answer + explanation, which is
     * the authorised reveal H1 requires.
     */
    submitAnswer: publicProcedure
      .input(z.object({
        claimId: z.number().int().positive(),
        playerId: z.number().int().positive(),
        guestSession: z.string().trim().min(16).max(200),
        answer: z.string().trim().min(1).max(500),
      }))
      .mutation(async ({ ctx, input }) => {
        try {
          await assertPlayerRoomActive(ctx.db, input.playerId);
          const result = await rpc<{
            alreadyProcessed: boolean;
            correct: boolean;
            score: number;
            completed: boolean;
            expectedAnswer: string | null;
            educationalExplanation: string | null;
            biblicalReference: string | null;
          }>(ctx.db, "sq_submit_answer", {
            p_claim_id: input.claimId,
            p_player_id: input.playerId,
            p_guest_session_hash: await sha256(input.guestSession),
            p_answer: input.answer,
          });
          await notifyRoom(
            ctx.env,
            await roomCodeForPlayer(ctx.db, input.playerId),
            moveUpdate("submitAnswer", input.playerId, input.claimId, result as { storyCompleted?: unknown })
          );
          if ((result as { rejected?: string }).rejected === "CATEGORY_FULL") {
            throw new TRPCError({
              code: "CONFLICT",
              message: "هذه المجموعة اكتملت، لا يمكن إضافة كروت أخرى من هذه الفئة.",
            });
          }
          return {
            correct: result.correct,
            score: Number(result.score),
            completed: Boolean(result.completed),
            alreadyProcessed: Boolean(result.alreadyProcessed),
            answer: result.expectedAnswer ?? null,
            educationalExplanation: result.educationalExplanation ?? null,
            biblicalReference: result.biblicalReference ?? null,
          };
        } catch (error) {
          return fail(error);
        }
      }),
  }),
});

export type AppRouter = typeof appRouter;

// Re-exported so the client can type check against the same DTOs.
export { publicCard, publicStage, publicStory };
