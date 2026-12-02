import { describe, expect, it } from "vitest";
import { JoinRateLimiter } from "./joinRateLimit";

describe("JoinRateLimiter", () => {
  it("enforces a per-key attempt window", () => {
    let now = 0;
    const limiter = new JoinRateLimiter({ maxAttemptsPerWindow: 2, windowMs: 1000, now: () => now });
    expect(limiter.recordAttempt("ip:room").allowed).toBe(true);
    expect(limiter.recordAttempt("ip:room").allowed).toBe(true);
    expect(limiter.recordAttempt("ip:room")).toEqual({ allowed: false, retryAfterSeconds: 1 });
    now = 1001;
    expect(limiter.recordAttempt("ip:room").allowed).toBe(true);
  });

  it("applies exponential backoff and caps it", () => {
    let now = 0;
    const limiter = new JoinRateLimiter({ baseBackoffMs: 1000, maxBackoffMs: 4000, now: () => now });
    expect(limiter.recordFailure("ip:room").retryAfterSeconds).toBe(1);
    now = 1000;
    expect(limiter.recordFailure("ip:room").retryAfterSeconds).toBe(2);
    now = 3000;
    expect(limiter.recordFailure("ip:room").retryAfterSeconds).toBe(4);
    now = 7000;
    expect(limiter.recordFailure("ip:room").retryAfterSeconds).toBe(4);
    expect(limiter.check("ip:room").allowed).toBe(false);
  });

  it("isolates rooms and clears a successful session", () => {
    const limiter = new JoinRateLimiter({ baseBackoffMs: 10_000 });
    limiter.recordAttempt("ip:A");
    limiter.recordFailure("ip:A");
    expect(limiter.check("ip:B").allowed).toBe(true);
    limiter.reset("ip:A");
    expect(limiter.check("ip:A").allowed).toBe(true);
  });
});
