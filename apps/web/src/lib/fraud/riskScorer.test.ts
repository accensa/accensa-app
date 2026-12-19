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

  it.each([
    [4, 0, false],
    [5, 20, true],
    [6, 20, true],
  ])('scores %i failed attempts at %i when the limit is 5', (attempts, score, flagged) => {
    const result = evaluatePaymentRisk({ failedAttemptsInWindow: attempts });
    expect(result.score).toBe(score);
    expect(result.reasons.includes('At least 5 failed attempts in 15 minutes')).toBe(flagged);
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

  it.each([
    {
      label: 'narrower window above limit',
      windowMinutes: 5,
      failedAttemptsInWindow: 6,
      expectedScore: 20,
      expectedReasons: ['At least 5 failed attempts in 5 minutes'],
    },
    {
      label: 'narrower window at limit',
      windowMinutes: 5,
      failedAttemptsInWindow: 5,
      expectedScore: 20,
      expectedReasons: ['At least 5 failed attempts in 5 minutes'],
    },
    {
      label: 'equal window above limit',
      windowMinutes: 15,
      failedAttemptsInWindow: 6,
      expectedScore: 20,
      expectedReasons: ['At least 5 failed attempts in 15 minutes'],
    },
    {
      label: 'equal window at limit',
      windowMinutes: 15,
      failedAttemptsInWindow: 5,
      expectedScore: 20,
      expectedReasons: ['At least 5 failed attempts in 15 minutes'],
    },
    {
      label: 'wider window above scaled limit',
      windowMinutes: 30,
      failedAttemptsInWindow: 11,
      expectedScore: 20,
      expectedReasons: ['At least 10 failed attempts in 30 minutes'],
    },
    {
      label: 'wider window at scaled limit',
      windowMinutes: 30,
      failedAttemptsInWindow: 10,
      expectedScore: 20,
      expectedReasons: ['At least 10 failed attempts in 30 minutes'],
    },
    {
      label: 'non-multiple wider window rounds scaled limit up',
      windowMinutes: 20,
      failedAttemptsInWindow: 8,
      expectedScore: 20,
      expectedReasons: ['At least 7 failed attempts in 20 minutes'],
    },
    {
      label: 'non-multiple wider window at ceiling limit',
      windowMinutes: 20,
      failedAttemptsInWindow: 7,
      expectedScore: 20,
      expectedReasons: ['At least 7 failed attempts in 20 minutes'],
    },
    {
      label: 'non-positive window is ignored',
      windowMinutes: 0,
      failedAttemptsInWindow: 50,
      expectedScore: 0,
      expectedReasons: [],
    },
    {
      label: 'non-finite window is ignored',
      windowMinutes: Number.POSITIVE_INFINITY,
      failedAttemptsInWindow: 50,
      expectedScore: 0,
      expectedReasons: [],
    },
  ])(
    'evaluates velocity for $label',
    ({ windowMinutes, failedAttemptsInWindow, expectedScore, expectedReasons }) => {
      const result = evaluatePaymentRisk({
        windowMinutes,
        failedAttemptsInWindow,
      });

      expect(result.score).toBe(expectedScore);
      expect(result.reasons).toEqual(expectedReasons);
    },
  );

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
