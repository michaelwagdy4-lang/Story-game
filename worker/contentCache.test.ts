import { describe, expect, it } from "vitest";
import { ContentCache } from "./contentCache";

describe("content cache", () => {
  it("reuses a read within its lifetime and reads again after it", async () => {
    let now = 0;
    let reads = 0;
    const cache = new ContentCache(1000, () => now);
    const load = async () => ++reads;
    expect(await cache.get("story:1", load)).toBe(1);
    now = 999;
    expect(await cache.get("story:1", load)).toBe(1);
    now = 1000;
    expect(await cache.get("story:1", load)).toBe(2);
  });

  it("keeps entries apart by key", async () => {
    const cache = new ContentCache(1000, () => 0);
    expect(await cache.get("a", async () => "A")).toBe("A");
    expect(await cache.get("b", async () => "B")).toBe("B");
  });

  it("never keeps a failed read", async () => {
    let fail = true;
    const cache = new ContentCache(60_000, () => 0);
    const load = async () => {
      if (fail) throw new Error("down");
      return "ok";
    };
    await expect(cache.get("k", load)).rejects.toThrow("down");
    await Promise.resolve();
    fail = false;
    expect(await cache.get("k", load)).toBe("ok");
  });
});
