import { describe, it, expect, vi, afterEach } from 'vitest';
import { PostgresZanzibarStore, DelegatingZanzibarClient, SpiceDBClient, objectOf } from './store';
import { PERMISSIONS, permissionOf } from './schema';

/**
 * A fake pg client whose query behaves like role_tuples under RLS: the store's
 * check() sends WHERE merchant_id = $1 AND "user" = $2, and only rows for that
 * user (within the merchant scope) come back — exactly what acting as
 * test_app_user with FORCE RLS would return.
 */
function fakeClient(rows: { relation: string; user: string }[]) {
  return {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      expect(sql).toContain('role_tuples');
      if (params.length === 1) {
        return { rows: rows.map((r) => ({ relation: r.relation, user: r.user })) };
      }
      const [, user] = params as [number, string];
      return { rows: rows.filter((r) => r.user === user).map((r) => ({ relation: r.relation })) };
    }),
  };
}

describe('PostgresZanzibarStore (#180)', () => {
  it('owner grants every permission', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([{ relation: 'owner', user: 'user:u_abc' }]) as never,
    );
    for (const p of Object.values(PERMISSIONS)) {
      expect(await store.check('merchant:1', p, 'user:u_abc')).toBe(true);
    }
  });

  it('viewer grants view checks but not manage_team or billing', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([{ relation: 'viewer', user: 'user:u_abc' }]) as never,
    );
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_PAYMENTS, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.MANAGE_TEAM, 'user:u_abc')).toBe(false);
    expect(await store.check('merchant:1', PERMISSIONS.MANAGE_BILLING, 'user:u_abc')).toBe(false);
  });

  it('a user with no tuple is denied', async () => {
    const store = new PostgresZanzibarStore(fakeClient([]) as never);
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_zzz')).toBe(false);
  });

  it('falls back to the local store when SpiceDB is unreachable', async () => {
    const local = new PostgresZanzibarStore(
      fakeClient([{ relation: 'editor', user: 'user:u_abc' }]) as never,
    );
    const remote = {
      async check(): Promise<boolean> {
        throw new Error('cluster unreachable');
      },
      async list(): Promise<never> {
        throw new Error('cluster unreachable');
      },
    };
    const client = new DelegatingZanzibarClient(remote as never, local as never);
    expect(await client.check('merchant:1', PERMISSIONS.EDIT_MERCHANT, 'user:u_abc')).toBe(true);
  });

  it('falls back to the local list on SpiceDB failure without retrying or merging', async () => {
    const local = new PostgresZanzibarStore(
      fakeClient([{ relation: 'editor', user: 'user:u_abc' }]) as never,
    );
    const remoteList = vi.fn().mockRejectedValue(new Error('cluster unreachable'));
    const remote = { check: vi.fn(), list: remoteList };
    const client = new DelegatingZanzibarClient(remote as never, local as never);

    const tuples = await client.list('merchant:1');

    expect(remoteList).toHaveBeenCalledTimes(1);
    expect(tuples).toEqual([{ object: 'merchant:1', relation: 'editor', user: 'user:u_abc' }]);
  });

  it('returns only the remote list when SpiceDB succeeds', async () => {
    const local = new PostgresZanzibarStore(
      fakeClient([{ relation: 'viewer', user: 'user:u_local' }]) as never,
    );
    const remoteTuples = [{ object: 'merchant:1', relation: 'owner', user: 'user:u_remote' }];
    const remote = { check: vi.fn(), list: vi.fn().mockResolvedValue(remoteTuples) };
    const client = new DelegatingZanzibarClient(remote as never, local as never);

    expect(await client.list('merchant:1')).toEqual(remoteTuples);
  });
});

describe('relation → permission table (#995)', () => {
  const ALL = Object.values(PERMISSIONS);
  const VIEW = [PERMISSIONS.VIEW_PAYMENTS, PERMISSIONS.VIEW_DASHBOARD];
  // The schema defines owner, editor and viewer only; `admin` is not a
  // relation in SPICEDB_SCHEMA, so it grants nothing like any unknown value.
  const table: [string, string[]][] = [
    ['owner', ALL],
    ['admin', []],
    ['editor', [PERMISSIONS.EDIT_MERCHANT, ...VIEW]],
    ['viewer', VIEW],
    ['pending', []],
    ['constructor', []],
  ];

  it.each(table)('%s grants exactly its documented permissions', async (relation, granted) => {
    const store = new PostgresZanzibarStore(
      fakeClient([{ relation, user: 'user:u_abc' }]) as never,
    );
    for (const p of ALL) {
      expect(await store.check('merchant:1', p, 'user:u_abc')).toBe(granted.includes(p));
    }
  });
});

describe('schema helpers', () => {
  it('permissionOf accepts known permissions and rejects unknown ones', () => {
    expect(permissionOf('view_payments')).toBe('view_payments');
    expect(permissionOf('self_destruct')).toBeNull();
  });
});

describe('SpiceDBClient object parsing (#988)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the same parsed object_id in check and list for a plain merchant id', async () => {
    const bodies: unknown[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (url.endsWith('/check')) {
        return new Response(JSON.stringify({ permitted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ relationship_tuples: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new SpiceDBClient('https://spicedb.test', 'tok');
    const obj = objectOf(42);
    expect(await client.check(obj, PERMISSIONS.VIEW_PAYMENTS, 'user:u_1')).toBe(true);
    expect(await client.list(obj)).toEqual([]);

    expect(bodies[0]).toMatchObject({
      resource: { object_type: 'merchant', object_id: '42' },
    });
    expect(bodies[1]).toMatchObject({
      tuple_filter: { resource: { object_type: 'merchant', object_id: '42' } },
    });
  });

  it.each(['', 'merchant:', 'other:42', 'merchant:42:extra', 'merchant:42#owner'])(
    'refuses malformed object reference %j without calling SpiceDB',
    async (malformed) => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const client = new SpiceDBClient('https://spicedb.test', 'tok');
      expect(await client.check(malformed, PERMISSIONS.VIEW_PAYMENTS, 'user:u_1')).toBe(false);
      await expect(client.list(malformed)).rejects.toThrow(/Invalid Zanzibar object reference/);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
