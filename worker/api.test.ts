// API-layer security regressions (H1 + H3 surface).
//
// These call the real tRPC procedures with an in-memory database, so a leak in
// the router or a repo join fails the test even if the DTOs are correct.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appRouter } from "./router";
import { verifyRoomPassword } from "./roomSecurity";
import { FakeSupabase, type Tables } from "./testing/fake-supabase";

const GUEST_TOKEN = "guest-session-token-1234567890";
const guestHash = createHash("sha256").update(GUEST_TOKEN).digest("hex");
const HOST_ID = "11111111-1111-4111-8111-111111111111";

const cardRow = {
  id: 7,
  story_id: 3,
  stage_id: 1,
  title: "The Prodigal Son",
  body: "A father runs to meet his son.",
  detail: null,
  card_type: "event",
  difficulty: "medium",
  is_distractor: false,
  educational_explanation: "God's grace meets us before we arrive.",
  biblical_reference: "Luke 15:20",
  question: "Who ran first?",
  answer: "The father",
  active: true,
  created_at: "2026-11-30T10:00:00.000Z",
  updated_at: "2026-11-30T10:00:00.000Z",
};

function fixtures(): Tables {
  return {
    stories: [
      {
        id: 3,
        slug: "prodigal",
        title: "The Prodigal Son",
        subtitle: null,
        description: null,
        category: null,
        educational_objective: "Grace",
        story_language: "ar",
        cover_image_path: null,
        status: "published",
        version: 1,
        created_by: HOST_ID,
        created_at: "2026-11-30T09:00:00.000Z",
        updated_at: "2026-11-30T09:00:00.000Z",
      },
    ],
    story_stages: [
      {
        id: 1,
        story_id: 3,
        stage_number: 1,
        title: "The Return",
        subtitle: null,
        description: null,
        hint: "Look at who moves first.",
        educational_explanation: "Repentance is met by grace.",
        learning_objective: null,
        image_path: "https://example.test/stage-1.jpg",
        blurred_image_path: null,
      },
    ],
    cards: [cardRow],
    game_rooms: [
      {
        id: 9,
        code: "ABC123",
        name: "Room",
        description: null,
        story_id: 3,
        host_id: HOST_ID,
        password_hash: null,
        status: "active",
        max_players: 8,
        team_count: 2,
        players_per_team: 4,
        countdown_seconds: 3,
        correct_points: 1,
        wrong_penalty: 1,
        completion_bonus: 10,
        created_at: "2026-11-30T09:00:00.000Z",
        updated_at: "2026-11-30T09:00:00.000Z",
      },
    ],
    room_teams: [
      {
        id: 1,
        room_id: 9,
        name: "Gold",
        color: "gold",
        max_players: 4,
        assigned_stage_id: null,
        status: "playing",
        created_at: "2026-11-30T09:00:00.000Z",
        updated_at: "2026-11-30T09:00:00.000Z",
      },
    ],
    room_players: [
      {
        id: 5,
        room_id: 9,
        team_id: 1,
        profile_id: "22222222-2222-4222-8222-222222222222",
        display_name: "Player",
        guest_session_hash: guestHash,
        status: "playing",
        individual_score: 0,
        joined_at: "2026-11-30T09:10:00.000Z",
        last_seen_at: "2026-11-30T09:10:00.000Z",
      },
    ],
    game_sessions: [
      {
        id: 2,
        room_id: 9,
        status: "active",
        started_at: "2026-11-30T09:15:00.000Z",
        completed_at: null,
      },
    ],
    team_stage_progress: [
      {
        id: 4,
        session_id: 2,
        team_id: 1,
        stage_id: 1,
        revealed_pieces: 0,
        total_pieces: 1,
        correct_cards: 0,
        wrong_cards: 0,
        status: "playing",
        completed_at: null,
      },
    ],
    puzzle_pieces: [
      {
        id: 21,
        stage_id: 1,
        piece_index: 0,
        row_index: 0,
        column_index: 0,
        x_percent: 0,
        y_percent: 0,
        width_percent: 100,
        height_percent: 100,
      },
    ],
    team_puzzle_discoveries: [],
    card_categories: [
      { id: 1, code: "PRAYER", name_ar: "صلاة", name_en: "Prayer", color: "#8B5CF6", icon: "hands", description: null, display_order: 1, is_active: true },
      { id: 2, code: "SITUATION", name_ar: "موقف", name_en: "Situation", color: "#3B82F6", icon: "compass", description: null, display_order: 2, is_active: true },
      { id: 3, code: "RESPONSE", name_ar: "استجابة", name_en: "Response", color: "#10B981", icon: "chat", description: null, display_order: 3, is_active: true },
      { id: 4, code: "PRESENT", name_ar: "حاضرا", name_en: "Present", color: "#F59E0B", icon: "calendar", description: null, display_order: 4, is_active: true },
    ],
    stage_category_limits: [],
    game_stage_category_progress: [],
    accepted_stage_cards: [],
    score_ledger: [],
    card_claims: [
      {
        id: 33,
        session_id: 2,
        card_id: 7,
        team_id: 1,
        player_id: 5,
        status: "claimed",
        active_card_key: "session:2:card:7",
        active_team_key: "session:2:team:1",
        claimed_at: "2026-11-30T09:20:00.000Z",
        resolved_at: null,
      },
    ],
  };
}

