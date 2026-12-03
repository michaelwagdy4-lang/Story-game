import { describe, expect, it } from "vitest";
import { shouldPlayIntro } from "./intro";

const base = { native: true, search: "", playedThisLaunch: false, reducedMotion: false };

describe("shouldPlayIntro", () => {
  it("plays when the mobile app starts", () => {
    expect(shouldPlayIntro(base)).toBe(true);
  });
  it("plays once per launch", () => {
    expect(shouldPlayIntro({ ...base, playedThisLaunch: true })).toBe(false);
  });
  it("does not play on the website unless asked for", () => {
    expect(shouldPlayIntro({ ...base, native: false })).toBe(false);
    expect(shouldPlayIntro({ ...base, native: false, search: "?intro=1" })).toBe(true);
  });
  it("respects reduced motion", () => {
    expect(shouldPlayIntro({ ...base, reducedMotion: true })).toBe(false);
  });
});
