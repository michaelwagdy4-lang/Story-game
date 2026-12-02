import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

export const ROOM_PASSWORD_ITERATIONS = 210_000;
const SCHEME = "pbkdf2-sha256";
const VERSION = "v1";
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export type PasswordVerification = { valid: boolean; needsUpgrade: boolean };

function b64url(value: Buffer): string {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decode(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try { return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64"); } catch { return null; }
}
function equal(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

export function hashRoomPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES);
  const derived = pbkdf2Sync(password, salt, ROOM_PASSWORD_ITERATIONS, KEY_BYTES, "sha256");
  return [SCHEME, VERSION, ROOM_PASSWORD_ITERATIONS, b64url(salt), b64url(derived)].join("$");
}

export function verifyRoomPassword(password: string, stored: string): PasswordVerification {
  if (/^[a-fA-F0-9]{64}$/.test(stored)) {
    const legacy = Buffer.from(stored, "hex");
    return { valid: equal(createHash("sha256").update(password).digest(), legacy), needsUpgrade: true };
  }
  const parts = stored.split("$");
  if (parts.length !== 5 || parts[0] !== SCHEME || parts[1] !== VERSION) return { valid: false, needsUpgrade: false };
  const iterations = Number(parts[2]);
  const salt = decode(parts[3]);
  const expected = decode(parts[4]);
  if (!Number.isSafeInteger(iterations) || iterations < 10_000 || iterations > 600_000 || !salt || salt.length !== SALT_BYTES || !expected || expected.length !== KEY_BYTES) {
    return { valid: false, needsUpgrade: false };
  }
  const actual = pbkdf2Sync(password, salt, iterations, KEY_BYTES, "sha256");
  return { valid: equal(actual, expected), needsUpgrade: iterations < ROOM_PASSWORD_ITERATIONS };
}

export function makeRoomCode(random = randomBytes): string {
  let code = "";
  while (code.length < 6) {
    for (const byte of random(24)) {
      if (byte >= 252) continue;
      code += ALPHABET[byte % ALPHABET.length];
      if (code.length === 6) return code;
    }
  }
  return code;
}