function callerFor(fake: FakeSupabase) {
  return appRouter.createCaller({ db: fake as never, user: null });
}

describe("game.state (H1)", () => {
  it("never returns card answers or explanations", async () => {
    const fake = new FakeSupabase(fixtures());
    const state = await callerFor(fake).game.state({
      code: "ABC123",
      playerId: 5,
      guestSession: GUEST_TOKEN,
    });

    const serialised = JSON.stringify(state);
    expect(state.activeTeamClaims[0]?.card.title).toBe("The Prodigal Son");
    expect(serialised).not.toContain('"answer"');
    expect(serialised).not.toContain('"educationalExplanation"');
    expect(serialised).not.toContain("God's grace meets us");
    expect(serialised).not.toContain('"guestSessionHash"');
  });

  it("rejects a wrong guest session", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(
      callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: "another-session-token-0000" })
    ).rejects.toThrow(/Player session is invalid/);
  });
});

describe("rooms.getLobby privacy", () => {
  it("omits account identifiers and exact activity timestamps from public lobby data", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.tables.game_rooms[0].password_hash = "private-password-hash-not-for-clients";
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    const serialized = JSON.stringify(lobby);

    expect(lobby.players[0]).toMatchObject({ id: 5, displayName: "Player", teamId: 1 });
    expect(serialized).not.toContain("profileId");
    expect(serialized).not.toContain("joinedAt");
    expect(serialized).not.toContain("lastSeenAt");
    expect(serialized).not.toContain("hostUserId");
    expect(serialized).not.toContain("22222222-2222-4222-8222-222222222222");
    expect(serialized).not.toContain(HOST_ID);
    expect(serialized).not.toContain("private-password-hash-not-for-clients");
    expect(lobby.room.requiresPassword).toBe(true);
  });
});

