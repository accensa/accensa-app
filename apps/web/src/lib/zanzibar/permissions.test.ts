import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT } from 'jose';

const mocks = vi.hoisted(() => {
  const check = vi.fn(async (_object: string, _permission: string, _user: string) => false);
  return {
    check,
    zanzibarClient: vi.fn(() => ({ check, list: vi.fn() })),
    withMerchantClient: vi.fn(
      async (_merchantId: number, callback: (client: object) => Promise<unknown>) => callback({}),
    ),
  };
});

vi.mock('@/lib/db', () => ({ withMerchantClient: mocks.withMerchantClient }));
vi.mock('./store', () => ({
  zanzibarClient: mocks.zanzibarClient,
  objectOf: (merchantId: number) => `merchant:${merchantId}`,
}));

import { authorize, can } from './permissions';
import { PERMISSIONS } from './schema';

const MERCHANT = { id: 7 };
const TEST_JWT_SECRET = 'test-zanzibar-permissions-jwt-secret';

function requestWith(headers: Record<string, string> = {}, url = 'http://localhost/api/roles') {
  return new Request(url, { headers });
}

async function signedSessionCookie(publicKey: string, secret = TEST_JWT_SECRET): Promise<string> {
  const token = await new SignJWT({ publicKey, role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret));
  return `accensa_session=${token}`;
}

describe('authorize (#830)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET_KEY', TEST_JWT_SECRET);
    mocks.check.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns 400 for an unknown permission before touching the store', async () => {
    const res = await authorize('self_destruct', { merchant: MERCHANT, subject: 'u_abc' });

    expect(res?.status).toBe(400);
    expect(await res?.json()).toEqual({ error: 'unknown permission: self_destruct' });
    expect(mocks.withMerchantClient).not.toHaveBeenCalled();
  });

  it('returns 401 when no merchant resolves', async () => {
    const res = await authorize(PERMISSIONS.VIEW_PAYMENTS, {});

    expect(res?.status).toBe(401);
    expect(await res?.json()).toEqual({ error: 'Unauthorized' });
    expect(mocks.withMerchantClient).not.toHaveBeenCalled();
  });

  it('returns 401 when no subject is supplied or present on the request', async () => {
    const explicit = await authorize(PERMISSIONS.VIEW_PAYMENTS, { merchant: MERCHANT });
    const fromHeaders = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      request: requestWith(),
    });

    expect(explicit?.status).toBe(401);
    expect(fromHeaders?.status).toBe(401);
    expect(mocks.withMerchantClient).not.toHaveBeenCalled();
  });

  it('refuses forged x-accensa-sub or Authorization headers without a session', async () => {
    const forgedSub = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      request: requestWith({ 'x-accensa-sub': 'u_attacker' }, 'http://localhost/api/receipts/1'),
    });
    const forgedBearer = await authorize(PERMISSIONS.VIEW_DASHBOARD, {
      merchant: MERCHANT,
      request: requestWith(
        { authorization: 'Bearer u_attacker' },
        'http://localhost/api/inventory/1',
      ),
    });
    const badCookie = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      request: requestWith({
        'x-accensa-sub': 'u_attacker',
        cookie: await signedSessionCookie('GWRONG', 'wrong-secret'),
      }),
    });

    expect(forgedSub?.status).toBe(401);
    expect(forgedBearer?.status).toBe(401);
    expect(badCookie?.status).toBe(401);
    expect(mocks.withMerchantClient).not.toHaveBeenCalled();
  });

  it('extracts the verified subject from the session cookie and ignores headers', async () => {
    const cookie = await signedSessionCookie('GVERIFIED123');
    const res = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      request: requestWith({
        cookie,
        'x-accensa-sub': 'u_forged',
        authorization: 'Bearer u_forged_bearer',
      }),
    });

    expect(res).toBeNull();
    expect(mocks.withMerchantClient).toHaveBeenCalledWith(7, expect.any(Function));
    expect(mocks.check).toHaveBeenCalledWith('merchant:7', 'view_payments', 'user:GVERIFIED123');
  });

  it('prefers an explicit subject (cron) and does not double-prefix a user ref', async () => {
    const res = await authorize(PERMISSIONS.MANAGE_TEAM, {
      merchant: MERCHANT,
      subject: 'user:u_explicit',
      request: requestWith({ 'x-accensa-sub': 'u_header' }),
    });

    expect(res).toBeNull();
    expect(mocks.check).toHaveBeenCalledWith('merchant:7', 'manage_team', 'user:u_explicit');
  });

  it('returns null when Zanzibar allows the check', async () => {
    const res = await authorize(PERMISSIONS.EDIT_MERCHANT, {
      merchant: MERCHANT,
      subject: 'u_abc',
    });

    expect(res).toBeNull();
  });

  it('returns 403 when Zanzibar denies the check or no client is available', async () => {
    mocks.check.mockResolvedValue(false);
    const denied = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      subject: 'u_abc',
    });

    mocks.zanzibarClient.mockReturnValueOnce(null as never);
    const noClient = await authorize(PERMISSIONS.VIEW_PAYMENTS, {
      merchant: MERCHANT,
      subject: 'u_abc',
    });

    expect(denied?.status).toBe(403);
    expect(await denied?.json()).toEqual({ error: 'Permission denied: view_payments' });
    expect(noClient?.status).toBe(403);
  });

  it('exposes the allow/deny decision through can()', async () => {
    const opts = { merchant: MERCHANT, subject: 'u_abc' };

    expect(await can(PERMISSIONS.VIEW_DASHBOARD, opts)).toBe(true);

    mocks.check.mockResolvedValue(false);
    expect(await can(PERMISSIONS.VIEW_DASHBOARD, opts)).toBe(false);
  });
});
