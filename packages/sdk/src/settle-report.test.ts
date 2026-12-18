import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { reportSettlement } from '../index';
import { HttpError } from '../retry';
import {
  AccensaAuthError,
  AccensaContractError,
  AccensaError,
  AccensaNetworkError,
} from './errors';
import {
  SETTLE_ENDPOINT,
  settleEndpointUrl,
  signSettleReport,
  toSettleHookPayload,
  toSettleReportError,
} from './settle-report';

const { privateKey: TEST_PRIV, publicKey: TEST_PUB } = generateKeyPairSync('ed25519');
const TEST_PRIVATE_KEY_HEX = TEST_PRIV.export({ type: 'pkcs8', format: 'der' })
  .subarray(-32)
  .toString('hex');

const TX = 'a'.repeat(64);
const SETTLE_URL = `https://accensa.test${SETTLE_ENDPOINT}`;
const httpError = (status: number) => new HttpError(new Response(null, { status }));

/** A settlement with only the fields the indexer cannot do without. */
const settlement = (overrides: Partial<Parameters<typeof toSettleHookPayload>[0]> = {}) => ({
  txHash: TX,
  route: '/api/v1/pay',
  method: 'POST',
  ...overrides,
});

describe('settleEndpointUrl', () => {
  it('appends the settle endpoint', () => {
    expect(settleEndpointUrl('https://accensa.test')).toBe(SETTLE_URL);
  });

  it('does not double a trailing slash', () => {
    expect(settleEndpointUrl('https://accensa.test/')).toBe(SETTLE_URL);
  });

  it('strips multiple trailing slashes while preserving a base path (#987)', () => {
    expect(settleEndpointUrl('https://accensa.test//')).toBe(SETTLE_URL);
    expect(settleEndpointUrl('https://accensa.test///')).toBe(SETTLE_URL);
    expect(settleEndpointUrl('https://accensa.test/indexer')).toBe(
      `https://accensa.test/indexer${SETTLE_ENDPOINT}`,
    );
    expect(settleEndpointUrl('https://accensa.test/indexer//')).toBe(
      `https://accensa.test/indexer${SETTLE_ENDPOINT}`,
    );
  });
});

describe('toSettleHookPayload', () => {
  it('maps a settlement onto the wire field names', () => {
    // Every key is snake_cased on the wire, and the mapping is the whole
    // reason this function exists: the spec, not the in-process names, decides
    // what goes on the wire.
    const payload = toSettleHookPayload(
      settlement({ requestId: 'req-1', payer: 'GABC', amount: '10', network: 'testnet' }),
    );
    expect(payload).toMatchObject({
      tx_hash: TX,
      route: '/api/v1/pay',
      method: 'POST',
      request_id: 'req-1',
      payer: 'GABC',
      amount: '10',
      network: 'testnet',
    });
  });

  it('leaves optional fields undefined so they are dropped from the signed body', () => {
    const payload = toSettleHookPayload(settlement());
    expect(payload.request_id).toBeUndefined();
    expect(payload.payer).toBeUndefined();
    expect(payload.amount).toBeUndefined();
    expect(payload.network).toBeUndefined();
  });

  it('normalizes the method before signing', () => {
    expect(toSettleHookPayload(settlement({ method: ' put ' })).method).toBe('PUT');
  });
});