describe("rooms.join password migration", () => {
  const joinInput = { code: "ABC123", guestSession: GUEST_TOKEN, displayName: "New Player" };

  it("checks a legacy SHA-256 password, joins without changing the RPC contract, then upgrades it", async () => {
    const fake = new FakeSupabase(fixtures());
    const legacyHash = createHash("sha256").update("old-room-password").digest("hex");
    fake.tables.game_rooms[0].password_hash = legacyHash;
    fake.rpcHandlers.sq_join_room = args => {
      expect(args.p_password_hash).toBe(legacyHash);
      return { playerId: 8, roomCode: "ABC123", teamId: 1, rejoined: false };
    };

    const result = await callerFor(fake).rooms.join({ ...joinInput, password: "old-room-password" });
    const upgradedHash = String(fake.tables.game_rooms[0].password_hash);
    expect(result).toEqual({ playerId: 8, roomCode: "ABC123", teamId: 1, avatarSaved: false });
    expect(upgradedHash).toMatch(/^pbkdf2-sha256\$v1\$/);
    expect(await verifyRoomPassword("old-room-password", upgradedHash)).toEqual({ valid: true, needsUpgrade: false });
    expect(JSON.stringify(result)).not.toContain(upgradedHash);
    expect(JSON.stringify(fake.rpcCalls)).not.toContain("old-room-password");
  });

  it("rejects an invalid password before calling the join RPC", async () => {
    const fake = new FakeSupabase(fixtures());
    const legacyHash = createHash("sha256").update("correct-password").digest("hex");
    fake.tables.game_rooms[0].password_hash = legacyHash;
    await expect(callerFor(fake).rooms.join({ ...joinInput, password: "wrong-password" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(fake.rpcCalls).toHaveLength(0);
    expect(fake.tables.game_rooms[0].password_hash).toBe(legacyHash);
  });
});

describe("rooms.create password storage", () => {
  it("stores a salted PBKDF2 hash and returns only the room id and code", async () => {
    const fake = new FakeSupabase(fixtures());
    const caller = appRouter.createCaller({
      db: fake as never,
      user: {
        id: HOST_ID,
        name: "Host",
        email: "host@example.test",
        role: "game_host",
        lastSignedIn: null,
      },
    });
    const result = await caller.rooms.create({
      name: "Protected room",
      storyId: 3,
      password: "create-room-password",
      teamCount: 2,
      playersPerTeam: 4,
      wrongPenalty: 0,
    });
    const storedHash = String(fake.tables.game_rooms.at(-1)?.password_hash);
    expect(result.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(storedHash).toMatch(/^pbkdf2-sha256\$v1\$210000\$/);
    expect(await verifyRoomPassword("create-room-password", storedHash)).toEqual({
      valid: true,
      needsUpgrade: false,
    });
    expect(JSON.stringify(result)).not.toContain(storedHash);
    expect(JSON.stringify(result)).not.toContain("create-room-password");
  });
});

describe("game.drawCard (H1)", () => {
  it("returns the drawn card without hidden fields, even if SQL returned them", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_draw_card = () => ({
      claimId: 44,
      card: {
        id: 7,
        story_id: 3,
        stage_id: 1,
        title: "The Prodigal Son",
        body: "Body",
        detail: null,
        card_type: "event",
        difficulty: "medium",
        is_distractor: false,
        biblical_reference: null,
        question: "Who ran first?",
        active: true,
        answer: "The father",
        educational_explanation: "God's grace meets us before we arrive.",
      },
    });

    const result = await callerFor(fake).game.drawCard({
      code: "ABC123",
      playerId: 5,
      guestSession: GUEST_TOKEN,
    });

    expect(result.claimId).toBe(44);
    expect(result.card.title).toBe("The Prodigal Son");
    expect(JSON.stringify(result)).not.toContain('"answer"');
    expect(JSON.stringify(result)).not.toContain("educational_explanation");
    expect(JSON.stringify(result)).not.toContain("God's grace");
  });
});

describe("game.placeCard / submitAnswer (H3)", () => {
  it("surfaces the idempotent replay instead of scoring again", async () => {
    const fake = new FakeSupabase(fixtures());
    let calls = 0;
    fake.rpcHandlers.sq_place_card = () => {
      calls += 1;
      return calls === 1
        ? { alreadyProcessed: false, correct: true, score: 1, completed: false, puzzlePiece: { pieceIndex: 0 } }
        : { alreadyProcessed: true, correct: true, score: 1, completed: false };
    };

    const caller = callerFor(fake);
    const first = await caller.game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN });
    const second = await caller.game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN });

    expect(first.score).toBe(1);
    expect(second.score).toBe(1);
    expect(fake.rpcCalls.filter(call => call.name === "sq_place_card")).toHaveLength(2);
  });

  it("maps a database conflict code onto a CONFLICT tRPC error", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_place_card = () => {
      throw new Error("CLAIM_RESOLVED: This card has already been returned");
    };

    await expect(
      callerFor(fake).game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("reveals the stored answer only through submitAnswer", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_submit_answer = () => ({
      alreadyProcessed: false,
      correct: true,
      score: 1,
      completed: false,
      expectedAnswer: "The father",
      educationalExplanation: "God's grace meets us before we arrive.",
      biblicalReference: "Luke 15:20",
    });

    const result = await callerFor(fake).game.submitAnswer({
      claimId: 33,
      playerId: 5,
      guestSession: GUEST_TOKEN,
      answer: "the father",
    });

    expect(result.answer).toBe("The father");
    expect(result.educationalExplanation).toContain("grace");
  });
});

