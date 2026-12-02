export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

type State = {
  windowStartedAt: number;
  attempts: number;
  failures: number;
  blockedUntil: number;
};

export type JoinRateLimiterOptions = {
  maxAttemptsPerWindow?: number;
  windowMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
};

/**
 * Per-key admission control for public room joins. The Worker owns one
 * instance per isolate; Cloudflare's edge/WAF remains the global control.
 * Keys should include the client address and normalized room code.
 */
export class JoinRateLimiter {
  private readonly states = new Map<string, State>();
  private readonly maxAttemptsPerWindow: number;
  private readonly windowMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;

  constructor(options: JoinRateLimiterOptions = {}) {
    this.maxAttemptsPerWindow = options.maxAttemptsPerWindow ?? 10;
    this.windowMs = options.windowMs ?? 60_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  check(key: string): RateLimitDecision {
    const now = this.now();
    const state = this.states.get(key);
    if (!state || state.windowStartedAt + this.windowMs <= now) {
      this.states.set(key, { windowStartedAt: now, attempts: 0, failures: 0, blockedUntil: 0 });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (state.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: Math.ceil((state.blockedUntil - now) / 1000) };
    }
    if (state.attempts >= this.maxAttemptsPerWindow) {
      return { allowed: false, retryAfterSeconds: Math.ceil((state.windowStartedAt + this.windowMs - now) / 1000) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordAttempt(key: string): RateLimitDecision {
    const decision = this.check(key);
    if (!decision.allowed) return decision;
    const state = this.states.get(key)!;
    state.attempts += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(key: string): RateLimitDecision {
    const now = this.now();
    const state = this.states.get(key) ?? { windowStartedAt: now, attempts: 0, failures: 0, blockedUntil: 0 };
    state.failures += 1;
    const delay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.max(0, state.failures - 1));
    state.blockedUntil = now + delay;
    this.states.set(key, state);
    return { allowed: false, retryAfterSeconds: Math.ceil(delay / 1000) };
  }

  reset(key: string): void {
    this.states.delete(key);
  }

  size(): number {
    return this.states.size;
  }
}
