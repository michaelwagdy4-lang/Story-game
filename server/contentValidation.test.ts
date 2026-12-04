import { describe, expect, it } from "vitest";
import { validateStoryForPublishing } from "./contentValidation";
import type { StoryWorkspace } from "./db";

const workspace = (overrides: Partial<StoryWorkspace> = {}): StoryWorkspace => ({
  story: {} as StoryWorkspace["story"],
  stages: [
    {
      id: 10,
      storyId: 1,
      stageNumber: 1,
      title: "Stage One",
      imageUrl: "/stage-one.png",
    } as StoryWorkspace["stages"][number],
  ],
  cards: [
    {
      id: 20,
      storyId: 1,
      stageId: 10,
      title: "Correct",
      cardType: "information",
      isDistractor: false,
      active: true,
    } as StoryWorkspace["cards"][number],
  ],
  ...overrides,
});

describe("story publishing validation", () => {
  it("accepts a synced grid whose last row is shorter than the others", () => {
    const result = validateStoryForPublishing(workspace(), [{ stageId: 10, rows: 1, columns: 2, totalPieces: 1 }], "published");
    expect(result.issues.filter(issue => issue.code === "INVALID_PUZZLE_CONFIG")).toEqual([]);
  });

  it("rejects a grid with more pieces than cells", () => {
    const result = validateStoryForPublishing(workspace(), [{ stageId: 10, rows: 1, columns: 1, totalPieces: 2 }], "published");
    expect(result.issues.map(issue => issue.code)).toContain("INVALID_PUZZLE_CONFIG");
  });

  it("accepts a playable stage with a valid puzzle configuration", () => {
    const result = validateStoryForPublishing(
      workspace(),
      [{ stageId: 10, rows: 1, columns: 1, totalPieces: 1 }],
      "published"
    );
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("reports missing artwork, puzzle configuration, and playable cards", () => {
    const result = validateStoryForPublishing(
      workspace({
        stages: [{ id: 10, stageNumber: 1, title: "Empty", imageUrl: null } as StoryWorkspace["stages"][number]],
        cards: [],
      }),
      [],
      "published"
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map(issue => issue.code)).toEqual(
      expect.arrayContaining(["STAGE_ARTWORK", "NO_PLAYABLE_CARDS", "NO_PUZZLE_CONFIG"])
    );
  });

  it("requires enough active correct cards for the configured puzzle", () => {
    const result = validateStoryForPublishing(
      workspace(),
      [{ stageId: 10, rows: 2, columns: 2, totalPieces: 4 }],
      "published"
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map(issue => issue.code)).toContain("INSUFFICIENT_CARDS");
  });

  it("allows approval to surface incomplete puzzle capacity without allowing bad structure", () => {
    const result = validateStoryForPublishing(
      workspace(),
      [],
      "approved"
    );
    expect(result.valid).toBe(true);
    expect(result.issues.map(issue => issue.code)).toContain("NO_PUZZLE_CONFIG");
  });

  it("rejects distractor type/flag mismatches and broken stage ordering", () => {
    const result = validateStoryForPublishing(
      workspace({
        stages: [
          { id: 10, stageNumber: 2, title: "Second", imageUrl: "/second.png" },
        ] as StoryWorkspace["stages"],
        cards: [
          { id: 20, stageId: 10, title: "Mismatch", cardType: "distractor", isDistractor: false, active: true },
        ] as StoryWorkspace["cards"],
      }),
      [{ stageId: 10, rows: 1, columns: 1, totalPieces: 1 }],
      "published"
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map(issue => issue.code)).toEqual(
      expect.arrayContaining(["STAGE_ORDER", "DISTRACTOR_FLAG"])
    );
  });
});
