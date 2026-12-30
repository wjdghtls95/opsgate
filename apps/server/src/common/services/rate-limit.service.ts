import { Injectable } from "@nestjs/common";

export interface RateLimitBucket {
  failures: number;
  blockedUntil: number;
  windowStart: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSec: number;
}

export interface RateLimitOptions {
  maxAttempts?: number;
  windowMs?: number;
  blockMs?: number;
  maxBuckets?: number;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_BLOCK_MS = 15 * 60 * 1000;
const DEFAULT_MAX_BUCKETS = 10_000;

/**
 * In-memory brute-force rate limiter for login attempts (keyed by IP + email),
 * with bounded bucket storage and expired-entry sweeping to prevent memory DoS.
 */
@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private maxAttempts = DEFAULT_MAX_ATTEMPTS;
  private windowMs = DEFAULT_WINDOW_MS;
  private blockMs = DEFAULT_BLOCK_MS;
  private maxBuckets = DEFAULT_MAX_BUCKETS;

  static create(options: RateLimitOptions): RateLimitService {
    const service = new RateLimitService();
    service.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    service.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    service.blockMs = options.blockMs ?? DEFAULT_BLOCK_MS;
    service.maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;

    return service;
  }

  get bucketCount(): number {
    return this.buckets.size;
  }

  check(key: string, now = Date.now()): RateLimitCheckResult {
    const bucket = this.buckets.get(key);

    if (!bucket) {
      return { allowed: true, retryAfterSec: 0 };
    }

    if (bucket.blockedUntil > now) {
      const retryAfterSec = Math.ceil((bucket.blockedUntil - now) / 1000);
      return { allowed: false, retryAfterSec };
    }

    if (now - bucket.windowStart > this.windowMs) {
      this.buckets.delete(key);
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string, now = Date.now()): void {
    const existing = this.buckets.get(key);

    if (!existing || now - existing.windowStart > this.windowMs) {
      this.evictIfFull(now);
      this.buckets.set(key, { failures: 1, blockedUntil: 0, windowStart: now });
      return;
    }

    existing.failures += 1;

    if (existing.failures >= this.maxAttempts) {
      existing.blockedUntil = now + this.blockMs;
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  clearAll(): void {
    this.buckets.clear();
  }

  private evictIfFull(now: number): void {
    if (this.buckets.size < this.maxBuckets) {
      return;
    }

    for (const [entryKey, bucket] of this.buckets.entries()) {
      const isExpired = bucket.blockedUntil <= now && now - bucket.windowStart > this.windowMs;

      if (isExpired) {
        this.buckets.delete(entryKey);
      }
    }

    while (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;

      if (oldestKey === undefined) {
        break;
      }

      this.buckets.delete(oldestKey);
    }
  }
}
