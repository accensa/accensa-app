import { createPrivateKey, createPublicKey, verify as edVerify } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { logger } from '../log.ts';
import { attemptDelivery } from './transport.ts';

const KEY_32_BYTES = '11'.repeat(32);

function publicKeyFor(seedHex: string) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.from(seedHex, 'hex'),
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  return createPublicKey(privateKey);
}

const base = {
  id: '7',
  url: 'https://merchant.example/hook',
  body: '{"tx_hash":"aa"}',
  signingKey: KEY_32_BYTES,
};

describe('attemptDelivery — the extracted HTTP edge of deliverDue (#350)', () => {
  it('reports a 2xx attempt as a plain status outcome', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const outcome = await attemptDelivery({ ...base, fetchImpl, timeoutMs: 1_000 });

    expect(outcome).toMatchObject({
      statusCode: 204,
      error: null,
      retryAfter: null,
      transportError: false,
      signingError: false,
    });
    expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
    const [, init] = fetchImpl.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(base.body);
    expect(headers['X-Signature']).toMatch(/^[0-9a-f]{128}$/);
    expect(headers['X-Accensa-Timestamp']).toMatch(/^\d+$/);
    expect(headers['X-Accensa-Delivery-Id']).toBe('7');

    // Signature binds X-Accensa-Timestamp and the unchanged body bytes;
    // changing the timestamp invalidates verification.
    const pubKey = publicKeyFor(KEY_32_BYTES);
    const sigBuf = Buffer.from(headers['X-Signature']!, 'hex');
    const ts = headers['X-Accensa-Timestamp']!;
    expect(edVerify(null, Buffer.from(`${ts}.${base.body}`, 'utf8'), pubKey, sigBuf)).toBe(true);
    expect(
      edVerify(null, Buffer.from(`${Number(ts) + 1}.${base.body}`, 'utf8'), pubKey, sigBuf),
    ).toBe(false);
  });

  it('surfaces a 5xx status and its Retry-After without calling it transport', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 503, headers: { 'retry-after': '12' } }),
    );
    const outcome = await attemptDelivery({ ...base, fetchImpl, timeoutMs: 1_000 });

    expect(outcome.statusCode).toBe(503);
    expect(outcome.error).toBe('HTTP 503');
    expect(outcome.retryAfter).toBe('12');
    expect(outcome.transportError).toBe(false);
    expect(outcome.signingError).toBe(false);
  });

  it('collapses a rejected fetch into a retryable transport error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error('ECONNRESET');
    });
    const outcome = await attemptDelivery({ ...base, fetchImpl, timeoutMs: 1_000 });

    expect(outcome).toMatchObject({
      statusCode: null,
      error: 'ECONNRESET',
      retryAfter: null,
      transportError: true,
      signingError: false,
    });
    expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a signing failure as a signingError without logging the key', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const badKey = 'not-a-32-byte-key-secret-value';
    try {
      const outcome = await attemptDelivery({
        ...base,
        signingKey: badKey,
        fetchImpl,
        timeoutMs: 1_000,
      });

      expect(outcome.statusCode).toBeNull();
      expect(outcome.transportError).toBe(false);
      expect(outcome.signingError).toBe(true);
      expect(outcome.error).toContain('WEBHOOK_SIGNING_KEY');
      expect(fetchImpl).not.toHaveBeenCalled();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(/configuration/i),
        expect.objectContaining({
          id: base.id,
          cause: 'configuration',
          signingError: true,
        }),
      );
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(badKey);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('gives up on a host that never answers, at the timeout', async () => {
    const hanging = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    const outcome = await attemptDelivery({ ...base, fetchImpl: hanging, timeoutMs: 20 });

    expect(outcome.statusCode).toBeNull();
    expect(outcome.error).toBe('webhook timeout');
    expect(outcome.transportError).toBe(true);
  }, 10_000);
});
