// A short-lived, per-isolate memo for content that does not change during a
// game (the story with its stages and cards, the card categories). game.state
// runs on every move of every player; re-reading the whole story each time was
// one of its slowest sequential steps. An entry lives a few seconds, so an
// author's edit still reaches players almost at once, and a failed read is
// never kept.

export const CONTENT_CACHE_TTL_MS = 5_000;
const MAX_ENTRIES = 200;

type Entry<T> = { at: number; value: Promise<T> };

export class ContentCache {
  private entries = new Map<string, Entry<unknown>>();

  constructor(private readonly ttlMs = CONTENT_CACHE_TTL_MS, private readonly now: () => number = Date.now) {}

  get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const current = this.now();
    const hit = this.entries.get(key) as Entry<T> | undefined;
    if (hit && current - hit.at < this.ttlMs) return hit.value;
    const value = load();
    this.entries.set(key, { at: current, value });
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    // Never remember a failure: the next call reads again.
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    return value;
  }

  clear() {
    this.entries.clear();
  }
}

export const contentCache = new ContentCache();
