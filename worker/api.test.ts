// API-layer security regressions (H1 + H3 surface).
//
// These call the real tRPC procedures with an in-memory database, so a leak in
// the router or a repo join fails the test even if the DTOs are correct.

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { appCodeOf, appRouter, parseKnownPieces } from "./router";
import { verifyRoomPassword } from "./roomSecurity";
import { closeRoomRecorded, listScoreTotals, resetScoreTotalsProbe, savePuzzleConfig, totalsFromLedger } from "./repo";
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
    expect(state.activeClaim?.card.title).toBe("The Prodigal Son");
    expect(serialised).not.toContain('"answer"');
    expect(serialised).not.toContain('"educationalExplanation"');
    expect(serialised).not.toContain("God's grace meets us");
    expect(serialised).not.toContain('"guestSessionHash"');
  });

  it("attaches each claim's card from the story, so the feed still names played cards", async () => {
    const data = fixtures();
    data.card_claims.push({
      ...data.card_claims[0],
      id: 34,
      status: "placed",
      active_card_key: null as never,
      active_team_key: null as never,
      claimed_at: "2026-11-30T09:10:00.000Z",
      resolved_at: "2026-11-30T09:11:00.000Z",
    });
    const fake = new FakeSupabase(data);
    const state = await callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN });

    expect(state.activeClaim?.card).toMatchObject({ id: 7, title: "The Prodigal Son" });
    expect(state.teamActivity.find(event => event.id === "correct:34")?.cardTitle).toBe("The Prodigal Son");
    expect(JSON.stringify(state)).not.toContain('"answer"');
  });

  it("shows a player their own card only; teammates learn just who holds one", async () => {
    const data = fixtures();
    const teammateToken = "teammate-session-token-123456";
    data.room_players.push({
      ...data.room_players[0],
      id: 6,
      profile_id: null,
      display_name: "Teammate",
      guest_session_hash: createHash("sha256").update(teammateToken).digest("hex"),
    });
    const fake = new FakeSupabase(data);
    const teammate = await callerFor(fake).game.state({ code: "ABC123", playerId: 6, guestSession: teammateToken });

    expect(teammate.activeClaim).toBeNull();
    expect(teammate.teammateClaims).toEqual([{ playerId: 5, claimedAt: "2026-11-30T09:20:00.000Z" }]);
    expect(JSON.stringify(teammate)).not.toMatch(/"card":\{/);

    const holder = await callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN });
    expect(holder.activeClaim?.id).toBe(33);
    expect(holder.teammateClaims).toEqual([]);
  });

  it("lets only the player who drew a card return it", async () => {
    const data = fixtures();
    const teammateToken = "teammate-session-token-123456";
    data.room_players.push({
      ...data.room_players[0],
      id: 6,
      profile_id: null,
      display_name: "Teammate",
      guest_session_hash: createHash("sha256").update(teammateToken).digest("hex"),
    });
    const fake = new FakeSupabase(data);

    await expect(
      callerFor(fake).game.returnCard({ claimId: 33, playerId: 6, guestSession: teammateToken })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/CLAIM_FORBIDDEN/) });
    expect(fake.tables.card_claims[0].status).toBe("claimed");

    await expect(
      callerFor(fake).game.returnCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).resolves.toEqual({ success: true });
    expect(fake.tables.card_claims[0].status).toBe("returned");
  });

  it("returns a card through the locked database function when it exists", async () => {
    const fake = new FakeSupabase(fixtures());
    const calls: Record<string, unknown>[] = [];
    fake.rpcHandlers.sq_return_card = args => {
      calls.push(args);
      return { returned: true, alreadyProcessed: true };
    };
    await expect(
      callerFor(fake).game.returnCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).resolves.toEqual({ success: true });
    expect(calls).toEqual([{ p_claim_id: 33, p_player_id: 5, p_guest_session_hash: guestHash }]);
    // The Worker no longer writes the claim itself: the function does, under the team lock.
    expect(fake.tables.card_claims[0].status).toBe("claimed");
  });

  it("refuses to return a card that was already placed", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_return_card = () => {
      throw new Error("CLAIM_RESOLVED: This card has already been placed");
    };
    await expect(
      callerFor(fake).game.returnCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/already been placed/) });
  });

  it("shows the team's playing stage, chosen by stage number rather than id", async () => {
    const data = fixtures();
    // Stage id 1 is waiting; the playing stage has a higher id.
    data.story_stages.push({ ...data.story_stages[0], id: 8, stage_number: 2, title: "Second" });
    data.team_stage_progress[0].status = "waiting";
    data.team_stage_progress.push({ ...data.team_stage_progress[0], id: 5, stage_id: 8, status: "playing" });
    const state = await callerFor(new FakeSupabase(data)).game.state({ code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN });
    expect(state.progress?.stageId).toBe(8);
  });

  it("rejects a wrong guest session", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(
      callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: "another-session-token-0000" })
    ).rejects.toThrow(/Player session is invalid/);
  });
});

describe("game.state leaves out a puzzle layout the client already holds", () => {
  const input = { code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN };

  it("sends the pieces with their key, then null once the client names that key", async () => {
    const fake = new FakeSupabase(fixtures());
    const first = await callerFor(fake).game.state(input);
    expect(first.puzzle.pieces).toHaveLength(1);
    expect(first.puzzle.piecesKey).toBe("1.1.21.21");
    const known = await appRouter
      .createCaller({ db: fake as never, user: null, knownPieces: ["1.1.21.21"] })
      .game.state(input);
    expect(known.puzzle.pieces).toBeNull();
    expect(known.puzzle.piecesKey).toBe("1.1.21.21");
    expect(known.puzzle.totalPieces).toBe(1);
  });

  it("still sends the pieces for an unknown or outdated key (a recut stage)", async () => {
    const fake = new FakeSupabase(fixtures());
    const state = await appRouter
      .createCaller({ db: fake as never, user: null, knownPieces: ["1.1.20.20", "2.1.21.21"] })
      .game.state(input);
    expect(state.puzzle.pieces).toHaveLength(1);
  });

  it("parses only well-formed keys from the header, at most 20", () => {
    expect(parseKnownPieces("1.1.21.21, junk ,2.3.4.5;drop")).toEqual(["1.1.21.21"]);
    expect(parseKnownPieces(null)).toEqual([]);
    expect(parseKnownPieces(Array.from({ length: 30 }, (_, i) => `${i}.1.1.1`).join(","))).toHaveLength(20);
  });
});

