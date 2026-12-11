import { describe, expect, it } from "vitest";
import { appRouter } from "./router";
import { FakeSupabase, type Tables } from "./testing/fake-supabase";

const AUTHOR = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const T = "2026-11-30T09:00:00.000Z";

function tables(): Tables {
  return {
    profiles: [
      { id: AUTHOR, display_name: "Author", email: "a@example.test", role: "super_admin" },
      { id: EDITOR, display_name: "Editor", email: "e@example.test", role: "content_admin" },
    ],
    stories: [
      {
        id: 3, slug: "prodigal", title: "الابن الضال", subtitle: "s", description: "d", category: "c",
        educational_objective: "o", story_language: "ar", cover_image_path: "covers/p.jpg", status: "published",
        version: 4, created_by: AUTHOR, auto_start: true, mission_brief: "brief", created_at: T, updated_at: T,
      },
    ],
    story_stages: [
      { id: 10, story_id: 3, stage_number: 1, title: "One", image_path: "s/1.jpg", blurred_image_path: "s/1b.jpg", created_at: T, updated_at: T },
      { id: 11, story_id: 3, stage_number: 2, title: "Two", image_path: "s/2.jpg", blurred_image_path: null, created_at: T, updated_at: T },
    ],
    cards: [
      { id: 20, story_id: 3, stage_id: 10, title: "A", body: "a", category_id: 2, source_key: "k1", active: true, created_at: T, updated_at: T },
      { id: 21, story_id: 3, stage_id: 11, title: "B", body: "b", category_id: 3, source_key: null, active: false, created_at: T, updated_at: T },
      { id: 22, story_id: 3, stage_id: null, title: "Distractor", body: "x", category_id: 2, is_distractor: true, active: true, created_at: T, updated_at: T },
    ],
    stage_puzzle_configs: [
      { id: 30, stage_id: 10, grid_rows: 2, grid_columns: 2, total_pieces: 4, focal_point_x: 40, created_at: T, updated_at: T },
    ],
    puzzle_pieces: [
      { id: 40, stage_id: 10, piece_index: 0, row_index: 0, column_index: 0, x_percent: 0, y_percent: 0, width_percent: 50, height_percent: 50, retired_at: null },
      { id: 41, stage_id: 10, piece_index: 1, row_index: 0, column_index: 1, x_percent: 50, y_percent: 0, width_percent: 50, height_percent: 50, retired_at: null },
      { id: 42, stage_id: 10, piece_index: 9, row_index: 3, column_index: 3, x_percent: 0, y_percent: 0, width_percent: 10, height_percent: 10, retired_at: T },
    ],
    stage_category_limits: [{ id: 50, stage_id: 11, category_id: 3, required_count: 1, max_count: 2, created_at: T, updated_at: T }],
    card_categories: [],
    game_rooms: [{ id: 9, story_id: 3, code: "ROOM01", status: "active" }],
    audit_events: [],
  };
}

const as = (fake: FakeSupabase, id: string, role: "player" | "game_host" | "content_admin" | "super_admin") =>
  appRouter.createCaller({ db: fake as never, user: { id, name: role, email: `${role}@example.test`, role, lastSignedIn: null } });

describe("content.duplicateStory", () => {
  it("copies the story, stages, cards, puzzle and limits into a new draft, leaving the original untouched", async () => {
    const fake = new FakeSupabase(tables());
    const before = JSON.stringify(tables());
    const { id } = await as(fake, EDITOR, "content_admin").content.duplicateStory({ id: 3 });

    expect(id).not.toBe(3);
    const copy = fake.tables.stories.find(row => row.id === id)!;
    expect(copy).toMatchObject({
      title: "الابن الضال (نسخة)",
      status: "draft",
      version: 1,
      created_by: EDITOR,
      description: "d",
      cover_image_path: "covers/p.jpg",
      auto_start: true,
      mission_brief: "brief",
    });
    expect(String(copy.slug)).toMatch(/^prodigal-copy-/);

    const stages = fake.tables.story_stages.filter(row => row.story_id === id);
    expect(stages.map(row => [row.stage_number, row.title, row.image_path])).toEqual([
      [1, "One", "s/1.jpg"],
      [2, "Two", "s/2.jpg"],
    ]);
    const newStage = (n: number) => stages.find(row => row.stage_number === n)!.id;

    const cards = fake.tables.cards.filter(row => row.story_id === id);
    expect(cards.map(row => [row.title, row.stage_id, row.category_id, row.active, row.source_key ?? null])).toEqual([
      ["A", newStage(1), 2, true, "k1"],
      ["B", newStage(2), 3, false, null],
      ["Distractor", null, 2, true, null],
    ]);

    expect(fake.tables.stage_puzzle_configs.filter(row => row.stage_id === newStage(1))).toEqual([
      expect.objectContaining({ grid_rows: 2, grid_columns: 2, total_pieces: 4, focal_point_x: 40 }),
    ]);
    // Only the current layout: the retired piece stays behind.
    expect(fake.tables.puzzle_pieces.filter(row => row.stage_id === newStage(1)).map(row => row.piece_index)).toEqual([0, 1]);
    expect(fake.tables.stage_category_limits.filter(row => row.stage_id === newStage(2))).toEqual([
      expect.objectContaining({ category_id: 3, required_count: 1, max_count: 2 }),
    ]);

    // The original story and everything under it are unchanged; no room moves.
    const original = JSON.parse(before) as Tables;
    for (const table of ["stories", "story_stages", "cards", "stage_puzzle_configs", "puzzle_pieces", "stage_category_limits", "game_rooms"]) {
      for (const row of original[table]) {
        expect(fake.tables[table].find(entry => entry.id === row.id)).toEqual(row);
      }
    }
    expect(fake.tables.audit_events.at(-1)).toMatchObject({ action: "story.duplicated", entity_id: String(id), metadata: { from: 3 } });
  });

  it("uses a chosen title", async () => {
    const fake = new FakeSupabase(tables());
    const { id } = await as(fake, AUTHOR, "super_admin").content.duplicateStory({ id: 3, title: "  نسخة الصيف  " });
    expect(fake.tables.stories.find(row => row.id === id)?.title).toBe("نسخة الصيف");
  });

  it("removes the partial copy when a step fails", async () => {
    const fake = new FakeSupabase(tables());
    const from = fake.from.bind(fake);
    fake.from = ((table: string) => {
      const builder = from(table);
      if (table === "puzzle_pieces") {
        builder.insert = (() => ({
          select: () => Promise.resolve({ data: null, error: { message: "boom", code: "XX000" } }),
        })) as never;
      }
      return builder;
    }) as typeof fake.from;
    await expect(as(fake, EDITOR, "content_admin").content.duplicateStory({ id: 3 })).rejects.toBeTruthy();
    expect(fake.tables.stories.map(row => row.id)).toEqual([3]);
  });

  it("is refused to players and hosts, and reports a missing story", async () => {
    const fake = new FakeSupabase(tables());
    await expect(as(fake, EDITOR, "player").content.duplicateStory({ id: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(fake, EDITOR, "game_host").content.duplicateStory({ id: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(fake, EDITOR, "content_admin").content.duplicateStory({ id: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.tables.stories).toHaveLength(1);
  });
});
