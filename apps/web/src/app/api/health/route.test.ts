import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import proxy from '@/proxy';
import { GET as getHealth } from './route';
import { GET as getDetails } from './details/route';

const HEAD = 6_400_000;
const MERCHANTS = [
  { id: 1, address: 'GAAA', public_key_hex: null, asset_contract_ids: null },
  { id: 2, address: 'GBBB', public_key_hex: null, asset_contract_ids: null },
];

let syncState: Record<number, { last_ledger: string; updated_at: Date }>;
let databaseError: Error | null;

// Behaves like Postgres with FORCEd row-level security on `sync_state`: rows
// are visible only for the merchant set on the connection.
vi.mock('@/lib/db', () => ({
  withClient: async (fn: (client: unknown) => unknown) => {
    if (databaseError) throw databaseError;
    let scope: number | null = null;
    return fn({
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('set_config')) {
          scope = Number(params[1]);
          return { rows: [] };
        }
        if (sql.includes('FROM sync_state')) {
          const row = params[0] === scope && scope !== null ? syncState[scope] : undefined;
          return { rows: row ? [row] : [] };
        }
        if (sql.includes('FROM merchants')) {
          return {
            rows: params.length ? MERCHANTS.filter((m) => m.address === params[0]) : MERCHANTS,
          };
        }
        throw new Error(`unexpected query: ${sql}`);
      },
    });
  },
}));

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const detailsFor = (address?: string) =>
  getDetails(
    new Request('http://test/api/health/details', {
      headers: address ? { 'x-accensa-merchant': address } : {},
    }),
  );

beforeEach(() => {
  databaseError = null;
  syncState = {
    1: { last_ledger: String(HEAD - 10), updated_at: minutesAgo(5) },
    2: { last_ledger: String(HEAD - 20), updated_at: minutesAgo(5) },
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ result: { sequence: HEAD } })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/health', () => {
  test('returns only the overall status', async () => {
    const response = await getHealth();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  test('is critical when any merchant has stopped syncing', async () => {
    syncState[2].updated_at = minutesAgo(4 * 60);
    const response = await getHealth();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'critical' });
  });

  test('warns on cursor lag', async () => {
    syncState[1].last_ledger = String(HEAD - 70_000);
    const response = await getHealth();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'warn' });
  });

  test('does not reveal why a check failed', async () => {
    databaseError = new Error('password authentication failed for user "postgres"');
    const response = await getHealth();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'critical' });
  });
});

describe('GET /api/health/details', () => {
  test('returns the figures for the signed-in merchant only', async () => {
    const body = await (await detailsFor('GBBB')).json();
    expect(body).toMatchObject({ status: 'ok', head: HEAD });
    expect(body.merchants).toHaveLength(1);
    expect(body.merchants[0]).toMatchObject({ merchantId: 2, lagLedgers: 20, status: 'ok' });
  });

  test('rejects a request with no merchant', async () => {
    expect((await detailsFor()).status).toBe(401);
  });
});

describe('access', () => {
  test('health is public but details need a session', async () => {
    const visit = (path: string) =>
      proxy(new NextRequest(`http://test${path}`, { headers: { 'x-accensa-merchant': 'GAAA' } }));
    expect((await visit('/api/health')).headers.get('x-middleware-next')).toBe('1');
    const details = await visit('/api/health/details');
    expect(details.headers.get('x-middleware-next')).toBeNull();
    expect(details.status).toBeGreaterThanOrEqual(400);
  });
});
