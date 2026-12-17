import { describe, expect, it } from 'vitest';
import {
  aggregateFunnel,
  compareRanges,
  monthRanges,
  percent,
  segmentFunnel,
  type CheckoutEvent,
  type FunnelStepKey,
} from './funnel';

const ORDER: FunnelStepKey[] = [
  'checkout_opened',
  'wallet_connected',
  'authorization_approved',
  'payment_settled',
];

/** A session that reached `depth` steps (1 to 4). */
function session(
  id: string,
  depth: number,
  opts: { ts?: number; device?: 'mobile' | 'desktop'; wallet?: string } = {},
): CheckoutEvent[] {
  return ORDER.slice(0, depth).map((step) => ({
    sessionId: id,
    step,
    ts: opts.ts ?? 1_000,
    device: opts.device ?? 'desktop',
    wallet: opts.wallet ?? 'freighter',
  }));
}

describe('percent', () => {
  it('is zero-division safe', () => {
    expect(percent(5, 0)).toBe(0);
    expect(percent(0, 0)).toBe(0);
    expect(percent(1, 4)).toBe(25);
  });
});

describe('aggregateFunnel', () => {
  it('returns an all-zero funnel for no events without NaN', () => {
    const r = aggregateFunnel([]);
    expect(r.steps.map((s) => s.count)).toEqual([0, 0, 0, 0]);
    for (const s of r.steps) {
      expect(Number.isFinite(s.conversionFromPrevious)).toBe(true);
      expect(Number.isFinite(s.conversionFromStart)).toBe(true);
      expect(s.dropOff).toBe(0);
    }
    expect(r.bottleneck).toBeNull();
    expect(r.overallConversion).toBe(0);
  });

  it('computes step and overall conversion', () => {
    // 10 open, 8 connect, 4 authorize, 2 settle
    const events = [
      ...Array.from({ length: 2 }, (_, i) => session(`a${i}`, 4)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`b${i}`, 3)).flat(),
      ...Array.from({ length: 4 }, (_, i) => session(`c${i}`, 2)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`d${i}`, 1)).flat(),
    ];
    const r = aggregateFunnel(events);
    expect(r.steps.map((s) => s.count)).toEqual([10, 8, 4, 2]);
    expect(r.steps.map((s) => s.conversionFromPrevious)).toEqual([100, 80, 50, 50]);
    expect(r.steps.map((s) => s.conversionFromStart)).toEqual([100, 80, 40, 20]);
    expect(r.overallConversion).toBe(20);
  });

  it('identifies the largest drop-off as the bottleneck (first wins ties)', () => {
    const events = [
      ...Array.from({ length: 2 }, (_, i) => session(`a${i}`, 4)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`b${i}`, 3)).flat(),
      ...Array.from({ length: 4 }, (_, i) => session(`c${i}`, 2)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`d${i}`, 1)).flat(),
    ];
    const r = aggregateFunnel(events);
    expect(r.bottleneck?.key).toBe('authorization_approved'); // 4 lost (50%) beats 2 lost (50%)
  });

  it('ranks bottleneck by sessions lost rather than a tiny 100% drop', () => {
    // 10 open -> 2 connect (lost 8, 80%) -> 2 authorize (lost 0, 0%) -> 0 settle (lost 2, 100%)
    const events = [
      ...Array.from({ length: 8 }, (_, i) => session(`drop-early-${i}`, 1)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`drop-late-${i}`, 3)).flat(),
    ];
    const r = aggregateFunnel(events);
    expect(r.steps.map((s) => s.count)).toEqual([10, 2, 2, 0]);
    expect(r.steps[1].dropOff).toBe(80);
    expect(r.steps[3].dropOff).toBe(100);
    // wallet_connected lost 8 sessions (80%), outranking payment_settled which lost 2 sessions (100%).
    expect(r.bottleneck?.key).toBe('wallet_connected');
    expect(r.bottleneck?.dropOff).toBe(80);
  });

  it('breaks equal sessions-lost ties by higher dropOff percentage', () => {
    // 10 open -> 6 connect (lost 4, 40%) -> 2 authorize (lost 4, 66.67%) -> 2 settle (lost 0, 0%)
    const events = [
      ...Array.from({ length: 4 }, (_, i) => session(`d1-${i}`, 1)).flat(),
      ...Array.from({ length: 4 }, (_, i) => session(`d2-${i}`, 2)).flat(),
      ...Array.from({ length: 2 }, (_, i) => session(`ok-${i}`, 4)).flat(),
    ];
    const r = aggregateFunnel(events);
    expect(r.steps.map((s) => s.count)).toEqual([10, 6, 2, 2]);
    // Both wallet_connected and authorization_approved lost 4 sessions; authorization_approved has higher dropOff (66.67% > 40%).
    expect(r.bottleneck?.key).toBe('authorization_approved');
    expect(r.bottleneck?.dropOff).toBeCloseTo(200 / 3);
  });

  it('counts a session once per step even with duplicate events', () => {
    const events = [...session('s', 2), ...session('s', 2)];
    expect(aggregateFunnel(events).steps.map((s) => s.count)).toEqual([1, 1, 0, 0]);
  });

  it('treats a later step as implying the earlier ones (lost upstream event)', () => {
    const events: CheckoutEvent[] = [
      { sessionId: 's', step: 'payment_settled', ts: 1, device: 'mobile', wallet: 'x' },
    ];
    expect(aggregateFunnel(events).steps.map((s) => s.count)).toEqual([1, 1, 1, 1]);
  });

  it('ignores events with an unknown step', () => {
    const events = [
      { sessionId: 's', step: 'teleported', ts: 1, device: 'mobile', wallet: 'x' },
    ] as unknown as CheckoutEvent[];
    expect(aggregateFunnel(events).steps[0].count).toBe(0);
  });

  it('has no bottleneck when nothing drops', () => {
    expect(aggregateFunnel(session('s', 4)).bottleneck).toBeNull();
  });

  it('applies the date range as [from, to)', () => {
    const events = [...session('in', 1, { ts: 100 }), ...session('edge', 1, { ts: 200 })];
    expect(aggregateFunnel(events, { range: { from: 100, to: 200 } }).steps[0].count).toBe(1);
  });

  it('matches wallet filters case-insensitively without mutating event wallets', () => {
    const mixedCaseAddress = 'GaBcDeFgHiJkLmNoPqRsTuVwXyZ234567';
    const events = [
      ...session('s1', 4, { wallet: mixedCaseAddress }),
      ...session('s2', 2, { wallet: mixedCaseAddress.toLowerCase() }),
      ...session('s3', 1, { wallet: 'GOTHERWALLET234567' }),
    ];

    const upperFilter = aggregateFunnel(events, { wallet: mixedCaseAddress.toUpperCase() });
    const lowerFilter = aggregateFunnel(events, { wallet: mixedCaseAddress.toLowerCase() });

    expect(upperFilter.steps.map((s) => s.count)).toEqual([2, 2, 1, 1]);
    expect(lowerFilter.steps.map((s) => s.count)).toEqual([2, 2, 1, 1]);
    // Original stored event wallet is not upper-cased or mutated.
    expect(events[0].wallet).toBe(mixedCaseAddress);
  });
});

