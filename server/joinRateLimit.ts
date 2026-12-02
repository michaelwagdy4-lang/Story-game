type State = { windowStartedAt: number; attempts: number; failures: number; blockedUntil: number };

export class JoinRateLimiter {
  private readonly states = new Map<string, State>();
  constructor(
    private readonly maxAttempts = 10,
    private readonly windowMs = 60_000,
    private readonly baseBackoffMs = 1_000,
    private readonly maxBackoffMs = 30_000,
    private readonly now = () => Date.now(),
  ) {}
  private state(key: string): State {
    const now = this.now();
    const current = this.states.get(key);
    if (!current || current.windowStartedAt + this.windowMs <= now) {
      const fresh = { windowStartedAt: now, attempts: 0, failures: 0, blockedUntil: 0 };
      this.states.set(key, fresh);
      return fresh;
    }
    return current;
  }
  admit(key: string): number {
    const state = this.state(key);
    const now = this.now();
    if (state.blockedUntil > now) return Math.ceil((state.blockedUntil - now) / 1000);
    if (state.attempts >= this.maxAttempts) return Math.ceil((state.windowStartedAt + this.windowMs - now) / 1000);
    state.attempts += 1;
    return 0;
  }
  failure(key: string): void {
    const state = this.state(key);
    state.failures += 1;
    state.blockedUntil = this.now() + Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (state.failures - 1));
  }
  reset(key: string): void { this.states.delete(key); }
}