describe('signSettleReport — send-time reported_at stamping', () => {
  it('stamps reported_at from the injected clock and signs fresh bytes per call', async () => {
    const base = toSettleHookPayload(settlement());
    const times = [new Date('2026-06-01T12:00:00.000Z'), new Date('2026-06-01T12:06:00.000Z')];
    let i = 0;
    const clock = () => times[i++];

    const first = await signSettleReport(base, TEST_PRIVATE_KEY_HEX, clock);
    const second = await signSettleReport(base, TEST_PRIVATE_KEY_HEX, clock);

    expect(first.body.reported_at).toBe('2026-06-01T12:00:00.000Z');
    expect(second.body.reported_at).toBe('2026-06-01T12:06:00.000Z');
    expect(first.body.reported_at).not.toBe(second.body.reported_at);
    expect(first.payload).not.toBe(second.payload);
    expect(first.signatureHex).not.toBe(second.signatureHex);
    expect(
      verify(null, Buffer.from(first.payload), TEST_PUB, Buffer.from(first.signatureHex, 'hex')),
    ).toBe(true);
    expect(
      verify(null, Buffer.from(second.payload), TEST_PUB, Buffer.from(second.signatureHex, 'hex')),
    ).toBe(true);
  });

  it('re-stamps reported_at and re-signs the body bytes on a retry', async () => {
    const times = [new Date('2026-06-01T12:00:00.000Z'), new Date('2026-06-01T12:06:00.000Z')];
    let i = 0;
    const clock = () => times[i++];

    const okBody = JSON.stringify({ recorded: true, txHash: TX });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(okBody, { status: 200 }));

    const ok = await reportSettlement(settlement(), {
      indexerUrl: 'https://accensa.test',
      privateKeyHex: TEST_PRIVATE_KEY_HEX,
      fetchImpl,
      now: clock,
      retry: { maxRetries: 1, baseDelayMs: 1 },
    });

    expect(ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const firstInit = fetchImpl.mock.calls[0][1]!;
    const secondInit = fetchImpl.mock.calls[1][1]!;
    const firstBody = JSON.parse(firstInit.body as string) as { reported_at: string };
    const secondBody = JSON.parse(secondInit.body as string) as { reported_at: string };
    const firstSig = (firstInit.headers as Record<string, string>)['X-Signature'];
    const secondSig = (secondInit.headers as Record<string, string>)['X-Signature'];

    expect(firstBody.reported_at).toBe('2026-06-01T12:00:00.000Z');
    expect(secondBody.reported_at).toBe('2026-06-01T12:06:00.000Z');
    expect(firstBody.reported_at).not.toBe(secondBody.reported_at);
    expect(firstInit.body).not.toBe(secondInit.body);
    expect(firstSig).not.toBe(secondSig);

    // Both attempts must have valid signatures over their own exact body bytes.
    expect(
      verify(null, Buffer.from(firstInit.body as string), TEST_PUB, Buffer.from(firstSig, 'hex')),
    ).toBe(true);
    expect(
      verify(null, Buffer.from(secondInit.body as string), TEST_PUB, Buffer.from(secondSig, 'hex')),
    ).toBe(true);
  });
});

describe('toSettleReportError', () => {
  it.each([401, 403])('classifies %i as an auth error with status and path', (status) => {
    const error = toSettleReportError(httpError(status), TX, SETTLE_URL);
    expect(error).toBeInstanceOf(AccensaAuthError);
    expect(error).toMatchObject({ status, path: SETTLE_ENDPOINT });
    expect(error.message).toBe(`Accensa returned ${status} for ${TX}`);
  });

  it.each([400, 404, 500, 503])('classifies %i as a plain AccensaError', (status) => {
    const error = toSettleReportError(httpError(status), TX, SETTLE_URL);
    expect(error.constructor).toBe(AccensaError);
    expect(error.status).toBe(status);
  });

  it('wraps a thrown Error as a network error carrying the SETTLE_URL and cause', () => {
    const cause = new Error('ECONNRESET');
    const error = toSettleReportError(cause, TX, SETTLE_URL);
    expect(error).toBeInstanceOf(AccensaNetworkError);
    expect(error).toMatchObject({ url: SETTLE_URL, cause });
    expect(error.message).toContain('ECONNRESET');
  });

  it('stringifies a non-Error rejection into the message', () => {
    const error = toSettleReportError('socket hang up', TX, SETTLE_URL);
    expect(error).toBeInstanceOf(AccensaNetworkError);
    expect(error.message).toContain('socket hang up');
  });

  it('passes an AccensaError through unchanged, keeping its classification', () => {
    // Building the report can fail before anything is sent. Reporting that as
    // a network error would send the reader to check connectivity instead of
    // looking at the method they attributed the payment to.
    const contract = new AccensaContractError('bad method');
    const error = toSettleReportError(contract, TX, SETTLE_URL);
    expect(error).toBe(contract);
    expect(error).toBeInstanceOf(AccensaContractError);
    expect(error).not.toBeInstanceOf(AccensaNetworkError);
  });

  it('still classifies an auth error that reaches it as an auth error', () => {
    const auth = new AccensaAuthError('nope', { status: 401, path: SETTLE_ENDPOINT });
    expect(toSettleReportError(auth, TX, SETTLE_URL)).toBe(auth);
  });
});
