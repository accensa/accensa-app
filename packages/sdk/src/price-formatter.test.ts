import { describe, it, expect } from 'vitest';
import {
  toStroops,
  fromStroops,
  formatStroops,
  formatPriceCompact,
  assetSymbol,
  TOKENS,
} from './price-formatter';

describe('toStroops / fromStroops', () => {
  it('round-trips a 7-decimal amount', () => {
    expect(toStroops('12.5000000')).toBe(125_000_000n);
    expect(fromStroops(125_000_000n)).toBe('12.5000000');
  });

  it('handles a bare integer', () => {
    expect(toStroops('5')).toBe(50_000_000n);
  });

  it('pads short fractions rather than misreading them', () => {
    expect(toStroops('0.1')).toBe(1_000_000n);
  });

  it('preserves a single stroop', () => {
    expect(toStroops('0.0000001')).toBe(1n);
    expect(fromStroops(1n)).toBe('0.0000001');
  });

  it('handles negatives', () => {
    expect(toStroops('-2.5')).toBe(-25_000_000n);
    expect(fromStroops(-25_000_000n)).toBe('-2.5000000');
  });

  it('returns null for unparseable input', () => {
    expect(toStroops('abc')).toBeNull();
    expect(toStroops('')).toBeNull();
  });

  it('refuses amounts with more than seven decimals', () => {
    expect(toStroops('1.1234567')).toBe(11_234_567n);
    expect(toStroops('1.12345678')).toBeNull();
    expect(toStroops('-1.12345678')).toBeNull();
  });
});

describe('formatStroops', () => {
  it('formats XLM with symbol', () => {
    expect(formatStroops('12500000', 'native')).toBe('1.25 XLM');
  });

  it('formats USDC with symbol', () => {
    expect(formatStroops('10000000', 'USDC')).toBe('1.00 USDC');
  });

  it('groups thousands', () => {
    expect(formatStroops('12345678000000', 'native')).toBe('1,234,567.80 XLM');
  });

  it('handles small amounts with many decimals', () => {
    expect(formatStroops('1', 'native')).toBe('0.0000001 XLM');
  });

  it('returns input unchanged when unparseable', () => {
    expect(formatStroops('n/a', 'native')).toBe('n/a');
  });

  it('rejects a decimal amount: it is not a stroop count (#984)', () => {
    expect(formatStroops('1.25', 'native')).toBe('1.25');
    const stroops = toStroops('1.25');
    expect(stroops).not.toBeNull();
    expect(formatStroops(String(stroops), 'native')).toBe('1.25 XLM');
  });

  it('defaults to XLM when no asset provided', () => {
    expect(formatStroops('10000000')).toBe('1.00 XLM');
  });

  it('handles unknown assets by using the asset code as symbol', () => {
    expect(formatStroops('50000000', 'BTC:GA...')).toBe('5.00 BTC');
  });

  it('formats hyphen-delimited USDC identifiers with the token symbol', () => {
    expect(
      formatStroops('10000000', 'USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'),
    ).toBe('1.00 USDC');
  });

  it('handles unknown hyphen-delimited assets by using the asset code as symbol', () => {
    expect(formatStroops('50000000', 'BTC-GA...')).toBe('5.00 BTC');
  });
});

describe('formatPriceCompact', () => {
  it('formats without symbol', () => {
    expect(formatPriceCompact('12500000')).toBe('1.25');
  });

  it('groups thousands', () => {
    expect(formatPriceCompact('12345678000000')).toBe('1,234,567.80');
  });

  it('returns input unchanged when unparseable', () => {
    expect(formatPriceCompact('n/a')).toBe('n/a');
  });
});

describe('assetSymbol', () => {
  it('maps native to XLM', () => {
    expect(assetSymbol('native')).toBe('XLM');
  });

  it('maps null to XLM', () => {
    expect(assetSymbol(null)).toBe('XLM');
  });

  it('extracts the code from a SEP-11 identifier', () => {
    expect(assetSymbol('USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')).toBe(
      'USDC',
    );
  });

  it('extracts the code from a hyphen-delimited identifier', () => {
    expect(assetSymbol('USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')).toBe(
      'USDC',
    );
  });

  it('extracts unknown codes from hyphen-delimited identifiers', () => {
    expect(assetSymbol('BTC-GA...')).toBe('BTC');
  });
});

describe('TOKENS', () => {
  it('defines native and USDC', () => {
    expect(TOKENS.native.symbol).toBe('XLM');
    expect(TOKENS.USDC.symbol).toBe('USDC');
  });
});
