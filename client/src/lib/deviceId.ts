// A random id this browser keeps for itself, sent with every API request as
// `x-sq-device`. The Worker uses it to give each device its own request budget,
// so a whole group playing from one Wi-Fi network (one IP address) is not
// throttled as if it were one client. It identifies nothing about the person.

const STORAGE_KEY = "sq-device-id";
let cached: string | null = null;

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function deviceId(): string {
  if (cached) return cached;
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (stored && /^[A-Za-z0-9-]{8,64}$/.test(stored)) {
      cached = stored;
      return stored;
    }
    cached = randomId();
    globalThis.localStorage?.setItem(STORAGE_KEY, cached);
  } catch {
    // Private mode or storage blocked: an id for this page load is enough.
    cached = cached ?? randomId();
  }
  return cached;
}
