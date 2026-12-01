import { describe, expect, it } from "vitest";
import type { Card } from "../drizzle/schema";
import { toPlayerSafeCard } from "./playerCard";

describe("toPlayerSafeCard", () => {
  it("returns only the display fields needed by the gameplay client", () => {
    const authoredCard = {
      id: 7,
      storyId: 3,
      stageId: 5,
      title: "A public title",
      body: "A public clue",
      detail: "Author-only detail",
      cardType: "information",
      difficulty: "easy",
      isDistractor: false,
      educationalExplanation: "Author-only explanation",
      biblicalReference: "Nehemiah 1:3",
      question: "Author-only question",
      answer: "Author-only answer",
      active: true,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    } as Card;

    const playerCard = toPlayerSafeCard(authoredCard);

    expect(playerCard).toEqual({
      id: 7,
      title: "A public title",
      body: "A public clue",
      biblicalReference: "Nehemiah 1:3",
    });
    expect(playerCard).not.toHaveProperty("answer");
    expect(playerCard).not.toHaveProperty("question");
    expect(playerCard).not.toHaveProperty("educationalExplanation");
    expect(playerCard).not.toHaveProperty("isDistractor");
    expect(playerCard).not.toHaveProperty("stageId");
  });
});
