import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createWithRoomCodeRetries,
  hashRoomPassword,
  makeRoomCode,
  RoomCodeCollisionError,
  ROOM_PASSWORD_ITERATIONS,
  verifyRoomPassword,
} from "./roomSecurity";

describe("room password hashing", () => {
  it("stores a versioned PBKDF2 hash with a unique salt and verifies it", async () => {
    const first = await hashRoomPassword("puzzle-secret");
    const second = await hashRoomPassword("puzzle-secret");

    expect(first).toMatch(/^pbkdf2-sha256\$v1\$210000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(await verifyRoomPassword("puzzle-secret", first)).toEqual({ valid: true, needsUpgrade: false });
    expect(await verifyRoomPassword("wrong-secret", first)).toEqual({ valid: false, needsUpgrade: false });
    expect(ROOM_PASSWORD_ITERATIONS).toBe(210_000);
  });

  it("verifies the historical SHA-256 format and marks it for lazy upgrade", async () => {
    const legacy = createHash("sha256").update("old-room-password").digest("hex");
    expect(await verifyRoomPassword("old-room-password", legacy)).toEqual({ valid: true, needsUpgrade: true });
    expect(await verifyRoomPassword("not-the-password", legacy)).toEqual({ valid: false, needsUpgrade: true });
  });

  it.each([
    "",
    "pbkdf2-sha256$v2$210000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2-sha256$v1$999999999999$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2-sha256$v1$210000$bad-salt$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "pbkdf2-sha256$v1$210000$AAAAAAAAAAAAAAAAAAAAAA$short",
    "z".repeat(64),
  ])("rejects malformed or unsupported stored hash %s", async stored => {
    await expect(verifyRoomPassword("anything", stored)).resolves.toEqual({ valid: false, needsUpgrade: false });
  });
});

describe("cryptographic room codes", () => {
  it("keeps the six-character uppercase base-36 format and rejects biased bytes", () => {
    const code = makeRoomCode(bytes => {
      bytes.set([252, 255, 0, 1, 2, 3, 4, 5]);
      return bytes;
    });
    expect(code).toBe("ABCDEF");
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
  });

  it("retries room-code uniqueness conflicts and succeeds with a later code", async () => {
    const codes = ["AAAAAA", "AAAAAA", "B2C3D4"];
    const tried: string[] = [];
    const result = await createWithRoomCodeRetries(
      async code => {
        tried.push(code);
        if (tried.length < 3) throw new RoomCodeCollisionError();
        return { id: 9 };
      },
      { generateCode: () => codes.shift() ?? "E5F6G7" }
    );

    expect(tried).toEqual(["AAAAAA", "AAAAAA", "B2C3D4"]);
    expect(result).toEqual({ code: "B2C3D4", value: { id: 9 } });
  });

  it("stops after the configured retry limit and does not retry unrelated errors", async () => {
    let attempts = 0;
    await expect(
      createWithRoomCodeRetries(
        async () => {
          attempts += 1;
          throw new RoomCodeCollisionError();
        },
        { attempts: 2, generateCode: () => "AAAAAA" }
      )
    ).rejects.toThrow("Could not allocate a unique room code after retries");
    expect(attempts).toBe(2);

    attempts = 0;
    await expect(
      createWithRoomCodeRetries(async () => {
        attempts += 1;
        throw new Error("database unavailable");
      })
    ).rejects.toThrow("database unavailable");
    expect(attempts).toBe(1);
  });
});
