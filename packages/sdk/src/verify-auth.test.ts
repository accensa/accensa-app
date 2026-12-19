import { describe, it, expect } from 'vitest';
import { verifyAuth, verifyToken, extractMerchantId } from './verify-auth';

function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function createToken(payload: object, secret: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const data = `${encodedHeader}.${encodedPayload}`;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  const encodedSignature = Buffer.from(signature)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${data}.${encodedSignature}`;
}

describe('verify-auth', () => {
  const secret = 'test-secret-key-1234567890';
  const issuer = 'test-issuer';

  describe('verifyAuth', () => {
    it('rejects a missing Authorization header', async () => {
      const req = new Request('https://example.com/api', { headers: {} });
      const result = await verifyAuth(req, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'No authorization header' });
    });

    it('rejects a header that does not start with Bearer', async () => {
      const req = new Request('https://example.com/api', {
        headers: { authorization: 'Basic token123' },
      });
      const result = await verifyAuth(req, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid authorization format' });
    });

    it('rejects a header with incorrect parts', async () => {
      const req = new Request('https://example.com/api', {
        headers: { authorization: 'Bearer' },
      });
      const result = await verifyAuth(req, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid authorization format' });
    });

    it.each(['bearer', 'Bearer', 'BEARER'])(
      'accepts the %s scheme and reaches the token check',
      async (scheme) => {
        const now = Math.floor(Date.now() / 1000);
        const token = await createToken({ exp: now + 60, iss: issuer }, secret);
        const req = new Request('https://example.com/api', {
          headers: { authorization: `${scheme} ${token}` },
        });
        const result = await verifyAuth(req, { secret, issuer });
        expect(result.valid).toBe(true);
        expect(result.payload).toBeDefined();
      },
    );

    it('still refuses a scheme other than bearer in any casing', async () => {
      for (const scheme of ['basic', 'Basic', 'BASIC', 'token']) {
        const req = new Request('https://example.com/api', {
          headers: { authorization: `${scheme} abc.def.ghi` },
        });
        const result = await verifyAuth(req, { secret, issuer });
        expect(result).toEqual({ valid: false, error: 'Invalid authorization format' });
      }
    });

    it('does not accept a missing token after the scheme', async () => {
      const req = new Request('https://example.com/api', {
        headers: { authorization: 'Bearer   ' },
      });
      const result = await verifyAuth(req, { secret, issuer });
      expect(result.valid).toBe(false);
      expect(result.payload).toBeUndefined();
    });
  });

  describe('verifyToken', () => {
    it('rejects a token that does not have three parts', async () => {
      const result = await verifyToken('header.payload', { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid token format' });
    });

    it('rejects a token with an expired timestamp beyond clockTolerance', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await createToken({ exp: now - 60, iss: issuer }, secret);
      const result = await verifyToken(token, { secret, issuer, clockTolerance: 10 });
      expect(result).toEqual({ valid: false, error: 'Token expired', expiresAt: now - 60 });
    });

    it('rejects a token that carries no exp claim', async () => {
      const token = await createToken({ iss: issuer }, secret);
      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Missing exp claim' });
    });

    it.each([
      ['a string', '3600'],
      ['zero', 0],
      ['a negative number', -1],
      ['null', null],
      ['a boolean', true],
    ])('rejects a token whose exp claim is %s', async (_label, exp) => {
      const token = await createToken({ exp, iss: issuer }, secret);
      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid exp claim' });
    });

    it('accepts a positive numeric exp and reports the expiry', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await createToken({ exp: now + 60, iss: issuer, merchantId: 'm-1' }, secret);
      const result = await verifyToken(token, { secret, issuer });
      expect(result.valid).toBe(true);
      expect(result.payload).toMatchObject({ merchantId: 'm-1' });
      expect(result.expiresAt).toBe(now + 60);
    });

    it('rejects an issuer mismatch', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await createToken({ exp: now + 60, iss: 'wrong-issuer' }, secret);
      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid issuer' });
    });

    it('rejects a token signed with a different secret', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await createToken(
        { exp: now + 60, iss: issuer },
        'wrong-secret-key-1234567890',
      );
      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid signature' });
    });

    it('successfully verifies a valid signed token', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await createToken({ exp: now + 60, iss: issuer, merchantId: 'm-1' }, secret);
      const result = await verifyToken(token, { secret, issuer });
      expect(result.valid).toBe(true);
      expect(result.payload).toBeDefined();
    });

    it('catches malformed base64url/JSON payloads and returns valid false', async () => {
      const result = await verifyToken('notbase64.badjson.sig', { secret, issuer });
      expect(result.valid).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  describe('extractMerchantId', () => {
    it('prefers merchantId, then sub, then null', () => {
      expect(extractMerchantId({ merchantId: '123', sub: '456' })).toBe('123');
      expect(extractMerchantId({ sub: '456' })).toBe('456');
      expect(extractMerchantId({})).toBeNull();
    });

    it('converts finite numeric claims to decimal strings and rejects empty or non-finite claims (#986)', () => {
      expect(extractMerchantId({ merchantId: 42 })).toBe('42');
      expect(typeof extractMerchantId({ merchantId: 42 })).toBe('string');
      expect(extractMerchantId({ sub: 99 })).toBe('99');
      expect(extractMerchantId({ merchantId: '' })).toBeNull();
      expect(extractMerchantId({ merchantId: '', sub: 'fallback' })).toBe('fallback');
      expect(extractMerchantId({ sub: '' })).toBeNull();
      expect(extractMerchantId({ merchantId: Number.NaN })).toBeNull();
      expect(extractMerchantId({ merchantId: Number.POSITIVE_INFINITY })).toBeNull();
      expect(extractMerchantId({ merchantId: { id: 1 } })).toBeNull();
    });
  });
});
