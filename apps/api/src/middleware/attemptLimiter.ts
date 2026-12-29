/**
 * Counts failed attempts per key (an address, a user name) in a fixed window
 * and refuses further tries once the limit is reached. Successful attempts
 * cost nothing. Kept in memory: a restart forgets, which is acceptable for a
 * brake on guessing, not an account lock.
 */
export class AttemptLimiter {
  private readonly failures = new Map<string, { count: number; since: number }>();

  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxKeys = 10_000, private readonly now = () => Date.now()) {}

  private entry(key: string) {
    const entry = this.failures.get(key);
    if (entry && this.now() - entry.since > this.windowMs) { this.failures.delete(key); return undefined; }
    return entry;
  }

  blocked(...keys: string[]): boolean { return keys.some((key) => (this.entry(key)?.count || 0) >= this.limit); }

  /** Seconds until the oldest of these keys may try again. */
  retryAfter(...keys: string[]): number {
    const waits = keys.map((key) => this.entry(key)).filter(Boolean).map((entry) => entry!.since + this.windowMs - this.now());
    return Math.max(1, Math.ceil(Math.max(0, ...waits) / 1000));
  }

  fail(...keys: string[]) {
    if (this.failures.size >= this.maxKeys) {
      for (const [key, entry] of this.failures) if (this.now() - entry.since > this.windowMs) this.failures.delete(key);
      if (this.failures.size >= this.maxKeys) this.failures.delete(this.failures.keys().next().value!);
    }
    for (const key of keys) {
      const entry = this.entry(key);
      if (entry) entry.count += 1; else this.failures.set(key, { count: 1, since: this.now() });
    }
  }

  reset(...keys: string[]) { for (const key of keys) this.failures.delete(key); }
}