describe('segmentFunnel', () => {
  const events = [
    ...session('m1', 4, { device: 'mobile', wallet: 'lobstr' }),
    ...session('m2', 1, { device: 'mobile', wallet: 'lobstr' }),
    ...session('m3', 1, { device: 'mobile', wallet: 'freighter' }),
    ...session('d1', 4, { device: 'desktop', wallet: 'freighter' }),
  ];

  it('splits by device, largest audience first', () => {
    const segs = segmentFunnel(events, 'device');
    expect(segs.map((s) => s.label)).toEqual(['mobile', 'desktop']);
    expect(segs[0].funnel.overallConversion).toBeCloseTo(100 / 3);
    expect(segs[1].funnel.overallConversion).toBe(100);
  });

  it('splits by wallet provider', () => {
    const segs = segmentFunnel(events, 'wallet');
    expect(segs.map((s) => [s.label, s.funnel.steps[0].count])).toEqual([
      ['freighter', 2],
      ['lobstr', 2],
    ]);
  });

  it('segment counts sum to the unsegmented total', () => {
    const total = aggregateFunnel(events).steps[0].count;
    const sum = segmentFunnel(events, 'device').reduce((n, s) => n + s.funnel.steps[0].count, 0);
    expect(sum).toBe(total);
  });

  it('merges wallet segments that differ only by case under one normalised label', () => {
    const mixedEvents = [
      ...session('w1', 4, { wallet: 'GABC1234' }),
      ...session('w2', 2, { wallet: 'gabc1234' }),
      ...session('w3', 1, { wallet: 'GaBc1234' }),
      ...session('w4', 4, { wallet: 'GXYZ9999' }),
    ];

    const segs = segmentFunnel(mixedEvents, 'wallet');
    expect(segs.map((s) => [s.label, s.funnel.steps[0].count])).toEqual([
      ['gabc1234', 3],
      ['gxyz9999', 1],
    ]);
  });

  it('matches per-segment aggregateFunnel output on a mixed fixture with filters and unknown steps', () => {
    const mixed: CheckoutEvent[] = [
      ...session('s1', 4, { ts: 150, device: 'mobile', wallet: 'lobstr' }),
      ...session('s2', 2, { ts: 160, device: 'mobile', wallet: 'lobstr' }),
      ...session('s3', 3, { ts: 170, device: 'desktop', wallet: 'freighter' }),
      ...session('s4', 1, { ts: 180, device: 'desktop', wallet: 'albedo' }),
      ...session('s5', 4, { ts: 190, device: 'mobile', wallet: 'albedo' }),
      // Duplicate event for s3
      ...session('s3', 2, { ts: 175, device: 'desktop', wallet: 'freighter' }),
      // Out-of-range event that must be excluded
      ...session('out', 4, { ts: 50, device: 'mobile', wallet: 'xbull' }),
      // Unknown step that must be ignored
      {
        sessionId: 'u1',
        step: 'future_step',
        ts: 175,
        device: 'mobile',
        wallet: 'lobstr',
      } as unknown as CheckoutEvent,
    ];
    const filters = { range: { from: 100, to: 200 } };

    const referenceSegment = (by: 'device' | 'wallet') => {
      const labels = [
        ...new Set(
          mixed
            .filter((e) => e.ts >= filters.range.from && e.ts < filters.range.to)
            .map((e) => e[by]),
        ),
      ];
      return labels
        .map((label) => ({
          label,
          funnel: aggregateFunnel(mixed, { ...filters, [by]: label }),
        }))
        .sort(
          (a, b) =>
            b.funnel.steps[0].count - a.funnel.steps[0].count || a.label.localeCompare(b.label),
        );
    };

    expect(segmentFunnel(mixed, 'device', filters)).toEqual(referenceSegment('device'));
    expect(segmentFunnel(mixed, 'wallet', filters)).toEqual(referenceSegment('wallet'));
  });

  it('filters and groups events in a single pass regardless of segment count', () => {
    const walletCount = 20;
    const raw: CheckoutEvent[] = Array.from({ length: walletCount }, (_, i) =>
      session(`sess-${i}`, (i % 4) + 1, {
        ts: 1_000 + i,
        device: i % 2 === 0 ? 'desktop' : 'mobile',
        wallet: `wallet-${String(i).padStart(2, '0')}`,
      }),
    ).flat();

    let elementReads = 0;
    const tracked = new Proxy(raw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          elementReads++;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const segments = segmentFunnel(tracked, 'wallet');
    expect(segments).toHaveLength(walletCount);
    // Previously (walletCount + 1) * raw.length passes; now strictly 1 pass over `events`.
    expect(elementReads).toBe(raw.length);
  });
});

describe('compareRanges', () => {
  it('reports per-step point deltas, current minus prior', () => {
    const cur = { from: 1_000, to: 2_000 };
    const pri = { from: 0, to: 1_000 };
    const events = [
      ...session('p1', 2, { ts: 10 }),
      ...session('p2', 1, { ts: 20 }), // prior: 50% wallet connect
      ...session('c1', 2, { ts: 1_010 }),
      ...session('c2', 2, { ts: 1_020 }), // current: 100% wallet connect
    ];
    const r = compareRanges(events, cur, pri);
    expect(r.deltaPoints).toEqual([0, 50, 0, 0]);
  });

  it('handles an empty prior period', () => {
    const r = compareRanges(
      session('c', 4, { ts: 1_500 }),
      { from: 1_000, to: 2_000 },
      { from: 0, to: 1_000 },
    );
    expect(r.prior.overallConversion).toBe(0);
    expect(r.deltaPoints.every(Number.isFinite)).toBe(true);
  });
});

describe('monthRanges', () => {
  it('returns adjacent UTC calendar months, including across a year boundary', () => {
    const { current, prior } = monthRanges(Date.UTC(2026, 0, 15));
    expect(current).toEqual({ from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 1, 1) });
    expect(prior).toEqual({ from: Date.UTC(2025, 11, 1), to: Date.UTC(2026, 0, 1) });
  });
});