describe("authorisation", () => {
  it("refuses write procedures for anonymous callers", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(callerFor(fake).content.createStory({
      title: "Blocked",
      storyLanguage: "ar",
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses player-role callers for content procedures", async () => {
    const fake = new FakeSupabase(fixtures());
    const caller = appRouter.createCaller({
      db: fake as never,
      user: {
        id: HOST_ID,
        name: "Player",
        email: "player@example.test",
        role: "player",
        lastSignedIn: null,
      },
    });
    await expect(caller.content.createStory({ title: "Blocked", storyLanguage: "ar" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("player avatar choice", () => {
  const session = { playerId: 5, guestSession: GUEST_TOKEN };

  it("stores a valid avatar for the player's own session and returns it in lobby and state", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(callerFor(fake).rooms.setAvatar({ ...session, avatarKey: "v1.214021" })).resolves.toMatchObject({
      success: true,
    });
    expect(fake.tables.room_players.find(row => row.id === 5)?.avatar_key).toBe("v1.214021");
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.players[0].avatarKey).toBe("v1.214021");
    const state = await callerFor(fake).game.state({ code: "ABC123", ...session });
    expect(state.player.avatarKey).toBe("v1.214021");
    expect(state.leaderboard.players[0].avatarKey).toBe("v1.214021");
  });

  it("rejects unknown or malformed avatar keys before touching the database", async () => {
    const fake = new FakeSupabase(fixtures());
    for (const avatarKey of ["v1.999999", "javascript:alert(1)", "v2.000000", ""]) {
      await expect(callerFor(fake).rooms.setAvatar({ ...session, avatarKey })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(fake.tables.room_players.find(row => row.id === 5)?.avatar_key).toBeUndefined();
  });

  it("refuses another player's session", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(
      callerFor(fake).rooms.setAvatar({ playerId: 5, guestSession: "another-session-token-0000", avatarKey: "v1.000000" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("joins with a chosen avatar", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_join_room = () => ({ playerId: 5, roomCode: "ABC123", teamId: 1, rejoined: true });
    const result = await callerFor(fake).rooms.join({
      code: "ABC123",
      guestSession: GUEST_TOKEN,
      displayName: "Player",
      avatarKey: "v1.453723",
    });
    expect(result.avatarSaved).toBe(true);
    expect(fake.tables.room_players.find(row => row.id === 5)?.avatar_key).toBe("v1.453723");
  });

  it("keeps joins working when the avatar column is not migrated yet", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_join_room = () => ({ playerId: 5, roomCode: "ABC123", teamId: 1, rejoined: true });
    const from = fake.from.bind(fake);
    const missingColumn = { message: "Could not find the 'avatar_key' column of 'room_players' in the schema cache", code: "PGRST204" };
    fake.from = ((table: string) => {
      const builder = from(table);
      if (table !== "room_players") return builder;
      const update = builder.update.bind(builder);
      builder.update = ((patch: Record<string, unknown>) =>
        "avatar_key" in patch
          ? { eq: () => ({ select: async () => ({ data: null, error: missingColumn }) }) }
          : update(patch)) as never;
      return builder;
    }) as never;

    const result = await callerFor(fake).rooms.join({
      code: "ABC123",
      guestSession: GUEST_TOKEN,
      displayName: "Player",
      avatarKey: "v1.453723",
    });
    expect(result).toMatchObject({ playerId: 5, avatarSaved: false });
    await expect(callerFor(fake).rooms.setAvatar({ ...session, avatarKey: "v1.000000" })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
});
