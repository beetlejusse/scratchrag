// Rate limiting: at most `max` requests per key (a visitor's IP) in any `windowMs`
// sliding window. RateLimiter is an interface so a shared store (e.g. Redis) can replace
// the in-memory version. Note: serverless platforms run several instances that do not
// share memory, so with MemoryRateLimiter each instance counts on its own.

export interface RateLimitResult {
  allowed: boolean;
  /** Requests still allowed in the current window. */
  remaining: number;
  /** When refused: ms until the oldest counted request leaves the window. 0 when allowed. */
  retryAfterMs: number;
}

export interface RateLimiter {
  /** Count one request for `key` and say whether it is allowed. */
  check(key: string): Promise<RateLimitResult>;
}

export interface MemoryRateLimiterOptions {
  max: number;
  windowMs: number;
  /** Clock, replaceable in tests. Default Date.now. */
  now?: () => number;
}

/** How often (in checks) to sweep out visitors who have gone quiet. */
const SWEEP_EVERY = 500;

/**
 * Sliding-window log kept in memory: for each key, the times of its recent requests.
 * A request is allowed when fewer than `max` of them fall inside the last `windowMs`.
 */
export class MemoryRateLimiter implements RateLimiter {
  private readonly requests = new Map<string, number[]>();
  private readonly now: () => number;
  private checks = 0;

  constructor(private readonly options: MemoryRateLimiterOptions) {
    this.now = options.now ?? Date.now;
  }

  async check(key: string): Promise<RateLimitResult> {
    const { max, windowMs } = this.options;
    const now = this.now();
    const recent = (this.requests.get(key) ?? []).filter((time) => time > now - windowMs);

    if (++this.checks % SWEEP_EVERY === 0) this.sweep(now);

    if (recent.length >= max) {
      this.requests.set(key, recent);
      const oldest = recent[0] ?? now;
      return { allowed: false, remaining: 0, retryAfterMs: oldest + windowMs - now };
    }
    recent.push(now);
    this.requests.set(key, recent);
    return { allowed: true, remaining: max - recent.length, retryAfterMs: 0 };
  }

  /** Number of keys currently remembered (for tests and monitoring). */
  get size(): number {
    return this.requests.size;
  }

  /** Forget keys whose every request has left the window, so memory cannot grow forever. */
  private sweep(now: number): void {
    for (const [key, times] of this.requests) {
      const newest = times.at(-1) ?? 0;
      if (newest <= now - this.options.windowMs) this.requests.delete(key);
    }
  }
}
