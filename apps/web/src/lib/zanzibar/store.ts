/**
 * Zanzibar tuple store (#180).
 *
 * Two layers, one interface:
 *
 * 1. A SpiceDB client that talks to a real cluster over HTTP(S) using global
 *    `fetch` — edge-safe, so the same authorization check runs on the CDN
 *    edge and on the origin.
 * 2. A Postgres-backed store (table `role_tuples`, FORCE RLS like the rest of
 *    the tenant data) that persists tuples locally. This is the source of
 *    truth for checks that must work without a cluster (local dev, tests)
 *    and the seed for a SpiceDB cluster.
 *
 * When SPICEDB_API_URL is set, authorization checks go to SpiceDB (the
 * cluster validates against the schema in zanzibar/schema.ts); otherwise the
 * Postgres table answers — the same permission semantics, so the app behaves
 * identically either way during the migration off the legacy hardcoded roles.
 */
import type { Client } from 'pg';
import {
  OBJECT_TYPES,
  PERMISSIONS,
  RELATIONS,
  permissionOf,
  type WildcardPermission,
} from './schema';

/**
 * Relation → permissions it grants, mirroring the `merchant` definition in
 * SPICEDB_SCHEMA. A relation missing from this map grants nothing.
 */
export const RELATION_GRANTS: Readonly<Record<string, readonly WildcardPermission[]>> = {
  [RELATIONS.OWNER]: Object.values(PERMISSIONS),
  [RELATIONS.EDITOR]: [
    PERMISSIONS.EDIT_MERCHANT,
    PERMISSIONS.VIEW_PAYMENTS,
    PERMISSIONS.VIEW_DASHBOARD,
  ],
  [RELATIONS.VIEWER]: [PERMISSIONS.VIEW_PAYMENTS, PERMISSIONS.VIEW_DASHBOARD],
};

export type UserRef = string; // e.g. `user:u_abc`
export type TupleKey = { object: string; relation: string; user: UserRef };

/**
 * Maximum number of group-membership hops the local Postgres store follows
 * when resolving a subject's groups. A grant reachable only beyond this depth
 * is denied. Cycles terminate immediately via the visited set; the cap bounds
 * non-cyclic group chains as well.
 */
export const MAX_GROUP_DEPTH = 8;

export interface ZanzibarClient {
  /** Checks whether `user` has `permission` on `object`. */
  check(object: string, permission: WildcardPermission, user: UserRef): Promise<boolean>;
  /** Lists every tuple on an object (group memberships included). */
  list(object: string): Promise<TupleKey[]>;
}

const MERCHANT_OBJECT_PREFIX = `${OBJECT_TYPES.MERCHANT}:`;

function objectOf(merchantId: number): string {
  return `${OBJECT_TYPES.MERCHANT}:${merchantId}`;
}

/**
 * Parses a `merchant:<id>` object reference produced by `objectOf`.
 * Returns `null` for malformed strings (wrong prefix, empty id, extra `:` or
 * `#` delimiters) so both `check` and `list` refuse rather than forwarding a
 * partial id.
 */
function parseMerchantObjectId(object: string): string | null {
  if (!object.startsWith(MERCHANT_OBJECT_PREFIX)) return null;
  const objectId = object.slice(MERCHANT_OBJECT_PREFIX.length);
  if (objectId.length === 0 || objectId.includes(':') || objectId.includes('#')) {
    return null;
  }
  return objectId;
}

/**
 * SpiceDB HTTP client.
 *
 * Speaks the SpiceDB/Kubernetes-style check over REST. `auth` is the token
 * from the SPICEDB_PRESHARED_KEY / API key; requests carry it as a bearer
 * token. Every call is a plain fetch, so this runs on the edge runtime.
 */
export class SpiceDBClient implements ZanzibarClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  async check(object: string, permission: WildcardPermission, user: UserRef): Promise<boolean> {
    const objectId = parseMerchantObjectId(object);
    if (!objectId) return false;

    const res = await fetch(`${this.baseUrl}/v1/relationships/check`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        consistency: { minimize_latency: true },
        resource: {
          object_type: OBJECT_TYPES.MERCHANT,
          object_id: objectId,
        },
        permission,
        subject: { object: { object_type: 'user', object_id: user.replace(/^user:/, '') } },
      }),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`SpiceDB check failed: ${res.status}`);
    const body = (await res.json()) as { permitted?: boolean };
    return body.permitted === true;
  }

  async list(object: string): Promise<TupleKey[]> {
    const objectId = parseMerchantObjectId(object);
    if (!objectId) {
      throw new Error(`Invalid Zanzibar object reference: ${object}`);
    }

    const res = await fetch(`${this.baseUrl}/v1/relationships/read`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        tuple_filter: {
          resource: { object_type: OBJECT_TYPES.MERCHANT, object_id: objectId },
        },
      }),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`SpiceDB read failed: ${res.status}`);
    const body = (await res.json()) as {
      relationship_tuples?: {
        relationship: {
          resource: { object_id: string };
          relation: string;
          subject: { object?: { object_id: string }; userset?: { userset_id: string } };
        };
      }[];
    };
    return (body.relationship_tuples ?? []).map(({ relationship }) => {
      const subjectId = relationship.subject.object?.object_id ?? '';
      const userset = relationship.subject.userset?.userset_id
        ? `#${relationship.subject.userset.userset_id}`
        : '';
      return {
        object: objectOf(Number(relationship.resource.object_id)),
        relation: relationship.relation,
        user: `user:${subjectId}${userset}`,
      };
    });
  }
}

