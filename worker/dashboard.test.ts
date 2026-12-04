import { describe, expect, it } from "vitest";
import { buildDashboard, statusGroup } from "./dashboard";

const now = new Date("2026-12-04T12:00:00.000Z");
const rooms = [
  { id: 1, code: "AAA111", name: "Live", status: "active", story_id: 1, updated_at: "2026-12-04T11:00:00.000Z", stories: { title: "Nehemiah", cover_image_path: "/c.png" } },
  { id: 2, code: "BBB222", name: "Lobby", status: "lobby", story_id: 1, updated_at: "2026-12-04T10:00:00.000Z", stories: null },
  { id: 3, code: "CCC333", name: "Done", status: "closed", story_id: 1, updated_at: "2026-12-01T10:00:00.000Z", stories: null },
];
const players = [
  { id: 10, room_id: 1, team_id: 5, display_name: "Mona", status: "playing", avatar_key: null },
  { id: 11, room_id: 1, team_id: 5, display_name: "Ali", status: "offline", avatar_key: "k" },
  { id: 12, room_id: 2, team_id: null, display_name: "Gone", status: "removed", avatar_key: null },
];
const ledger = [
  { id: 1, room_id: 1, player_id: 10, event_type: "correct_card", points_delta: 1, created_at: "2026-12-04T09:00:00.000Z" },
  { id: 2, room_id: 1, player_id: 10, event_type: "correct_card", points_delta: 1, created_at: "2026-12-03T09:00:00.000Z" },
  { id: 3, room_id: 1, player_id: 11, event_type: "wrong_card", points_delta: -1, created_at: "2026-12-04T09:30:00.000Z" },
  { id: 4, room_id: 1, player_id: 12, event_type: "correct_card", points_delta: 5, created_at: "2026-12-04T09:40:00.000Z" },
  { id: 5, room_id: 1, player_id: 10, event_type: "correct_card", points_delta: 1, created_at: "2026-11-01T09:00:00.000Z" },
];
const stories = [
  { id: 1, title: "Nehemiah", subtitle: "Walls", status: "published", cover_image_path: "/c.png", updated_at: "2026-12-01T00:00:00.000Z" },
  { id: 2, title: "Draft", subtitle: null, status: "draft", cover_image_path: null, updated_at: "2026-12-03T00:00:00.000Z" },
];

describe("admin dashboard aggregation", () => {
  const data = buildDashboard({
    now,
    rooms,
    players,
    ledger,
    stories,
    teams: [{ id: 5, name: "Gold", color: "#f5c35a" }],
    totals: { users: 4, cards: 30, stages: 6 },
  });

  it("counts real players, rooms and stories", () => {
    expect(data.kpis).toMatchObject({ players: 2, onlinePlayers: 1, rooms: 3, liveRooms: 2, publishedStories: 1, stories: 2, users: 4 });
    expect(data.roomsByStatus).toEqual({ waiting: 1, active: 1, paused: 0, closed: 1, completed: 0 });
  });

  it("charts the last 7 days, oldest first, ignoring older play", () => {
    expect(data.activity).toHaveLength(7);
    expect(data.activity[6]).toMatchObject({ day: "2026-12-04", correct: 2, wrong: 1 });
    expect(data.activity[5]).toMatchObject({ day: "2026-12-03", correct: 1, wrong: 0 });
    expect(data.kpis.weekCorrect).toBe(3);
    expect(data.kpis.accuracy).toBe(75);
  });

  it("ranks players by points and never lists removed players", () => {
    expect(data.topPlayers.map(player => player.displayName)).toEqual(["Mona", "Ali"]);
    expect(data.topPlayers[0]).toMatchObject({ rank: 1, points: 3, correct: 3, teamName: "Gold", roomName: "Live", roomStatus: "active" });
  });

  it("lists open rooms with live player counts, newest first", () => {
    expect(data.liveRooms.map(room => room.code)).toEqual(["AAA111", "BBB222"]);
    expect(data.liveRooms[0]).toMatchObject({ players: 2, online: 1, coverUrl: "/c.png" });
  });

  it("features the latest published story only", () => {
    expect(data.featuredStory).toMatchObject({ title: "Nehemiah" });
  });

  it("never counts players in a closed room as online", () => {
    const closed = buildDashboard({
      now,
      rooms: rooms.map(room => ({ ...room, status: "closed" })),
      players,
      ledger,
      stories,
      teams: [],
      totals: { users: null, cards: 0, stages: 0 },
    });
    expect(closed.kpis.onlinePlayers).toBe(0);
    expect(closed.liveRooms).toEqual([]);
  });

  it("groups statuses for the chart", () => {
    expect(["draft", "open", "lobby", "countdown"].map(statusGroup)).toEqual(["waiting", "waiting", "waiting", "waiting"]);
  });
});
