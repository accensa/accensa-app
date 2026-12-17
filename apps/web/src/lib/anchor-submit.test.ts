import { describe, expect, it, vi } from 'vitest';

vi.mock('./freighter', () => ({
  readStatus: vi.fn(async () => ({ kind: 'unavailable' })),
}));

import { submitAnchor } from './anchor-submit';

describe('submitAnchor', () => {
  it('fails when Freighter is unavailable', async () => {
    const result = await submitAnchor({
      root: 'a'.repeat(64),
      count: 1,
      periodStart: 1,
      periodEnd: 2,
      merchant: 'GABC',
    });
    expect(result).toEqual({
      status: 'failed',
      message: 'Freighter is not installed in this browser.',
    });
  });
});
