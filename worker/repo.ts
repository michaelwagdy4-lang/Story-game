// Data access for the Worker. Every row that leaves this module is a DTO;
// database column names never cross into the API.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminCard,
  adminStage,
  adminStory,
  claimWithCard,
  publicCard,
  publicStage,
  publicStory,
  puzzlePiece,
  stageDiscovery,
  toNumber,
  toNullableNumber,
  type CardRow,
  type ClaimRow,
  type PuzzlePieceRow,
  type StageRow,
  type StoryRow,
} from "./dto";
import { DbError, toDbError, unwrap } from "./supabase";
import { reopenTarget, type ClosedReason } from "./roomLifecycle";
import type { Role } from "./auth";
import { RoomCodeCollisionError } from "./roomSecurity";

export type Db = SupabaseClient;

export type RoomRow = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  story_id: number;
  host_id: string;
  password_hash: string | null;
  status: string;
  max_players: number;
  team_count: number;
  players_per_team: number;
  countdown_seconds: number;
  correct_points: number;
  wrong_penalty: number;
  completion_bonus: number;
  /** Added by 20261205120000; absent until that migration is applied. */
  team_assignment_mode?: string | null;
  allow_team_switch?: boolean | null;
  /** Added by 20261209120000: 'teams' (default) or 'stages'. */
  play_mode?: string | null;
  /** Added by 20261211120000 (automatic closure); absent until applied. */
  closed_at?: string | null;
  closed_reason?: string | null;
  closed_by?: string | null;
  closed_from_status?: string | null;
  reopened_at?: string | null;
  reopened_by?: string | null;
  created_at: string;
  updated_at: string;
};

export type TeamRow = {
  id: number;
  room_id: number;
  name: string;
  color: string;
  max_players: number;
  assigned_stage_id: number | null;
  status: string;
  /** Absent until migration 20261206120000 is applied. */
  locked?: boolean | null;
  created_at: string;
  updated_at: string;
};

export type PlayerRow = {
  id: number;
  room_id: number;
  team_id: number | null;
  profile_id: string | null;
  display_name: string;
  guest_session_hash: string | null;
  status: string;
  individual_score: number;
  joined_at: string;
  last_seen_at: string;
  /** Added by 20261203120000; absent until that migration is applied. */
  avatar_key?: string | null;
};

export type SessionRow = {
  id: number;
  room_id: number;
  status: string;
  started_at: string;
  completed_at: string | null;
};

export type ProgressRow = {
  id: number;
  session_id: number;
  team_id: number;
  stage_id: number;
  revealed_pieces: number;
  total_pieces: number;
  correct_cards: number;
  wrong_cards: number;
  status: string;
  completed_at: string | null;
};

export type LedgerRow = {
  id: number;
  session_id: number;
  room_id: number;
  player_id: number | null;
  team_id: number | null;
  stage_id: number | null;
  event_type: string;
  points_delta: number;
  idempotency_key: string;
  created_at: string;
};

// ---------------------------------------------------------------------------
// Serialisers
// ---------------------------------------------------------------------------

/** Room as the browser sees it. Internal account IDs and password hashes stay server-side. */
export const TEAM_ASSIGNMENT_MODES = ["auto", "choose", "mixed"] as const;
export type TeamAssignmentMode = (typeof TEAM_ASSIGNMENT_MODES)[number];

export function normalizeTeamMode(value: string | null | undefined): TeamAssignmentMode {
  return (TEAM_ASSIGNMENT_MODES as readonly string[]).includes(value ?? "") ? (value as TeamAssignmentMode) : "auto";
}

export type PlayMode = "teams" | "stages";

/** 'stages': one group per stage (room_teams.assigned_stage_id). */
export function normalizePlayMode(value: string | null | undefined): PlayMode {
  return value === "stages" ? "stages" : "teams";
}

