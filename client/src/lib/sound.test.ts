import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND_SETTINGS, parseSoundSettings } from "./sound";
import { visibleDeckLayers } from "@/components/game/CardDeck";

describe("sound settings", () => {
  it("falls back to defaults for missing or malformed values", () => {
    expect(parseSoundSettings(null)).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(parseSoundSettings("not json")).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(parseSoundSettings('{"enabled":"yes","volume":"loud"}')).toEqual(DEFAULT_SOUND_SETTINGS);
  });

  it("keeps a valid choice and clamps the volume", () => {
    expect(parseSoundSettings('{"enabled":false,"volume":0.3}')).toEqual({ enabled: false, volume: 0.3 });
    expect(parseSoundSettings('{"enabled":true,"volume":7}').volume).toBe(1);
    expect(parseSoundSettings('{"enabled":true,"volume":-2}').volume).toBe(0);
  });
});

describe("deck layers", () => {
  it("draws no layers for an empty deck and caps the stack height", () => {
    expect(visibleDeckLayers(0)).toBe(0);
    expect(visibleDeckLayers(-3)).toBe(0);
    expect(visibleDeckLayers(1)).toBe(1);
    expect(visibleDeckLayers(9)).toBe(3);
    expect(visibleDeckLayers(500)).toBe(6);
  });
});
