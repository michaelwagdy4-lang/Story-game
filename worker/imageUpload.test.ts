import { describe, expect, it } from "vitest";
import { decodeBase64, matchesImageSignature } from "./router";

describe("image upload helpers", () => {
  it("decodes base64 to the original bytes", () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256);
    expect(decodeBase64(Buffer.from(bytes).toString("base64"))).toEqual(bytes);
  });

  it("recognises each supported image signature and nothing else", () => {
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
    expect(matchesImageSignature(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg")).toBe(true);
    expect(matchesImageSignature(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), "image/gif")).toBe(true);
    expect(matchesImageSignature(webp, "image/webp")).toBe(true);
    expect(matchesImageSignature(webp, "image/png")).toBe(false);
    expect(matchesImageSignature(new TextEncoder().encode("<!DOCTYPE html>"), "image/jpeg")).toBe(false);
  });
});
