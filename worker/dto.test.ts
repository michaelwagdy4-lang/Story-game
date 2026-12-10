// H1 regression tests at the serialiser layer.
//
// These fail if anyone ever adds `answer`, `educationalExplanation` (or the
// snake_case equivalents) to a player-facing payload.

import { describe, expect, it } from "vitest";
import {
  HIDDEN_CARD_FIELDS,
  PUBLIC_CARD_FIELDS,
  adminCard,
  claimWithCard,
  publicCard,
  publicStage,
} from "./dto";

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

const assertNoHiddenFields = (payload: unknown) => {
  const serialised = JSON.stringify(payload);
  for (const field of HIDDEN_CARD_FIELDS) {
    expect(serialised, `player payload leaked "${field}"`).not.toContain(`"${field}"`);
  }
};

describe("publicCard", () => {
  it("exposes exactly the allow-listed fields", () => {
    const dto = publicCard(cardRow);
    expect(Object.keys(dto).sort()).toEqual([...PUBLIC_CARD_FIELDS].sort());
  });

  it("never includes the answer or the explanation", () => {
    const dto = publicCard(cardRow);
    assertNoHiddenFields(dto);
    expect(dto).not.toHaveProperty("answer");
    expect(dto).not.toHaveProperty("educationalExplanation");
  });

  it("keeps the question, which players must see", () => {
    expect(publicCard(cardRow).question).toBe("Who ran first?");
  });
});

describe("adminCard", () => {
  it("does include the answer for content administrators", () => {
    const dto = adminCard(cardRow);
    expect(dto.answer).toBe("The father");
    expect(dto.educationalExplanation).toBe("God's grace meets us before we arrive.");
  });
});

describe("claimWithCard", () => {
  it("serialises an embedded card through the public projection", () => {
    const dto = claimWithCard({
      id: 11,
      session_id: 2,
      card_id: 7,
      team_id: 1,
      player_id: 5,
      status: "claimed",
      claimed_at: "2026-11-30T10:05:00.000Z",
      resolved_at: null,
      cards: cardRow,
    });

    assertNoHiddenFields(dto);
    expect(dto.card?.title).toBe("The Prodigal Son");
  });
});

describe("publicStage", () => {
  it("withholds the stage explanation from players", () => {
    const dto = publicStage({
      id: 1,
      story_id: 3,
      stage_number: 1,
      title: "The Return",
      subtitle: null,
      description: null,
      hint: "Look at who moves first.",
      educational_explanation: "Repentance is met by grace.",
      image_path: "https://example.test/stage-1.jpg",
      blurred_image_path: null,
    });

    expect(dto.hint).toBe("Look at who moves first.");
    expect(dto).not.toHaveProperty("educationalExplanation");
    expect(JSON.stringify(dto)).not.toContain("Repentance");
  });
});

describe("decoys look like any other card", () => {
  it("hides the distractor card type in both row shapes", () => {
    expect(publicCard({ ...cardRow, card_type: "distractor", is_distractor: true }).cardType).toBe("information");
    expect(publicCard({ ...cardRow, card_type: undefined, cardType: "distractor" } as never).cardType).toBe("information");
    expect(publicCard({ ...cardRow, card_type: "verse" }).cardType).toBe("verse");
  });
});
