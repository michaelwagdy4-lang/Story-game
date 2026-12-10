import { describe, expect, it } from "vitest";
import { isValidPuzzleGeometry, validateStoryForPublishing } from "./validation";

const stage = { id: 10, stageNumber: 1, title: "الحزن والبكاء", imageUrl: "https://example.test/a.png" };
const cards = Array.from({ length: 7 }, (_, index) => ({
  id: index + 1,
  title: `كارت ${index + 1}`,
  stageId: 10,
  active: true,
  isDistractor: false,
  cardType: "correct",
  categoryId: 1,
}));

function puzzleIssues(config: { rows: number; columns: number; totalPieces: number }) {
  return validateStoryForPublishing({ stages: [stage], cards }, [{ stageId: 10, ...config }], "published")
    .issues.filter(issue => issue.scope === "puzzle");
}

describe("puzzle geometry", () => {
  it("accepts a synced grid whose last row is shorter (7 cards → 3 × 3)", () => {
    expect(isValidPuzzleGeometry({ rows: 3, columns: 3, totalPieces: 7 })).toBe(true);
    expect(puzzleIssues({ rows: 3, columns: 3, totalPieces: 7 })).toEqual([]);
  });

  it("still accepts a full grid", () => {
    expect(isValidPuzzleGeometry({ rows: 2, columns: 3, totalPieces: 6 })).toBe(true);
  });

  it("rejects more pieces than cells, empty or non-integer grids", () => {
    expect(isValidPuzzleGeometry({ rows: 2, columns: 3, totalPieces: 7 })).toBe(false);
    expect(isValidPuzzleGeometry({ rows: 0, columns: 3, totalPieces: 1 })).toBe(false);
    expect(isValidPuzzleGeometry({ rows: 3, columns: 3, totalPieces: 0 })).toBe(false);
    expect(isValidPuzzleGeometry({ rows: 2.5, columns: 2, totalPieces: 4 })).toBe(false);
    expect(puzzleIssues({ rows: 2, columns: 3, totalPieces: 7 }).map(issue => issue.code)).toContain("INVALID_PUZZLE_CONFIG");
  });

  it("keeps the card-count requirement", () => {
    expect(puzzleIssues({ rows: 3, columns: 3, totalPieces: 9 }).map(issue => issue.code)).toEqual(["INSUFFICIENT_CARDS"]);
  });
});

describe("category requirements count only the stage's own cards", () => {
  const limits = [{ stageId: 10, categoryId: 1, requiredCount: 3, maxCount: 3 }];
  const prayer = (id: number, stageId: number | null) => ({
    id, title: `صلاة ${id}`, stageId, active: true, isDistractor: false, cardType: "event", categoryId: 1,
  });
  const config = [{ stageId: 10, rows: 1, columns: 3, totalPieces: 3 }];

  it("does not count story-wide cards, which the game never accepts on a stage", () => {
    const result = validateStoryForPublishing(
      { stages: [stage], cards: [prayer(1, 10), prayer(2, null), prayer(3, null)] },
      config,
      "published",
      { limits }
    );
    expect(result.issues.map(issue => issue.code)).toContain("INSUFFICIENT_CATEGORY_CARDS");
    expect(result.valid).toBe(false);
  });

  it("passes when the stage has enough cards of its own", () => {
    const result = validateStoryForPublishing(
      { stages: [stage], cards: [prayer(1, 10), prayer(2, 10), prayer(3, 10)] },
      config,
      "published",
      { limits }
    );
    expect(result.issues.map(issue => issue.code)).not.toContain("INSUFFICIENT_CATEGORY_CARDS");
  });
});
