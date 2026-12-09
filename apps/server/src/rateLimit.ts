/** Token bucket: `burst` tokens, refilled at `perSecond`. */
export class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  constructor(
    private readonly burst: number,
    private readonly perSecond: number,
    now: number,
  ) {
    this.tokens = burst;
    this.updatedAt = now;
  }

  take(now: number): boolean {
    const elapsed = Math.max(0, now - this.updatedAt) / 1000;
    this.tokens = Math.min(this.burst, this.tokens + elapsed * this.perSecond);
    this.updatedAt = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Counts events in a sliding window; used to close abusive connections. */
export class WindowCounter {
  private stamps: number[] = [];

  constructor(private readonly windowMs: number) {}

  add(now: number): number {
    this.stamps = this.stamps.filter((stamp) => now - stamp < this.windowMs);
    this.stamps.push(now);
    return this.stamps.length;
  }
}

export interface BoundedBucketOptions {
  burst: number;
  perSecond: number;
  maxEntries: number;
  ttlMs: number;
}

/**
 * Per-key token bucket table with bounded size and TTL + LRU eviction (spec 014).
 * Never wipes active buckets all at once when new keys arrive.
 */
export class BoundedBucketMap {
  private readonly entries = new Map<string, { bucket: TokenBucket; lastSeen: number }>();

  constructor(private readonly options: BoundedBucketOptions) {}

  get size(): number {
    return this.entries.size;
  }

  take(key: string, now: number): boolean {
    const existing = this.entries.get(key);
    if (existing) {
      // Refresh LRU order: delete and re-insert at the newest end.
      this.entries.delete(key);
      if (now - existing.lastSeen >= this.options.ttlMs) {
        const fresh = new TokenBucket(this.options.burst, this.options.perSecond, now);
        this.entries.set(key, { bucket: fresh, lastSeen: now });
        return fresh.take(now);
      }
      existing.lastSeen = now;
      this.entries.set(key, existing);
      return existing.bucket.take(now);
    }

    this.evictExpired(now);
    while (this.entries.size >= this.options.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    const bucket = new TokenBucket(this.options.burst, this.options.perSecond, now);
    this.entries.set(key, { bucket, lastSeen: now });
    return bucket.take(now);
  }

  private evictExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.lastSeen < this.options.ttlMs) break;
      this.entries.delete(key);
    }
  }
}
