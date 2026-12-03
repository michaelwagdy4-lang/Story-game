import { describe, expect, it } from "vitest";
import { isNonJsonServerError, targetSize } from "./imagePrepare";

describe("image preparation", () => {
  it("scales the longest side down to the limit and keeps the aspect ratio", () => {
    expect(targetSize(4000, 3000)).toEqual({ width: 2560, height: 1920 });
    expect(targetSize(3024, 4032)).toEqual({ width: 1920, height: 2560 });
    expect(targetSize(1200, 800)).toEqual({ width: 1200, height: 800 });
  });

  it("recognises the HTML error page the platform returns instead of JSON", () => {
    expect(isNonJsonServerError(new Error(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`))).toBe(true);
    expect(isNonJsonServerError(new Error("Room not found"))).toBe(false);
  });
});
