import { describe, expect, it } from "vitest";
import { avatarLook } from "./PlayerAvatar";

describe("avatarLook", () => {
  it("is deterministic for a seed", () => {
    expect(avatarLook(42)).toEqual(avatarLook(42));
    expect(avatarLook("Teal Player")).toEqual(avatarLook("Teal Player"));
  });

  it("always resolves every trait for a wide range of seeds", () => {
    for (let seed = 0; seed < 5000; seed += 1) {
      const look = avatarLook(seed);
      expect(look.skin).toBeTruthy();
      expect(look.hair).toBeTruthy();
      expect(look.backdrop).toHaveLength(2);
      expect(look.headwear).toBeTruthy();
      expect(look.eyes).toBeTruthy();
      expect(look.extra).toBeTruthy();
    }
  });

  it("gives different players visibly different characters", () => {
    const looks = new Set(Array.from({ length: 40 }, (_, seed) => JSON.stringify(avatarLook(seed + 1))));
    expect(looks.size).toBeGreaterThan(30);
  });
});
