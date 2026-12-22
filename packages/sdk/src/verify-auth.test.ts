import { describe, it, expect, vi } from 'vitest';
import { verifyAuth, verifyToken, extractMerchantId } from './verify-auth';

function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * base64url-encode `json` with trailing JSON-safe spaces so the encoded
 * segment length has the requested remainder modulo four, i.e. the decoder
 * has to restore a known number of `=` bytes:
 * remainder 0 -> 0 padding bytes, remainder 3 -> 1, remainder 2 -> 2.
 */
function base64UrlWithRemainder(json: string, remainder: 0 | 2 | 3): string {
  for (let extra = 0; extra < 8; extra += 1) {
    const candidate = base64UrlEncode(json + ' '.repeat(extra));
    if (candidate.length % 4 === remainder) return candidate;
  }
  throw new Error(`could not build a segment with remainder ${remainder}`);
}

/** HMAC-SHA256 `data` with `secret`, returned base64url without padding. */
async function signData(data: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return Buffer.from(signature)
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
  return `${data}.${await signData(data, secret)}`;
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

    describe('not-before claim', () => {
      const fixedNow = 1_700_000_000;

      async function verifyAtFixedNow(payload: object, clockTolerance?: number) {
        const token = await createToken(payload, secret);
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow * 1000);
        try {
          return await verifyToken(
            token,
            clockTolerance === undefined ? { secret, issuer } : { secret, issuer, clockTolerance },
          );
        } finally {
          nowSpy.mockRestore();
        }
      }

      it('accepts a token whose nbf is in the past', async () => {
        const result = await verifyAtFixedNow({
          exp: fixedNow + 3600,
          nbf: fixedNow - 10,
          iss: issuer,
        });
        expect(result.valid).toBe(true);
      });

      it('accepts a token with nbf inside the clock tolerance', async () => {
        const result = await verifyAtFixedNow(
          { exp: fixedNow + 3600, nbf: fixedNow + 10, iss: issuer },
          30,
        );
        expect(result.valid).toBe(true);
      });

      it('accepts a token with nbf exactly at the clock tolerance boundary', async () => {
        const result = await verifyAtFixedNow(
          { exp: fixedNow + 3600, nbf: fixedNow + 30, iss: issuer },
          30,
        );
        expect(result.valid).toBe(true);
      });

      it('rejects a token whose nbf is later than now plus clockTolerance', async () => {
        const result = await verifyAtFixedNow(
          { exp: fixedNow + 3600, nbf: fixedNow + 31, iss: issuer },
          30,
        );
        expect(result).toEqual({ valid: false, error: 'Token not yet valid' });
      });

      it.each([
        ['a string', '3600'],
        ['null', null],
        ['a boolean', true],
        ['an object', { at: 1 }],
      ])('rejects a token whose nbf claim is %s', async (_label, nbf) => {
        const result = await verifyAtFixedNow({
          exp: fixedNow + 3600,
          nbf,
          iss: issuer,
        });
        expect(result).toEqual({ valid: false, error: 'Invalid nbf claim' });
      });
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

    const paddingCases: Array<[string, 0 | 2 | 3]> = [
      ['no', 0],
      ['one byte of', 3],
      ['two bytes of', 2],
    ];

    it.each(paddingCases)(
      'decodes a payload and signature with %s padding restored',
      async (_label, remainder) => {
        const now = Math.floor(Date.now() / 1000);
        const payloadB64 = base64UrlWithRemainder(
          JSON.stringify({ exp: now + 60, iss: issuer, merchantId: 'm-1' }),
          remainder,
        );
        const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
        const data = `${headerB64}.${payloadB64}`;
        // The HMAC-SHA256 signature is 43 base64url characters, so it always
        // needs one `=` byte restored - the same path as a real token.
        const token = `${data}.${await signData(data, secret)}`;

        const result = await verifyToken(token, { secret, issuer });
        expect(result.valid).toBe(true);
        expect(result.payload).toMatchObject({ iss: issuer, merchantId: 'm-1' });
        expect(result.expiresAt).toBe(now + 60);
      },
    );

    it('rejects a segment containing a character outside the base64url alphabet', async () => {
      const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
      const token = `${headerB64}.payload!with-an-exclamation.sig`;

      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid token format' });
    });

    it('rejects a segment whose length cannot be repaired by padding', async () => {
      const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
      const token = `${headerB64}.A.sig`;

      const result = await verifyToken(token, { secret, issuer });
      expect(result).toEqual({ valid: false, error: 'Invalid token format' });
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
