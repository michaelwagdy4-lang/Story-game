import { describe, expect, it } from "vitest";
import { avatarLook } from "./PlayerAvatar";
import { avatarFromSeed, decodeAvatar, encodeAvatar } from "@shared/avatar";

describe("avatarLook", () => {
  it("is deterministic for a seed", () => {
    expect(avatarLook(42)).toEqual(avatarLook(42));
    expect(avatarLook("Teal Player")).toEqual(avatarLook("Teal Player"));
  });

  it("always resolves every trait for a wide range of seeds", () => {
    for (let seed = 0; seed < 5000; seed += 1) {
      const look = avatarLook(seed);
      for (const value of Object.values(look)) expect(value).toBeTruthy();
      expect(look.backdrop).toHaveLength(2);
    }
  });

  it("gives different players visibly different characters", () => {
    const looks = new Set(Array.from({ length: 40 }, (_, seed) => JSON.stringify(avatarLook(seed + 1))));
    expect(looks.size).toBeGreaterThan(30);
  });

  it("draws the chosen avatar instead of the seeded one", () => {
    const chosen = { skin: 4, hair: 5, backdrop: 3, headwear: 5, eyes: 2, extra: 3 };
    const look = avatarLook(1, encodeAvatar(chosen));
    expect(look.headwear).toBe("crown");
    expect(look.extra).toBe("star");
  });

  it("falls back to the seeded avatar for an invalid key", () => {
    expect(avatarLook(7, "v1.999999")).toEqual(avatarLook(7));
    expect(avatarLook(7, "<script>")).toEqual(avatarLook(7));
  });
});

describe("avatar keys", () => {
  it("round-trips every seeded look", () => {
    for (let seed = 0; seed < 500; seed += 1) {
      const look = avatarFromSeed(seed);
      expect(decodeAvatar(encodeAvatar(look))).toEqual(look);
    }
  });

  it("rejects out-of-range and malformed keys", () => {
    for (const key of ["v1.500000", "v1.060000", "v1.006000", "v1.000800", "v1.000030", "v1.000004", "v2.000000", "v1.00000", "v1.0000000", "", null]) {
      expect(decodeAvatar(key)).toBeNull();
    }
    expect(decodeAvatar("v1.453723")).not.toBeNull();
  });
});
