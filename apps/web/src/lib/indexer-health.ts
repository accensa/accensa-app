import type { Client } from 'pg';
import type { Merchant } from '@/lib/merchants';

const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';

/**
 * Cursor-lag health check, polled from *outside* the sync path (issue #90).
 *
 * The indexer already computes `skippedLedgers` and the workflow already logs
 * it — into a GitHub Actions warning on a job that always goes green. Nobody is
 * paged. This endpoint answers "how far behind head is the cursor, right now?"
 * so an external uptime monitor (or the `stale-check` workflow) can alert a
 * human before ledgers fall out of RPC retention and become unrecoverable.
 *
 * `MAX_LOOKBACK` in the sync route is 100_000 and testnet retention was
 * ~121_000 ledgers on 2026-08-10. At ~5s/ledger that is roughly 29 hours of
 * head-room between "lag threshold crossed" and "data lost", so a `warn`
 * threshold of 60_000 ledgers (~83h) and a `critical` of 90_000 (~125h, still
 * inside retention) leave hours to react rather than minutes.
 */
const LAG_WARN = Number(process.env.SYNC_LAG_WARN_LEDGERS ?? 60_000);
const LAG_CRITICAL = Number(process.env.SYNC_LAG_CRITICAL_LEDGERS ?? 90_000);
const NO_SYNC_CRITICAL_MS = Number(process.env.SYNC_STALE_MS ?? 3 * 60 * 60 * 1000);

export type HealthStatus = 'ok' | 'warn' | 'critical';

export interface MerchantHealth {
  merchantId: number;
  lastLedger: number | null;
  lastSyncedAt: string | null;
  lagLedgers: number | null;
  ageMs: number | null;
  status: HealthStatus;
  reasons: string[];
}

export async function latestLedger(): Promise<number> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger', params: {} }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`getLatestLedger failed: ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`getLatestLedger: ${body.error.message ?? 'unknown'}`);
  return body.result.sequence as number;
}

/**
 * Cursor health for one merchant.
 *
 * `sync_state` has FORCEd row-level security, so the merchant has to be set on
 * the connection first. Without it the query returns no row, which looks like a
 * cold start and would hide a stalled indexer.
 */
export async function merchantHealth(
  client: Client,
  merchant: Pick<Merchant, 'id'>,
  head: number,
  now: number,
): Promise<MerchantHealth> {
  await client.query('SELECT set_config($1, $2, false)', [
    'accensa.merchant_id',
    String(merchant.id),
  ]);
  const { rows } = await client.query<{
    last_ledger: string | null;
    updated_at: Date | string | null;
  }>('SELECT last_ledger, updated_at FROM sync_state WHERE merchant_id = $1', [merchant.id]);
  const row = rows[0] ?? { last_ledger: null, updated_at: null };

  const lastLedger = row.last_ledger === null ? null : Number(row.last_ledger);
  const lastSyncedAt =
    row.updated_at === null
      ? null
      : row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at);
  const lagLedgers = lastLedger === null ? null : Math.max(0, head - lastLedger);
  const ageMs = lastSyncedAt === null ? null : now - Date.parse(lastSyncedAt);

  const reasons: string[] = [];
  let status: MerchantHealth['status'] = 'ok';
  if (lastLedger === null) {
    status = 'warn';
    reasons.push('no cursor recorded yet (cold start)');
  }
  if (lagLedgers !== null && lagLedgers >= LAG_CRITICAL) {
    status = 'critical';
    reasons.push(`cursor lag ${lagLedgers} >= ${LAG_CRITICAL} ledgers`);
  } else if (lagLedgers !== null && lagLedgers >= LAG_WARN) {
    status = 'warn';
    reasons.push(`cursor lag ${lagLedgers} >= ${LAG_WARN} ledgers`);
  }
  if (ageMs !== null && ageMs >= NO_SYNC_CRITICAL_MS) {
    status = 'critical';
    reasons.push(`no successful sync in ${Math.round(ageMs / 60000)} min`);
  }
  return {
    merchantId: merchant.id,
    lastLedger,
    lastSyncedAt,
    lagLedgers,
    ageMs,
    status,
    reasons,
  };
}

export function worstStatus(merchants: Pick<MerchantHealth, 'status'>[]): HealthStatus {
  if (merchants.some((m) => m.status === 'critical')) return 'critical';
  if (merchants.some((m) => m.status === 'warn')) return 'warn';
  return 'ok';
}