export function roomDto(row: RoomRow, storyTitle?: string | null) {
  return {
    id: Number(row.id),
    code: row.code,
    name: row.name,
    description: row.description ?? null,
    storyId: Number(row.story_id),
    status: row.status,
    maxPlayers: row.max_players,
    teamCount: row.team_count,
    playersPerTeam: row.players_per_team,
    countdownSeconds: row.countdown_seconds,
    correctPoints: row.correct_points,
    wrongPenalty: row.wrong_penalty,
    completionBonus: row.completion_bonus,
    requiresPassword: Boolean(row.password_hash),
    teamAssignmentMode: normalizeTeamMode(row.team_assignment_mode),
    allowTeamSwitch: row.allow_team_switch ?? true,
    playMode: normalizePlayMode(row.play_mode),
    closure: roomClosureDto(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(storyTitle ? { storyTitle } : {}),
  };
}

/**
 * Why a closed room is closed, for the UI. Never includes who closed it:
 * players see the reason and time only.
 */
export function roomClosureDto(row: Pick<RoomRow, "status" | "closed_at" | "closed_reason" | "closed_from_status">) {
  if (row.status !== "closed") return null;
  return {
    reason: (row.closed_reason ?? null) as "all_players_left" | "inactivity" | "manual" | null,
    closedAt: row.closed_at ?? null,
    reopenable: reopenTarget(row.closed_from_status) !== null,
  };
}

export function teamDto(row: TeamRow) {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    name: row.name,
    color: row.color,
    maxPlayers: row.max_players,
    assignedStageId: row.assigned_stage_id === null ? null : Number(row.assigned_stage_id),
    status: row.status,
    locked: row.locked === true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Player as the browser sees it. Auth IDs, session hashes and activity timestamps stay server-side. */
export function playerDto(row: PlayerRow) {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    teamId: row.team_id === null ? null : Number(row.team_id),
    displayName: row.display_name,
    status: row.status,
    individualScore: row.individual_score,
    avatarKey: row.avatar_key ?? null,
  };
}

export function progressDto(row: ProgressRow, stage: StageRow) {
  return {
    id: Number(row.id),
    sessionId: Number(row.session_id),
    teamId: Number(row.team_id),
    stageId: Number(row.stage_id),
    revealedPieces: row.revealed_pieces,
    totalPieces: row.total_pieces,
    correctCards: row.correct_cards,
    wrongCards: row.wrong_cards,
    status: row.status,
    completedAt: row.completed_at,
    stage: publicStage(stage),
  };
}

// ---------------------------------------------------------------------------
// Foundation
// ---------------------------------------------------------------------------

export async function foundationStats(db: Db) {
  const countOf = async (table: string, filter?: { column: string; value: string }) => {
    let query = db.from(table).select("*", { count: "exact", head: true });
    if (filter) query = query.eq(filter.column, filter.value);
    const { count, error } = await query;
    if (error) throw error;
    return count ?? 0;
  };

  const [users, stories, stages, cards, rooms, activePlayers, auditEvents] = await Promise.all([
    countOf("profiles"),
    countOf("stories"),
    countOf("story_stages"),
    countOf("cards"),
    countOf("game_rooms"),
    countOf("room_players", { column: "status", value: "online" }),
    countOf("audit_events"),
  ]);

  return { users, stories, stages, cards, rooms, activePlayers, auditEvents, databaseAvailable: true };
}

export const ROLE_DIRECTORY = [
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

export async function recordAuditEvent(
  db: Db,
  input: { actorId?: string | null; action: string; entityType: string; entityId?: string; metadata?: unknown }
) {
  const { error } = await db.from("audit_events").insert({
    actor_id: input.actorId ?? null,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId ?? null,
    metadata: input.metadata ?? null,
  });
  // The change it describes has already happened, so a failed audit write is
  // logged rather than reported to the user as a failed action.
  if (error) console.error("[worker] audit event not recorded", input.action, (error as { code?: string }).code);
}

// ---------------------------------------------------------------------------
// Administration: audit log and users
// ---------------------------------------------------------------------------

export type AuditEventRow = {
  id: number;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: string;
};

type ProfileSummaryRow = {
  id: string;
  display_name: string | null;
  email: string | null;
  role: Role;
  created_at: string;
  last_signed_in: string | null;
};

export type AuditLogFilter = {
  before?: number;
  limit: number;
  action?: string;
  entityType?: string;
  actorId?: string;
};

/** Newest first, keyset-paginated on the identity column. */
export async function listAuditEvents(db: Db, filter: AuditLogFilter) {
  let query = db.from("audit_events").select("*").order("id", { ascending: false }).limit(filter.limit + 1);
  if (filter.before) query = query.lt("id", filter.before);
  if (filter.action) query = query.eq("action", filter.action);
  if (filter.entityType) query = query.eq("entity_type", filter.entityType);
  if (filter.actorId) query = query.eq("actor_id", filter.actorId);
  const rows = await unwrap<AuditEventRow[]>(query);
  const page = rows.slice(0, filter.limit);

  const actorIds = Array.from(new Set(page.map(row => row.actor_id).filter((id): id is string => Boolean(id))));
  const actors = actorIds.length
    ? await unwrap<Pick<ProfileSummaryRow, "id" | "display_name" | "email" | "role">[]>(
        db.from("profiles").select("id, display_name, email, role").in("id", actorIds)
      )
    : [];
  const actorById = new Map(actors.map(actor => [actor.id, actor]));

  return {
    events: page.map(row => {
      const actor = row.actor_id ? actorById.get(row.actor_id) : undefined;
      return {
        id: Number(row.id),
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        metadata: row.metadata ?? null,
        createdAt: row.created_at,
        actor: row.actor_id
          ? {
              id: row.actor_id,
              name: actor?.display_name ?? null,
              email: actor?.email ?? null,
              role: actor?.role ?? null,
            }
          : null,
      };
    }),
    nextCursor: rows.length > filter.limit ? Number(page[page.length - 1].id) : null,
  };
}

/**
 * Characters that carry meaning inside a PostgREST `or=(...)` filter (commas,
 * parentheses, quotes, backslashes) or act as wildcards (`*`, `%`). Removing
 * them keeps the search a plain substring match that cannot add filters.
 */
const SEARCH_UNSAFE = /[,()*%\\"']/g;

export function sanitizeUserSearch(search: string) {
  return search.replace(SEARCH_UNSAFE, " ").replace(/\s+/g, " ").trim();
}

export async function listUsers(
  db: Db,
  filter: { search?: string; role?: Role; page: number; pageSize: number }
) {
  const from = (filter.page - 1) * filter.pageSize;
  let query = db
    .from("profiles")
    .select("id, display_name, email, role, created_at, last_signed_in", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + filter.pageSize - 1);
  if (filter.role) query = query.eq("role", filter.role);
  const term = filter.search ? sanitizeUserSearch(filter.search) : "";
  if (term) query = query.or(`display_name.ilike.*${term}*,email.ilike.*${term}*`);
  const { data, error, count } = await query;
  if (error) throw toDbError(error);
  const rows = (data ?? []) as ProfileSummaryRow[];
  return {
    users: rows.map(row => ({
      id: row.id,
      name: row.display_name,
      email: row.email,
      role: row.role,
      createdAt: row.created_at,
      lastSignedIn: row.last_signed_in,
    })),
    total: count ?? rows.length,
  };
}

export async function countUsersByRole(db: Db) {
  const roles: Role[] = ["super_admin", "content_admin", "game_host", "player"];
  const counts = await Promise.all(
    roles.map(async role => {
      const { count, error } = await db
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", role);
      if (error) throw toDbError(error);
      return [role, count ?? 0] as const;
    })
  );
  return Object.fromEntries(counts) as Record<Role, number>;
}

export async function getProfileRole(db: Db, userId: string) {
  const row = await unwrap<{ id: string; role: Role } | null>(
    db.from("profiles").select("id, role").eq("id", userId).maybeSingle()
  );
  return row?.role ?? null;
}

/**
 * Changes a role only if it is still `expected`, so two administrators editing
 * the same person cannot silently overwrite each other. Returns false when the
 * row changed in the meantime.
 */
export async function updateProfileRole(db: Db, userId: string, expected: Role, role: Role) {
  const rows = await unwrap<{ id: string }[]>(
    db.from("profiles").update({ role }).eq("id", userId).eq("role", expected).select("id")
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Supervisor requests (role_requests, 20261213130000)
// ---------------------------------------------------------------------------

export type RoleRequestRow = {
  id: number;
  user_id: string;
  requested_role: Role;
  status: "pending" | "approved" | "rejected";
  granted_role: Role | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
};

/** Until the migration is applied the table does not exist yet. */
export function isMissingTable(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /could not find the table|relation .* does not exist/i.test(error.message ?? "")
  );
}

const REQUEST_COLUMNS = "id, user_id, requested_role, status, granted_role, decided_by, decided_at, created_at";

/** Pending requests, oldest first, with each person's name and e-mail; null before the migration. */
/**
 * The oldest pending requests, a page at a time: the console looks up each
 * person's e-mail confirmation, and a Worker on the free plan may make only
 * 50 subrequests per call. Deciding a request brings the next one in.
 */
const ROLE_REQUEST_PAGE = 25;

export async function listPendingRoleRequests(db: Db) {
  const { data, error } = await db
    .from("role_requests")
    .select(REQUEST_COLUMNS)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(ROLE_REQUEST_PAGE);
  if (error) {
    if (isMissingTable(error)) return null;
    throw toDbError(error);
  }
  const requests = (data ?? []) as RoleRequestRow[];
  if (!requests.length) return [];
  const profiles = await unwrap<{ id: string; display_name: string | null; email: string | null; role: Role }[]>(
    db.from("profiles").select("id, display_name, email, role").in("id", requests.map(request => request.user_id))
  );
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  return requests.flatMap(request => {
    const profile = byId.get(request.user_id);
    return profile ? [{ ...request, profile }] : [];
  });
}

export async function getRoleRequest(db: Db, requestId: number) {
  const { data, error } = await db.from("role_requests").select(REQUEST_COLUMNS).eq("id", requestId).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return null;
    throw toDbError(error);
  }
  return (data as RoleRequestRow | null) ?? null;
}

/** The user's latest request, or null (also before the migration). */
export async function getLatestRoleRequest(db: Db, userId: string) {
  const { data, error } = await db
    .from("role_requests")
    .select(REQUEST_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    // undefined: requests are not installed yet (the migration has not run).
    if (isMissingTable(error)) return undefined;
    throw toDbError(error);
  }
  return ((data ?? []) as RoleRequestRow[])[0] ?? null;
}

/** Records a pending request; false when one is already pending (or before the migration). */
export async function createRoleRequest(db: Db, userId: string) {
  const { error } = await db
    .from("role_requests")
    .insert({ user_id: userId, requested_role: "game_host", status: "pending", created_at: new Date().toISOString() });
  if (!error) return true;
  if (isMissingTable(error) || error.code === "23505") return false;
  throw toDbError(error);
}

/**
 * Decides a request only while it is still pending, so two administrators
 * cannot both decide it. Returns false when someone else decided first.
 */
export async function decideRoleRequest(
  db: Db,
  requestId: number,
  decision: { status: "approved" | "rejected"; grantedRole: Role | null; decidedBy: string }
) {
  const rows = await unwrap<{ id: number }[]>(
    db
      .from("role_requests")
      .update({
        status: decision.status,
        granted_role: decision.grantedRole,
        decided_by: decision.decidedBy,
        decided_at: new Date().toISOString(),
      })
      .eq("id", requestId)
      .eq("status", "pending")
      .select("id")
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export async function listStories(db: Db) {
  const rows = await unwrap<StoryRow[]>(
    db.from("stories").select("*").order("updated_at", { ascending: false })
  );
  const withCounts = await Promise.all(
    rows.map(async story => {
      const [stages, cards] = await Promise.all([
        db.from("story_stages").select("*", { count: "exact", head: true }).eq("story_id", story.id),
        db.from("cards").select("*", { count: "exact", head: true }).eq("story_id", story.id),
      ]);
      return { ...adminStory(story), stageCount: stages.count ?? 0, cardCount: cards.count ?? 0 };
    })
  );
  return withCounts;
}

/**
 * Published stories a host can start a room with: id, title and stage count.
 * Two round trips whatever the number of stories (the admin list costs two
 * per story), and nothing a host does not need.
 */
export async function listRoomStories(db: Db) {
  const stories = await unwrap<{ id: number; title: string; updated_at: string }[]>(
    db.from("stories").select("id, title, updated_at").eq("status", "published").order("updated_at", { ascending: false })
  );
  if (!stories.length) return [];
  const stages = await unwrap<{ story_id: number }[]>(
    db.from("story_stages").select("story_id").in("story_id", stories.map(story => story.id))
  );
  const counts = new Map<number, number>();
  for (const stage of stages) counts.set(Number(stage.story_id), (counts.get(Number(stage.story_id)) ?? 0) + 1);
  return stories.map(story => ({
    id: Number(story.id),
    title: story.title,
    status: "published" as const,
    stageCount: counts.get(Number(story.id)) ?? 0,
  }));
}

export async function getStoryWorkspace(db: Db, storyId: number) {
  const story = await unwrap<StoryRow | null>(
    db.from("stories").select("*").eq("id", storyId).maybeSingle()
  );
  if (!story) return null;

  const [stages, cards, configs, categories] = await Promise.all([
    unwrap<StageRow[]>(
      db.from("story_stages").select("*").eq("story_id", storyId).order("stage_number")
    ),
    unwrap<CardRow[]>(
      db.from("cards").select("*").eq("story_id", storyId).order("updated_at", { ascending: false })
    ),
    unwrap<
      {
        id: number;
        stage_id: number;
        puzzle_type: string;
        grid_rows: number;
        grid_columns: number;
        total_pieces: number;
        reveal_strategy: string;
        difficulty: string;
        aspect_ratio: string;
        focal_point_x: number;
        focal_point_y: number;
      }[]
    >(
      db
        .from("stage_puzzle_configs")
        .select("*, story_stages!inner(story_id)")
        .eq("story_stages.story_id", storyId)
    ),
    listCategories(db, { includeInactive: true }),
  ]);
  const limits = await listStageCategoryLimits(
    db,
    stages.map(stage => Number(stage.id))
  );

  return {
    story: adminStory(story),
    stages: stages.map(adminStage),
    cards: cards.map(adminCard),
    puzzleConfigs: configs.map(puzzleConfigDto),
    categories,
    categoryLimits: limits,
  };
}

/** Player-facing story workspace: no answers, no explanations, published only. */
export async function getPlayableStory(db: Db, storyId: number) {
  // One round trip: the stages and cards only need the story's id.
  const [story, stages, cards] = await Promise.all([
    unwrap<StoryRow | null>(db.from("stories").select("*").eq("id", storyId).maybeSingle()),
    unwrap<StageRow[]>(
      db.from("story_stages").select("*").eq("story_id", storyId).order("stage_number")
    ),
    unwrap<CardRow[]>(db.from("cards").select("*").eq("story_id", storyId)),
  ]);
  if (!story) return null;

  return {
    story: publicStory(story),
    stages: stages.map(publicStage),
    cards: cards.map(publicCard),
    // Earned content: the caller decides what a team may see.
    // Only chapters an author gave a discovery to celebrate one.
    discoveries: new Map(
      stages
        .filter(stage => stage.discovery_title || stage.discovery_text)
        .map(stage => [toNumber(stage.id), stageDiscovery(stage)])
    ),
    ending: {
      conclusion: story.conclusion_text ?? null,
      learningSummary: story.learning_summary ?? null,
    },
  };
}

/** Stage ids the team has completed in this session, in story order. */
export async function listCompletedStageIds(db: Db, sessionId: number, teamId: number) {
  const rows = await unwrap<{ stage_id: number | string }[]>(
    db
      .from("team_stage_progress")
      .select("stage_id")
      .eq("session_id", sessionId)
      .eq("team_id", teamId)
      .eq("status", "completed")
      .order("stage_id")
  );
  return rows.map(row => toNumber(row.stage_id));
}

export type StoryInsert = {
  slug: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  category?: string | null;
  educational_objective?: string | null;
  story_language: string;
  cover_image_path?: string | null;
  status?: string;
  version?: number;
  created_by: string;
};

export async function createStoryRow(db: Db, input: StoryInsert) {
  const row = await unwrap<{ id: number }>(
    db.from("stories").insert(input).select("id").single()
  );
  return Number(row.id);
}

export async function updateStoryRow(db: Db, id: number, patch: Record<string, unknown>) {
  await unwrap(db.from("stories").update(patch).eq("id", id).select("id"));
}

export async function createStageRow(db: Db, input: Record<string, unknown>) {
  const row = await unwrap<{ id: number }>(
    db.from("story_stages").insert(input).select("id").single()
  );
  return Number(row.id);
}

export async function updateStageRow(db: Db, id: number, patch: Record<string, unknown>) {
  await unwrap(db.from("story_stages").update(patch).eq("id", id).select("id"));
}

export async function deleteStageRow(db: Db, id: number) {
  await unwrap(db.from("story_stages").delete().eq("id", id).select("id"));
}

export async function createCardRow(db: Db, input: Record<string, unknown>) {
  const row = await unwrap<{ id: number }>(
    db.from("cards").insert(input).select("id").single()
  );
  return Number(row.id);
}

export async function updateCardRow(db: Db, id: number, patch: Record<string, unknown>) {
  await unwrap(db.from("cards").update(patch).eq("id", id).select("id"));
}

export async function deleteCardRow(db: Db, id: number) {
  await unwrap(db.from("cards").delete().eq("id", id).select("id"));
}

export type PuzzleConfigRow = {
  id: number;
  stage_id: number;
  puzzle_type: string;
  grid_rows: number;
  grid_columns: number;
  total_pieces: number;
  reveal_strategy: string;
  difficulty: string;
  aspect_ratio: string;
  focal_point_x: number;
  focal_point_y: number;
};

export function puzzleConfigDto(row: PuzzleConfigRow) {
  return {
    id: Number(row.id),
    stageId: Number(row.stage_id),
    puzzleType: row.puzzle_type,
    rows: row.grid_rows,
    columns: row.grid_columns,
    totalPieces: row.total_pieces,
    revealStrategy: row.reveal_strategy,
    difficulty: row.difficulty,
    aspectRatio: row.aspect_ratio,
    focalPointX: row.focal_point_x,
    focalPointY: row.focal_point_y,
  };
}

export async function getPuzzleConfig(db: Db, stageId: number) {
  const row = await unwrap<PuzzleConfigRow | null>(
    db.from("stage_puzzle_configs").select("*").eq("stage_id", stageId).maybeSingle()
  );
  return row ? puzzleConfigDto(row) : null;
}

export async function listPuzzlePieces(db: Db, stageId: number) {
  const rows = await unwrap<PuzzlePieceRow[]>(
    db.from("puzzle_pieces").select("*").eq("stage_id", stageId).is("retired_at", null).order("piece_index")
  );
  return rows.map(puzzlePiece);
}

export async function savePuzzleConfig(
  db: Db,
  stageId: number,
  config: Omit<PuzzleConfigRow, "id" | "stage_id">,
  pieces: { piece_index: number; row_index: number; column_index: number; x_percent: number; y_percent: number; width_percent: number; height_percent: number }[]
) {
  // One transaction that retires (never deletes) the old pieces, so past games
  // keep their discovered pieces, and refuses while a game is running.
  const atomic = await db.rpc("sq_replace_stage_puzzle", {
    p_stage_id: stageId,
    p_config: config,
    p_pieces: pieces,
  });
  if (atomic.error && !isMissingFunction(atomic.error)) throw toDbError(atomic.error);
  if (atomic.error) {
    // Database not migrated yet (20261212140000): the previous path, but never
    // under a running game, and with every step checked.
    const stage = await unwrap<{ story_id: number } | null>(
      db.from("story_stages").select("story_id").eq("id", stageId).maybeSingle()
    );
    if (stage && (await storyHasRunningGame(db, Number(stage.story_id)))) {
      throw new DbError("STAGE_IN_PLAY", "A game of this story is running; change the puzzle after it ends");
    }
    const upserted = await db.from("stage_puzzle_configs").upsert({ stage_id: stageId, ...config }, { onConflict: "stage_id" });
    if (upserted.error) throw toDbError(upserted.error);
    const removed = await db.from("puzzle_pieces").delete().eq("stage_id", stageId);
    if (removed.error) throw toDbError(removed.error);
    if (pieces.length) {
      const { error } = await db.from("puzzle_pieces").insert(pieces.map(piece => ({ stage_id: stageId, ...piece })));
      if (error) throw toDbError(error);
    }
  }
  return { config: await getPuzzleConfig(db, stageId), pieceCount: pieces.length };
}

/** PostgREST's answer when a function does not exist (database not migrated yet). */
export function isMissingFunction(error: { code?: string; message?: string }): boolean {
  // PostgREST answers PGRST202; Postgres itself (a direct or emulated call)
  // answers 42883 "function ... does not exist".
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|function .* does not exist/i.test(error.message ?? "")
  );
}

/** A game of this story is counting down, running or paused. */
async function storyHasRunningGame(db: Db, storyId: number): Promise<boolean> {
  const rooms = await unwrap<{ id: number }[]>(
    db.from("game_rooms").select("id").eq("story_id", storyId).in("status", ["active", "paused", "countdown"])
  );
  return rooms.length > 0;
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

export async function listRooms(db: Db, hostId?: string) {
  let query = db.from("game_rooms").select("*, stories(title)");
  if (hostId) query = query.eq("host_id", hostId);
  const rows = await unwrap<(RoomRow & { stories: { title: string } | null })[]>(
    query.order("updated_at", { ascending: false })
  );

  return Promise.all(
    rows.map(async row => {
      const [players, teams] = await Promise.all([
        db.from("room_players").select("*", { count: "exact", head: true }).eq("room_id", row.id).neq("status", "removed"),
        db.from("room_teams").select("*", { count: "exact", head: true }).eq("room_id", row.id),
      ]);
      return {
        ...roomDto(row, row.stories?.title ?? null),
        storyTitle: row.stories?.title ?? null,
        playerCount: players.count ?? 0,
        teamCount: teams.count ?? 0,
      };
    })
  );
}

export async function getRoomByCode(db: Db, code: string) {
  const row = await unwrap<(RoomRow & { stories: { title: string } | null }) | null>(
    db
      .from("game_rooms")
      .select("*, stories(title)")
      .eq("code", code.trim().toUpperCase())
      .maybeSingle()
  );
  return row;
}

export async function getRoomById(db: Db, roomId: number) {
  return unwrap<RoomRow | null>(db.from("game_rooms").select("*").eq("id", roomId).maybeSingle());
}

export async function getLobby(db: Db, roomId: number) {
  const room = await unwrap<
    | (RoomRow & {
        stories: {
          title: string;
          subtitle?: string | null;
          description?: string | null;
          cover_image_path: string | null;
          auto_start?: boolean | null;
        } | null;
      })
    | null
  >(db.from("game_rooms").select("*, stories(*)").eq("id", roomId).maybeSingle());
  if (!room) return null;
  const stageMode = normalizePlayMode(room.play_mode) === "stages";

  const [teams, players, stages] = await Promise.all([
    unwrap<TeamRow[]>(db.from("room_teams").select("*").eq("room_id", roomId).order("id")),
    unwrap<PlayerRow[]>(
      db.from("room_players").select("*").eq("room_id", roomId).neq("status", "removed").order("joined_at")
    ),
    // A stage room's lobby lists the stages the groups play.
    stageMode
      ? unwrap<StageRow[]>(db.from("story_stages").select("*").eq("story_id", room.story_id).order("stage_number"))
      : Promise.resolve([] as StageRow[]),
  ]);

  return {
    room: roomDto(room, room.stories?.title ?? null),
    storyTitle: room.stories?.title ?? null,
    storySubtitle: room.stories?.subtitle ?? null,
    storyDescription: room.stories?.description ?? null,
    storyCoverUrl: room.stories?.cover_image_path ?? null,
    autoStart: room.stories?.auto_start === true,
    stages: stages.map(stage => {
      const dto = publicStage(stage);
      return {
        id: dto.id,
        stageNumber: dto.stageNumber,
        title: dto.title,
        subtitle: dto.subtitle,
        description: dto.description,
        // The lobby is before gameplay: never the original picture, only the
        // blurred one (the client draws a neutral placeholder without it).
        blurredImageUrl: dto.blurredImageUrl,
      };
    }),
    teams: teams.map(teamDto),
    // isHost lets the host console hide "remove" on its own entry without
    // exposing profile ids in this public payload.
    players: players.map(player => ({
      ...playerDto(player),
      isHost: Boolean(player.profile_id && player.profile_id === room.host_id),
    })),
  };
}

export type RoomCreateInput = {
  code: string;
  name: string;
  description: string | null;
  storyId: number;
  hostId: string;
  passwordHash: string | null;
  teamCount: number;
  playersPerTeam: number;
  countdownSeconds: number;
  correctPoints: number;
  wrongPenalty: number;
  completionBonus: number;
  teamAssignmentMode?: TeamAssignmentMode;
  allowTeamSwitch?: boolean;
  playMode?: PlayMode;
};

export async function createRoom(
  db: Db,
  input: RoomCreateInput,
  teams: { name: string; color: string; maxPlayers: number; assignedStageId?: number | null }[]
) {
  let room: { id: number };
  try {
    room = await unwrap<{ id: number }>(
      db
        .from("game_rooms")
        .insert({
          code: input.code,
          name: input.name,
          description: input.description,
          story_id: input.storyId,
          host_id: input.hostId,
          password_hash: input.passwordHash,
          status: "open",
          max_players: input.teamCount * input.playersPerTeam,
          team_count: input.teamCount,
          players_per_team: input.playersPerTeam,
          countdown_seconds: input.countdownSeconds,
          correct_points: input.correctPoints,
          wrong_penalty: input.wrongPenalty,
          completion_bonus: input.completionBonus,
          // Written only when they differ from the column defaults, so room
          // creation keeps working before 20261205120000 is applied.
          ...(input.teamAssignmentMode && input.teamAssignmentMode !== "auto"
            ? { team_assignment_mode: input.teamAssignmentMode }
            : {}),
          ...(input.allowTeamSwitch === false ? { allow_team_switch: false } : {}),
          // Likewise 20261209120000: only a stage room writes its mode.
          ...(input.playMode === "stages" ? { play_mode: "stages" } : {}),
        })
        .select("id")
        .single()
    );
  } catch (error) {
    if (error instanceof DbError && error.code === "23505") throw new RoomCodeCollisionError();
    throw error;
  }

  const { error } = await db.from("room_teams").insert(
    teams.map(team => ({
      room_id: room.id,
      name: team.name,
      color: team.color,
      max_players: team.maxPlayers,
      status: "waiting",
      ...(team.assignedStageId ? { assigned_stage_id: team.assignedStageId } : {}),
    }))
  );
  if (error) {
    // No half-made room: a room without its teams cannot be played or joined.
    await db.from("game_rooms").delete().eq("id", room.id);
    throw toDbError(error, "ROOM_TEAMS_FAILED");
  }
  return Number(room.id);
}

export async function updateRoom(db: Db, roomId: number, patch: Record<string, unknown>) {
  await unwrap(db.from("game_rooms").update(patch).eq("id", roomId).select("id"));
}

/** Records the signed-in account behind a player row, only if none is set. */
export async function linkPlayerProfile(db: Db, playerId: number, profileId: string) {
  const { error } = await db
    .from("room_players")
    .update({ profile_id: profileId })
    .eq("id", playerId)
    .is("profile_id", null);
  if (error) throw error;
}

export async function getPlayer(db: Db, playerId: number) {
  return unwrap<PlayerRow | null>(db.from("room_players").select("*").eq("id", playerId).maybeSingle());
}

/** The player row a guest session holds in a room (the session's hash). */
export async function findPlayerBySession(db: Db, roomId: number, guestSessionHash: string) {
  return unwrap<PlayerRow | null>(
    db
      .from("room_players")
      .select("*")
      .eq("room_id", roomId)
      .eq("guest_session_hash", guestSessionHash)
      .maybeSingle()
  );
}

/**
 * Stores a player's chosen avatar. Returns false (instead of throwing) when the
 * database does not have the avatar_key column yet, so a Worker deployed ahead
 * of migration 20261203120000 keeps joins working.
 */
export async function savePlayerAvatar(db: Db, playerId: number, avatarKey: string): Promise<boolean> {
  const { error } = await db.from("room_players").update({ avatar_key: avatarKey }).eq("id", playerId).select("id");
  if (!error) return true;
  const { code, message } = error as { code?: string; message?: string };
  const missingColumn =
    code === "PGRST204" || code === "42703" || (code !== "23514" && /avatar_key.*(column|schema cache)|column.*avatar_key/i.test(message ?? ""));
  if (missingColumn) return false;
  throw toDbError(error);
}

export async function updatePlayer(db: Db, playerId: number, patch: Record<string, unknown>) {
  await unwrap(db.from("room_players").update(patch).eq("id", playerId).select("id"));
}

// ---------------------------------------------------------------------------
// Sessions, claims, scoring
// ---------------------------------------------------------------------------

export async function getSessionByRoom(db: Db, roomId: number) {
  return unwrap<SessionRow | null>(
    db.from("game_sessions").select("*").eq("room_id", roomId).maybeSingle()
  );
}

export async function getTeamProgress(db: Db, sessionId: number, teamId: number) {
  const rows = await unwrap<(ProgressRow & { story_stages: StageRow | null })[]>(
    db
      .from("team_stage_progress")
      .select("*, story_stages(*)")
      .eq("session_id", sessionId)
      .eq("team_id", teamId)
      .neq("status", "completed")
  );
  // The playing stage, else the next one by stage NUMBER (ids and numbers can
  // disagree once stages are renumbered).
  const row = rows
    .filter(candidate => candidate.story_stages)
    .sort(
      (a, b) =>
        Number(b.status === "playing") - Number(a.status === "playing") ||
        Number(a.story_stages!.stage_number) - Number(b.story_stages!.stage_number) ||
        Number(a.stage_id) - Number(b.stage_id)
    )[0];
  if (!row || !row.story_stages) return null;
  return progressDto(row, row.story_stages);
}

export async function listTeamProgress(db: Db, sessionId: number) {
  const rows = await unwrap<(ProgressRow & { story_stages: StageRow | null })[]>(
    db
      .from("team_stage_progress")
      .select("*, story_stages(*)")
      .eq("session_id", sessionId)
      .order("team_id")
  );
  return rows.filter(row => row.story_stages).map(row => progressDto(row, row.story_stages!));
}

/**
 * The claims game.state needs, not the whole session's history: every claim
 * of the player's team (its feed, achievements and held cards, with their
 * cards), and of the other teams only what changes this team's deck: the
 * cards they hold, and in a stage room the cards they placed.
 */
export async function listGameStateClaims(db: Db, sessionId: number, teamId: number | null, stageRoom: boolean) {
  const active = stageRoom ? ["claimed", "placed"] : ["claimed"];
  if (teamId === null) {
    const rows = await unwrap<ClaimRow[]>(
      db
        .from("card_claims")
        .select("id, session_id, card_id, team_id, player_id, status, claimed_at, resolved_at")
        .eq("session_id", sessionId)
        .in("status", active)
    );
    return rows.map(claimWithCard);
  }
  // One read: every claim of this team, and the other teams' cards in play.
  const team = Number(teamId);
  const rows = await unwrap<ClaimRow[]>(
    db
      .from("card_claims")
      .select("*, cards(*)")
      .eq("session_id", sessionId)
      .or([`team_id.eq.${team}`, ...active.map(status => `status.eq.${status}`)].join(","))
  );
  // Another team's card stays out of this team's payload.
  return rows.map(row => claimWithCard(Number(row.team_id) === team ? row : { ...row, cards: null }));
}

export async function listDiscoveries(db: Db, sessionId: number, teamId: number, stageId: number) {
  return unwrap<{ id: number; piece_id: number; discovered_at: string }[]>(
    db
      .from("team_puzzle_discoveries")
      .select("id, piece_id, discovered_at")
      .eq("session_id", sessionId)
      .eq("team_id", teamId)
      .eq("stage_id", stageId)
      .order("discovered_at")
  );
}

/** Points and event counts of one (player, team, stage, event type). */
export type ScoreTotal = {
  player_id: number | null;
  team_id: number | null;
  stage_id: number | null;
  event_type: string;
  points: number;
  events: number;
};

/** Adds ledger rows up the way sq_session_score_totals does. */
export function totalsFromLedger(
  rows: Pick<LedgerRow, "player_id" | "team_id" | "stage_id" | "event_type" | "points_delta">[]
): ScoreTotal[] {
  const totals = new Map<string, ScoreTotal>();
  for (const row of rows) {
    const key = `${row.player_id}|${row.team_id}|${row.stage_id}|${row.event_type}`;
    const total = totals.get(key) ?? {
      player_id: row.player_id,
      team_id: row.team_id,
      stage_id: row.stage_id,
      event_type: row.event_type,
      points: 0,
      events: 0,
    };
    total.points += Number(row.points_delta);
    total.events += 1;
    totals.set(key, total);
  }
  return [...totals.values()];
}

/**
 * The session's score totals, summed in the database: a few dozen rows
 * however long the game runs, where the ledger has one row per move. Until
 * the function's migration is applied, the ledger is read (its scoring
 * columns only) and added up here.
 */
/**
 * Until sq_session_score_totals is installed, every call would first fail the
 * RPC and then read the ledger. Remember the miss for a minute per isolate so
 * the fallback costs one read, and the function is picked up soon after the
 * migration runs.
 */
const TOTALS_RETRY_MS = 60_000;
let totalsMissingUntil = 0;

export function resetScoreTotalsProbe() {
  totalsMissingUntil = 0;
}

/**
 * The ledger rows game.state's team feed and achievements need: the team's
 * own rows, and every team's chapter completions (who finished first). Not
 * the other teams' moves, which only add up to the leaderboard's totals.
 */
export type TeamLedgerRow = Omit<LedgerRow, "session_id" | "room_id">;

export type SessionScores = { totals: ScoreTotal[]; ledger: TeamLedgerRow[] };

function teamFeed(rows: TeamLedgerRow[], teamId: number | null): TeamLedgerRow[] {
  if (teamId === null) return [];
  return rows
    .filter(row => Number(row.team_id) === Number(teamId) || row.event_type === "stage_completion")
    .sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * A session's score totals and, for a team, its feed: one database call
 * either way. sq_session_score_totals sums in the database; before it is
 * installed the whole ledger is read once, as before, and summed here.
 */
export async function listSessionScores(db: Db, sessionId: number, teamId: number | null): Promise<SessionScores> {
  if (Date.now() >= totalsMissingUntil) {
    const { data, error } = await db.rpc("sq_session_score_totals", {
      p_session_id: sessionId,
      p_team_id: teamId,
    });
    if (!error) {
      const result = (data ?? {}) as { totals?: Record<string, unknown>[]; ledger?: TeamLedgerRow[] };
      return {
        totals: (Array.isArray(result.totals) ? result.totals : []).map(row => ({
          player_id: toNullableNumber(row.player_id as number | null),
          team_id: toNullableNumber(row.team_id as number | null),
          stage_id: toNullableNumber(row.stage_id as number | null),
          event_type: String(row.event_type),
          points: Number(row.points),
          events: Number(row.events),
        })),
        ledger: Array.isArray(result.ledger) ? result.ledger : [],
      };
    }
    if (!isMissingFunction(error)) throw toDbError(error);
    totalsMissingUntil = Date.now() + TOTALS_RETRY_MS;
  }
  const columns: string =
    teamId === null
      ? "player_id, team_id, stage_id, event_type, points_delta"
      : "id, player_id, team_id, stage_id, event_type, points_delta, idempotency_key, created_at";
  const rows = (await unwrap(db.from("score_ledger").select(columns).eq("session_id", sessionId))) as unknown as TeamLedgerRow[];
  return { totals: totalsFromLedger(rows), ledger: teamFeed(rows, teamId) };
}

export async function listScoreTotals(db: Db, sessionId: number): Promise<ScoreTotal[]> {
  return (await listSessionScores(db, sessionId, null)).totals;
}

/**
 * Port of the previous `buildLeaderboard`. Scores come from the ledger (the
 * authoritative record), falling back to player rows for sessions created
 * before the ledger existed.
 */
export async function buildLeaderboard(
  db: Db,
  roomId: number,
  sessionId: number,
  /** Reads the caller already started (game.state), so they are not repeated. */
  preloaded: {
    lobby?: Promise<Awaited<ReturnType<typeof getLobby>>>;
    totals?: Promise<ScoreTotal[]>;
    session?: Promise<SessionRow | null>;
  } = {}
) {
  const [lobby, sessionProgress, totals, session] = await Promise.all([
    preloaded.lobby ?? getLobby(db, roomId),
    listTeamProgress(db, sessionId),
    preloaded.totals ?? listScoreTotals(db, sessionId),
    preloaded.session ?? getSessionByRoom(db, roomId),
  ]);
  if (!lobby) return { teams: [], players: [], stages: [] };

  const playerPoints = new Map<number, number>();
  const teamPoints = new Map<number, number>();
  const stageStats = new Map<number, { correct: number; wrong: number; points: number }>();
  for (const player of lobby.players) playerPoints.set(player.id, 0);
  for (const team of lobby.teams) teamPoints.set(team.id, 0);

  let eventCount = 0;
  for (const total of totals) {
    eventCount += total.events;
    if (total.player_id) playerPoints.set(total.player_id, (playerPoints.get(total.player_id) ?? 0) + total.points);
    if (total.team_id) teamPoints.set(total.team_id, (teamPoints.get(total.team_id) ?? 0) + total.points);
    if (total.stage_id) {
      const current = stageStats.get(total.stage_id) ?? { correct: 0, wrong: 0, points: 0 };
      if (total.event_type === "correct_card") current.correct += total.events;
      if (total.event_type === "wrong_card") current.wrong += total.events;
      current.points += total.points;
      stageStats.set(total.stage_id, current);
    }
  }

  if (!eventCount) {
    for (const player of lobby.players) playerPoints.set(player.id, player.individualScore);
    for (const team of lobby.teams) {
      teamPoints.set(
        team.id,
        lobby.players.filter(player => player.teamId === team.id).reduce((sum, player) => sum + player.individualScore, 0)
      );
    }
  }

  const teamCompletion = new Map<number, string>();
  for (const progress of sessionProgress) {
    if (progress.status === "completed" && progress.completedAt) {
      const current = teamCompletion.get(progress.teamId);
      if (!current || current < progress.completedAt) teamCompletion.set(progress.teamId, progress.completedAt);
    }
  }

  const stageRoom = lobby.room.playMode === "stages";
  const teams = lobby.teams
    // A stage nobody chose has no group: it does not rank.
    .filter(team => !stageRoom || lobby.players.some(player => player.teamId === team.id))
    .map(team => {
      const completedAt = teamCompletion.get(team.id) ?? null;
      return {
        id: team.id,
        name: team.name,
        color: team.color,
        assignedStageId: team.assignedStageId,
        score: teamPoints.get(team.id) ?? 0,
        completedStages: sessionProgress.filter(p => p.teamId === team.id && p.status === "completed").length,
        totalStages: sessionProgress.filter(p => p.teamId === team.id).length,
        completedAt,
        completionSeconds:
          completedAt && session
            ? Math.max(0, Math.round((new Date(completedAt).getTime() - new Date(session.started_at).getTime()) / 1000))
            : null,
        players: lobby.players.filter(player => player.teamId === team.id).length,
      };
    })
    .sort((a, b) => b.score - a.score || b.completedStages - a.completedStages || a.id - b.id)
    .map((team, index) => ({ ...team, rank: index + 1 }));

  const players = lobby.players
    .map(player => ({
      id: player.id,
      displayName: player.displayName,
      teamId: player.teamId,
      avatarKey: player.avatarKey,
      score: playerPoints.get(player.id) ?? 0,
    }))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .map((player, index) => ({ ...player, rank: index + 1 }));

  const seen = new Set<number>();
  const stages = sessionProgress
    .filter(progress => {
      if (seen.has(progress.stageId)) return false;
      seen.add(progress.stageId);
      return true;
    })
    .map(progress => ({
      stageId: progress.stageId,
      stageNumber: progress.stage.stageNumber,
      title: progress.stage.title,
      correct: stageStats.get(progress.stageId)?.correct ?? 0,
      wrong: stageStats.get(progress.stageId)?.wrong ?? 0,
      points: stageStats.get(progress.stageId)?.points ?? 0,
    }));

  return { teams, players, stages, eventCount };
}

// ---------------------------------------------------------------------------
// Room controls: status transitions, removing players, results report
// ---------------------------------------------------------------------------

/**
 * The status changes a host may make by hand. Everything else (lobby ->
 * countdown -> active, and active -> completed when the last team finishes)
 * is driven by the game itself.
 */
export const HOST_ROOM_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ["open", "closed"],
  open: ["closed"],
  lobby: ["closed"],
  active: ["paused", "completed"],
  paused: ["active", "completed"],
  completed: ["closed"],
};

export function canHostTransition(from: string, to: string) {
  return HOST_ROOM_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * Moves a room from `from` to `to` only if it is still in `from`, so a host
 * action cannot overwrite a change the game made in the meantime (for
 * example the last team finishing while the host presses "pause").
 */
export async function transitionRoom(db: Db, roomId: number, from: string, to: string) {
  const rows = await unwrap<{ id: number }[]>(
    db.from("game_rooms").update({ status: to }).eq("id", roomId).eq("status", from).select("id")
  );
  return rows.length > 0;
}

function isMissingClosureColumn(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return (
    code === "PGRST204" ||
    code === "42703" ||
    /(closed_at|closed_reason|closed_by|closed_from_status|reopened_at|reopened_by).*(column|schema cache)|column.*closed_/i.test(
      message ?? ""
    )
  );
}

/**
 * Closes a room, keeping everything, and records why and from which status.
 * Compare-and-set on `from`: returns false when the room changed meanwhile (or
 * was already closed), so a second closer is a no-op.
 *
 * Without migration 20261211120000 a manual close still works (status only,
 * as before) and an automatic one does nothing: a room that could not be
 * reopened must not be closed by the system.
 */
export async function closeRoomRecorded(
  db: Db,
  roomId: number,
  from: string,
  reason: ClosedReason,
  actorId: string | null,
  /** When given, the row must also carry this code (the room object's own room). */
  expectedCode?: string
): Promise<boolean> {
  if (from === "closed") return false;
  let query = db
    .from("game_rooms")
    .update({
      status: "closed",
      closed_at: new Date().toISOString(),
      closed_reason: reason,
      closed_by: actorId,
      closed_from_status: from,
    })
    .eq("id", roomId)
    .eq("status", from);
  if (expectedCode) query = query.eq("code", expectedCode);
  const { data, error } = await query.select("id");
  if (!error) return ((data as unknown[] | null) ?? []).length > 0;
  if (isMissingClosureColumn(error)) {
    if (reason !== "manual") return false;
    return transitionRoom(db, roomId, from, "closed");
  }
  throw toDbError(error);
}

export type ReopenResult =
  | { reopened: true; status: string; from: { reason: string | null; closedAt: string | null } }
  | { reopened: false; code: "NOT_CLOSED" | "NOT_REOPENABLE" | "CONFLICT" | "UNSUPPORTED" };

/**
 * Puts a closed room back in the status it was closed from and records who
 * reopened it. Compare-and-set on status and closed_at, so two admins pressing
 * "reopen" at once reopen it once. Nothing else changes: players, teams,
 * scores, claims, pieces and the session are exactly as they were.
 */
export async function reopenRoomRecorded(db: Db, room: RoomRow, actorId: string): Promise<ReopenResult> {
  if (room.status !== "closed") return { reopened: false, code: "NOT_CLOSED" };
  if (room.closed_from_status === undefined) return { reopened: false, code: "UNSUPPORTED" };
  const target = reopenTarget(room.closed_from_status);
  if (!target) return { reopened: false, code: "NOT_REOPENABLE" };
  let query = db
    .from("game_rooms")
    .update({ status: target, reopened_at: new Date().toISOString(), reopened_by: actorId })
    .eq("id", room.id)
    .eq("status", "closed");
  if (room.closed_at) query = query.eq("closed_at", room.closed_at);
  const { data, error } = await query.select("id");
  if (error) {
    if (isMissingClosureColumn(error)) return { reopened: false, code: "UNSUPPORTED" };
    throw toDbError(error);
  }
  if (!((data as unknown[] | null) ?? []).length) return { reopened: false, code: "CONFLICT" };
  return {
    reopened: true,
    status: target,
    from: { reason: room.closed_reason ?? null, closedAt: room.closed_at ?? null },
  };
}

export async function completeSession(db: Db, roomId: number) {
  await unwrap(
    db
      .from("game_sessions")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("room_id", roomId)
      .eq("status", "active")
      .select("id")
  );
}

/**
 * Removes a player and puts any card they were holding back in the deck, so
 * their team is not left waiting on a card nobody can play. Returns false
 * when the player was already removed.
 */
export async function removeRoomPlayer(db: Db, roomId: number, playerId: number) {
  const removed = await unwrap<{ id: number }[]>(
    db
      .from("room_players")
      .update({ status: "removed" })
      .eq("id", playerId)
      .eq("room_id", roomId)
      .neq("status", "removed")
      .select("id")
  );
  if (!removed.length) return { removed: false, returnedCards: 0 };
  const returned = await unwrap<{ id: number }[]>(
    db
      .from("card_claims")
      .update({
        status: "returned",
        active_card_key: null,
        active_team_key: null,
        resolved_at: new Date().toISOString(),
      })
      .eq("player_id", playerId)
      .eq("status", "claimed")
      .select("id")
  );
  return { removed: true, returnedCards: returned.length };
}

export async function buildRoomReport(db: Db, roomId: number) {
  const room = await unwrap<(RoomRow & { stories: { title: string } | null }) | null>(
    db.from("game_rooms").select("*, stories(title)").eq("id", roomId).maybeSingle()
  );
  if (!room) return null;
  const [teams, players, session] = await Promise.all([
    unwrap<TeamRow[]>(db.from("room_teams").select("*").eq("room_id", roomId).order("id")),
    unwrap<PlayerRow[]>(db.from("room_players").select("*").eq("room_id", roomId).order("joined_at")),
    getSessionByRoom(db, roomId),
  ]);
  const totals = session ? await listScoreTotals(db, session.id) : [];
  const leaderboard = session
    ? await buildLeaderboard(db, roomId, session.id, { totals: Promise.resolve(totals), session: Promise.resolve(session) })
    : null;

  const stats = new Map<number, { points: number; correct: number; wrong: number }>();
  for (const total of totals) {
    if (!total.player_id) continue;
    const current = stats.get(total.player_id) ?? { points: 0, correct: 0, wrong: 0 };
    current.points += total.points;
    if (total.event_type === "correct_card") current.correct += total.events;
    if (total.event_type === "wrong_card") current.wrong += total.events;
    stats.set(total.player_id, current);
  }
  const teamName = new Map(teams.map(team => [Number(team.id), team.name]));
  const teamRank = new Map((leaderboard?.teams ?? []).map(team => [team.id, team.rank]));

  return {
    room: {
      id: Number(room.id),
      code: room.code,
      name: room.name,
      status: room.status,
      storyTitle: room.stories?.title ?? null,
      createdAt: room.created_at,
    },
    session: session
      ? { status: session.status, startedAt: session.started_at, completedAt: session.completed_at }
      : null,
    teams:
      leaderboard?.teams ??
      teams.map((team, index) => ({
        id: Number(team.id),
        rank: index + 1,
        name: team.name,
        color: team.color,
        score: 0,
        completedStages: 0,
        totalStages: 0,
        completedAt: null,
        completionSeconds: null,
        players: players.filter(player => player.team_id === team.id && player.status !== "removed").length,
      })),
    players: players
      .map(player => {
        const playerStats = stats.get(Number(player.id)) ?? { points: 0, correct: 0, wrong: 0 };
        return {
          id: Number(player.id),
          displayName: player.display_name,
          teamId: player.team_id === null ? null : Number(player.team_id),
          teamName: player.team_id === null ? null : teamName.get(Number(player.team_id)) ?? null,
          teamRank: player.team_id === null ? null : teamRank.get(Number(player.team_id)) ?? null,
          status: player.status,
          removed: player.status === "removed",
          score: totals.length ? playerStats.points : player.individual_score,
          correctCards: playerStats.correct,
          wrongCards: playerStats.wrong,
          joinedAt: player.joined_at,
        };
      })
      .sort((a, b) => Number(a.removed) - Number(b.removed) || b.score - a.score || a.id - b.id),
    stages: leaderboard?.stages ?? [],
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Card categories and per-stage category limits
// ---------------------------------------------------------------------------

export type CategoryRow = {
  id: number;
  code: string;
  name_ar: string;
  name_en: string;
  color: string;
  icon: string | null;
  description: string | null;
  display_order: number;
  is_active: boolean;
};

export type CategoryDTO = {
  id: number;
  code: string;
  nameAr: string;
  nameEn: string;
  color: string;
  icon: string | null;
  description: string | null;
  displayOrder: number;
  isActive: boolean;
};

export type StageCategoryLimitRow = {
  id: number;
  stage_id: number;
  category_id: number;
  required_count: number;
  max_count: number;
};

export type StageCategoryLimitDTO = {
  stageId: number;
  categoryId: number;
  requiredCount: number;
  maxCount: number;
};

export function categoryDto(row: CategoryRow): CategoryDTO {
  return {
    id: Number(row.id),
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    color: row.color,
    icon: row.icon ?? null,
    description: row.description ?? null,
    displayOrder: Number(row.display_order),
    isActive: row.is_active,
  };
}

export function stageCategoryLimitDto(row: StageCategoryLimitRow): StageCategoryLimitDTO {
  return {
    stageId: Number(row.stage_id),
    categoryId: Number(row.category_id),
    requiredCount: Number(row.required_count),
    maxCount: Number(row.max_count),
  };
}

export async function listCategories(db: Db, options: { includeInactive?: boolean } = {}) {
  let query = db.from("card_categories").select("*");
  if (!options.includeInactive) query = query.eq("is_active", true);
  const rows = await unwrap<CategoryRow[]>(query.order("display_order").order("id"));
  return rows.map(categoryDto);
}

export async function updateCategoryRow(db: Db, id: number, patch: Record<string, unknown>) {
  await unwrap(db.from("card_categories").update(patch).eq("id", id).select("id"));
}

export async function listStageCategoryLimits(db: Db, stageIds: number[]) {
  if (!stageIds.length) return [] as StageCategoryLimitDTO[];
  const rows = await unwrap<StageCategoryLimitRow[]>(
    db.from("stage_category_limits").select("*").in("stage_id", stageIds).order("category_id")
  );
  return rows.map(stageCategoryLimitDto);
}

/** Replaces the whole configuration for one stage inside a single writer. */
export async function saveStageCategoryLimits(
  db: Db,
  stageId: number,
  completionMode: "exact" | "maximum",
  limits: Array<{ categoryId: number; requiredCount: number; maxCount: number }>
) {
  await updateStageRow(db, stageId, { completion_mode: completionMode });
  const removed = await db.from("stage_category_limits").delete().eq("stage_id", stageId);
  if (removed.error) throw removed.error;
  if (!limits.length) return [] as StageCategoryLimitDTO[];
  const inserted = await db.from("stage_category_limits").insert(
    limits.map(limit => ({
      stage_id: stageId,
      category_id: limit.categoryId,
      required_count: limit.requiredCount,
      max_count: limit.maxCount,
    }))
  );
  if (inserted.error) throw inserted.error;
  return listStageCategoryLimits(db, [stageId]);
}

export type CategoryProgressRow = {
  category_id: number;
  accepted_count: number;
  stage_id: number;
};

/** Authoritative per-team counters for the active stage. */
export async function listCategoryProgress(db: Db, roomId: number, teamId: number, stageId: number) {
  const rows = await unwrap<CategoryProgressRow[]>(
    db
      .from("game_stage_category_progress")
      .select("*")
      .eq("game_room_id", roomId)
      .eq("team_id", teamId)
      .eq("stage_id", stageId)
  );
  return rows.map(row => ({
    categoryId: Number(row.category_id),
    acceptedCount: Number(row.accepted_count),
  }));
}

export type AcceptedCardRow = {
  id: number;
  card_id: number;
  stage_id: number;
  category_id: number;
  team_id: number;
  accepted_at: string;
  cards?: { title: string } | null;
};

/** Accepted cards for one team, across every stage, newest last. */
export async function listAcceptedCards(db: Db, roomId: number, teamId: number) {
  const rows = await unwrap<AcceptedCardRow[]>(
    db
      .from("accepted_stage_cards")
      .select("*, cards(title)")
      .eq("game_room_id", roomId)
      .eq("team_id", teamId)
      .order("accepted_at")
  );
  return rows.map(row => ({
    id: Number(row.id),
    cardId: Number(row.card_id),
    stageId: Number(row.stage_id),
    categoryId: Number(row.category_id),
    title: row.cards?.title ?? "",
    acceptedAt: row.accepted_at,
  }));
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export async function uploadArtwork(db: Db, path: string, bytes: Uint8Array, contentType: string) {
  const { error } = await db.storage.from("story-artwork").upload(path, bytes, {
    contentType,
    upsert: false,
  });
  if (error) throw error;
  const { data } = db.storage.from("story-artwork").getPublicUrl(path);
  return data.publicUrl;
}

/** Moves a player to a team through the locking RPC (see 20261205120000). */
export async function setPlayerTeam(db: Db, playerId: number, teamId: number, byHost: boolean) {
  const result = await unwrap<{ playerId: number; teamId: number; previousTeamId?: number | null; changed: boolean }>(
    db.rpc("sq_set_player_team", { p_player_id: playerId, p_team_id: teamId, p_by_host: byHost })
  );
  return {
    playerId: Number(result.playerId),
    teamId: Number(result.teamId),
    previousTeamId: result.previousTeamId == null ? null : Number(result.previousTeamId),
    changed: Boolean(result.changed),
  };
}

/** Closes or reopens a team (see sq_set_team_locked). */
export async function setTeamLocked(db: Db, teamId: number, locked: boolean) {
  const result = await unwrap<{ teamId: number; locked: boolean }>(
    db.rpc("sq_set_team_locked", { p_team_id: teamId, p_locked: locked })
  );
  return { teamId: Number(result.teamId), locked: Boolean(result.locked) };
}

/** Seats every player still without a team; returns how many were seated. */
export async function autoAssignPlayers(db: Db, roomId: number) {
  return Number(await unwrap<number>(db.rpc("sq_auto_assign_players", { p_room_id: roomId })));
}

// ---------------------------------------------------------------------------
// Story duplication
// ---------------------------------------------------------------------------

type CopyRow = Record<string, unknown>;

/** A row ready to insert again: no identity, no timestamps, the rest as is. */
function copyColumns(row: CopyRow, overrides: CopyRow): CopyRow {
  const { id: _id, created_at: _created, updated_at: _updated, ...rest } = row;
  return { ...rest, ...overrides };
}

/**
 * Copies a story with its stages, cards, puzzle settings, puzzle pieces and
 * per-stage category limits into a new draft owned by `userId`. Every column
 * is copied as stored (so columns added by later migrations come along), and
 * images are shared by path: storage objects are never deleted.
 *
 * PostgREST has no multi-statement transaction, so a failure part way removes
 * the new story again; the foreign keys cascade to everything copied under it.
 * The original story is only read. Returns the new story id.
 */
export async function duplicateStory(db: Db, storyId: number, userId: string, title?: string): Promise<number> {
  const source = await unwrap<CopyRow | null>(db.from("stories").select("*").eq("id", storyId).maybeSingle());
  if (!source) throw new DbError("STORY_NOT_FOUND", "Story not found");
  const suffix = source.story_language === "en" ? " (copy)" : " (نسخة)";
  const copyTitle = title ?? `${String(source.title).slice(0, 220 - suffix.length)}${suffix}`;
  const stages = await unwrap<CopyRow[]>(db.from("story_stages").select("*").eq("story_id", storyId).order("stage_number"));
  const stageIds = stages.map(stage => Number(stage.id));
  const [cards, configs, pieces, limits] = await Promise.all([
    unwrap<CopyRow[]>(db.from("cards").select("*").eq("story_id", storyId).order("id")),
    stageIds.length
      ? unwrap<CopyRow[]>(db.from("stage_puzzle_configs").select("*").in("stage_id", stageIds))
      : Promise.resolve([]),
    // Retired pieces belong to an older layout; the copy starts from the current one.
    stageIds.length
      ? unwrap<CopyRow[]>(db.from("puzzle_pieces").select("*").in("stage_id", stageIds).is("retired_at", null).order("piece_index"))
      : Promise.resolve([]),
    stageIds.length
      ? unwrap<CopyRow[]>(db.from("stage_category_limits").select("*").in("stage_id", stageIds))
      : Promise.resolve([]),
  ]);

  const created = await unwrap<{ id: number }>(
    db
      .from("stories")
      .insert(
        copyColumns(source, {
          title: copyTitle,
          slug: `${String(source.slug ?? "story").slice(0, 100)}-copy-${Date.now().toString(36)}`,
          status: "draft",
          version: 1,
          created_by: userId,
        })
      )
      .select("id")
      .single()
  );
  const newStoryId = Number(created.id);
  try {
    const stageMap = new Map<number, number>();
    if (stages.length) {
      const inserted = await unwrap<{ id: number; stage_number: number }[]>(
        db
          .from("story_stages")
          .insert(stages.map(stage => copyColumns(stage, { story_id: newStoryId })))
          .select("id, stage_number")
      );
      const byNumber = new Map(inserted.map(row => [Number(row.stage_number), Number(row.id)]));
      for (const stage of stages) {
        const copy = byNumber.get(Number(stage.stage_number));
        if (copy === undefined) throw new DbError("DUPLICATE_FAILED", "A stage was not copied");
        stageMap.set(Number(stage.id), copy);
      }
    }
    const mapStage = (value: unknown) => (value === null || value === undefined ? null : (stageMap.get(Number(value)) ?? null));
    const perStage = (rows: CopyRow[]) =>
      rows.filter(row => stageMap.has(Number(row.stage_id))).map(row => copyColumns(row, { stage_id: mapStage(row.stage_id) }));

    if (cards.length) {
      await unwrap(
        db
          .from("cards")
          .insert(cards.map(card => copyColumns(card, { story_id: newStoryId, stage_id: mapStage(card.stage_id) })))
          .select("id")
      );
    }
    const configRows = perStage(configs);
    if (configRows.length) await unwrap(db.from("stage_puzzle_configs").insert(configRows).select("id"));
    const pieceRows = perStage(pieces);
    if (pieceRows.length) await unwrap(db.from("puzzle_pieces").insert(pieceRows).select("id"));
    const limitRows = perStage(limits);
    if (limitRows.length) await unwrap(db.from("stage_category_limits").insert(limitRows).select("id"));
    return newStoryId;
  } catch (error) {
    await db.from("stories").delete().eq("id", newStoryId);
    throw error;
  }
}
