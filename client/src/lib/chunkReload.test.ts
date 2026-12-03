import { describe, expect, it, vi } from "vitest";
import { isChunkLoadError, reloadOnceForStaleChunk } from "./chunkReload";

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
}

describe("stale chunk recovery", () => {
  it("recognises the browsers' failed dynamic import messages", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/RoomStudio-abc.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/a.css"))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("reloads once, then lets the error through instead of looping", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let now = 1_000_000;
    const env = { storage, reload, now: () => now };

    expect(reloadOnceForStaleChunk(env)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    now += 5_000;
    expect(reloadOnceForStaleChunk(env)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // A later deploy, much later, may reload again.
    now += 60_000;
    expect(reloadOnceForStaleChunk(env)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("never reloads when session storage is unavailable", () => {
    const reload = vi.fn();
    expect(reloadOnceForStaleChunk({ storage: null, reload, now: () => 0 })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
