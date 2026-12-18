import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { ReceiptEmailProps } from '../../emails/ReceiptEmail';
import { EmailNotConfiguredError, sendReceiptEmail, type SendReceiptResult } from './index';

function props(overrides: Partial<ReceiptEmailProps> = {}): ReceiptEmailProps {
  // A complete literal per emails/ReceiptEmail.tsx, so a new required prop
  // fails this test rather than passing as a partial.
  return {
    txHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    merchantName: 'Ada Coffee',
    amount: '12.50 USDC',
    date: '2026-09-15',
    ...overrides,
  };
}

const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ['RESEND_API_KEY', 'RESEND_FROM']) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ['RESEND_API_KEY', 'RESEND_FROM']) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sendReceiptEmail', () => {
  it('throws a named EmailNotConfiguredError when no provider is configured', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(sendReceiptEmail('merchant@example.com', props())).rejects.toBeInstanceOf(
      EmailNotConfiguredError,
    );
    await expect(sendReceiptEmail('merchant@example.com', props())).rejects.toMatchObject({
      name: 'EmailNotConfiguredError',
    });
    expect(log).not.toHaveBeenCalled();
  });

  it('does not write the recipient address to the console', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'receipts@example.com';

    await sendReceiptEmail('private-buyer@example.com', props());

    expect(log).not.toHaveBeenCalled();
  });

  it('sends the rendered receipt through the configured provider', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'receipts@example.com';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const receipt = props();
    const result = await sendReceiptEmail('buyer@example.com', receipt);

    expect(result).toEqual({ status: 'sent' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer re_test_key',
      'Content-Type': 'application/json',
    });

    const body = JSON.parse(init.body);
    expect(body.from).toBe('receipts@example.com');
    expect(body.to).toEqual(['buyer@example.com']);
    expect(body.subject).toBe('Your receipt from Ada Coffee');
    expect(body.html).toContain('Ada Coffee');
    expect(body.html).toContain('Amount: 12.50 USDC');
    expect(body.html).toContain(receipt.txHash);
  });

  it('reports a provider HTTP failure instead of claiming success', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'receipts@example.com';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));

    await expect(sendReceiptEmail('buyer@example.com', props())).rejects.toThrow('HTTP 502');
  });

  it('returns a distinct result for each call and mutates neither props object', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'receipts@example.com';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));

    const first = props({ txHash: '1'.repeat(64) });
    const second = props({ merchantName: 'Second Merchant', txHash: '2'.repeat(64) });
    const firstBefore = structuredClone(first);
    const secondBefore = structuredClone(second);

    const firstResult = await sendReceiptEmail('one@example.com', first);
    const secondResult = await sendReceiptEmail('two@example.com', second);

    // Distinct objects: a shared singleton would let one caller's mutation
    // reach the next caller's result.
    expect(firstResult).not.toBe(secondResult);
    expect(firstResult).toEqual({ status: 'sent' });
    expect(secondResult).toEqual({ status: 'sent' });

    // The adapter reads the props; it must not write them.
    expect(first).toEqual(firstBefore);
    expect(second).toEqual(secondBefore);
  });

  it('has a typed two-argument signature and a Promise<SendReceiptResult> result', () => {
    expectTypeOf(sendReceiptEmail).parameters.toEqualTypeOf<[string, ReceiptEmailProps]>();
    expectTypeOf(sendReceiptEmail).returns.resolves.toEqualTypeOf<SendReceiptResult>();
  });
});
