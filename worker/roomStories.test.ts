import { describe, expect, it } from "vitest";
import { appRouter } from "./router";
import { FakeSupabase, type Tables } from "./testing/fake-supabase";

const USER = "11111111-1111-4111-8111-111111111111";
const T = "2026-12-01T00:00:00.000Z";

function tables(): Tables {
  return {
    stories: [
      { id: 1, title: "Published one", status: "published", updated_at: "2026-12-02T00:00:00.000Z", created_by: USER },
      { id: 2, title: "Draft", status: "draft", updated_at: T, created_by: USER },
      { id: 3, title: "Published two", status: "published", updated_at: "2026-12-03T00:00:00.000Z", created_by: USER },
      { id: 4, title: "Archived", status: "archived", updated_at: T, created_by: USER },
    ],
    story_stages: [
      { id: 10, story_id: 1, stage_number: 1 },
      { id: 11, story_id: 1, stage_number: 2 },
      { id: 12, story_id: 2, stage_number: 1 },
      { id: 13, story_id: 3, stage_number: 1 },
    ],
  };
}

const as = (fake: FakeSupabase, role: "player" | "game_host" | "content_admin" | "super_admin") =>
  appRouter.createCaller({ db: fake as never, user: { id: USER, name: role, email: `${role}@example.test`, role, lastSignedIn: null } });

describe("rooms.stories", () => {
  it("gives a game host the published stories with their stage counts, newest first", async () => {
    const fake = new FakeSupabase(tables());
    expect(await as(fake, "game_host").rooms.stories()).toEqual([
      { id: 3, title: "Published two", status: "published", stageCount: 1 },
      { id: 1, title: "Published one", status: "published", stageCount: 2 },
    ]);
    // The content studio's full list stays closed to a game host.
    await expect(as(fake, "game_host").content.listStories()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("is the same for a super admin, and refused to players and content admins", async () => {
    const fake = new FakeSupabase(tables());
    expect((await as(fake, "super_admin").rooms.stories()).map(story => story.id)).toEqual([3, 1]);
    await expect(as(fake, "player").rooms.stories()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as(fake, "content_admin").rooms.stories()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("returns an empty list when nothing is published", async () => {
    const fake = new FakeSupabase({ stories: [], story_stages: [] });
    expect(await as(fake, "game_host").rooms.stories()).toEqual([]);
  });
});
