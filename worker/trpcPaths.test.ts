import { describe, expect, it } from "vitest";
import { trpcPathNeedsUser } from "./trpcPaths";

describe("tRPC paths that skip resolving the user", () => {
  it("skips it for game calls, alone or batched", () => {
    expect(trpcPathNeedsUser("/api/trpc/game.state")).toBe(false);
    expect(trpcPathNeedsUser("/api/trpc/game.state,rooms.getLobby")).toBe(false);
    expect(trpcPathNeedsUser("/api/trpc/game.drawCard")).toBe(false);
    expect(trpcPathNeedsUser("/api/trpc/rooms.mySeat")).toBe(false);
  });

  it("keeps it whenever any call in the batch may need the user", () => {
    expect(trpcPathNeedsUser("/api/trpc/game.state,auth.me")).toBe(true);
    expect(trpcPathNeedsUser("/api/trpc/rooms.join")).toBe(true);
    expect(trpcPathNeedsUser("/api/trpc/rooms.reopen")).toBe(true);
    expect(trpcPathNeedsUser("/api/trpc/foundation.dashboard")).toBe(true);
    expect(trpcPathNeedsUser("/api/trpc/")).toBe(true);
    expect(trpcPathNeedsUser("/api/other")).toBe(true);
  });
});
