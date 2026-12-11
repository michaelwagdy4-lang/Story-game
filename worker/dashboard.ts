// The admin dashboard: everything on it comes from the live tables, scoped to
// the rooms the viewer may manage (all rooms for a super admin, their own for
// a host). The aggregation is pure so it can be tested without a database.

import type { Db } from "./supabase";
import { unwrap } from "./supabase";

export const DASHBOARD_DAYS = 7;
const LEDGER_LIMIT = 5000;
const OPEN_STATUSES = ["open", "lobby", "countdown", "active", "paused"];

export type DashboardRoomRow = {
  id: number;
  code: string;
  name: string;
  status: string;
  story_id: number;
  updated_at: string;
  stories?: { title: string; cover_image_path: string | null } | null;
};
export type DashboardPlayerRow = {
  id: number;
  room_id: number;
  team_id: number | null;
  display_name: string;
  status: string;
  avatar_key?: string | null;
};
export type DashboardLedgerRow = {
  id: number;
  room_id: number;
  player_id: number | null;
  event_type: string;
  points_delta: number;
  created_at: string;
};
export type DashboardStoryRow = {
  id: number;
  title: string;
  subtitle: string | null;
  status: string;
  cover_image_path: string | null;
  updated_at: string;
};
export type DashboardTeamRow = { id: number; name: string; color: string };

/** UI groups for the room status chart. */
export function statusGroup(status: string): "waiting" | "active" | "paused" | "closed" | "completed" {
  if (status === "active") return "active";
  if (status === "paused") return "paused";
  if (status === "completed") return "completed";
  if (status === "closed") return "closed";
  return "waiting";
}

function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function buildDashboard(input: {
  now: Date;
  rooms: readonly DashboardRoomRow[];
  players: readonly DashboardPlayerRow[];
  ledger: readonly DashboardLedgerRow[];
  stories: readonly DashboardStoryRow[];
  teams: readonly DashboardTeamRow[];
  totals: { users: number | null; cards: number; stages: number };
}) {
  const { now, rooms, players, ledger, stories, teams } = input;
  const roomById = new Map(rooms.map(room => [Number(room.id), room]));
  const teamById = new Map(teams.map(team => [Number(team.id), team]));
  const playerById = new Map(players.map(player => [Number(player.id), player]));
  const livePlayers = players.filter(player => player.status !== "removed");
  // Someone counts as online only while their room is still open to play.
  const isOnline = (player: DashboardPlayerRow) =>
    player.status !== "offline" && OPEN_STATUSES.includes(roomById.get(Number(player.room_id))?.status ?? "");

  // Last N days, oldest first, including days with no play.
  const days: { day: string; correct: number; wrong: number; points: number }[] = [];
  for (let offset = DASHBOARD_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getTime() - offset * 86_400_000);
    days.push({ day: dayKey(date), correct: 0, wrong: 0, points: 0 });
  }
  const dayIndex = new Map(days.map((entry, index) => [entry.day, index]));
  for (const entry of ledger) {
    const index = dayIndex.get(dayKey(new Date(entry.created_at)));
    if (index === undefined) continue;
    if (entry.event_type === "correct_card") days[index].correct += 1;
    if (entry.event_type === "wrong_card") days[index].wrong += 1;
    days[index].points += entry.points_delta;
  }

  const roomsByStatus = { waiting: 0, active: 0, paused: 0, closed: 0, completed: 0 };
  for (const room of rooms) roomsByStatus[statusGroup(room.status)] += 1;

  const playersByRoom = new Map<number, number>();
  const onlineByRoom = new Map<number, number>();
  for (const player of livePlayers) {
    const roomId = Number(player.room_id);
    playersByRoom.set(roomId, (playersByRoom.get(roomId) ?? 0) + 1);
    if (isOnline(player)) onlineByRoom.set(roomId, (onlineByRoom.get(roomId) ?? 0) + 1);
  }

  const liveRooms = rooms
    .filter(room => OPEN_STATUSES.includes(room.status))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 6)
    .map(room => ({
      id: Number(room.id),
      code: room.code,
      name: room.name,
      status: room.status,
      storyTitle: room.stories?.title ?? null,
      coverUrl: room.stories?.cover_image_path ?? null,
      players: playersByRoom.get(Number(room.id)) ?? 0,
      online: onlineByRoom.get(Number(room.id)) ?? 0,
    }));

  // Leaderboard: points earned in the ledger, per player.
  const totals = new Map<number, { points: number; correct: number; wrong: number }>();
  for (const entry of ledger) {
    if (!entry.player_id) continue;
    const current = totals.get(entry.player_id) ?? { points: 0, correct: 0, wrong: 0 };
    current.points += entry.points_delta;
    if (entry.event_type === "correct_card") current.correct += 1;
    if (entry.event_type === "wrong_card") current.wrong += 1;
    totals.set(entry.player_id, current);
  }
  const topPlayers = [...totals.entries()]
    .map(([playerId, score]) => ({ playerId, ...score, player: playerById.get(playerId) }))
    .filter(entry => entry.player && entry.player.status !== "removed")
    .sort((a, b) => b.points - a.points || b.correct - a.correct || a.playerId - b.playerId)
    .slice(0, 6)
    .map((entry, index) => {
      const player = entry.player!;
      const team = player.team_id ? teamById.get(Number(player.team_id)) : undefined;
      const room = roomById.get(Number(player.room_id));
      return {
        rank: index + 1,
        playerId: entry.playerId,
        displayName: player.display_name,
        avatarKey: player.avatar_key ?? null,
        teamName: team?.name ?? null,
        teamColor: team?.color ?? null,
        roomName: room?.name ?? null,
        roomStatus: room?.status ?? null,
        points: entry.points,
        correct: entry.correct,
        wrong: entry.wrong,
      };
    });

  const recent = [...ledger]
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
    .slice(0, 8)
    .map(entry => {
      const player = entry.player_id ? playerById.get(entry.player_id) : undefined;
      return {
        id: entry.id,
        kind: entry.event_type,
        at: entry.created_at,
        points: entry.points_delta,
        playerName: player?.display_name ?? null,
        avatarKey: player?.avatar_key ?? null,
        playerId: entry.player_id,
        roomName: roomById.get(Number(entry.room_id))?.name ?? null,
      };
    });

  const published = stories.filter(story => story.status === "published");
  const featured = [...published].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0] ?? null;
  const weekCorrect = days.reduce((sum, day) => sum + day.correct, 0);
  const weekWrong = days.reduce((sum, day) => sum + day.wrong, 0);

  return {
    kpis: {
      users: input.totals.users,
      players: livePlayers.length,
      onlinePlayers: livePlayers.filter(isOnline).length,
      rooms: rooms.length,
      liveRooms: roomsByStatus.active + roomsByStatus.paused + roomsByStatus.waiting,
      publishedStories: published.length,
      stories: stories.length,
      cards: input.totals.cards,
      stages: input.totals.stages,
      weekCorrect,
      weekWrong,
      accuracy: weekCorrect + weekWrong > 0 ? Math.round((weekCorrect / (weekCorrect + weekWrong)) * 100) : null,
    },
    activity: days,
    roomsByStatus,
    liveRooms,
    topPlayers,
    recent,
    featuredStory: featured
      ? { id: Number(featured.id), title: featured.title, subtitle: featured.subtitle, coverUrl: featured.cover_image_path }
      : null,
  };
}

