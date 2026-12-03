/**
 * ELIORA avatar traits, shared by the browser (drawing, picker) and the Worker
 * (validation). An avatar the player chose is stored as a short key:
 *
 *   "v1." + six digits = skin, hair colour, backdrop, headwear, eyes, extra
 *
 * e.g. "v1.214021". The key is validated against these tables on the server,
 * so the database can only ever hold a drawable avatar.
 */

export const AVATAR_SKIN = ["#f8d5b8", "#eebd94", "#d69a6c", "#a96c43", "#7a4a2a"] as const;
export const AVATAR_HAIR = ["#2b1d14", "#5b3416", "#c9772d", "#f2c14e", "#7c5cff", "#e8558a"] as const;
export const AVATAR_BACKDROP = [
  ["#3b2a8f", "#7c5cff"],
  ["#0f5f73", "#2fd3c8"],
  ["#7a2e57", "#ff7aa8"],
  ["#7a4a12", "#ffc94d"],
  ["#1f3f8f", "#4fa3ff"],
  ["#3e6b1f", "#8be36a"],
] as const;
export const AVATAR_HEADWEAR = ["short", "puffs", "spiky", "cap", "beanie", "crown", "bob", "explorer"] as const;
export const AVATAR_EYES = ["round", "happy", "wink"] as const;
export const AVATAR_EXTRAS = ["none", "cheeks", "glasses", "star"] as const;

export type AvatarLook = {
  skin: number;
  hair: number;
  backdrop: number;
  headwear: number;
  eyes: number;
  extra: number;
};

const TRAIT_ORDER = ["skin", "hair", "backdrop", "headwear", "eyes", "extra"] as const;
const TRAIT_SIZES: Record<(typeof TRAIT_ORDER)[number], number> = {
  skin: AVATAR_SKIN.length,
  hair: AVATAR_HAIR.length,
  backdrop: AVATAR_BACKDROP.length,
  headwear: AVATAR_HEADWEAR.length,
  eyes: AVATAR_EYES.length,
  extra: AVATAR_EXTRAS.length,
};

export const AVATAR_KEY_PATTERN = /^v1\.[0-9]{6}$/;
export const AVATAR_KEY_MAX_LENGTH = 16;

export function encodeAvatar(look: AvatarLook): string {
  return `v1.${TRAIT_ORDER.map(trait => look[trait]).join("")}`;
}

/** Returns the look for a valid key, or null for anything else. */
export function decodeAvatar(key: string | null | undefined): AvatarLook | null {
  if (typeof key !== "string" || !AVATAR_KEY_PATTERN.test(key)) return null;
  const digits = key.slice(3).split("").map(Number);
  const look = {} as AvatarLook;
  for (const [index, trait] of TRAIT_ORDER.entries()) {
    if (digits[index] >= TRAIT_SIZES[trait]) return null;
    look[trait] = digits[index];
  }
  return look;
}

export function isValidAvatarKey(key: unknown): key is string {
  return typeof key === "string" && decodeAvatar(key) !== null;
}

function hash(seed: string | number) {
  const text = String(seed);
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/** The default look for a player who has not chosen one: stable per seed. */
export function avatarFromSeed(seed: string | number): AvatarLook {
  let value = hash(seed);
  const look = {} as AvatarLook;
  for (const trait of TRAIT_ORDER) {
    const size = TRAIT_SIZES[trait];
    look[trait] = value % size;
    value = (Math.floor(value / size) ^ hash(value)) >>> 0;
  }
  return look;
}

export const AVATAR_TRAIT_SIZES = TRAIT_SIZES;
