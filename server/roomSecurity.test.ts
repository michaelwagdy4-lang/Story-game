import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { hashRoomPassword, makeRoomCode, verifyRoomPassword } from "./roomSecurity";
import { verifyRoomPassword as verifyWorkerPassword } from "../worker/roomSecurity";

describe("Legacy/Worker room security compatibility", () => {
  it("creates hashes accepted by the Worker verifier", async () => {
    const hash = hashRoomPassword("correct horse battery staple");
    expect(hash.startsWith("pbkdf2-sha256$v1$210000$")).toBe(true);
    await expect(verifyWorkerPassword("correct horse battery staple", hash)).resolves.toEqual({ valid: true, needsUpgrade: false });
  });

  it("accepts Worker hashes in the Legacy verifier", async () => {
    const hash = await (await import("../worker/roomSecurity")).hashRoomPassword("same-password");
    expect(verifyRoomPassword("same-password", hash)).toEqual({ valid: true, needsUpgrade: false });
    expect(verifyRoomPassword("wrong-password", hash).valid).toBe(false);
  });

  it("upgrades historical unsalted SHA-256 without weakening new records", () => {
    const legacy = createHash("sha256").update("old-password").digest("hex");
    expect(verifyRoomPassword("old-password", legacy)).toEqual({ valid: true, needsUpgrade: true });
    expect(verifyRoomPassword("wrong-password", legacy).valid).toBe(false);
  });

  it("generates six-character cryptographic-compatible room codes", () => {
    const code = makeRoomCode(() => Buffer.alloc(24, 0));
    expect(code).toBe("AAAAAAAAAA".slice(0, 6));
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
  });
});