export type Dashboard = ReturnType<typeof buildDashboard>;

async function countOf(db: Db, table: string) {
  const { count, error } = await db.from(table).select("*", { count: "exact", head: true });
  if (error) throw error;
  return count ?? 0;
}

/** Loads the dashboard for every room (hostId undefined) or one host's rooms. */
export async function loadDashboard(db: Db, options: { hostId?: string; includeUsers: boolean; now?: Date }) {
  let roomQuery = db
    .from("game_rooms")
    .select("*, stories(title, cover_image_path)");
  if (options.hostId) roomQuery = roomQuery.eq("host_id", options.hostId);
  const rooms = await unwrap<DashboardRoomRow[]>(roomQuery.order("updated_at", { ascending: false }));
  const roomIds = rooms.map(room => Number(room.id));

  const [players, ledger, teams, stories, users, cards, stages] = await Promise.all([
    roomIds.length
      ? unwrap<DashboardPlayerRow[]>(db.from("room_players").select("*").in("room_id", roomIds))
      : Promise.resolve([] as DashboardPlayerRow[]),
    roomIds.length
      ? unwrap<DashboardLedgerRow[]>(
          db
            .from("score_ledger")
            .select("id, room_id, player_id, event_type, points_delta, created_at")
            .in("room_id", roomIds)
            .order("created_at", { ascending: false })
            .limit(LEDGER_LIMIT)
        )
      : Promise.resolve([] as DashboardLedgerRow[]),
    roomIds.length
      ? unwrap<DashboardTeamRow[]>(db.from("room_teams").select("id, name, color").in("room_id", roomIds))
      : Promise.resolve([] as DashboardTeamRow[]),
    unwrap<DashboardStoryRow[]>(db.from("stories").select("id, title, subtitle, status, cover_image_path, updated_at")),
    options.includeUsers ? countOf(db, "profiles") : Promise.resolve(null),
    countOf(db, "cards"),
    countOf(db, "story_stages"),
  ]);

  const dashboard = buildDashboard({
    now: options.now ?? new Date(),
    rooms,
    players,
    ledger,
    stories,
    teams,
    totals: { users, cards, stages },
  });
  // "own": only the viewer's rooms are counted (a game host), so zero rooms
  // means they have not created one yet; "all": every room (super admin).
  return { ...dashboard, scope: options.hostId ? ("own" as const) : ("all" as const) };
}
