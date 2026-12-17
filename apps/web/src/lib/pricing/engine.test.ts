import { describe, it, expect } from 'vitest';
import { price, type PricingRule } from './engine';

const simpleMarkup: PricingRule[] = [
  {
    name: 'flat_5pct',
    priority: 1,
    effect: { kind: 'markup_pct', percent: '5' },
  },
];

describe('price() engine (#168)', () => {
  it('applies a flat percentage markup exactly', () => {
    const out = price(simpleMarkup, { merchant: 'GAAA' }, '100');
    expect(out).toEqual({
      base: '100',
      markup: '5',
      surcharge: '0',
      total: '105',
      applied: [{ rule: 'flat_5pct', effect: 'markup_pct:{"kind":"markup_pct","percent":"5"}' }],
    });
  });

  it('keeps decimal math exact (0.1 + 0.2 style)', () => {
    const out = price(
      [{ name: 'm', priority: 0, effect: { kind: 'markup_pct', percent: '10.5' } }],
      { merchant: 'GAAA' },
      '0.10',
    );
    expect(out.total).toBe('0.1105');
  });

  it('scales markup with quantity', () => {
    const out = price(
      [{ name: 'fixed', priority: 0, effect: { kind: 'markup_fixed', amount: '1' } }],
      { merchant: 'GAAA', quantity: 3 },
      '10',
    );
    expect(out.total).toBe('33');
  });

  it('applies only the first matching rule of each kind', () => {
    const rules: PricingRule[] = [
      { name: 'first', priority: 2, effect: { kind: 'markup_pct', percent: '10' } },
      { name: 'second', priority: 5, effect: { kind: 'markup_pct', percent: '99' } },
    ];
    const out = price(rules, { merchant: 'GAAA' }, '100');
    expect(out.markup).toBe('10');
    expect(out.applied).toHaveLength(1);
  });

  it('geo-tier rules match only their region', () => {
    const rules: PricingRule[] = [
      {
        name: 'eu_pct',
        priority: 0,
        match: { geo: 'eu' },
        effect: { kind: 'markup_pct', percent: '20' },
      },
      {
        name: 'na_pct',
        priority: 0,
        match: { geo: 'na' },
        effect: { kind: 'markup_pct', percent: '5' },
      },
    ];
    expect(price(rules, { merchant: 'GAAA', geo: 'eu' }, '100').total).toBe('120');
    expect(price(rules, { merchant: 'GAAA', geo: 'na' }, '100').total).toBe('105');
    expect(price(rules, { merchant: 'GAAA', geo: 'apac' }, '100').total).toBe('100');
  });

  it('volume tiers apply only in their range', () => {
    const rules: PricingRule[] = [
      {
        name: 'tier_under_10',
        priority: 0,
        match: { minQuantity: 1, maxQuantity: 10 },
        effect: { kind: 'markup_pct', percent: '10' },
      },
      {
        name: 'tier_10_plus',
        priority: 0,
        match: { minQuantity: 10 },
        effect: { kind: 'markup_pct', percent: '2' },
      },
    ];
    expect(price(rules, { merchant: 'GAAA', quantity: 5 }, '100').total).toBe('550');
    expect(price(rules, { merchant: 'GAAA', quantity: 20 }, '100').total).toBe('2040');
  });

  it('enforces a floor and records it in applied', () => {
    const rules: PricingRule[] = [
      { name: 'floor', priority: 0, effect: { kind: 'floor', amount: '150' } },
    ];
    const out = price(rules, { merchant: 'GAAA' }, '10');
    expect(out.total).toBe('150');
    expect(out.applied).toEqual([
      { rule: 'floor', effect: 'floor:{"kind":"floor","amount":"150"}' },
    ]);
  });

  it('records floor and markup in evaluation order when the floor raises the total', () => {
    const floorFirst: PricingRule[] = [
      { name: 'min_total', priority: 1, effect: { kind: 'floor', amount: '150' } },
      { name: 'flat_10pct', priority: 2, effect: { kind: 'markup_pct', percent: '10' } },
    ];
    const outFloorFirst = price(floorFirst, { merchant: 'GAAA' }, '100');
    expect(outFloorFirst.total).toBe('150');
    expect(outFloorFirst.applied).toEqual([
      { rule: 'min_total', effect: 'floor:{"kind":"floor","amount":"150"}' },
      { rule: 'flat_10pct', effect: 'markup_pct:{"kind":"markup_pct","percent":"10"}' },
    ]);

    const markupFirst: PricingRule[] = [
      { name: 'flat_10pct', priority: 1, effect: { kind: 'markup_pct', percent: '10' } },
      { name: 'min_total', priority: 2, effect: { kind: 'floor', amount: '150' } },
    ];
    const outMarkupFirst = price(markupFirst, { merchant: 'GAAA' }, '100');
    expect(outMarkupFirst.total).toBe('150');
    expect(outMarkupFirst.applied).toEqual([
      { rule: 'flat_10pct', effect: 'markup_pct:{"kind":"markup_pct","percent":"10"}' },
      { rule: 'min_total', effect: 'floor:{"kind":"floor","amount":"150"}' },
    ]);
  });

  it('omits a matched floor from applied when it does not raise the total', () => {
    const rules: PricingRule[] = [
      { name: 'flat_10pct', priority: 1, effect: { kind: 'markup_pct', percent: '10' } },
      { name: 'min_total', priority: 2, effect: { kind: 'floor', amount: '50' } },
    ];
    const out = price(rules, { merchant: 'GAAA' }, '100');
    expect(out.total).toBe('110');
    expect(out.applied).toEqual([
      { rule: 'flat_10pct', effect: 'markup_pct:{"kind":"markup_pct","percent":"10"}' },
    ]);
  });

  it('never negatives a total with a >100% surcharge', () => {
    const rules: PricingRule[] = [
      { name: 'surcharge', priority: 0, effect: { kind: 'surcharge_fixed', amount: '5' } },
    ];
    const out = price(rules, { merchant: 'GAAA' }, '1');
    expect(out.total).toBe('6');
  });

  it('rejects malformed decimals', () => {
    expect(() => price(simpleMarkup, { merchant: 'GAAA' }, 'abc')).toThrow(/invalid decimal/);
    expect(() => price(simpleMarkup, { merchant: 'GAAA' }, '')).toThrow(/invalid decimal/);
  });

  it('rejects a non-positive integer quantity', () => {
    expect(() => price(simpleMarkup, { merchant: 'GAAA', quantity: 0 }, '10')).toThrow(
      /positive integer/,
    );
  });

  it.each([
    { unitBase: '50', quantity: 1, expectedBase: '50', expectedMarkup: '0', expectedTotal: '50' },
    {
      unitBase: '50',
      quantity: 3,
      expectedBase: '150',
      expectedMarkup: '0',
      expectedTotal: '150',
    },
    {
      unitBase: '100',
      quantity: 1,
      expectedBase: '100',
      expectedMarkup: '10',
      expectedTotal: '110',
    },
    {
      unitBase: '100',
      quantity: 3,
      expectedBase: '300',
      expectedMarkup: '30',
      expectedTotal: '330',
    },
  ])(
    'evaluates minBase against unit price ($unitBase x $quantity) while still scaling returned base',
    ({ unitBase, quantity, expectedBase, expectedMarkup, expectedTotal }) => {
      const rules: PricingRule[] = [
        {
          name: 'unit_over_100',
          priority: 0,
          match: { minBase: '100' },
          effect: { kind: 'markup_pct', percent: '10' },
        },
      ];
      const out = price(rules, { merchant: 'GAAA', quantity }, unitBase);
      expect(out.base).toBe(expectedBase);
      expect(out.markup).toBe(expectedMarkup);
      expect(out.total).toBe(expectedTotal);
    },
  );

  it.each([
    { unitBase: '50', quantity: 1, expectedBase: '50', expectedMarkup: '5', expectedTotal: '55' },
    {
      unitBase: '50',
      quantity: 3,
      expectedBase: '150',
      expectedMarkup: '15',
      expectedTotal: '165',
    },
    {
      unitBase: '100',
      quantity: 1,
      expectedBase: '100',
      expectedMarkup: '0',
      expectedTotal: '100',
    },
    {
      unitBase: '100',
      quantity: 3,
      expectedBase: '300',
      expectedMarkup: '0',
      expectedTotal: '300',
    },
  ])(
    'evaluates maxBase against unit price ($unitBase x $quantity) while still scaling returned base',
    ({ unitBase, quantity, expectedBase, expectedMarkup, expectedTotal }) => {
      const rules: PricingRule[] = [
        {
          name: 'unit_under_100',
          priority: 0,
          match: { maxBase: '100' },
          effect: { kind: 'markup_pct', percent: '10' },
        },
      ];
      const out = price(rules, { merchant: 'GAAA', quantity }, unitBase);
      expect(out.base).toBe(expectedBase);
      expect(out.markup).toBe(expectedMarkup);
      expect(out.total).toBe(expectedTotal);
    },
  );

  it('preserves insertion order for duplicate rule object references without mutating input', () => {
    const sharedRule: PricingRule = {
      name: 'shared_markup',
      priority: 1,
      effect: { kind: 'markup_pct', percent: '10' },
    };
    const otherRule: PricingRule = {
      name: 'other_markup',
      priority: 1,
      effect: { kind: 'markup_pct', percent: '25' },
    };
    const rules = [sharedRule, otherRule, sharedRule];
    const snapshot = [...rules];

    const out = price(rules, { merchant: 'GAAA' }, '100');

    expect(out.markup).toBe('10');
    expect(out.applied).toEqual([
      { rule: 'shared_markup', effect: 'markup_pct:{"kind":"markup_pct","percent":"10"}' },
    ]);
    expect(rules).toEqual(snapshot);

    // When the duplicate appears after another equal-priority rule, the earlier rule wins.
    const reordered = [otherRule, sharedRule, sharedRule];
    const out2 = price(reordered, { merchant: 'GAAA' }, '100');
    expect(out2.markup).toBe('25');
    expect(out2.applied[0].rule).toBe('other_markup');
  });

  it('stably sorts a large rule list (10,000 rules) without quadratic indexOf lookups', () => {
    const rules: PricingRule[] = Array.from({ length: 10_000 }, (_, i) => ({
      name: `rule_${i}`,
      priority: i % 5,
      effect: { kind: 'markup_fixed', amount: String(i + 1) },
    }));

    const out = price(rules, { merchant: 'GAAA' }, '100');

    // Index 0 has priority 0 and is first in insertion order.
    expect(out.markup).toBe('1');
    expect(out.total).toBe('101');
    expect(out.applied).toEqual([
      { rule: 'rule_0', effect: 'markup_fixed:{"kind":"markup_fixed","amount":"1"}' },
    ]);
  });
});
