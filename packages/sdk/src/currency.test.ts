import { describe, expect, it } from 'vitest';
import { parseAssetCode, UNKNOWN_ASSET_CODE } from './currency';
import { assetSymbol, formatStroops } from './price-formatter';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

describe('parseAssetCode', () => {
  it.each([
    ['native', 'XLM'],
    [null, 'XLM'],
    [`USDC:${ISSUER}`, 'USDC'],
    [`USDC-${ISSUER}`, 'USDC'],
    [ISSUER, UNKNOWN_ASSET_CODE],
    ['BTC', 'BTC'],
  ])('parses %j as %s', (asset, expected) => {
    expect(parseAssetCode(asset)).toBe(expected);
  });
});

describe('shared asset labels', () => {
  it.each([
    ['native', 'XLM'],
    [`USDC:${ISSUER}`, 'USDC'],
    ['BTC', 'BTC'],
  ])('returns the same label for %j from every entry point', (asset, expected) => {
    expect(parseAssetCode(asset)).toBe(expected);
    expect(assetSymbol(asset)).toBe(expected);
    expect(formatStroops('10000000', asset)).toBe(`1.00 ${expected}`);
  });
});
