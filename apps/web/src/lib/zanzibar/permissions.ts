/**
 * Route-level authorization helpers for the App Router (#180).
 *
 * Next.js App Router routes do not share an express-style middleware stack,
 * so `requirePermission` here is an async function: call it at the top of a
 * route with the merchant id from `apps/web/src/proxy.ts`'s `x-accensa-merchant` header and
 * the permission the action needs. It returns a NextResponse (401/403) when
 * the call is not allowed, and null when it is.
 *
 * The check runs against the Zanzibar model in zanzibar/schema.ts via the
 * client in zanzibar/store.ts — SpiceDB when provisioned, the Postgres tuple
 * store otherwise. It is edge-safe (no Node-only APIs), so the same helper
 * guards edge functions.
 */
import { NextRequest, NextResponse } from 'next/server';
import { sessionFromRequest } from '@/lib/auth/request-session';
import { withMerchantClient } from '@/lib/db';
import { zanzibarClient, objectOf } from './store';
import { permissionOf, type WildcardPermission } from './schema';

export type AuthzResult = NextResponse | null;

/**
 * Checks that the request's merchant grants `permission` to `subject`
 * (a `user:<id>` ref, derived from the verified `accensa_session` JWT cookie).
 *
 * Request headers such as `x-accensa-sub` or `Authorization` are never trusted
 * here because public paths (e.g. `/api/auth`, `/api/verify`, `/api/hook/`,
 * `/api/receipts/`, `/api/inventory/`, `/api/status`) bypass the proxy's
 * session gate. When `opts.subject` is omitted, the subject is resolved by
 * cryptographically verifying the `accensa_session` cookie via
 * `sessionFromRequest`. Non-HTTP callers (such as cron jobs) may still pass an
 * explicit `subject` alongside `merchant`.
 */
export async function authorize(
  permission: WildcardPermission | string,
  opts: {
    merchant?: { id: number } | null;
    subject?: string | null;
    request?: NextRequest | Request;
  },
): Promise<AuthzResult> {
  const permissionName = permissionOf(permission);
  if (!permissionName) {
    return NextResponse.json({ error: `unknown permission: ${permission}` }, { status: 400 });
  }

  const merchant = opts.merchant;
  if (!merchant) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let subject = opts.subject?.trim() || null;
  if (!subject && opts.request) {
    try {
      const session = await sessionFromRequest(opts.request);
      subject = session?.publicKey ?? null;
    } catch {
      subject = null;
    }
  }
  if (!subject) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userRef = subject.startsWith('user:') ? subject : `user:${subject}`;

  const allowed = await withMerchantClient(merchant.id, async (client) => {
    const z = zanzibarClient(client);
    if (!z) return false;
    return z.check(objectOf(merchant.id), permissionName, userRef);
  });

  if (!allowed) {
    return NextResponse.json({ error: `Permission denied: ${permissionName}` }, { status: 403 });
  }
  return null;
}

/** Convenience: true/false variant for route bodies that don't want 401/403. */
export async function can(
  permission: WildcardPermission,
  opts: Parameters<typeof authorize>[1],
): Promise<boolean> {
  return (await authorize(permission, opts)) === null;
}
