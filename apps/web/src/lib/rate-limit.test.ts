import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
  createLocalSlidingWindowLimiter,
  rateLimit,
  resetRateLimitForTests,
} from './rate-limit';

describe('rateLimit', () => {
  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRateLimitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('enforces a bounded local sliding window when Upstash is not configured', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t0 = 1_700_000_000_000;

    for (let i = 0; i < RATE_LIMIT_MAX_REQUESTS; i++) {
      const result = await rateLimit('203.0.113.10', t0 + i);
      expect(result).toEqual({
        success: true,
        limit: RATE_LIMIT_MAX_REQUESTS,
        remaining: RATE_LIMIT_MAX_REQUESTS - (i + 1),
        reset: t0 + RATE_LIMIT_WINDOW_MS,
      });
    }

    // The 101st request inside the window is rejected.
    const blocked = await rateLimit('203.0.113.10', t0 + RATE_LIMIT_MAX_REQUESTS);
    expect(blocked).toEqual({
      success: false,
      limit: RATE_LIMIT_MAX_REQUESTS,
      remaining: 0,
      reset: t0 + RATE_LIMIT_WINDOW_MS,
    });

    // Another IP still has its own independent window.
    const otherIp = await rateLimit('203.0.113.11', t0 + RATE_LIMIT_MAX_REQUESTS);
    expect(otherIp.success).toBe(true);
    expect(otherIp.remaining).toBe(RATE_LIMIT_MAX_REQUESTS - 1);

    // Once the window elapses, requests are allowed again.
    const afterWindow = await rateLimit('203.0.113.10', t0 + RATE_LIMIT_WINDOW_MS + 1);
    expect(afterWindow.success).toBe(true);
    expect(afterWindow.limit).toBe(RATE_LIMIT_MAX_REQUESTS);

    // Missing configuration warning is logged once, not on every request.
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain('UPSTASH_REDIS_REST_URL');
  });

  test('bounds tracked clients in the local sliding window fallback', () => {
    const local = createLocalSlidingWindowLimiter({
      maxRequests: 2,
      windowMs: 10_000,
      maxTrackedClients: 3,
    });
    const t0 = 1_700_000_000_000;

    local.limit('ip-1', t0);
    local.limit('ip-2', t0 + 1);
    local.limit('ip-3', t0 + 2);
    expect(local.size()).toBe(3);

    local.limit('ip-4', t0 + 3);
    expect(local.size()).toBe(3);

    // Expired entries are swept out when time advances past the window.
    local.limit('ip-5', t0 + 20_000);
    expect(local.size()).toBe(1);
  });
});
