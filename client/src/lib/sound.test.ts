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

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { nextTake, SOUND_FILES } from "./sound";

describe("recorded sounds", () => {
  const folder = path.resolve(__dirname, "../../public/sounds");
  const files = [...new Set(Object.values(SOUND_FILES).flatMap(entry => entry.files))];

  it("ships every recording a cue names, and lists each in the licence file", () => {
    const licence = readFileSync(path.join(folder, "LICENSE.md"), "utf8");
    expect(licence).toContain("CC0");
    for (const file of files) {
      expect(existsSync(path.join(folder, `${file}.mp3`)), file).toBe(true);
      expect(licence, file).toContain(`${file}.mp3`);
    }
  });

  it("keeps the recordings small enough for phones", () => {
    const total = files.reduce((sum, file) => sum + readFileSync(path.join(folder, `${file}.mp3`)).length, 0);
    expect(total).toBeLessThan(150_000);
  });

  it("rotates draw takes without repeating one twice in a row", () => {
    let take = -1;
    const played: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      take = nextTake(3, take);
      played.push(take);
    }
    expect(played).toEqual([0, 1, 2, 0, 1, 2]);
    expect(nextTake(1, 0)).toBe(0);
  });

  it("keeps interface tones quieter than the card recordings in the mix", () => {
    expect(SOUND_FILES.correct.gain).toBeLessThan(SOUND_FILES.draw.gain);
    expect(SOUND_FILES.wrong.gain).toBeLessThan(SOUND_FILES.draw.gain);
  });
});
