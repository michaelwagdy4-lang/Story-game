// The seat this device holds in a game, remembered so a player who refreshed,
// closed the tab or relaunched the mobile app comes straight back to it. Only
// the room code and player id are kept; the guest session (the device's key)
// stays where it already lives, and the server checks it on every call.

export const SEAT_STORAGE_KEY = "eliora:last-seat";
/** A seat older than this is forgotten: the game is long over. */
export const SEAT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export type RememberedSeat = { code: string; playerId: number; savedAt: number };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function rememberSeat(code: string, playerId: number, now = Date.now()) {
  if (!code || !playerId) return;
  try {
    storage()?.setItem(SEAT_STORAGE_KEY, JSON.stringify({ code: code.toUpperCase(), playerId, savedAt: now }));
  } catch {
    // Blocked storage: resuming falls back to the join link.
  }
}

export function forgetSeat() {
  try {
    storage()?.removeItem(SEAT_STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

export function parseSeat(raw: string | null, now = Date.now()): RememberedSeat | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RememberedSeat>;
    if (typeof value.code !== "string" || !/^[A-Z0-9]{4,16}$/.test(value.code)) return null;
    if (typeof value.playerId !== "number" || !Number.isInteger(value.playerId) || value.playerId <= 0) return null;
    if (typeof value.savedAt !== "number" || now - value.savedAt > SEAT_MAX_AGE_MS || value.savedAt > now + 60_000) {
      return null;
    }
    return { code: value.code, playerId: value.playerId, savedAt: value.savedAt };
  } catch {
    return null;
  }
}

export function recallSeat(now = Date.now()): RememberedSeat | null {
  try {
    return parseSeat(storage()?.getItem(SEAT_STORAGE_KEY) ?? null, now);
  } catch {
    return null;
  }
}

/** Room statuses in which a seat is worth returning to. */
export const RESUMABLE_ROOM_STATUSES = ["open", "lobby", "countdown", "active", "paused"] as const;

/** Where a player with a seat belongs: the game once it started, else the lobby. */
export function seatDestination(code: string, playerId: number, roomStatus: string) {
  return ["countdown", "active", "paused"].includes(roomStatus) ? `/play/${code}/${playerId}` : `/join/${code}`;
}
