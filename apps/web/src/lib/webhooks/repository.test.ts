import { describe, it, expect, vi } from 'vitest';
import { ATTEMPT_TIMEOUT_MS, DELIVERY_BUDGET_MS, STALE_DELIVERING_MS } from './constants.ts';
import { resetStaleDelivering } from './repository.ts';

describe('resetStaleDelivering (#996)', () => {
  it('outlasts the longest a live worker can hold a claim', () => {
    // A live run stops starting attempts at the budget, and the last attempt
    // is hard-aborted at the attempt timeout.
    expect(STALE_DELIVERING_MS).toBeGreaterThan(DELIVERY_BUDGET_MS + ATTEMPT_TIMEOUT_MS);
  });

  it('resets only rows older than the stale bound, in one statement', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await resetStaleDelivering({ query } as never);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("status = 'delivering'");
    expect(sql).not.toContain("interval '1 minute'");
    expect(params).toEqual([STALE_DELIVERING_MS]);
  });
});
