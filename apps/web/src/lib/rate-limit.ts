import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

export const RATE_LIMIT_MAX_REQUESTS = 100;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_TRACKED_CLIENTS = 10_000;

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

export interface LocalSlidingWindowLimiter {
  limit(identifier: string, now?: number): RateLimitResult;
  reset(): void;
  size(): number;
}

/**
 * Bounded process-local sliding-window limiter used when Upstash Redis is not
 * configured (or unreachable). Shared fallback structure so callers never fail
 * open with an unbounded limit.
 */
export function createLocalSlidingWindowLimiter(options: {
  maxRequests: number;
  windowMs: number;
  maxTrackedClients?: number;
}): LocalSlidingWindowLimiter {
  const { maxRequests, windowMs, maxTrackedClients = MAX_TRACKED_CLIENTS } = options;
  const localHits = new Map<string, number[]>();

  return {
    limit(identifier: string, now = Date.now()): RateLimitResult {
      const windowStart = now - windowMs;

      // Sweep keys whose most recent hit has fallen out of the window. Keys are
      // re-inserted on every allowed hit so iteration stops at the first live key.
      for (const [tracked, timestamps] of localHits) {
        const newest = timestamps.length > 0 ? timestamps[timestamps.length - 1]! : 0;
        if (newest <= windowStart) {
          localHits.delete(tracked);
        } else {
          break;
        }
      }

      const hits = (localHits.get(identifier) ?? []).filter((timestamp) => timestamp > windowStart);
      if (hits.length >= maxRequests) {
        if (hits.length === 0) {
          localHits.delete(identifier);
        } else {
          localHits.set(identifier, hits);
        }
        const reset = (hits[0] ?? now) + windowMs;
        return { success: false, limit: maxRequests, remaining: 0, reset };
      }

      hits.push(now);

      // Bound the map: evict the least recently active client before inserting a new one.
      if (!localHits.has(identifier) && localHits.size >= maxTrackedClients) {
        const oldestKey = localHits.keys().next().value;
        if (oldestKey !== undefined) localHits.delete(oldestKey);
      }

      // Re-insert so the map stays ordered by each key's most recent hit.
      localHits.delete(identifier);
      localHits.set(identifier, hits);

      return {
        success: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - hits.length),
        reset: hits[0]! + windowMs,
      };
    },
    reset(): void {
      localHits.clear();
    },
    size(): number {
      return localHits.size;
    },
  };
}

let limiter: Ratelimit | null = null;
let loggedMissingConfig = false;

const localFallback = createLocalSlidingWindowLimiter({
  maxRequests: RATE_LIMIT_MAX_REQUESTS,
  windowMs: RATE_LIMIT_WINDOW_MS,
  maxTrackedClients: MAX_TRACKED_CLIENTS,
});

function logMissingConfigOnce(): void {
  if (loggedMissingConfig) return;
  loggedMissingConfig = true;
  console.warn(
    `UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN not configured; ` +
      `rateLimit is using a process-local ${RATE_LIMIT_MAX_REQUESTS} req/${RATE_LIMIT_WINDOW_MS / 1000}s sliding window. ` +
      `Configure Upstash Redis in production so limits hold across instances.`,
  );
}

function getLimiter(): Ratelimit | null {
  if (limiter) return limiter;
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return null;
  }
  limiter = new Ratelimit({
    redis: Redis.fromEnv(),
    limiter: Ratelimit.slidingWindow(RATE_LIMIT_MAX_REQUESTS, '60 s'),
    analytics: true,
    prefix: 'accensa:ratelimit',
  });
  return limiter;
}

export async function rateLimit(ip: string, now = Date.now()): Promise<RateLimitResult> {
  const activeLimiter = getLimiter();
  if (!activeLimiter) {
    logMissingConfigOnce();
    return localFallback.limit(ip, now);
  }
  try {
    const result = await activeLimiter.limit(ip);
    return {
      success: result.success,
      limit: result.limit,
      remaining: result.remaining,
      reset: result.reset,
    };
  } catch (error) {
    console.error('Rate limiter backend error; falling back to process-local window:', error);
    return localFallback.limit(ip, now);
  }
}

export function resetRateLimitForTests(): void {
  limiter = null;
  loggedMissingConfig = false;
  localFallback.reset();
}
