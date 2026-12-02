const PASSWORD_SCHEME = "pbkdf2-sha256";
const PASSWORD_VERSION = "v1";
export const ROOM_PASSWORD_ITERATIONS = 210_000;
const MIN_PASSWORD_ITERATIONS = 10_000;
const MAX_PASSWORD_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

const ROOM_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const ROOM_CODE_LENGTH = 6;

export type PasswordVerification = {
  valid: boolean;
  needsUpgrade: boolean;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function derivePasswordKey(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const saltBuffer = new Uint8Array(salt.length);
  saltBuffer.set(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBuffer, iterations },
    keyMaterial,
    KEY_BYTES * 8
  );
  return new Uint8Array(derived);
}

/** Stores a salted, versioned PBKDF2 hash. Passwords and hashes are never logged. */
export async function hashRoomPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await derivePasswordKey(password, salt, ROOM_PASSWORD_ITERATIONS);
  return [
    PASSWORD_SCHEME,
    PASSWORD_VERSION,
    String(ROOM_PASSWORD_ITERATIONS),
    bytesToBase64Url(salt),
    bytesToBase64Url(derived),
  ].join("$");
}

/**
 * Verifies current PBKDF2 records and the historical lowercase/uppercase
 * 64-character SHA-256 hex records. Legacy success is marked for lazy upgrade.
 * Malformed/unsupported records fail closed without attempting an unbounded KDF.
 */
export async function verifyRoomPassword(password: string, stored: string): Promise<PasswordVerification> {
  if (/^[a-fA-F0-9]{64}$/.test(stored)) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password)));
    const legacy = Uint8Array.from(stored.match(/.{2}/g) ?? [], pair => Number.parseInt(pair, 16));
    return { valid: constantTimeEqual(digest, legacy), needsUpgrade: true };
  }

  const parts = stored.split("$");
  if (parts.length !== 5 || parts[0] !== PASSWORD_SCHEME || parts[1] !== PASSWORD_VERSION) {
    return { valid: false, needsUpgrade: false };
  }
  const iterations = Number(parts[2]);
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < MIN_PASSWORD_ITERATIONS ||
    iterations > MAX_PASSWORD_ITERATIONS
  ) {
    return { valid: false, needsUpgrade: false };
  }
  const salt = base64UrlToBytes(parts[3]);
  const expected = base64UrlToBytes(parts[4]);
  if (!salt || salt.length !== SALT_BYTES || !expected || expected.length !== KEY_BYTES) {
    return { valid: false, needsUpgrade: false };
  }
  const actual = await derivePasswordKey(password, salt, iterations);
  return {
    valid: constantTimeEqual(actual, expected),
    needsUpgrade: iterations < ROOM_PASSWORD_ITERATIONS,
  };
}

export class RoomCodeCollisionError extends Error {
  constructor(message = "A room code collision occurred") {
    super(message);
    this.name = "RoomCodeCollisionError";
  }
}

type RandomFill = (bytes: Uint8Array) => Uint8Array;

/**
 * Generates a six-character base-36 room code with unbiased rejection sampling.
 * Bytes 252–255 are discarded because 252 is the largest multiple of 36 below 256.
 */
export function makeRoomCode(randomFill: RandomFill = bytes => crypto.getRandomValues(bytes)): string {
  let code = "";
  let batches = 0;
  while (code.length < ROOM_CODE_LENGTH) {
    if (batches >= 16) throw new Error("Cryptographic random source did not produce enough room-code characters");
    batches += 1;
    const bytes = randomFill(new Uint8Array(24));
    for (const byte of bytes) {
      if (byte >= 252) continue;
      code += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length];
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

/** Retries only on the room-code uniqueness conflict; other failures pass through. */
export async function createWithRoomCodeRetries<T>(
  create: (code: string) => Promise<T>,
  options: { attempts?: number; generateCode?: () => string } = {}
): Promise<{ code: string; value: T }> {
  const attempts = options.attempts ?? 5;
  const generateCode = options.generateCode ?? (() => makeRoomCode());
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 20) {
    throw new RangeError("Room-code retry attempts must be between 1 and 20");
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const code = generateCode();
    try {
      return { code, value: await create(code) };
    } catch (error) {
      if (!(error instanceof RoomCodeCollisionError)) throw error;
      if (attempt === attempts - 1) {
        throw new RoomCodeCollisionError("Could not allocate a unique room code after retries");
      }
    }
  }
  throw new RoomCodeCollisionError("Could not allocate a unique room code after retries");
}
