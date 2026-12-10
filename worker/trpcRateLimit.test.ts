// Request limits for a group on one Wi-Fi network (one IP address).
import { describe, expect, it } from "vitest";
import { TRPC_LIMITS, trpcRateLimit } from "./index";

let ipCounter = 0;
const freshIp = () => `198.51.100.${++ipCounter}`;
const request = (ip: string, device: string | null, method = "GET") =>
  new Request("https://example.test/api/trpc/game.state", {
    method,
    headers: { "cf-connecting-ip": ip, ...(device ? { "x-sq-device": device } : {}) },
  });

function spend(ip: string, device: string | null, times: number, method = "GET") {
  let last = { allowed: true, retryAfter: 0 };
  for (let index = 0; index < times; index += 1) last = trpcRateLimit(request(ip, device, method));
  return last;
}

describe("tRPC request limits", () => {
  it("gives every device on one IP its own budget, so a room on one Wi-Fi is not throttled", () => {
    const ip = freshIp();
    for (let player = 0; player < 30; player += 1) {
      expect(spend(ip, `device-${player}-abcdef`, 500).allowed).toBe(true);
      expect(spend(ip, `device-${player}-abcdef`, 100, "POST").allowed).toBe(true);
    }
  });

  it("still limits one device that floods", () => {
    const ip = freshIp();
    expect(spend(ip, "flooding-device-1", TRPC_LIMITS.device.write, "POST").allowed).toBe(true);
    expect(trpcRateLimit(request(ip, "flooding-device-1", "POST")).allowed).toBe(false);
    // Another device on the same network is unaffected.
    expect(trpcRateLimit(request(ip, "quiet-device-22", "POST")).allowed).toBe(true);
  });

  it("caps a whole IP, so rotating device ids does not lift the limit", () => {
    const ip = freshIp();
    let allowed = 0;
    for (let index = 0; index < TRPC_LIMITS.ip.write + 50; index += 1) {
      if (trpcRateLimit(request(ip, `rotating-${index}-abcdef`, "POST")).allowed) allowed += 1;
    }
    expect(allowed).toBe(TRPC_LIMITS.ip.write);
  });

  it("holds requests without a device id to one device's budget per IP, as before", () => {
    const ip = freshIp();
    expect(spend(ip, null, TRPC_LIMITS.device.write, "POST").allowed).toBe(true);
    expect(trpcRateLimit(request(ip, null, "POST")).allowed).toBe(false);
  });

  it("ignores a malformed device id", () => {
    const ip = freshIp();
    spend(ip, "bad id with spaces!", TRPC_LIMITS.device.write, "POST");
    expect(trpcRateLimit(request(ip, "x", "POST")).allowed).toBe(false);
  });
});
