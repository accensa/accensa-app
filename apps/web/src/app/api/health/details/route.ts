import { NextResponse } from 'next/server';
import { withClient } from '@/lib/db';
import { latestLedger, merchantHealth } from '@/lib/indexer-health';
import { getMerchantFromRequest } from '@/lib/merchants';

export const dynamic = 'force-dynamic';

/**
 * Cursor lag for the signed-in merchant, shown on the dashboard.
 *
 * Session-authenticated by `proxy.ts`, which sets the merchant header this
 * reads. Never add this path to the public list there: on public routes that
 * header comes from the caller.
 */
export async function GET(request: Request) {
  try {
    const head = await latestLedger();
    const now = Date.now();
    const health = await withClient(async (client) => {
      const merchant = await getMerchantFromRequest(client, request);
      return merchant ? merchantHealth(client, merchant, head, now) : null;
    });
    if (!health) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    return NextResponse.json(
      { status: health.status, head, checkedAt: new Date(now).toISOString(), merchants: [health] },
      { status: health.status === 'critical' ? 503 : 200 },
    );
  } catch (error) {
    console.error('indexer health details failed:', error);
    return NextResponse.json(
      { status: 'critical', error: 'Indexer health is unavailable' },
      { status: 503 },
    );
  }
}