/** A delegating client that falls back from SpiceDB to the local store. */
export class DelegatingZanzibarClient implements ZanzibarClient {
  constructor(
    private readonly remote: ZanzibarClient | null,
    private readonly local: ZanzibarClient,
  ) {}

  async check(object: string, permission: WildcardPermission, user: UserRef): Promise<boolean> {
    if (this.remote) {
      try {
        return await this.remote.check(object, permission, user);
      } catch {
        // A cluster outage must not lock merchants out of their dashboard;
        // the local store is the same semantics and always present.
        return this.local.check(object, permission, user);
      }
    }
    return this.local.check(object, permission, user);
  }

  async list(object: string): Promise<TupleKey[]> {
    if (this.remote) {
      try {
        return await this.remote.list(object);
      } catch {
        // Mirror `check`: during a SpiceDB outage, return the local Postgres
        // `role_tuples` store rather than throwing on the roles page. This list
        // is partial with respect to any remote-only or un-replicated cluster
        // tuples (such as group memberships written only to SpiceDB), so it
        // reflects only locally persisted tuples until the cluster recovers.
        return this.local.list(object);
      }
    }
    return this.local.list(object);
  }
}

/**
 * Postgres-backed local store built on `role_tuples`.
 *
 * Every table uses FORCE row-level security, so both reads and writes are
 * scoped to the connection's accensa.merchant_id — the same pattern as
 * payments. A merchant can only ever see or grant its own role tuples.
 */
export class PostgresZanzibarStore implements ZanzibarClient {
  constructor(private readonly client: Client) {}

  async check(object: string, permission: WildcardPermission, user: UserRef): Promise<boolean> {
    const objectId = parseMerchantObjectId(object);
    const merchantId = objectId ? Number(objectId) : NaN;
    if (!Number.isInteger(merchantId) || merchantId <= 0) return false;

    const res = await this.client.query<{
      object?: string;
      relation: string;
      user?: string;
    }>(`SELECT object, relation, "user" FROM role_tuples WHERE merchant_id = $1`, [merchantId]);

    // Expand the subject through local group membership tuples. A membership
    // tuple is (object = `group:<id>`, relation = `member`, user = subject):
    // a user in `group:ops` matches a `group:ops#member` grant. Nested groups
    // are followed breadth-first up to MAX_GROUP_DEPTH hops; the visited set
    // also stops cycles from looping.
    const subjects = new Set<UserRef>([user]);
    let frontier = new Set<UserRef>([user]);
    for (let depth = 0; depth < MAX_GROUP_DEPTH && frontier.size > 0; depth += 1) {
      const next = new Set<UserRef>();
      for (const row of res.rows) {
        if (row.relation !== RELATIONS.MEMBER) continue;
        if (!row.object?.startsWith(`${OBJECT_TYPES.GROUP}:`)) continue;
        if (!row.user || !frontier.has(row.user)) continue;

        const groupRef = `${row.object}#${row.relation}`;
        if (!subjects.has(groupRef)) {
          subjects.add(groupRef);
          next.add(groupRef);
        }
      }
      frontier = next;
    }

    // Only relations the schema defines grant anything; any other value
    // (a typo, `pending`, `admin`) grants nothing.
    for (const row of res.rows) {
      if (typeof row.object === 'string' && row.object !== object) continue;
      if (typeof row.user === 'string' && !subjects.has(row.user)) continue;
      if (
        Object.hasOwn(RELATION_GRANTS, row.relation) &&
        RELATION_GRANTS[row.relation].includes(permission)
      )
        return true;
    }
    return false;
  }

  async list(object: string): Promise<TupleKey[]> {
    const objectId = parseMerchantObjectId(object);
    const merchantId = objectId ? Number(objectId) : NaN;
    if (!Number.isInteger(merchantId) || merchantId <= 0) return [];
    const res = await this.client.query<{ relation: string; user: string }>(
      `SELECT relation, "user" FROM role_tuples WHERE merchant_id = $1 ORDER BY relation, "user"`,
      [merchantId],
    );
    return res.rows.map((r) => ({ object, relation: r.relation, user: r.user as UserRef }));
  }
}

/**
 * Builds the client the routes use. Reads SPICEDB_* env vars at construction
 * time; a cluster that has never been provisioned simply falls back to the
 * Postgres table.
 */
export function zanzibarClient(client: Client | null): ZanzibarClient | null {
  if (!client) return null;
  const baseUrl = process.env.SPICEDB_API_URL;
  const token = process.env.SPICEDB_API_TOKEN ?? process.env.SPICEDB_PRESHARED_KEY ?? '';
  const remote = baseUrl ? new SpiceDBClient(baseUrl, token) : null;
  return new DelegatingZanzibarClient(remote, new PostgresZanzibarStore(client));
}

export { objectOf };
export { permissionOf };
