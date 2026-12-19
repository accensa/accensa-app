import { describe, it, expect, vi } from 'vitest';
import type { Client } from 'pg';
import { ATTEMPT_TIMEOUT_MS, DELIVERY_BUDGET_MS, STALE_DELIVERING_MS } from './constants.ts';
import { persistAttempt, resetStaleDelivering } from './repository.ts';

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

describe('persistAttempt (#997)', () => {
  it('writes webhook_attempts and updates webhook_deliveries inside one transaction', async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim().split(/\s+/)[0]);
        return { rows: [], rowCount: 1 };
      }),
    };

    await persistAttempt({
      client: client as unknown as Client,
      id: 7,
      attemptNumber: 1,
      statusCode: 200,
      error: null,
      durationMs: 42,
      status: 'delivered',
      next: null,
    });

    expect(queries).toEqual(['BEGIN', 'INSERT', 'UPDATE', 'COMMIT']);
  });

  it('rolls back the attempt insert when the delivery update fails', async () => {
    const executed: string[] = [];
    const committedAttempts: unknown[][] = [];
    let stagedAttempts: unknown[][] = [];

    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        const verb = sql.trim().split(/\s+/)[0];
        executed.push(verb);
        if (verb === 'BEGIN') {
          stagedAttempts = [];
          return { rows: [], rowCount: 0 };
        }
        if (verb === 'INSERT') {
          stagedAttempts.push(params ?? []);
          return { rows: [], rowCount: 1 };
        }
        if (verb === 'UPDATE') {
          throw new Error('simulated update failure');
        }
        if (verb === 'COMMIT') {
          committedAttempts.push(...stagedAttempts);
          stagedAttempts = [];
          return { rows: [], rowCount: 0 };
        }
        if (verb === 'ROLLBACK') {
          stagedAttempts = [];
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };

    await expect(
      persistAttempt({
        client: client as unknown as Client,
        id: 7,
        attemptNumber: 2,
        statusCode: 500,
        error: 'upstream error',
        durationMs: 120,
        status: 'pending',
        next: new Date('2026-12-18T18:00:00.000Z'),
      }),
    ).rejects.toThrow('simulated update failure');

    expect(executed).toEqual(['BEGIN', 'INSERT', 'UPDATE', 'ROLLBACK']);
    expect(committedAttempts).toHaveLength(0);
    expect(stagedAttempts).toHaveLength(0);
  });
});