describe("stage pictures before they are played", () => {
  function twoStages() {
    const data = fixtures();
    data.story_stages.push({
      ...data.story_stages[0],
      id: 2,
      stage_number: 2,
      title: "The Feast",
      image_path: "https://example.test/stage-2-original.jpg",
      blurred_image_path: "https://example.test/stage-2-blurred.jpg",
    });
    return data;
  }

  it("the lobby of a stage room carries only blurred pictures, never an original", async () => {
    const data = twoStages();
    data.game_rooms[0].play_mode = "stages";
    data.game_rooms[0].status = "waiting";
    const lobby = await callerFor(new FakeSupabase(data)).rooms.getLobby({ code: "ABC123" });
    const serialized = JSON.stringify(lobby);
    expect(lobby.stages).toHaveLength(2);
    expect(serialized).not.toContain("stage-1.jpg");
    expect(serialized).not.toContain("stage-2-original.jpg");
    expect(serialized).not.toContain("imageUrl");
    expect(lobby.stages.map(stage => stage.blurredImageUrl)).toEqual([null, "https://example.test/stage-2-blurred.jpg"]);
  });

  it("game state reveals the original only for the stage being played", async () => {
    const state = await callerFor(new FakeSupabase(twoStages())).game.state({
      code: "ABC123",
      playerId: 5,
      guestSession: GUEST_TOKEN,
    });
    expect(state.stages.find(stage => stage.id === 1)?.imageUrl).toBe("https://example.test/stage-1.jpg");
    expect(state.stages.find(stage => stage.id === 2)?.imageUrl).toBeNull();
    expect(state.stages.find(stage => stage.id === 2)?.blurredImageUrl).toBe("https://example.test/stage-2-blurred.jpg");
    expect(JSON.stringify(state)).not.toContain("stage-2-original.jpg");
  });

  it("a finished stage's original is shown again", async () => {
    const data = twoStages();
    data.team_stage_progress[0].status = "completed";
    data.team_stage_progress[0].completed_at = "2026-11-30T09:30:00.000Z";
    data.team_stage_progress.push({ ...data.team_stage_progress[0], id: 5, stage_id: 2, status: "playing", completed_at: null });
    const state = await callerFor(new FakeSupabase(data)).game.state({
      code: "ABC123",
      playerId: 5,
      guestSession: GUEST_TOKEN,
    });
    expect(state.stages.map(stage => stage.imageUrl)).toEqual([
      "https://example.test/stage-1.jpg",
      "https://example.test/stage-2-original.jpg",
    ]);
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
    expect(result).toEqual({ playerId: 8, roomCode: "ABC123", teamId: 1, avatarSaved: false, autoStarted: false });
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

  it("sends the database code to the client as data.appCode", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.rpcHandlers.sq_place_card = () => {
      throw new Error("CLAIM_RESOLVED: This card has already been returned");
    };
    const error = await callerFor(fake)
      .game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
      .catch((caught: unknown) => caught as TRPCError);
    expect(appCodeOf(error as TRPCError)).toBe("CLAIM_RESOLVED");
    const shape = appRouter._def._config.errorFormatter({
      error: error as TRPCError,
      type: "mutation",
      path: "game.placeCard",
      input: undefined,
      ctx: undefined,
      shape: { message: "x", code: -32009, data: { code: "CONFLICT", httpStatus: 409 } },
    } as never) as { data: { appCode: string | null } };
    expect(shape.data.appCode).toBe("CLAIM_RESOLVED");
  });

  it("reads a CODE: prefix from errors the worker throws itself", () => {
    expect(appCodeOf(new TRPCError({ code: "FORBIDDEN", message: "PLAYER_REMOVED: The host removed you from this room" }))).toBe(
      "PLAYER_REMOVED"
    );
    expect(appCodeOf(new TRPCError({ code: "NOT_FOUND", message: "Room not found" }))).toBeNull();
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

describe("content: cutting a stage picture to its correct cards", () => {
  const editor = (fake: FakeSupabase, role: "player" | "game_host" | "content_admin") =>
    appRouter.createCaller({
      db: fake as never,
      user: { id: HOST_ID, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });

  it("is refused to players and hosts", async () => {
    for (const role of ["player", "game_host"] as const) {
      const fake = new FakeSupabase(fixtures());
      await expect(editor(fake, role).content.cutPuzzle({ storyId: 3, stageId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fake.rpcCalls.map(call => call.name)).not.toContain("sq_sync_stage_puzzle");
    }
  });

  it("cuts through the database, reports a deferred cut and records it", async () => {
    const fake = new FakeSupabase({ ...fixtures(), audit_events: [] });
    fake.rpcHandlers.sq_sync_stage_puzzle = args => {
      expect(args).toEqual({ p_stage_id: 1 });
      return 9;
    };
    fake.rpcHandlers.sq_stage_target_pieces = () => 15;
    const result = await editor(fake, "content_admin").content.cutPuzzle({ storyId: 3, stageId: 1 });
    expect(result).toEqual({ pieceCount: 9, targetPieces: 15, deferred: true });
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "stage.puzzle_cut", metadata: { pieceCount: 9, targetPieces: 15 } });
    await expect(editor(fake, "content_admin").content.cutPuzzle({ storyId: 3, stageId: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("administration: audit log, users and roles", () => {
  const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const SECOND_ADMIN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const PLAYER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  function adminFixtures(): Tables {
    const tables = fixtures();
    tables.profiles = [
      { id: ADMIN_ID, display_name: "Admin", email: "admin@example.test", role: "super_admin", created_at: "2026-11-01T00:00:00Z", last_signed_in: null },
      { id: HOST_ID, display_name: "Host", email: "host@example.test", role: "game_host", created_at: "2026-11-02T00:00:00Z", last_signed_in: null },
      { id: PLAYER_ID, display_name: "Mina", email: "mina.player@example.test", role: "player", created_at: "2026-11-03T00:00:00Z", last_signed_in: null },
    ];
    tables.audit_events = Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      actor_id: index % 2 === 0 ? ADMIN_ID : HOST_ID,
      action: index % 2 === 0 ? "story.created" : "room.created",
      entity_type: index % 2 === 0 ? "story" : "room",
      entity_id: String(index + 1),
      metadata: { storyId: 3 },
      created_at: `2026-12-0${index + 1}T10:00:00Z`,
    }));
    return tables;
  }

  function as(fake: FakeSupabase, id: string, role: "player" | "game_host" | "content_admin" | "super_admin") {
    return appRouter.createCaller({
      db: fake as never,
      user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });
  }

  it.each(["player", "game_host", "content_admin"] as const)("refuses %s on every admin procedure", async role => {
    const fake = new FakeSupabase(adminFixtures());
    const caller = as(fake, HOST_ID, role);
    for (const call of [
      () => caller.admin.auditLog({ limit: 10 }),
      () => caller.admin.capabilities(),
      () => caller.users.list({ page: 1, pageSize: 25 }),
      () => caller.users.setRole({ userId: PLAYER_ID, role: "super_admin" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(fake.tables.profiles.find(row => row.id === PLAYER_ID)?.role).toBe("player");
  });

  it("refuses anonymous callers", async () => {
    const caller = callerFor(new FakeSupabase(adminFixtures()));
    await expect(caller.admin.auditLog({ limit: 10 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.users.list({ page: 1, pageSize: 25 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("pages the audit log newest first with actor names and filters", async () => {
    const caller = as(new FakeSupabase(adminFixtures()), ADMIN_ID, "super_admin");
    const first = await caller.admin.auditLog({ limit: 2 });
    expect(first.events.map(event => event.id)).toEqual([5, 4]);
    expect(first.events[0].actor).toMatchObject({ id: ADMIN_ID, name: "Admin", role: "super_admin" });
    expect(first.nextCursor).toBe(4);
    const second = await caller.admin.auditLog({ limit: 2, cursor: first.nextCursor });
    expect(second.events.map(event => event.id)).toEqual([3, 2]);
    const last = await caller.admin.auditLog({ limit: 2, cursor: second.nextCursor });
    expect(last.events.map(event => event.id)).toEqual([1]);
    expect(last.nextCursor).toBeNull();

    const rooms = await caller.admin.auditLog({ limit: 10, entityType: "room" });
    expect(rooms.events.map(event => event.action)).toEqual(["room.created", "room.created"]);
    const byHost = await caller.admin.auditLog({ limit: 10, actorId: HOST_ID });
    expect(byHost.events.every(event => event.actor?.id === HOST_ID)).toBe(true);
  });

  it("lists, searches and counts users", async () => {
    const caller = as(new FakeSupabase(adminFixtures()), ADMIN_ID, "super_admin");
    const all = await caller.users.list({ page: 1, pageSize: 25 });
    expect(all.total).toBe(3);
    expect(all.users[0]).toMatchObject({ id: PLAYER_ID, name: "Mina", role: "player" });
    expect(all.roleCounts).toEqual({ super_admin: 1, content_admin: 0, game_host: 1, player: 1 });

    const search = await caller.users.list({ page: 1, pageSize: 25, search: "mina.player" });
    expect(search.users.map(user => user.id)).toEqual([PLAYER_ID]);
    const hostile = await caller.users.list({ page: 1, pageSize: 25, search: "x,role.eq.super_admin)" });
    expect(hostile.users).toEqual([]);
    const hosts = await caller.users.list({ page: 1, pageSize: 25, role: "game_host" });
    expect(hosts.users.map(user => user.id)).toEqual([HOST_ID]);
  });

  it("changes a role and records who did it", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const result = await as(fake, ADMIN_ID, "super_admin").users.setRole({ userId: PLAYER_ID, role: "content_admin" });
    expect(result).toEqual({ success: true, role: "content_admin", changed: true });
    expect(fake.tables.profiles.find(row => row.id === PLAYER_ID)?.role).toBe("content_admin");
    expect(fake.tables.audit_events.at(-1)).toMatchObject({
      actor_id: ADMIN_ID,
      action: "user.role_changed",
      entity_type: "user",
      entity_id: PLAYER_ID,
      metadata: { from: "player", to: "content_admin" },
    });
  });

  it("does not let an administrator change their own role", async () => {
    const fake = new FakeSupabase(adminFixtures());
    fake.tables.profiles.push({ id: SECOND_ADMIN_ID, display_name: "Second", email: "s@example.test", role: "super_admin", created_at: "2026-11-04T00:00:00Z", last_signed_in: null });
    await expect(
      as(fake, ADMIN_ID, "super_admin").users.setRole({ userId: ADMIN_ID, role: "player" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.tables.profiles.find(row => row.id === ADMIN_ID)?.role).toBe("super_admin");
  });

  it("keeps at least one super administrator", async () => {
    const fake = new FakeSupabase(adminFixtures());
    // A second admin demoting the only other one is fine…
    fake.tables.profiles.push({ id: SECOND_ADMIN_ID, display_name: "Second", email: "s@example.test", role: "super_admin", created_at: "2026-11-04T00:00:00Z", last_signed_in: null });
    await as(fake, SECOND_ADMIN_ID, "super_admin").users.setRole({ userId: ADMIN_ID, role: "player" });
    // …but the last one cannot be demoted (here by a stale session).
    await expect(
      as(fake, ADMIN_ID, "super_admin").users.setRole({ userId: SECOND_ADMIN_ID, role: "player" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fake.tables.profiles.find(row => row.id === SECOND_ADMIN_ID)?.role).toBe("super_admin");
  });

  it("reports unknown users and treats a same-role change as a no-op", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const caller = as(fake, ADMIN_ID, "super_admin");
    await expect(
      caller.users.setRole({ userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", role: "player" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const before = fake.tables.audit_events.length;
    expect(await caller.users.setRole({ userId: HOST_ID, role: "game_host" })).toMatchObject({ changed: false });
    expect(fake.tables.audit_events.length).toBe(before);
  });

  it("creates an administrator with a password, confirmed and ready to sign in", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const result = await as(fake, ADMIN_ID, "super_admin").users.create({
      email: "New.Admin@Example.test",
      name: "New Admin",
      password: "s3cret-pass",
      role: "super_admin",
    });
    expect(fake.authUsers).toEqual([{ id: result.userId, email: "new.admin@example.test", password: "s3cret-pass" }]);
    expect(fake.tables.profiles.find(row => row.id === result.userId)).toMatchObject({
      display_name: "New Admin",
      email: "new.admin@example.test",
      role: "super_admin",
    });
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "user.created", entity_id: result.userId, metadata: { role: "super_admin" } });
    // The password is never written to the audit log.
    expect(JSON.stringify(fake.tables.audit_events)).not.toContain("s3cret-pass");

    await expect(
      as(fake, ADMIN_ID, "super_admin").users.create({ email: "new.admin@example.test", name: "Again", password: "another-pass", role: "player" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("removes the new login again when its profile cannot be saved, so the admin can retry", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const from = fake.from.bind(fake);
    fake.from = ((table: string) => {
      const builder = from(table);
      if (table === "profiles") {
        builder.upsert = () => Promise.resolve({ data: null, error: { message: "profile write failed", code: "XX000" } }) as never;
      }
      return builder;
    }) as typeof fake.from;
    await expect(
      as(fake, ADMIN_ID, "super_admin").users.create({ email: "half@example.test", name: "Half", password: "long-enough", role: "content_admin" })
    ).rejects.toBeInstanceOf(TRPCError);
    expect(fake.authUsers).toEqual([]);
    expect(fake.tables.audit_events.some(event => event.action === "user.created")).toBe(false);
  });

  it("only lets a super administrator create users or reset passwords, with strong enough passwords", async () => {
    const fake = new FakeSupabase(adminFixtures());
    await expect(
      as(fake, HOST_ID, "game_host").users.create({ email: "x@example.test", name: "X", password: "long-enough", role: "super_admin" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(fake, HOST_ID, "game_host").users.setPassword({ userId: PLAYER_ID, password: "long-enough" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(fake, ADMIN_ID, "super_admin").users.create({ email: "x@example.test", name: "X", password: "short", role: "player" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.authUsers).toEqual([]);
  });

  it("resets another user's password, but not one's own", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const caller = as(fake, ADMIN_ID, "super_admin");
    // Before migration 20261212150000 the sign-out function is missing: the
    // password still changes, and the answer says nobody was signed out.
    expect(await caller.users.setPassword({ userId: PLAYER_ID, password: "fresh-password" })).toEqual({
      success: true,
      signedOut: false,
    });
    expect(fake.authUsers.find(user => user.id === PLAYER_ID)?.password).toBe("fresh-password");
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "user.password_reset", entity_id: PLAYER_ID });
    await expect(caller.users.setPassword({ userId: ADMIN_ID, password: "fresh-password" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.users.setPassword({ userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", password: "fresh-password" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("signs the user out on every device after a reset", async () => {
    const fake = new FakeSupabase(adminFixtures());
    const revoked: unknown[] = [];
    fake.rpcHandlers.sq_revoke_user_sessions = args => {
      revoked.push(args.p_user_id);
      return 2;
    };
    const result = await as(fake, ADMIN_ID, "super_admin").users.setPassword({ userId: PLAYER_ID, password: "fresh-password" });
    expect(result).toEqual({ success: true, signedOut: true });
    expect(revoked).toEqual([PLAYER_ID]);
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "user.password_reset", metadata: { signedOut: true } });
  });

  it("exposes the enforced permission matrix", async () => {
    const matrix = await as(new FakeSupabase(adminFixtures()), ADMIN_ID, "super_admin").admin.capabilities();
    expect(matrix).toContainEqual({ id: "manageUsers", roles: ["super_admin"] });
    expect(matrix).toContainEqual({ id: "manageContent", roles: ["content_admin", "super_admin"] });
  });
});

describe("game snapshot speed", () => {
  it("loads in four sequential round trips (the old snapshot chained about eight) to the database", async () => {
    // Every read waits LATENCY ms, as a real database across the network does;
    // reads that run together overlap. The old snapshot chained about eight.
    const LATENCY = 40;
    const fake = new FakeSupabase(fixtures());
    const proto = Object.getPrototypeOf(fake.from("stories")) as Record<string, (...args: unknown[]) => unknown>;
    const original = { then: proto.then, maybeSingle: proto.maybeSingle, single: proto.single };
    const later = <T,>(value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), LATENCY));
    proto.maybeSingle = function (this: unknown) {
      return later(original.maybeSingle.call(this)).then(result => result);
    };
    proto.single = function (this: unknown) {
      return later(original.single.call(this)).then(result => result);
    };
    proto.then = function (this: unknown, onfulfilled?: (value: unknown) => unknown, onrejected?: (reason: unknown) => unknown) {
      const settle = (original.then as (...args: unknown[]) => Promise<unknown>).bind(this);
      return later(null).then(() => settle(onfulfilled, onrejected));
    };
    try {
      const started = performance.now();
      const state = await callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN });
      const elapsed = performance.now() - started;
      expect(state.player.id).toBe(5);
      expect(elapsed).toBeLessThan(LATENCY * 5);
    } finally {
      Object.assign(proto, original);
    }
  });
});

describe("returning to a seat (rooms.mySeat)", () => {
  it("gives a device its own seat back, also once the game is running", async () => {
    const fake = new FakeSupabase(fixtures());
    const seat = await callerFor(fake).rooms.mySeat({ code: "abc123", guestSession: GUEST_TOKEN });
    expect(seat).toEqual({ playerId: 5, roomCode: "ABC123", roomStatus: expect.any(String), teamId: 1 });
  });

  it("tells another device nothing", async () => {
    const fake = new FakeSupabase(fixtures());
    expect(
      await callerFor(fake).rooms.mySeat({ code: "ABC123", guestSession: "someone-else-entirely-0000" })
    ).toBeNull();
    expect(await callerFor(fake).rooms.mySeat({ code: "ZZZ999", guestSession: GUEST_TOKEN })).toBeNull();
  });

  it("does not return a seat the host removed", async () => {
    const tables = fixtures();
    tables.room_players[0].status = "removed";
    const fake = new FakeSupabase(tables);
    expect(await callerFor(fake).rooms.mySeat({ code: "ABC123", guestSession: GUEST_TOKEN })).toBeNull();
  });
});

describe("admin dashboard", () => {
  function as(fake: FakeSupabase, id: string, role: "player" | "game_host" | "content_admin" | "super_admin") {
    return appRouter.createCaller({
      db: fake as never,
      user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });
  }

  it("is for staff only", async () => {
    const fake = new FakeSupabase(fixtures());
    await expect(callerFor(fake).foundation.dashboard()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(as(fake, "22222222-2222-4222-8222-222222222222", "player").foundation.dashboard()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("shows a host only their own rooms, and a super admin every room", async () => {
    const fake = new FakeSupabase(fixtures());
    const own = await as(fake, HOST_ID, "game_host").foundation.dashboard();
    expect(own.kpis.rooms).toBe(1);
    expect(own.kpis.users).toBeNull();
    const other = await as(fake, "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "game_host").foundation.dashboard();
    expect(other.kpis.rooms).toBe(0);
    expect(other.topPlayers).toEqual([]);
    // Another host's rooms never leak into the counts: "own" scope, zero rooms.
    expect(other.scope).toBe("own");
    expect(other.liveRooms).toEqual([]);
    expect(own.scope).toBe("own");
    const all = await as(fake, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "super_admin").foundation.dashboard();
    expect(all.kpis.rooms).toBe(1);
    expect(all.scope).toBe("all");
    expect(typeof all.kpis.users).toBe("number");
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

describe("room controls: pause, end, remove players, results report", () => {
  const OTHER_HOST_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const SUPER_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  function controlFixtures(status = "active"): Tables {
    const tables = fixtures();
    tables.game_rooms[0].status = status;
    tables.audit_events = [];
    tables.room_players.push({
      id: 6,
      room_id: 9,
      team_id: 1,
      profile_id: HOST_ID,
      display_name: "Host Captain",
      guest_session_hash: "host-session",
      status: "online",
      individual_score: 0,
      joined_at: "2026-11-30T09:11:00.000Z",
      last_seen_at: "2026-11-30T09:11:00.000Z",
    });
    tables.score_ledger = [
      { id: 1, session_id: 2, team_id: 1, player_id: 5, card_id: 7, event_type: "correct_card", points_delta: 1, created_at: "2026-11-30T09:21:00.000Z" },
      { id: 2, session_id: 2, team_id: 1, player_id: 5, card_id: 7, event_type: "wrong_card", points_delta: -1, created_at: "2026-11-30T09:22:00.000Z" },
      { id: 3, session_id: 2, team_id: 1, player_id: 5, card_id: 7, event_type: "correct_card", points_delta: 1, created_at: "2026-11-30T09:23:00.000Z" },
    ];
    return tables;
  }

  function as(fake: FakeSupabase, id: string, role: "player" | "game_host" | "super_admin") {
    return appRouter.createCaller({
      db: fake as never,
      user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });
  }

  it("pauses, resumes and ends a session along the allowed transitions, with an audit trail", async () => {
    const fake = new FakeSupabase(controlFixtures());
    const host = as(fake, HOST_ID, "game_host");

    await expect(host.rooms.updateStatus({ roomId: 9, status: "paused" })).resolves.toMatchObject({ changed: true, status: "paused" });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "paused" })).resolves.toMatchObject({ changed: false });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "active" })).resolves.toMatchObject({ changed: true });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "completed" })).resolves.toMatchObject({ changed: true });

    expect(fake.tables.game_rooms[0].status).toBe("completed");
    expect(fake.tables.game_sessions[0]).toMatchObject({ status: "completed" });
    expect(fake.tables.game_sessions[0].completed_at).toBeTruthy();
    expect(fake.tables.audit_events.map(event => event.action)).toEqual([
      "room.status.paused",
      "room.status.active",
      "room.status.completed",
    ]);
    expect(fake.tables.audit_events[0]).toMatchObject({ actor_id: HOST_ID, metadata: { from: "active", to: "paused" } });

    // A finished session cannot be resumed or reopened.
    await expect(host.rooms.updateStatus({ roomId: 9, status: "active" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "open" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "closed" })).resolves.toMatchObject({ changed: true });
  });

  it("refuses transitions that skip the game flow", async () => {
    const fake = new FakeSupabase(controlFixtures("open"));
    const host = as(fake, HOST_ID, "game_host");
    await expect(host.rooms.updateStatus({ roomId: 9, status: "paused" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(host.rooms.updateStatus({ roomId: 9, status: "completed" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.tables.game_rooms[0].status).toBe("open");
    expect(fake.tables.audit_events).toEqual([]);
  });

  it("lets only the room's host or a super admin control it", async () => {
    const fake = new FakeSupabase(controlFixtures());
    const otherHost = as(fake, OTHER_HOST_ID, "game_host");
    await expect(otherHost.rooms.updateStatus({ roomId: 9, status: "paused" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(otherHost.rooms.removePlayer({ roomId: 9, playerId: 5 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(otherHost.rooms.report({ roomId: 9 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(fake, "22222222-2222-4222-8222-222222222222", "player").rooms.report({ roomId: 9 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(callerFor(fake).rooms.report({ roomId: 9 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fake.tables.game_rooms[0].status).toBe("active");
    expect(fake.tables.room_players.find(row => row.id === 5)?.status).toBe("playing");

    await expect(as(fake, SUPER_ID, "super_admin").rooms.updateStatus({ roomId: 9, status: "paused" })).resolves.toMatchObject({ changed: true });
  });

  it("records a manual close with the previous status, and only an admin can reopen it", async () => {
    const fake = new FakeSupabase(controlFixtures("lobby"));
    Object.assign(fake.tables.game_rooms[0], { closed_from_status: null, closed_at: null, closed_reason: null });
    const host = as(fake, HOST_ID, "game_host");
    await expect(host.rooms.updateStatus({ roomId: 9, status: "closed" })).resolves.toMatchObject({ changed: true });
    expect(fake.tables.game_rooms[0]).toMatchObject({
      status: "closed",
      closed_reason: "manual",
      closed_by: HOST_ID,
      closed_from_status: "lobby",
    });

    // Players and other hosts cannot reopen, whatever the interface shows.
    await expect(callerFor(fake).rooms.reopen({ roomId: 9 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(as(fake, "22222222-2222-4222-8222-222222222222", "player").rooms.reopen({ roomId: 9 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as(fake, OTHER_HOST_ID, "game_host").rooms.reopen({ roomId: 9 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.tables.game_rooms[0].status).toBe("closed");

    await expect(host.rooms.reopen({ roomId: 9 })).resolves.toMatchObject({ changed: true, status: "lobby" });
    expect(fake.tables.game_rooms[0]).toMatchObject({ status: "lobby", reopened_by: HOST_ID });
    expect(fake.tables.game_rooms[0].reopened_at).toBeTruthy();
    expect(fake.tables.audit_events.map(event => event.action)).toEqual(["room.status.closed", "room.reopened"]);
    expect(fake.tables.audit_events[1]).toMatchObject({ actor_id: HOST_ID, metadata: { to: "lobby", closedReason: "manual" } });

    // Idempotent: reopening an open room changes nothing.
    await expect(host.rooms.reopen({ roomId: 9 })).resolves.toMatchObject({ changed: false, status: "lobby" });
    expect(fake.tables.audit_events).toHaveLength(2);
  });

  it("reopens an automatically closed game exactly where it was, keeping players, scores and the session", async () => {
    const fake = new FakeSupabase(controlFixtures("closed"));
    Object.assign(fake.tables.game_rooms[0], {
      closed_from_status: "active",
      closed_reason: "inactivity",
      closed_at: "2026-11-30T10:00:00.000Z",
      closed_by: null,
    });
    const before = JSON.stringify({
      players: fake.tables.room_players,
      ledger: fake.tables.score_ledger,
      sessions: fake.tables.game_sessions,
      teams: fake.tables.room_teams,
    });

    // While closed, players see why and cannot play.
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.room.closure).toEqual({ reason: "inactivity", closedAt: "2026-11-30T10:00:00.000Z", reopenable: true });
    expect(JSON.stringify(lobby)).not.toContain("closed_by");
    fake.rpcHandlers.sq_place_card = () => ({ alreadyProcessed: false, correct: true, score: 1, completed: false });
    await expect(
      callerFor(fake).game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/GAME_ROOM_CLOSED/) });

    await expect(as(fake, SUPER_ID, "super_admin").rooms.reopen({ roomId: 9 })).resolves.toMatchObject({ changed: true, status: "active" });
    expect(fake.tables.game_rooms[0].status).toBe("active");
    expect(
      JSON.stringify({
        players: fake.tables.room_players,
        ledger: fake.tables.score_ledger,
        sessions: fake.tables.game_sessions,
        teams: fake.tables.room_teams,
      })
    ).toBe(before);
  });

  it("an automatic close only touches the room object's own room (id and code must both match)", async () => {
    const fake = new FakeSupabase(controlFixtures("active"));
    Object.assign(fake.tables.game_rooms[0], { closed_from_status: null });
    await expect(closeRoomRecorded(fake as never, 9, "active", "all_players_left", null, "OTHER1")).resolves.toBe(false);
    expect(fake.tables.game_rooms[0].status).toBe("active");
    await expect(closeRoomRecorded(fake as never, 9, "active", "all_players_left", null, "ABC123")).resolves.toBe(true);
    expect(fake.tables.game_rooms[0]).toMatchObject({ status: "closed", closed_reason: "all_players_left", closed_by: null });
    // Idempotent: a second closer finds it closed and changes nothing.
    await expect(closeRoomRecorded(fake as never, 9, "active", "inactivity", null, "ABC123")).resolves.toBe(false);
    expect(fake.tables.game_rooms[0].closed_reason).toBe("all_players_left");
  });

  it("does not reopen a room closed before closures were recorded", async () => {
    const fake = new FakeSupabase(controlFixtures("closed"));
    Object.assign(fake.tables.game_rooms[0], { closed_from_status: null, closed_at: null });
    await expect(as(fake, HOST_ID, "game_host").rooms.reopen({ roomId: 9 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.tables.game_rooms[0].status).toBe("closed");
  });

  it("blocks every gameplay action while the host has paused the game", async () => {
    const fake = new FakeSupabase(controlFixtures("paused"));
    fake.rpcHandlers.sq_place_card = () => ({ alreadyProcessed: false, correct: true, score: 1, completed: false });
    fake.rpcHandlers.sq_resolve_claim = () => ({ success: true });
    const caller = callerFor(fake);
    const session = { claimId: 33, playerId: 5, guestSession: GUEST_TOKEN };

    await expect(caller.game.placeCard(session)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/GAME_PAUSED/) });
    await expect(caller.game.returnCard(session)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/GAME_PAUSED/) });
    await expect(caller.game.submitAnswer({ ...session, answer: "The father" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.rpcCalls).toEqual([]);
    expect(fake.tables.card_claims[0].status).toBe("claimed");
  });

  it("removes a player, returns their card to the team and records it", async () => {
    const fake = new FakeSupabase(controlFixtures());
    const host = as(fake, HOST_ID, "game_host");

    await expect(host.rooms.removePlayer({ roomId: 9, playerId: 5 })).resolves.toMatchObject({ success: true, returnedCards: 1 });
    expect(fake.tables.room_players.find(row => row.id === 5)?.status).toBe("removed");
    expect(fake.tables.card_claims[0]).toMatchObject({ status: "returned", active_card_key: null, active_team_key: null });
    expect(fake.tables.audit_events).toEqual([
      expect.objectContaining({ actor_id: HOST_ID, action: "room.player_removed", entity_type: "room", entity_id: "9", metadata: { playerId: 5, teamId: 1, returnedCards: 1 } }),
    ]);

    // The removed player is gone from the lobby and cannot keep playing.
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.players.map(player => player.id)).toEqual([6]);
    await expect(
      callerFor(fake).game.state({ code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/PLAYER_REMOVED/) });
    await expect(
      callerFor(fake).game.placeCard({ claimId: 33, playerId: 5, guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Removing twice is a no-op, not a second audit entry.
    await expect(host.rooms.removePlayer({ roomId: 9, playerId: 5 })).resolves.toMatchObject({ removed: false, returnedCards: 0 });
    expect(fake.tables.audit_events).toHaveLength(1);
  });

  it("refuses to remove the host, a player from another room, or anyone after the game", async () => {
    const fake = new FakeSupabase(controlFixtures());
    const host = as(fake, HOST_ID, "game_host");
    await expect(host.rooms.removePlayer({ roomId: 9, playerId: 6 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(host.rooms.removePlayer({ roomId: 9, playerId: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });

    fake.tables.game_rooms[0].status = "completed";
    await expect(host.rooms.removePlayer({ roomId: 9, playerId: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.tables.room_players.every(row => row.status !== "removed")).toBe(true);
    expect(fake.tables.audit_events).toEqual([]);
  });

  it("refuses a rejoin by a removed player even before the database migration is applied", async () => {
    const fake = new FakeSupabase(controlFixtures());
    fake.tables.room_players[0].status = "removed";
    fake.rpcHandlers.sq_join_room = () => ({ playerId: 5, teamId: 1, rejoined: true });
    await expect(
      callerFor(fake).rooms.join({ code: "ABC123", displayName: "Player", guestSession: GUEST_TOKEN })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("links a signed-in joiner to their account so the host console recognises them", async () => {
    const fake = new FakeSupabase(controlFixtures("open"));
    fake.tables.room_players = fake.tables.room_players.filter(row => row.id !== 6);
    fake.rpcHandlers.sq_join_room = () => {
      fake.tables.room_players.push({
        id: 7, room_id: 9, team_id: 1, profile_id: null, display_name: "Host Captain",
        guest_session_hash: "x", status: "online", individual_score: 0,
        joined_at: "2026-11-30T09:12:00.000Z", last_seen_at: "2026-11-30T09:12:00.000Z",
      });
      return { playerId: 7, roomCode: "ABC123", teamId: 1, rejoined: false };
    };
    await as(fake, HOST_ID, "game_host").rooms.join({ code: "ABC123", displayName: "Host Captain", guestSession: GUEST_TOKEN });
    expect(fake.tables.room_players.find(row => row.id === 7)?.profile_id).toBe(HOST_ID);

    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.players.find(player => player.id === 7)).toMatchObject({ isHost: true });
    expect(lobby.players.find(player => player.id === 5)).toMatchObject({ isHost: false });
    expect(JSON.stringify(lobby)).not.toContain(HOST_ID);
    await expect(as(fake, HOST_ID, "game_host").rooms.removePlayer({ roomId: 9, playerId: 7 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("builds a results report with team ranks, player stats and removed players last", async () => {
    const fake = new FakeSupabase(controlFixtures());
    fake.tables.room_players[1].status = "removed";
    const report = await as(fake, HOST_ID, "game_host").rooms.report({ roomId: 9 });

    expect(report).toMatchObject({
      room: { id: 9, code: "ABC123", storyTitle: "The Prodigal Son", status: "active" },
      session: { status: "active", startedAt: "2026-11-30T09:15:00.000Z" },
    });
    expect(report?.teams[0]).toMatchObject({ id: 1, rank: 1, name: "Gold" });
    expect(report?.players).toEqual([
      expect.objectContaining({ id: 5, displayName: "Player", teamName: "Gold", teamRank: 1, score: 1, correctCards: 2, wrongCards: 1, removed: false }),
      expect.objectContaining({ id: 6, removed: true, score: 0 }),
    ]);
    // No account identifiers or guest secrets in the export.
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(guestHash);
    expect(serialized).not.toContain("22222222-2222-4222-8222-222222222222");
  });
});


describe("team assignment modes", () => {
  const OTHER_HOST_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const session = { playerId: 5, guestSession: GUEST_TOKEN };

  function lobbyFixtures(mode: string): Tables {
    const tables = fixtures();
    tables.game_rooms[0].status = "lobby";
    tables.game_rooms[0].team_assignment_mode = mode;
    tables.audit_events = [];
    tables.room_teams.push({ ...tables.room_teams[0], id: 2, name: "Teal", color: "teal" });
    return tables;
  }

  function as(fake: FakeSupabase, id: string, role: "game_host" | "super_admin") {
    return appRouter.createCaller({
      db: fake as never,
      user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });
  }

  it("creates a room with the chosen mode and reports it in the lobby", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.room).toMatchObject({ teamAssignmentMode: "choose", allowTeamSwitch: true });
  });

  it("treats a room from before the migration as automatic", async () => {
    const fake = new FakeSupabase(fixtures());
    delete fake.tables.game_rooms[0].team_assignment_mode;
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.room.teamAssignmentMode).toBe("auto");
  });

  it("lets a player choose a team through the locking RPC with their own session", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    fake.rpcHandlers.sq_set_player_team = args => {
      expect(args).toEqual({ p_player_id: 5, p_team_id: 1, p_by_host: false });
      return { playerId: 5, teamId: 1, previousTeamId: null, changed: true };
    };
    await expect(callerFor(fake).rooms.chooseTeam({ ...session, teamId: 1 })).resolves.toEqual({ teamId: 1, changed: true, autoStarted: false });
  });

  it("refuses another player's session before calling the RPC", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    await expect(
      callerFor(fake).rooms.chooseTeam({ playerId: 5, guestSession: "another-session-token-0000", teamId: 1 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.rpcCalls.map(call => call.name)).not.toContain("sq_set_player_team");
  });

  it("maps the server's seat rules to clear errors", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    const cases: [string, string][] = [
      ["TEAM_FULL", "CONFLICT"],
      ["TEAMS_LOCKED", "CONFLICT"],
      ["TEAM_CHOICE_DISABLED", "FORBIDDEN"],
      ["TEAM_SWITCH_DISABLED", "FORBIDDEN"],
      ["TEAM_NOT_FOUND", "NOT_FOUND"],
    ];
    for (const [sqlCode, trpcCode] of cases) {
      fake.rpcHandlers.sq_set_player_team = () => {
        throw Object.assign(new Error(`${sqlCode}: refused`), { code: sqlCode });
      };
      await expect(callerFor(fake).rooms.chooseTeam({ ...session, teamId: 1 })).rejects.toMatchObject({ code: trpcCode });
    }
  });

  it("seats players without a team when the host starts the game", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    const player = fake.tables.room_players.find(row => row.id === 5)!;
    player.team_id = null;
    player.status = "online";
    fake.rpcHandlers.sq_auto_assign_players = args => {
      expect(args).toEqual({ p_room_id: 9 });
      for (const row of fake.tables.room_players) if (row.team_id === null) row.team_id = 1;
      return 1;
    };
    // One player for two teams: the host is asked first, then confirms.
    await expect(as(fake, HOST_ID, "game_host").rooms.start({ roomId: 9 })).resolves.toMatchObject({
      started: false,
      needsConfirmation: true,
      notReady: 0,
      emptyTeams: [{ id: 2 }],
    });
    expect(fake.rpcCalls.map(call => call.name)).not.toContain("sq_auto_assign_players");
    await expect(as(fake, HOST_ID, "game_host").rooms.start({ roomId: 9, force: true })).resolves.toMatchObject({
      started: true,
    });
    expect(fake.rpcCalls.map(call => call.name)).toContain("sq_auto_assign_players");
    expect(player.team_id).toBe(1);
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "room.started", metadata: { forced: true } });
  });

  it("asks before starting while players are not ready, and starts when the host confirms", async () => {
    const fake = new FakeSupabase(lobbyFixtures("auto"));
    fake.tables.room_players[0].status = "waiting";
    fake.tables.room_players.push({
      ...fake.tables.room_players[0],
      id: 6,
      team_id: 2,
      guest_session_hash: "other-hash",
      status: "online",
    });
    const host = as(fake, HOST_ID, "game_host");
    await expect(host.rooms.start({ roomId: 9 })).resolves.toMatchObject({
      started: false,
      needsConfirmation: true,
      notReady: 1,
      players: 2,
      emptyTeams: [],
    });
    expect(fake.tables.game_rooms[0].status).toBe("lobby");
    await expect(host.rooms.start({ roomId: 9, force: true })).resolves.toMatchObject({ started: true });
    expect(fake.tables.game_rooms[0].status).toBe("countdown");
  });

  it("starts without asking when everyone is ready and every team has a player", async () => {
    const fake = new FakeSupabase(lobbyFixtures("auto"));
    fake.tables.room_players[0].status = "online";
    fake.tables.room_players.push({ ...fake.tables.room_players[0], id: 6, team_id: 2, guest_session_hash: "other-hash" });
    await expect(as(fake, HOST_ID, "game_host").rooms.start({ roomId: 9 })).resolves.toMatchObject({ started: true });
  });

  it("lets only the room's host close a team, through the locking RPC", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    fake.rpcHandlers.sq_set_team_locked = args => {
      expect(args).toEqual({ p_team_id: 2, p_locked: true });
      return { teamId: 2, locked: true };
    };
    await expect(
      as(fake, OTHER_HOST_ID, "game_host").rooms.setTeamLocked({ roomId: 9, teamId: 2, locked: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(fake, HOST_ID, "game_host").rooms.setTeamLocked({ roomId: 9, teamId: 999, locked: true })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.rpcCalls.map(call => call.name)).not.toContain("sq_set_team_locked");
    await expect(
      as(fake, HOST_ID, "game_host").rooms.setTeamLocked({ roomId: 9, teamId: 2, locked: true })
    ).resolves.toEqual({ teamId: 2, locked: true, autoStarted: false });
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "room.team_locked", metadata: { teamId: 2 } });
  });

  it("reports a closed team as a refusal the player can understand", async () => {
    const fake = new FakeSupabase(lobbyFixtures("choose"));
    fake.rpcHandlers.sq_set_player_team = () => {
      throw Object.assign(new Error("TEAM_LOCKED: The host closed this team"), { code: "TEAM_LOCKED" });
    };
    await expect(callerFor(fake).rooms.chooseTeam({ ...session, teamId: 2 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("counts the deck for the player's own team only", async () => {
    const fake = new FakeSupabase(fixtures());
    const before = await callerFor(fake).game.state({ code: "ABC123", ...session });
    // Another team placing every card must not empty this team's deck.
    const cardIds = (fake.tables.cards ?? []).map(card => card.id);
    fake.tables.card_claims.push(...cardIds.map((cardId, index) => ({
      id: 900 + index,
      session_id: 2,
      card_id: cardId,
      team_id: 2,
      player_id: 77,
      status: "placed",
      claimed_at: "2026-11-30T09:20:00.000Z",
    })));
    const after = await callerFor(fake).game.state({ code: "ABC123", ...session });
    expect(cardIds.length).toBeGreaterThan(0);
    expect(after.deckCount).toBe(before.deckCount);
  });

  it("counts one deck shared by the room: every stage's cards, minus held and own placed cards", async () => {
    const fake = new FakeSupabase(fixtures());
    // Fixture: card 7 (stage 1) is held by this team. Add cards from stage 2 and a story-wide one.
    fake.tables.cards.push(
      { ...fake.tables.cards[0], id: 70, stage_id: 2, title: "Later" },
      { ...fake.tables.cards[0], id: 71, stage_id: 2, title: "Later too" },
      { ...fake.tables.cards[0], id: 72, stage_id: null, title: "Anywhere" }
    );
    const start = await callerFor(fake).game.state({ code: "ABC123", ...session });
    expect(start.deckCount).toBe(3);
    // Another team holds card 70: nobody else can draw it until it is returned.
    fake.tables.card_claims.push({ id: 901, session_id: 2, card_id: 70, team_id: 2, player_id: 77, status: "claimed", claimed_at: "2026-11-30T09:21:00.000Z" });
    expect((await callerFor(fake).game.state({ code: "ABC123", ...session })).deckCount).toBe(2);
    // It comes back when they return it; a card this team placed stays out.
    fake.tables.card_claims.at(-1)!.status = "returned";
    fake.tables.card_claims.push({ id: 902, session_id: 2, card_id: 71, team_id: 1, player_id: 5, status: "placed", claimed_at: "2026-11-30T09:22:00.000Z" });
    expect((await callerFor(fake).game.state({ code: "ABC123", ...session })).deckCount).toBe(2);
  });

  it("never sends the player a card's stage or decoy flag", async () => {
    const fake = new FakeSupabase(fixtures());
    const state = await callerFor(fake).game.state({ code: "ABC123", ...session });
    const card = state.activeClaim?.card as Record<string, unknown> | undefined;
    expect(card?.title).toBeTruthy();
    expect(card).not.toHaveProperty("stageId");
    expect(card).not.toHaveProperty("isDistractor");
  });

  it("lets only the room's host move a player, with the host override and an audit entry", async () => {
    const fake = new FakeSupabase(lobbyFixtures("auto"));
    fake.rpcHandlers.sq_set_player_team = args => {
      expect(args).toEqual({ p_player_id: 5, p_team_id: 2, p_by_host: true });
      return { playerId: 5, teamId: 2, previousTeamId: 1, changed: true };
    };
    await expect(as(fake, OTHER_HOST_ID, "game_host").rooms.movePlayer({ roomId: 9, playerId: 5, teamId: 2 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(as(fake, HOST_ID, "game_host").rooms.movePlayer({ roomId: 9, playerId: 5, teamId: 2 })).resolves.toEqual({
      teamId: 2,
      changed: true,
    });
    expect(fake.tables.audit_events[0]).toMatchObject({
      action: "room.player_moved",
      metadata: { playerId: 5, fromTeamId: 1, toTeamId: 2 },
    });
    await expect(as(fake, HOST_ID, "game_host").rooms.movePlayer({ roomId: 9, playerId: 999, teamId: 2 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("content.uploadImage", () => {
  const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

  function adminCaller(fake: FakeSupabase) {
    return appRouter.createCaller({
      db: fake as never,
      user: { id: ADMIN, name: "Admin", email: "admin@example.test", role: "super_admin", lastSignedIn: null },
    });
  }

  it("rejects bytes that do not match the declared image type before storing them", async () => {
    const fake = new FakeSupabase(fixtures());
    const uploads: string[] = [];
    (fake as unknown as { storage: unknown }).storage = {
      from: () => ({
        upload: async (path: string) => (uploads.push(path), { error: null }),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://storage.test/${path}` } }),
      }),
    };
    await expect(
      adminCaller(fake).content.uploadImage({
        fileName: "fake.png",
        contentType: "image/png",
        dataBase64: Buffer.from("<html>not an image</html>").toString("base64"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(uploads).toEqual([]);

    const ok = await adminCaller(fake).content.uploadImage({
      fileName: "real.png",
      contentType: "image/png",
      dataBase64: PNG.toString("base64"),
    });
    expect(ok.url).toMatch(/^https:\/\/storage\.test\/content\/\d+-[0-9a-f-]+\.png$/);
    expect(uploads).toHaveLength(1);
  });
});

describe("story missions", () => {
  const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const session = { code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN };

  function admin(fake: FakeSupabase) {
    return appRouter.createCaller({
      db: fake as never,
      user: { id: ADMIN, name: "Admin", email: "admin@example.test", role: "super_admin", lastSignedIn: null },
    });
  }

  function narrativeFixtures(): Tables {
    const tables = fixtures();
    Object.assign(tables.stories[0], {
      mission_brief: "Rebuild the torn map.",
      final_objective: "Find the last secret",
      conclusion_text: "The map was whole again.",
      learning_summary: "Grace comes first.",
    });
    Object.assign(tables.story_stages[0], {
      chapter_intro: "You reach the father's house.",
      objective: "Find who runs to meet the son",
      discovery_title: "The open arms",
      discovery_text: "The father ran first.",
      learning_objective: "Grace meets repentance.",
    });
    return tables;
  }

  it("sends the mission and the chapter's objective, but not an unearned discovery or ending", async () => {
    const fake = new FakeSupabase(narrativeFixtures());
    const state = await callerFor(fake).game.state(session);
    expect(state.story).toMatchObject({ missionBrief: "Rebuild the torn map.", finalObjective: "Find the last secret" });
    expect(state.progress?.stage).toMatchObject({
      chapterIntro: "You reach the father's house.",
      objective: "Find who runs to meet the son",
      hasDiscovery: true,
    });
    const serialised = JSON.stringify(state);
    expect(serialised).not.toContain("The father ran first.");
    expect(serialised).not.toContain("The map was whole again.");
    expect(serialised).not.toContain("Grace comes first.");
    expect(state.narrative).toEqual({ completedStageIds: [], discoveries: [], ending: null });
  });

  it("reveals a chapter's discovery and the ending once the team has completed the story", async () => {
    const fake = new FakeSupabase(narrativeFixtures());
    fake.tables.team_stage_progress[0].status = "completed";
    const state = await callerFor(fake).game.state(session);
    expect(state.narrative.completedStageIds).toEqual([1]);
    expect(state.narrative.discoveries).toEqual([
      { stageId: 1, stageNumber: 1, title: "The open arms", text: "The father ran first.", learningObjective: "Grace meets repentance." },
    ]);
    expect(state.narrative.ending).toEqual({ conclusion: "The map was whole again.", learningSummary: "Grace comes first." });
  });

  it("does not celebrate a chapter that has no discovery", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.tables.team_stage_progress[0].status = "completed";
    const state = await callerFor(fake).game.state(session);
    expect(state.narrative.discoveries).toEqual([]);
  });

  it("saves story and chapter missions, and leaves the new columns alone when unused", async () => {
    const fake = new FakeSupabase(fixtures());
    const { id } = await admin(fake).content.createStory({ title: "Plain story", storyLanguage: "ar" });
    const plain = fake.tables.stories.find(row => row.id === id)!;
    expect("mission_brief" in plain).toBe(false);

    await admin(fake).content.updateStory({ id: 3, missionBrief: "Rebuild the map.", conclusionText: "" });
    expect(fake.tables.stories[0]).toMatchObject({ mission_brief: "Rebuild the map." });
    expect("conclusion_text" in fake.tables.stories[0]).toBe(false);
    // Clearing text that is stored writes null.
    await admin(fake).content.updateStory({ id: 3, missionBrief: "" });
    expect(fake.tables.stories[0].mission_brief).toBeNull();

    await admin(fake).content.updateStage({ id: 1, storyId: 3, discoveryTitle: "The open arms", objective: null });
    expect(fake.tables.story_stages[0]).toMatchObject({ discovery_title: "The open arms" });
    expect("objective" in fake.tables.story_stages[0]).toBe(false);
  });
});

describe("team activity feed", () => {
  const session = { code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN };

  it("lists only the player's team, from claims and the score ledger, newest first", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.tables.room_teams.push({ ...fake.tables.room_teams[0], id: 2, name: "Teal", color: "teal" });
    fake.tables.room_players.push({ ...fake.tables.room_players[0], id: 6, team_id: 2, display_name: "Rival", guest_session_hash: "x" });
    Object.assign(fake.tables.card_claims[0], { status: "placed", active_card_key: null, active_team_key: null, resolved_at: "2026-11-30T09:21:00.000Z" });
    fake.tables.card_claims.push({
      id: 34, session_id: 2, card_id: 7, team_id: 2, player_id: 6, status: "returned",
      active_card_key: null, active_team_key: null, claimed_at: "2026-11-30T09:22:00.000Z", resolved_at: "2026-11-30T09:23:00.000Z",
    });
    fake.tables.score_ledger.push(
      { id: 1, session_id: 2, room_id: 9, player_id: 5, team_id: 1, card_id: 7, stage_id: 1, event_type: "correct_card", points_delta: 10, idempotency_key: "correct-card:33", metadata: null, created_at: "2026-11-30T09:21:00.000Z" },
      { id: 2, session_id: 2, room_id: 9, player_id: 6, team_id: 2, card_id: 7, stage_id: 1, event_type: "wrong_card", points_delta: -5, idempotency_key: "wrong-card:34", metadata: null, created_at: "2026-11-30T09:23:00.000Z" }
    );
    const state = await callerFor(fake).game.state(session);
    expect(state.teamActivity.map(item => [item.kind, item.playerName, item.points])).toEqual([
      ["correct", "Player", 10],
      ["draw", "Player", null],
    ]);
    expect(JSON.stringify(state.teamActivity)).not.toContain("Rival");
  });

  it("reports achievements earned from the authoritative records", async () => {
    const fake = new FakeSupabase(fixtures());
    Object.assign(fake.tables.card_claims[0], { status: "placed", active_card_key: null, active_team_key: null, resolved_at: "2026-11-30T09:21:00.000Z" });
    const state = await callerFor(fake).game.state(session);
    const earned = state.achievements.filter(item => item.earned).map(item => item.id);
    expect(earned).toEqual(["first-light"]);
    expect(state.achievements).toHaveLength(7);
  });
});

describe("stage rooms: one group per stage", () => {
  const session = { code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN };
  const host = (fake: FakeSupabase) =>
    appRouter.createCaller({
      db: fake as never,
      user: { id: HOST_ID, name: "Host", email: "host@example.test", role: "game_host", lastSignedIn: null },
    });

  function stageFixtures(autoStart: boolean): Tables {
    const tables = fixtures();
    tables.stories[0].auto_start = autoStart;
    tables.stories[0].description = "A short story summary.";
    tables.story_stages.push({ ...tables.story_stages[0], id: 2, stage_number: 2, title: "The Feast" });
    const room = tables.game_rooms[0];
    room.status = "lobby";
    room.play_mode = "stages";
    room.team_assignment_mode = "choose";
    tables.room_teams = [
      { ...tables.room_teams[0], id: 1, name: "1. The Return", assigned_stage_id: 1, max_players: 1, status: "waiting", locked: false },
      { ...tables.room_teams[0], id: 2, name: "2. The Feast", color: "teal", assigned_stage_id: 2, max_players: 2, status: "waiting", locked: false },
    ];
    tables.audit_events = [];
    tables.room_players[0].status = "online";
    return tables;
  }

  it("creates one group per stage, in stage order, and lets players choose", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.tables.story_stages.push({ ...fake.tables.story_stages[0], id: 2, stage_number: 2, title: "The Feast" });
    const created = await host(fake).rooms.create({
      name: "Stage room",
      storyId: 3,
      teamCount: 2,
      playersPerTeam: 3,
      playMode: "stages",
    });
    const room = fake.tables.game_rooms.find(row => row.id === created.id)!;
    expect(room).toMatchObject({ play_mode: "stages", team_assignment_mode: "choose", team_count: 2, max_players: 6 });
    const teams = fake.tables.room_teams.filter(row => row.room_id === created.id);
    expect(teams.map(team => [team.name, team.assigned_stage_id, team.max_players])).toEqual([
      ["1. The Return", 1, 3],
      ["2. The Feast", 2, 3],
    ]);
  });

  it("keeps the classic room unchanged: no play mode is written", async () => {
    const fake = new FakeSupabase(fixtures());
    const created = await host(fake).rooms.create({ name: "Classic room", storyId: 3, teamCount: 2, playersPerTeam: 3 });
    expect(fake.tables.game_rooms.find(row => row.id === created.id)).not.toHaveProperty("play_mode");
    expect(fake.tables.room_teams.filter(row => row.room_id === created.id).every(team => team.assigned_stage_id == null)).toBe(true);
  });

  it("shows the lobby the story summary and the stages to choose from", async () => {
    const fake = new FakeSupabase(stageFixtures(false));
    const lobby = await callerFor(fake).rooms.getLobby({ code: "ABC123" });
    expect(lobby.room.playMode).toBe("stages");
    expect(lobby.storyDescription).toBe("A short story summary.");
    expect(lobby.stages.map(stage => [stage.id, stage.title])).toEqual([[1, "The Return"], [2, "The Feast"]]);
    expect(lobby.teams.map(team => team.assignedStageId)).toEqual([1, 2]);
    expect(JSON.stringify(lobby.stages)).not.toContain("educational");
  });

  it("starts by itself once every group is full or closed, when the story says so", async () => {
    const fake = new FakeSupabase(stageFixtures(true));
    fake.rpcHandlers.sq_set_team_locked = args => {
      const team = fake.tables.room_teams.find(row => row.id === args.p_team_id)!;
      team.locked = args.p_locked;
      return { teamId: team.id, locked: team.locked };
    };
    // Group 1 is full (one seat, one player); group 2 is still open.
    expect(fake.tables.game_rooms[0].status).toBe("lobby");
    await expect(host(fake).rooms.setTeamLocked({ roomId: 9, teamId: 2, locked: true })).resolves.toMatchObject({
      autoStarted: true,
    });
    expect(fake.tables.game_rooms[0].status).toBe("countdown");
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "room.auto_started", actor_id: HOST_ID });
  });

  it("waits for the host when the story starts manually, or while a seat is open", async () => {
    const manual = new FakeSupabase(stageFixtures(false));
    manual.rpcHandlers.sq_set_team_locked = () => ({ teamId: 2, locked: true });
    manual.tables.room_teams[1].locked = true;
    await expect(host(manual).rooms.setTeamLocked({ roomId: 9, teamId: 2, locked: true })).resolves.toMatchObject({
      autoStarted: false,
    });
    expect(manual.tables.game_rooms[0].status).toBe("lobby");

    const open = new FakeSupabase(stageFixtures(true));
    open.rpcHandlers.sq_set_player_team = () => ({ playerId: 5, teamId: 2, previousTeamId: 1, changed: true });
    open.tables.room_players[0].team_id = 2;
    // Group 2 has one of two seats taken and group 1 is empty: nothing starts.
    await expect(
      callerFor(open).rooms.chooseTeam({ playerId: 5, guestSession: GUEST_TOKEN, teamId: 2 })
    ).resolves.toMatchObject({ autoStarted: false });
    expect(open.tables.game_rooms[0].status).toBe("lobby");
  });

  it("counts the library of a stage room: placed by anyone and filled categories are out", async () => {
    const fake = new FakeSupabase(fixtures());
    fake.tables.game_rooms[0].play_mode = "stages";
    fake.tables.cards.push(
      { ...fake.tables.cards[0], id: 70, stage_id: 2, title: "Feast", category_id: 1 },
      { ...fake.tables.cards[0], id: 71, stage_id: 2, title: "Ring", category_id: 2 }
    );
    expect((await callerFor(fake).game.state(session)).deckCount).toBe(2);
    // Another group placed card 70 on its own stage: gone for everyone.
    fake.tables.card_claims.push({ id: 901, session_id: 2, card_id: 70, team_id: 2, player_id: 77, status: "placed", claimed_at: "2026-11-30T09:21:00.000Z" });
    const state = await callerFor(fake).game.state(session);
    expect(state.deckCount).toBe(1);
    expect(state.room.playMode).toBe("stages");
    // This group's stage filled category 2: its cards leave this library.
    fake.tables.stage_category_limits.push({ id: 1, stage_id: 1, category_id: 2, required_count: 1, max_count: 1 });
    fake.tables.game_stage_category_progress.push({ id: 1, game_room_id: 9, team_id: 1, stage_id: 1, category_id: 2, accepted_count: 1 });
    expect((await callerFor(fake).game.state(session)).deckCount).toBe(0);
  });
});

describe("starting a room (rooms.activate)", () => {
  function as(fake: FakeSupabase, id: string, role: "game_host" | "super_admin") {
    return appRouter.createCaller({
      db: fake as never,
      user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null },
    });
  }
  const ADMIN = "33333333-3333-4333-8333-333333333333";

  function withRoomStatus(status: string) {
    const data = fixtures();
    data.game_rooms[0].status = status;
    data.audit_events = [];
    const fake = new FakeSupabase(data);
    const calls: Record<string, unknown>[] = [];
    fake.rpcHandlers.sq_activate_room = args => {
      calls.push(args);
      return { sessionId: 2 };
    };
    return { fake, calls };
  }

  it.each(["closed", "completed", "paused", "draft"])("refuses to force a %s room back into play", async status => {
    const { fake, calls } = withRoomStatus(status);
    await expect(as(fake, HOST_ID, "game_host").rooms.activate({ roomId: 9 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/ROOM_NOT_STARTABLE/),
    });
    expect(calls).toEqual([]);
  });

  it.each(["lobby", "countdown"])("starts a %s room for its host", async status => {
    const { fake, calls } = withRoomStatus(status);
    await expect(as(fake, HOST_ID, "game_host").rooms.activate({ roomId: 9 })).resolves.toEqual({ success: true });
    expect(calls).toEqual([{ p_room_id: 9, p_actor: HOST_ID }]);
  });

  it("lets a super admin start someone else's room on the host's behalf, and records who did it", async () => {
    const { fake, calls } = withRoomStatus("open");
    await as(fake, ADMIN, "super_admin").rooms.activate({ roomId: 9 });
    expect(calls).toEqual([{ p_room_id: 9, p_actor: HOST_ID }]);
    expect(fake.tables.audit_events?.at(-1)).toMatchObject({ actor_id: ADMIN, action: "room.activated" });
  });

  describe("with realtime (the room object owns the countdown)", () => {
    function withRealtime(fake: FakeSupabase) {
      return appRouter.createCaller({
        db: fake as never,
        env: { ROOM_COORDINATOR: {} } as never,
        user: { id: HOST_ID, name: "host", email: "host@example.test", role: "game_host", lastSignedIn: null },
      });
    }

    it.each(["lobby", "open"])("does not start a room whose countdown was cancelled (back to %s)", async status => {
      const { fake, calls } = withRoomStatus(status);
      await expect(withRealtime(fake).rooms.activate({ roomId: 9 })).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringMatching(/^COUNTDOWN_CANCELLED:/),
      });
      expect(calls).toEqual([]);
    });

    it("starts a room still counting down", async () => {
      const { fake, calls } = withRoomStatus("countdown");
      await expect(withRealtime(fake).rooms.activate({ roomId: 9 })).resolves.toEqual({ success: true });
      expect(calls).toEqual([{ p_room_id: 9, p_actor: HOST_ID }]);
    });
  });

  it("treats starting an already running room as done", async () => {
    const { fake, calls } = withRoomStatus("active");
    await expect(as(fake, HOST_ID, "game_host").rooms.activate({ roomId: 9 })).resolves.toEqual({ success: true });
    expect(calls).toEqual([]);
  });
});

describe("saving a stage's puzzle layout keeps game history", () => {
  const config = {
    puzzle_type: "grid", reveal_strategy: "sequential", difficulty: "medium",
    grid_rows: 1, grid_columns: 2, total_pieces: 2, image_url: null,
  } as never;
  const pieces = [0, 1].map(index => ({
    piece_index: index, row_index: 0, column_index: index,
    x_percent: index * 50, y_percent: 0, width_percent: 50, height_percent: 100,
  }));

  it("replaces the pieces in one database call when the database has it", async () => {
    const fake = new FakeSupabase({ ...fixtures(), stage_puzzle_configs: [] });
    const calls: Record<string, unknown>[] = [];
    fake.rpcHandlers.sq_replace_stage_puzzle = args => {
      calls.push(args);
      return 2;
    };
    await savePuzzleConfig(fake as never, 1, config, pieces);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ p_stage_id: 1, p_pieces: pieces });
    // The old piece was not deleted by the Worker.
    expect(fake.tables.puzzle_pieces.map(row => row.id)).toContain(21);
  });

  it("refuses while a game of the story is running, if the database is not migrated yet", async () => {
    const fake = new FakeSupabase({ ...fixtures(), stage_puzzle_configs: [] });
    await expect(savePuzzleConfig(fake as never, 1, config, pieces)).rejects.toMatchObject({ code: "STAGE_IN_PLAY" });
    expect(fake.tables.puzzle_pieces.map(row => row.id)).toEqual([21]);
  });

  it("passes on the database's refusal instead of saving half a layout", async () => {
    const fake = new FakeSupabase({ ...fixtures(), stage_puzzle_configs: [] });
    fake.rpcHandlers.sq_replace_stage_puzzle = () => {
      throw new Error("STAGE_IN_PLAY: a game is running");
    };
    await expect(savePuzzleConfig(fake as never, 1, config, pieces)).rejects.toMatchObject({ code: "STAGE_IN_PLAY" });
    expect(fake.tables.puzzle_pieces.map(row => row.id)).toEqual([21]);
  });
});

describe("creating a room: clear errors, no half-made rooms", () => {
  const host = (fake: FakeSupabase) =>
    appRouter.createCaller({
      db: fake as never,
      user: { id: HOST_ID, name: "Host", email: "host@example.test", role: "super_admin", lastSignedIn: null },
    });

  it("names the field that broke the input rules (a too-short password)", async () => {
    const fake = new FakeSupabase(fixtures());
    const error = await host(fake)
      .rooms.create({ name: "Workshop", storyId: 3, password: "abc", teamCount: 2, playersPerTeam: 4 })
      .catch(caught => caught as TRPCError);
    expect(error).toBeInstanceOf(TRPCError);
    const formatter = (appRouter as unknown as {
      _def: { _config: { errorFormatter: (opts: unknown) => { data: Record<string, unknown> } } };
    })._def._config.errorFormatter;
    const shape = formatter({ shape: { data: { code: "BAD_REQUEST" } }, error, type: "mutation", path: "rooms.create", input: {}, ctx: {} });
    expect(shape.data).toMatchObject({ appCode: "INVALID_INPUT", invalidFields: ["password"] });
    expect(fake.tables.game_rooms).toHaveLength(1);
  });

  it("removes the room again when its teams cannot be saved", async () => {
    const fake = new FakeSupabase(fixtures());
    const from = fake.from.bind(fake);
    fake.from = ((table: string) => {
      const builder = from(table);
      if (table === "room_teams") {
        (builder as unknown as { insert: () => Promise<unknown> }).insert = async () => ({
          data: null,
          error: { code: "23505", message: "duplicate key value violates unique constraint" },
        });
      }
      return builder;
    }) as typeof fake.from;
    await expect(
      host(fake).rooms.create({ name: "Stage room", storyId: 3, teamCount: 2, playersPerTeam: 4, playMode: "stages" })
    ).rejects.toBeInstanceOf(TRPCError);
    expect(fake.tables.game_rooms).toHaveLength(1);
  });
});

describe("score totals: the database sums the ledger, game.state reads only what it needs", () => {
  beforeEach(() => resetScoreTotalsProbe());

  function scoredFixtures(): Tables {
    const tables = fixtures();
    tables.room_teams.push({ ...tables.room_teams[0], id: 2, name: "Teal", color: "teal" });
    tables.room_players.push({
      ...tables.room_players[0],
      id: 8,
      team_id: 2,
      profile_id: null,
      display_name: "Rival",
      guest_session_hash: "rival-session",
    });
    tables.team_stage_progress.push({ ...tables.team_stage_progress[0], id: 5, team_id: 2 });
    const row = (id: number, team: number, player: number, event: string, points: number, minute: number) => ({
      id,
      session_id: 2,
      room_id: 9,
      team_id: team,
      player_id: player,
      card_id: 7,
      stage_id: 1,
      event_type: event,
      points_delta: points,
      idempotency_key: `${event}:${id}`,
      metadata: { note: "x".repeat(200) },
      created_at: `2026-11-30T09:${String(20 + minute).padStart(2, "0")}:00.000Z`,
    });
    tables.score_ledger = [
      row(1, 1, 5, "correct_card", 10, 1),
      row(2, 2, 8, "correct_card", 10, 2),
      row(3, 2, 8, "wrong_card", -5, 3),
      row(4, 1, 5, "correct_card", 10, 4),
      row(5, 2, 8, "stage_completion", 20, 5),
      row(6, 1, 5, "wrong_card", -5, 6),
    ];
    return tables;
  }

  const withDatabaseTotals = (fake: FakeSupabase) => {
    fake.rpcHandlers.sq_session_score_totals = args => {
      const rows = fake.tables.score_ledger.filter(entry => entry.session_id === args.p_session_id);
      return {
        totals: totalsFromLedger(rows as never).map(total => ({
          // As Postgres' jsonb sends them: bigint sums arrive as numbers or strings.
          ...total,
          points: String(total.points),
          events: String(total.events),
        })),
        ledger:
          args.p_team_id == null
            ? []
            : rows
                .filter(row => row.team_id === args.p_team_id || row.event_type === "stage_completion")
                .sort((a, b) => Number(a.id) - Number(b.id))
                .map(({ session_id: _s, room_id: _r, card_id: _c, metadata: _m, ...row }) => row),
      };
    };
    return fake;
  };

  it("adds the ledger up by player, team, stage and event", () => {
    const totals = totalsFromLedger(scoredFixtures().score_ledger as never);
    expect(totals.find(t => t.team_id === 1 && t.event_type === "correct_card")).toMatchObject({ points: 20, events: 2 });
    expect(totals.reduce((sum, t) => sum + t.events, 0)).toBe(6);
  });

  it("gives the same game.state whether the totals come from the database or the ledger", async () => {
    const input = { code: "ABC123", playerId: 5, guestSession: GUEST_TOKEN };
    const fromLedger = await callerFor(new FakeSupabase(scoredFixtures())).game.state(input);
    resetScoreTotalsProbe();
    const database = withDatabaseTotals(new FakeSupabase(scoredFixtures()));
    const fromDatabase = await callerFor(database).game.state(input);

    expect(database.rpcCalls.map(call => call.name)).toContain("sq_session_score_totals");
    expect(fromDatabase.leaderboard).toEqual(fromLedger.leaderboard);
    expect(fromDatabase.teamActivity).toEqual(fromLedger.teamActivity);
    expect(fromDatabase.achievements).toEqual(fromLedger.achievements);
    expect(fromDatabase.leaderboard.teams.map(team => [team.id, team.score])).toEqual([
      [2, 25],
      [1, 15],
    ]);
    expect(fromDatabase.leaderboard.stages[0]).toMatchObject({ correct: 3, wrong: 2, points: 40 });
    // The feed is the team's own: the other team's moves never reach it.
    expect(fromDatabase.teamActivity.every(event => event.playerId === 5 || event.playerId === null)).toBe(true);
    expect(JSON.stringify(fromDatabase)).not.toContain("x".repeat(50));
  });

  it("gives the same results report either way", async () => {
    const host = (fake: FakeSupabase) =>
      appRouter.createCaller({
        db: fake as never,
        user: { id: HOST_ID, name: "host", email: "host@example.test", role: "game_host", lastSignedIn: null },
      });
    const fromLedger = await host(new FakeSupabase(scoredFixtures())).rooms.report({ roomId: 9 });
    resetScoreTotalsProbe();
    const fromDatabase = await host(withDatabaseTotals(new FakeSupabase(scoredFixtures()))).rooms.report({ roomId: 9 });
    // Everything but the moment each report was generated.
    expect({ ...fromDatabase, generatedAt: null }).toEqual({ ...fromLedger, generatedAt: null });
  });

  it("reads the ledger while the function is missing, whichever way the database says so", async () => {
    for (const error of [
      { code: "PGRST202", message: "Could not find the function public.sq_session_score_totals(p_session_id)" },
      { code: "42883", message: "function public.sq_session_score_totals(p_session_id => unknown) does not exist" },
    ]) {
      resetScoreTotalsProbe();
      const fake = new FakeSupabase(scoredFixtures());
      Object.assign(fake, { rpc: () => Promise.resolve({ data: null, error }) });
      const totals = await listScoreTotals(fake as never, 2);
      expect(totals.reduce((sum, total) => sum + total.events, 0)).toBe(6);
    }
  });

  it("stops asking for a missing function for a minute, then asks again", async () => {
    const fake = new FakeSupabase(scoredFixtures());
    let calls = 0;
    Object.assign(fake, {
      rpc: () => {
        calls += 1;
        return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
      },
    });
    const first = await listScoreTotals(fake as never, 2);
    const second = await listScoreTotals(fake as never, 2);
    expect(calls).toBe(1);
    expect(second).toEqual(first);
    const realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try {
      await listScoreTotals(fake as never, 2);
    } finally {
      Date.now = realNow;
    }
    expect(calls).toBe(2);
  });

  it("surfaces a real database error instead of quietly reading the ledger", async () => {
    const fake = new FakeSupabase(scoredFixtures());
    fake.rpcHandlers.sq_session_score_totals = () => {
      throw new Error("statement timeout");
    };
    await expect(listScoreTotals(fake as never, 2)).rejects.toThrow(/statement timeout/);
  });
});
