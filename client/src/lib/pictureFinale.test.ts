import { describe, expect, it } from "vitest";
import type { JigsawPiece } from "@/lib/jigsaw";
import { finaleFor, type BoardPicture } from "./pictureFinale";

const piece = (id: number) => ({ id }) as JigsawPiece;
const picture = (stageId: number, discoveredIds: number[]): BoardPicture => ({
  stageId,
  imageUrl: `/stage-${stageId}.png`,
  blurredImageUrl: null,
  pieces: [piece(1), piece(2), piece(3)],
  discoveredIds,
});

describe("finaleFor", () => {
  it("shows the previous picture whole when the stage changes", () => {
    const finale = finaleFor(picture(1, [1, 2]), picture(2, []));
    expect(finale?.stageId).toBe(1);
    expect(finale?.discoveredIds).toEqual([1, 2, 3]);
  });

  it("shows it when the team has no stage left", () => {
    expect(finaleFor(picture(1, [1, 2]), null)?.discoveredIds).toEqual([1, 2, 3]);
  });

  it("does nothing within a stage, on the first snapshot, or without pieces", () => {
    expect(finaleFor(picture(1, [1]), picture(1, [1, 2]))).toBeNull();
    expect(finaleFor(null, picture(1, []))).toBeNull();
    expect(finaleFor({ ...picture(1, []), pieces: [] }, picture(2, []))).toBeNull();
  });
});
