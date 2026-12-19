import { describe, it, expect, vi } from 'vitest';
import type { Client } from 'pg';
import { ATTEMPT_TIMEOUT_MS, DELIVERY_BUDGET_MS, STALE_DELIVERING_MS } from './constants.ts';
import {
  fetchDueDeliveries,
  pendingDue,
  persistAttempt,
  resetStaleDelivering,
} from './repository.ts';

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

interface DeliveryFixture {
  id: string;
  payment_tx_hash: string;
  url: string;
  payload: {
    tx_hash: string;
    ledger: number;
    payer: string;
    amount: string;
    asset: string;
    ts: string;
    route: string | null;
    method: string | null;
  };
  status: string;
  attempts: number;
  next_retry_at: Date | null;
  created_at: Date;
}

interface PaymentFixture {
  tx_hash: string;
  merchant_id: number;
}

/**
 * Minimal in-memory pg client that evaluates the `webhook_deliveries` due
 * predicate and the `EXISTS (SELECT 1 FROM payments ...)` filter used by both
 * `fetchDueDeliveries` and `pendingDue`.
 */
function fakeWebhookDb(deliveries: DeliveryFixture[], payments: PaymentFixture[]) {
  const queries: { sql: string; params: unknown[] }[] = [];

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    const nowMs = params[0] instanceof Date ? params[0].getTime() : Date.parse(String(params[0]));
    const requiresPayment = /EXISTS\s*\(\s*SELECT 1 FROM payments p/i.test(sql);
    const scopedMerchant = /p\.merchant_id\s*=\s*\$2/i.test(sql) ? Number(params[1]) : undefined;

    const matching = deliveries.filter((d) => {
      if (d.status !== 'pending') return false;
      if (d.next_retry_at !== null && d.next_retry_at.getTime() > nowMs) return false;
      if (!requiresPayment) return true;
      return payments.some(
        (p) =>
          p.tx_hash === d.payment_tx_hash &&
          (scopedMerchant === undefined || p.merchant_id === scopedMerchant),
      );
    });

    if (/SELECT count\(\*\)::text AS count/i.test(sql)) {
      return { rows: [{ count: String(matching.length) }] };
    }
    return { rows: matching };
  });

  return { client: { query } as never, queries };
}

describe('webhook repository — orphan delivery handling', () => {
  it('excludes orphan deliveries from both fetchDueDeliveries and pendingDue', async () => {
    const now = new Date('2026-08-01T00:00:00.000Z');
    const makeDelivery = (id: string, txHash: string): DeliveryFixture => ({
      id,
      payment_tx_hash: txHash,
      url: 'https://merchant.example/hook',
      payload: {
        tx_hash: txHash,
        ledger: 1,
        payer: 'GABC',
        amount: '10',
        asset: 'native',
        ts: now.toISOString(),
        route: '/api/pay',
        method: 'POST',
      },
      status: 'pending',
      attempts: 0,
      next_retry_at: null,
      created_at: now,
    });

    const deliveries = [
      makeDelivery('1', 'a'.repeat(64)), // merchant 7 live payment
      makeDelivery('2', 'b'.repeat(64)), // orphan: payment row deleted
      makeDelivery('3', 'c'.repeat(64)), // merchant 8 live payment
    ];
    const payments: PaymentFixture[] = [
      { tx_hash: 'a'.repeat(64), merchant_id: 7 },
      { tx_hash: 'c'.repeat(64), merchant_id: 8 },
    ];

    const { client, queries } = fakeWebhookDb(deliveries, payments);

    const dueRows = await fetchDueDeliveries(client, now);
    const unscopedCount = await pendingDue(client, { now });
    const merchant7Count = await pendingDue(client, { now, merchantId: 7 });
    const merchant8Count = await pendingDue(client, { now, merchantId: 8 });

    // `payments` is authoritative: the orphan row is neither picked up by the
    // worker query nor counted by scoped or unscoped lag queries.
    expect(dueRows.map((r) => r.id)).toEqual(['1', '3']);
    expect(unscopedCount).toBe(dueRows.length);
    expect(merchant7Count).toBe(1);
    expect(merchant8Count).toBe(1);
    expect(merchant7Count + merchant8Count).toBe(dueRows.length);

    // Neither query deletes the orphan row from webhook_deliveries.
    for (const q of queries) {
      expect(q.sql).not.toMatch(/\bDELETE\b/i);
    }
    expect(deliveries).toHaveLength(3);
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
