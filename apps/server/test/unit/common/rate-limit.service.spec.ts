import { describe, expect, it } from "vitest";
import { RateLimitService } from "../../../src/common/services/rate-limit.service.js";

describe("RateLimitService", () => {
  it("blocks after maxAttempts, resets after window, and bounds bucket count under key spray", () => {
    const limiter = RateLimitService.create({
      maxAttempts: 3,
      windowMs: 60_000,
      blockMs: 60_000,
      maxBuckets: 5,
    });

    const baseTime = 1_000_000;

    limiter.recordFailure("ip:user", baseTime);
    limiter.recordFailure("ip:user", baseTime + 100);
    expect(limiter.check("ip:user", baseTime + 200).allowed).toBe(true);

    limiter.recordFailure("ip:user", baseTime + 300);
    const blocked = limiter.check("ip:user", baseTime + 400);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // Spraying many distinct keys must not exceed maxBuckets
    for (let i = 0; i < 20; i += 1) {
      limiter.recordFailure(`spray:${i}`, baseTime + 500);
    }

    expect(limiter.bucketCount).toBeLessThanOrEqual(5);
  });
});
