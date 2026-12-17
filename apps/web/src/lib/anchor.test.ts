import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { buildBatch, receiptLeaf, verifyReceipt } from '@accensa/sdk';
import {
  buildPreview,
  getProof,
  loadUnanchored,
  persistPreview,
  selectionHashOf,
  unixSeconds,
  type AnchorablePayment,
  type BuiltPreview,
} from './anchor';

function payment(overrides: Partial<AnchorablePayment> & { tx_hash: string }): AnchorablePayment {
  return {
    ledger: 100,
    payer: 'GABC',
    amount: '1500000',
    asset: 'native',
    ts: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function tx(n: number): string {
  return createHash('sha256').update(String(n)).digest('hex');
}

describe('unixSeconds', () => {
  it('converts an ISO timestamp to seconds, not milliseconds', () => {
    expect(unixSeconds('1970-01-01T00:00:01.000Z')).toBe(1);
    expect(unixSeconds('1970-01-01T00:00:01.900Z')).toBe(1);
  });

  it('pins the second-precision and unparseable cases', () => {
    expect(unixSeconds('1970-01-01T00:00:01Z')).toBe(1);
    expect(() => unixSeconds('nope')).toThrow('unparseable timestamp: nope');
  });
});

describe('selectionHashOf', () => {
  it('is stable for the same ordered set and sensitive to order', () => {
    const a = tx(1);
    const b = tx(2);
    expect(selectionHashOf([a, b])).toBe(selectionHashOf([a, b]));
    expect(selectionHashOf([a, b])).not.toBe(selectionHashOf([b, a]));
  });

  it('pins the hash for two entries', () => {
    expect(selectionHashOf(['a', 'b'])).toBe(
      '7e18f737311b2dc3b2f269dd78396b0351f14fb66efa879f768cb23181883c78',
    );
  });
});

describe('buildPreview', () => {
  it('throws when there is nothing to anchor', () => {
    expect(() => buildPreview([])).toThrow(/no unanchored payments/);
  });

  it('builds a tree whose proofs verify locally against the previewed root', () => {
    const payments = [
      payment({ tx_hash: tx(1), ledger: 10 }),
      payment({ tx_hash: tx(2), ledger: 11 }),
    ];
    const preview = buildPreview(payments);

    expect(preview.count).toBe(2);
    expect(preview.startLedger).toBe(10);
    expect(preview.endLedger).toBe(11);
    expect(preview.periodStart).toBe(unixSeconds(payments[0].ts));
    expect(preview.periodEnd).toBe(unixSeconds(payments[1].ts));

    const leaves = payments.map((p) => receiptLeaf(p.tx_hash));
    const independently = buildBatch(leaves);
    expect(preview.root).toBe(independently.root);

    for (const p of payments) {
      const { leaf, proof } = preview.proofs[p.tx_hash];
      expect(leaf).toBe(receiptLeaf(p.tx_hash));
      expect(verifyReceipt(leaf, proof, preview.root)).toBe(true);
    }
  });

  it('uses receiptLeaf(tx_hash) so a third party with only the hash can recompute it', () => {
    const hash = tx(9);
    const preview = buildPreview([payment({ tx_hash: hash })]);
    expect(preview.payments[0].leaf).toBe(receiptLeaf(hash));
    expect(preview.root).toBe(receiptLeaf(hash));
    expect(preview.proofs[hash].proof).toEqual([]);
  });
});

describe('loadUnanchored', () => {
  it('returns one payment with params forwarded', async () => {
    const paramsSeen: unknown[][] = [];
    const client = {
      query: vi.fn(async (_sql: string, params?: unknown[]) => {
        paramsSeen.push(params ?? []);
        return {
          rows: [
            {
              tx_hash: 'tx',
              ledger: 7,
              payer: 'G',
              amount: '1.5',
              asset: 'native',
              ts: '2026-01-01T00:00:00Z',
            },
          ],
          rowCount: 1,
        };
      }),
    };
    const result = await loadUnanchored(client as never, { fromLedger: 5 });
    expect(result).toHaveLength(1);
    expect(result[0].ledger).toBe(7);
    expect(result[0].amount).toBe('1.5');
    expect(paramsSeen[0]).toEqual([5]);
  });
});

describe('persistPreview', () => {
  it('returns recorded status when an existing row exists', async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return {
          rows: [{ batch_id: '7', status: 'recorded', anchor_tx: null, root: 'root' }],
          rowCount: 1,
        };
      }),
    };
    const preview = {
      selectionHash: 'h',
      root: 'root',
      count: 1,
      periodStart: 1,
      periodEnd: 2,
      startLedger: 1,
      endLedger: 2,
      payments: [],
      proofs: {},
    } as unknown as BuiltPreview;
    const result = await persistPreview(client as never, preview);
    expect(result.existing).toEqual({ batchId: 7, status: 'recorded', anchorTx: null });
    expect(queries.some((q) => /INSERT INTO receipt_batches/i.test(q))).toBe(false);
  });
});

describe('getProof', () => {
  it('returns null when no rows', async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    const result = await getProof(client as never, 'tx');
    expect(result).toBeNull();
  });
});

describe('buildPreview empty selection (#1019)', () => {
  it('throws the exact message when there is nothing to anchor', () => {
    let message = '';
    try {
      buildPreview([]);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe('no unanchored payments in this selection');
  });
});
