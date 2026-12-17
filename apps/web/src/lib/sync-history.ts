/**
 * Sync History Pagination (#150).
 *
 * Provides paginated access to the sync history stored in the merchant's
 * sync state, with cursor-based pagination for efficient scrolling through
 * large histories.
 *
 * Usage:
 *   import { getSyncHistory } from '@/lib/sync-history';
 *
 *   const history = await getSyncHistory(client, merchantId, {
 *     limit: 20,
 *     cursor: 'ledger:12345:id:67',
 *   });
 *
 * Cursor format:
 *   `ledger:<ledger>:id:<id>` where `<ledger>` is a non-negative integer and
 *   `<id>` is a positive integer row id from `sync_events`. Both values are
 *   carried so pagination defines a total order (`ORDER BY ledger DESC, id DESC`)
 *   even when multiple sync runs record the same ledger.
 */

import type { PostgresClient } from './db';

export interface SyncHistoryEntry {
  ledger: number;
  syncedAt: string;
  paymentsInserted: number;
  durationMs: number;
}

export interface SyncHistoryPage {
  entries: SyncHistoryEntry[];
  nextCursor: string | null;
  totalCount: number;
}

export interface SyncHistoryCursor {
  ledger: number;
  id: number;
}

/**
 * Parse and validate a composite sync history cursor (`ledger:<ledger>:id:<id>`).
 * Returns null if the cursor is absent, malformed, or out of safe integer range.
 */
function parseCursor(cursor: string | null): SyncHistoryCursor | null {
  if (!cursor) return null;
  const match = cursor.match(/^ledger:(\d+):id:(\d+)$/);
  if (!match) return null;
  const ledger = Number(match[1]);
  const id = Number(match[2]);
  if (!Number.isSafeInteger(ledger) || !Number.isSafeInteger(id) || id < 1) {
    return null;
  }
  return { ledger, id };
}

/**
 * Create a composite cursor (`ledger:<ledger>:id:<id>`) from a row's ledger and id.
 */
function createCursor(ledger: number, id: number): string {
  return `ledger:${ledger}:id:${id}`;
}

/**
 * Get paginated sync history for a merchant.
 *
 * The sync history is derived from the sync_events table which stores
 * each completed sync run with its metadata.
 */
export async function getSyncHistory(
  client: PostgresClient,
  merchantId: string,
  opts: { limit?: number; cursor?: string } = {},
): Promise<SyncHistoryPage> {
  const limit = Math.min(opts.limit ?? 20, 100);
  const afterCursor = parseCursor(opts.cursor ?? null);

  // Ensure the sync_events table exists
  await client.query(`
    CREATE TABLE IF NOT EXISTS sync_events (
      id SERIAL PRIMARY KEY,
      merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
      ledger INTEGER NOT NULL,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      payments_inserted INTEGER DEFAULT 0,
      duration_ms INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sync_events_merchant_ledger
      ON sync_events(merchant_id, ledger DESC);
  `);

  // Get total count
  const countResult = await client.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM sync_events WHERE merchant_id = $1`,
    [merchantId],
  );
  const totalCount = parseInt(countResult.rows[0]?.total ?? '0', 10);

  // Get page of entries in deterministic newest-first total order (ledger DESC, id DESC)
  let query = `
    SELECT id, ledger, synced_at, payments_inserted, duration_ms
    FROM sync_events
    WHERE merchant_id = $1
  `;
  const params: (string | number)[] = [merchantId];

  if (afterCursor !== null) {
    query += ` AND (ledger, id) < ($${params.length + 1}, $${params.length + 2})`;
    params.push(afterCursor.ledger, afterCursor.id);
  }

  query += ` ORDER BY ledger DESC, id DESC LIMIT $${params.length + 1}`;
  params.push(limit + 1); // Fetch one extra to detect next page

  const result = await client.query<{
    id: number;
    ledger: number;
    synced_at: Date;
    payments_inserted: number;
    duration_ms: number;
  }>(query, params);

  const rows = result.rows;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const entries = pageRows.map((row) => ({
    ledger: row.ledger,
    syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : String(row.synced_at),
    paymentsInserted: row.payments_inserted,
    durationMs: row.duration_ms,
  }));

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow ? createCursor(lastRow.ledger, lastRow.id) : null;

  return { entries, nextCursor, totalCount };
}

/**
 * Record a sync event in the history.
 */
export async function recordSyncEvent(
  client: PostgresClient,
  merchantId: string,
  ledger: number,
  paymentsInserted: number,
  durationMs: number,
): Promise<void> {
  await client.query(
    `INSERT INTO sync_events (merchant_id, ledger, payments_inserted, duration_ms)
     VALUES ($1, $2, $3, $4)`,
    [merchantId, ledger, paymentsInserted, durationMs],
  );
}
