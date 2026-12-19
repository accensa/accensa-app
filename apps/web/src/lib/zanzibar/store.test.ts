import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  PostgresZanzibarStore,
  DelegatingZanzibarClient,
  SpiceDBClient,
  objectOf,
  MAX_GROUP_DEPTH,
} from './store';
import { PERMISSIONS, permissionOf } from './schema';

/**
 * A fake pg client whose query behaves like role_tuples under RLS: rows are
 * already scoped to the merchant, a one-parameter query returns every tuple
 * (for `list` and local group resolution), and a two-parameter query filters
 * by exact `"user"` (the legacy direct-check shape).
 */
function fakeClient(rows: { object?: string; relation: string; user: string }[]) {
  return {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      expect(sql).toContain('role_tuples');
      if (params.length === 1) {
        return {
          rows: rows.map((r) => ({
            ...(r.object !== undefined ? { object: r.object } : {}),
            relation: r.relation,
            user: r.user,
          })),
        };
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

describe('local group membership resolution (#999)', () => {
  it('resolves a direct user tuple', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([{ object: 'merchant:1', relation: 'viewer', user: 'user:u_abc' }]) as never,
    );
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.MANAGE_TEAM, 'user:u_abc')).toBe(false);
  });

  it('resolves a user through a group tuple', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([
        { object: 'merchant:1', relation: 'viewer', user: 'group:staff#member' },
        { object: 'group:staff', relation: 'member', user: 'user:u_abc' },
      ]) as never,
    );
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_PAYMENTS, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.EDIT_MERCHANT, 'user:u_abc')).toBe(false);
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_PAYMENTS, 'user:u_other')).toBe(false);
  });

  it('resolves a two-level nested group', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([
        { object: 'merchant:1', relation: 'editor', user: 'group:org#member' },
        { object: 'group:org', relation: 'member', user: 'group:staff#member' },
        { object: 'group:staff', relation: 'member', user: 'user:u_abc' },
      ]) as never,
    );
    expect(await store.check('merchant:1', PERMISSIONS.EDIT_MERCHANT, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.MANAGE_TEAM, 'user:u_abc')).toBe(false);
  });

  it('terminates on a cyclic group graph', async () => {
    const store = new PostgresZanzibarStore(
      fakeClient([
        { object: 'merchant:1', relation: 'viewer', user: 'group:b#member' },
        { object: 'group:a', relation: 'member', user: 'user:u_abc' },
        { object: 'group:a', relation: 'member', user: 'group:b#member' },
        { object: 'group:b', relation: 'member', user: 'group:a#member' },
      ]) as never,
    );
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_abc')).toBe(true);
    expect(await store.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_other')).toBe(false);
  });

  it(`bounds the walk at MAX_GROUP_DEPTH (${MAX_GROUP_DEPTH}) group hops`, async () => {
    const membership: { object: string; relation: string; user: string }[] = [];
    let member = 'user:u_abc';
    for (let hop = 0; hop <= MAX_GROUP_DEPTH; hop += 1) {
      membership.push({ object: `group:g${hop}`, relation: 'member', user: member });
      member = `group:g${hop}#member`;
    }

    const within = new PostgresZanzibarStore(
      fakeClient([
        {
          object: 'merchant:1',
          relation: 'viewer',
          user: `group:g${MAX_GROUP_DEPTH - 1}#member`,
        },
        ...membership,
      ]) as never,
    );
    expect(await within.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_abc')).toBe(true);

    const beyond = new PostgresZanzibarStore(
      fakeClient([
        { object: 'merchant:1', relation: 'viewer', user: `group:g${MAX_GROUP_DEPTH}#member` },
        ...membership,
      ]) as never,
    );
    expect(await beyond.check('merchant:1', PERMISSIONS.VIEW_DASHBOARD, 'user:u_abc')).toBe(false);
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
