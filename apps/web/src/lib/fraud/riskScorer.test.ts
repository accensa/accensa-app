import { describe, expect, it } from 'vitest';
import {
  createCachedIpReputationProvider,
  evaluatePaymentRisk,
  MAX_IP_REPUTATION_CACHE_ENTRIES,
} from './riskScorer';

describe('evaluatePaymentRisk', () => {
  it('scores proxy, country mismatch, and velocity evidence without exceeding 100', () => {
    const result = evaluatePaymentRisk({
      ipCountryCode: 'us',
      billingCountryCode: 'ca',
      failedAttemptsInWindow: 6,
      reputation: { isTor: true, isDatacenterProxy: true },
    });

    expect(result.score).toBe(100);
    expect(result.requiresManualReview).toBe(true);
    expect(result.countryCode).toBe('US');
    expect(result.reasons).toContain('Tor exit node');
  });

  it('leaves a residential matching-country payment low risk', () => {
    expect(
      evaluatePaymentRisk({
        ipCountryCode: 'US',
        billingCountryCode: 'us',
        failedAttemptsInWindow: 1,
      }),
    ).toMatchObject({ score: 0, requiresManualReview: false });
  });

  it('caches provider lookups for the configured lifetime', async () => {
    let calls = 0;
    const provider = createCachedIpReputationProvider(
      { lookup: async () => ({ isTor: ++calls > 0 }) },
      60_000,
    );

    await provider.lookup('203.0.113.8');
    await provider.lookup('203.0.113.8');
    expect(calls).toBe(1);
  });

  it('bounds the cache and evicts the oldest entry when full', async () => {
    const provider = createCachedIpReputationProvider(
      { lookup: async () => ({ isTor: false }) },
      60_000,
      3,
    );

    for (let i = 1; i <= 5; i++) {
      await provider.lookup(`203.0.113.${i}`);
    }
    // The provider does not expose size; verify eviction by observing a lookup
    // call when re-requesting the oldest evicted IP.
    let calls = 0;
    const counting = createCachedIpReputationProvider(
      { lookup: async () => ({ isTor: ++calls > 0 }) },
      60_000,
      3,
    );
    for (let i = 1; i <= 3; i++) await counting.lookup(`203.0.113.${i}`);
    expect(calls).toBe(3);
    await counting.lookup('203.0.113.1'); // still cached
    expect(calls).toBe(3);
    await counting.lookup('203.0.113.4'); // evicts .1
    await counting.lookup('203.0.113.1'); // must call provider again
    expect(calls).toBe(5);
  });

  it('removes an expired entry on access', async () => {
    let calls = 0;
    const provider = createCachedIpReputationProvider(
      { lookup: async () => ({ isTor: ++calls > 0 }) },
      0,
    );

    await provider.lookup('203.0.113.8');
    await provider.lookup('203.0.113.8');
    expect(calls).toBe(2);
  });

  it('uses a bounded default cache size', () => {
    expect(MAX_IP_REPUTATION_CACHE_ENTRIES).toBeGreaterThan(0);
  });
});
