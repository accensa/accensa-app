import { NextResponse } from 'next/server';
import { withClient } from '@/lib/db';
import { latestLedger, merchantHealth, worstStatus, type HealthStatus } from '@/lib/indexer-health';
import { listMerchants } from '@/lib/merchants';

export const dynamic = 'force-dynamic';

/**
 * Overall indexer health, polled from *outside* the sync path (issue #90) by
 * the `stale-check` workflow or any uptime monitor.
 *
 * Public, so it returns the worst status across all merchants and nothing else:
 * no merchant ids, ledgers or error text. Failures are logged instead.
 * `/api/health/details` has the figures for a signed-in merchant.
 */
export async function GET() {
  let status: HealthStatus;
  try {
    const head = await latestLedger();
    const now = Date.now();
    status = await withClient(async (client) => {
      const results = [];
      for (const merchant of await listMerchants(client)) {
        results.push(await merchantHealth(client, merchant, head, now));
      }
      return worstStatus(results);
    });
  } catch (error) {
    console.error('indexer health check failed:', error);
    status = 'critical';
  }
  return NextResponse.json({ status }, { status: status === 'critical' ? 503 : 200 });
}
