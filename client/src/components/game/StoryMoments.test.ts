import { describe, expect, it } from "vitest";
import { nextStoryMoment, type StoryDiscovery } from "./StoryMoments";

const story = { title: "The map", missionBrief: "Rebuild the map.", finalObjective: "Find the secret" };
const stage = { id: 11, stageNumber: 2, title: "The gate", chapterIntro: "You reach the gate.", objective: "Find the symbol" };
const discovery: StoryDiscovery = { stageId: 10, stageNumber: 1, title: "The river", text: "A river!", learningObjective: null };

describe("story moments", () => {
  it("shows the mission first, then a completed chapter, then the next chapter's introduction", () => {
    const seen = new Set<string>();
    expect(nextStoryMoment({ story, currentStage: stage, discoveries: [discovery], seen })?.kind).toBe("mission");
    seen.add("mission");
    expect(nextStoryMoment({ story, currentStage: stage, discoveries: [discovery], seen })).toMatchObject({
      kind: "discovery",
      key: "discovery:10",
    });
    seen.add("discovery:10");
    expect(nextStoryMoment({ story, currentStage: stage, discoveries: [discovery], seen })).toMatchObject({
      kind: "chapter",
      key: "chapter:11",
    });
    seen.add("chapter:11");
    expect(nextStoryMoment({ story, currentStage: stage, discoveries: [discovery], seen })).toBeNull();
  });

  it("shows nothing for a story without missions, chapters or discoveries", () => {
    expect(
      nextStoryMoment({
        story: { title: "Plain", missionBrief: null, finalObjective: null },
        currentStage: { ...stage, chapterIntro: null },
        discoveries: [],
        seen: new Set(),
      })
    ).toBeNull();
  });
});
