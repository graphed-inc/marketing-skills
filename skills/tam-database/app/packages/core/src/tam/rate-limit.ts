// In-memory token buckets for the read API (/api/v1/*), one per key and kind. Per process: with several web
// replicas each holds its own buckets, so the real ceiling is the limit times the replica count.

export type Limit = { capacity: number; perMs: number }; // `capacity` requests, refilled evenly over `perMs`

export const API_LIMITS = {
  read: { capacity: 60, perMs: 60_000 }, // 60 requests a minute
  export: { capacity: 10, perMs: 3_600_000 }, // 10 CSV exports an hour (on top of the read limit)
} satisfies Record<string, Limit>;

type Bucket = { tokens: number; at: number };

export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  constructor(private readonly now: () => number = Date.now, private readonly maxKeys = 10_000) {}

  /** Takes one token. ok false → retryAfterSec until the next token. */
  take(key: string, limit: Limit): { ok: boolean; retryAfterSec: number } {
    const t = this.now();
    const rate = limit.capacity / limit.perMs; // tokens per ms
    const b = this.buckets.get(key) ?? { tokens: limit.capacity, at: t };
    b.tokens = Math.min(limit.capacity, b.tokens + (t - b.at) * rate);
    b.at = t;
    this.buckets.delete(key); // re-insert so the Map keeps least-recently-used first
    if (this.buckets.size >= this.maxKeys) this.buckets.delete(this.buckets.keys().next().value as string);
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true, retryAfterSec: 0 };
    }
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000)) };
  }
}
