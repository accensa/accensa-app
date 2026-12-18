import { describe, expect, it, vi } from 'vitest';
import type { PostgresClient } from './db';
import { getSyncHistory, InvalidSyncHistoryCursorError, recordSyncEvent } from './sync-history';

type SyncEventRow = {
  id: number;
  ledger: number;
  synced_at: Date;
  payments_inserted: number;
  duration_ms: number;
};

function createClient(rows: SyncEventRow[] = []) {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ total: String(rows.length) }] })
    .mockResolvedValueOnce({ rows });

  return { client: { query } as unknown as PostgresClient, query };
}

/**
 * In-memory PostgresClient mock that evaluates the keyset predicate
 * `(ledger, id) < ($2, $3)` and `ORDER BY ledger DESC, id DESC LIMIT $n`
 * so multi-page pagination over duplicate ledgers can be exercised end-to-end.
 */
function createStatefulClient(seededRows: SyncEventRow[]) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('CREATE TABLE')) {
      return { rows: [] };
    }
    if (sql.includes('SELECT count(*)')) {
      return { rows: [{ total: String(seededRows.length) }] };
    }

    const sorted = [...seededRows].sort((a, b) => b.ledger - a.ledger || b.id - a.id);
    const hasCursor = sql.includes('(ledger, id) <');
    const filtered = hasCursor
      ? sorted.filter((row) => {
          const cursorLedger = params[1] as number;
          const cursorId = params[2] as number;
          return row.ledger < cursorLedger || (row.ledger === cursorLedger && row.id < cursorId);
        })
      : sorted;
    const limit = params[params.length - 1] as number;
    return { rows: filtered.slice(0, limit) };
  });

  return { client: { query } as unknown as PostgresClient, query };
}

function event(
  ledger: number,
  id = ledger,
  overrides: Partial<Pick<SyncEventRow, 'payments_inserted' | 'duration_ms' | 'synced_at'>> = {},
): SyncEventRow {
  return {
    id,
    ledger,
    synced_at: overrides.synced_at ?? new Date('2026-01-01T00:00:00.000Z'),
    payments_inserted: overrides.payments_inserted ?? 2,
    duration_ms: overrides.duration_ms ?? 15,
  };
}

function pageQuery(query: ReturnType<typeof vi.fn>) {
  return query.mock.calls[2] as [string, unknown[]];
}

describe('getSyncHistory', () => {
  it('forwards a parsed composite (ledger, id) cursor to the keyset query', async () => {
    const { client, query } = createClient();

    await getSyncHistory(client, 7, { cursor: 'ledger:123:id:45' });

    const [sql, params] = pageQuery(query);
    expect(sql).toContain('AND (ledger, id) < ($2, $3)');
    expect(sql).toContain('ORDER BY ledger DESC, id DESC');
    expect(params).toEqual([7, 123, 45, 21]);
  });

  it('creates sync_events with an integer merchant_id foreign key matching merchants(id)', async () => {
    const { client, query } = createClient();

    await getSyncHistory(client, 7);

    const [ddl] = query.mock.calls[0] as [string];
    expect(ddl).toContain('merchant_id INT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE');
    expect(ddl).not.toMatch(/merchant_id\s+UUID/i);

    const [, countParams] = query.mock.calls[1] as [string, unknown[]];
    const [, pageParams] = pageQuery(query);
    expect(countParams).toEqual([7]);
    expect(pageParams[0]).toBe(7);
    expect(typeof countParams[0]).toBe('number');
    expect(typeof pageParams[0]).toBe('number');
  });

  it('returns the first page when the cursor is absent', async () => {
    for (const options of [{}, { cursor: undefined }]) {
      const { client, query } = createClient();

      await expect(getSyncHistory(client, 1, options)).resolves.toMatchObject({
        nextCursor: null,
      });

      const [sql, params] = pageQuery(query);
      expect(sql).not.toContain('(ledger, id) <');
      expect(sql).not.toContain('AND ledger <');
      expect(params).toEqual([1, 21]);
    }
  });

  it.each([
    'ledger:abc',
    'ledger:',
    'not-a-cursor',
    'ledger:123',
    'ledger:123:id:0',
    'ledger:123:id:abc',
    'ledger:99999999999999999999:id:1',
    '123',
    '',
  ])('rejects malformed cursor %j with InvalidSyncHistoryCursorError', async (cursor) => {
    const { client, query } = createClient();

    const error = await getSyncHistory(client, 1, { cursor }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidSyncHistoryCursorError);
    expect(error).toMatchObject({
      name: 'InvalidSyncHistoryCursorError',
      code: 'invalid_cursor',
      cursor,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { options: {}, expectedLimit: 20 },
    { options: { limit: 150 }, expectedLimit: 100 },
  ])('uses the default or clamped page limit', async ({ options, expectedLimit }) => {
    const { client, query } = createClient();

    await getSyncHistory(client, 1, options);

    const [, params] = pageQuery(query);
    expect(params[params.length - 1]).toBe(expectedLimit + 1);
  });

  it('trims an extra row and advances the cursor from the last returned entry', async () => {
    const { client } = createClient(
      Array.from({ length: 21 }, (_, index) => event(200 - index, 500 - index)),
    );

    const page = await getSyncHistory(client, 1);

    expect(page.entries).toHaveLength(20);
    expect(page.entries[page.entries.length - 1]?.ledger).toBe(181);
    expect(page.nextCursor).toBe('ledger:181:id:481');
  });

  it('does not return a next cursor when the page is short', async () => {
    const { client } = createClient([event(3, 30), event(2, 20), event(1, 10)]);

    const page = await getSyncHistory(client, 1);

    expect(page.entries.map(({ ledger }) => ledger)).toEqual([3, 2, 1]);
    expect(page.nextCursor).toBeNull();
  });

  it('reads both rows when two sync runs share the same ledger across a page boundary', async () => {
    const { client } = createStatefulClient([
      event(500, 10, { payments_inserted: 1, duration_ms: 11 }),
      event(500, 11, { payments_inserted: 3, duration_ms: 22 }),
      event(499, 9, { payments_inserted: 2, duration_ms: 33 }),
    ]);

    const page1 = await getSyncHistory(client, 1, { limit: 1 });
    expect(page1.entries).toHaveLength(1);
    expect(page1.entries[0]).toMatchObject({ ledger: 500, paymentsInserted: 3, durationMs: 22 });
    expect(page1.nextCursor).toBe('ledger:500:id:11');

    const page2 = await getSyncHistory(client, 1, {
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.entries).toHaveLength(1);
    expect(page2.entries[0]).toMatchObject({ ledger: 500, paymentsInserted: 1, durationMs: 11 });
    expect(page2.nextCursor).toBe('ledger:500:id:10');

    const page3 = await getSyncHistory(client, 1, {
      limit: 1,
      cursor: page2.nextCursor ?? undefined,
    });
    expect(page3.entries).toHaveLength(1);
    expect(page3.entries[0]).toMatchObject({ ledger: 499, paymentsInserted: 2, durationMs: 33 });
    expect(page3.nextCursor).toBeNull();
  });
});

describe('recordSyncEvent', () => {
  it('inserts an integer merchant_id parameter', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] });
    const client = { query } as unknown as PostgresClient;

    await recordSyncEvent(client, 42, 1000, 3, 250);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO sync_events'),
      [42, 1000, 3, 250],
    );
  });
});
