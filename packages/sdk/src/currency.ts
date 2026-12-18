/**
 * Multi-currency price formatting helpers (#144).
 *
 * Provides locale-aware formatting for Stellar asset amounts with proper
 * decimal handling, thousands separators, and currency symbol display.
 *
 * Usage:
 *   import { formatPrice, formatPriceWithSymbol, parseAssetCode } from '@accensa/sdk/currency';
 *
 *   formatPrice('1234567.8912345', 7);           // "1,234,567.8912345"
 *   formatPriceWithSymbol('0.5', 7, 'USDC');     // "0.5000000 USDC"
 *   parseAssetCode('EURC-GDXE...');               // "EURC"
 */

import { fromStroops, toStroops } from './price-formatter';

/** Default decimal precision for Stellar native asset (XLM). */
export const XLM_DECIMALS = 7;

/**
 * Format a decimal string amount with the given number of decimal places.
 *
 * Uses integer stroop arithmetic (`toStroops` / `fromStroops`) so amounts never
 * pass through IEEE 754 floating-point parsing. Uses `Intl.NumberFormat` on
 * `bigint` for locale-aware thousands separators and decimal points, falling
 * back to basic comma/dot formatting when `Intl` is unavailable.
 *
 * @param amount   Decimal string (e.g. "1234567.89")
 * @param decimals Number of decimal places the asset uses (default 7)
 * @param locale   BCP-47 locale string (default "en-US")
 */
export function formatPrice(
  amount: string,
  decimals: number = XLM_DECIMALS,
  locale: string = 'en-US',
): string {
  const stroops = toStroops(amount);
  if (stroops === null) return amount;

  const clampedDecimals = Math.max(0, Math.min(Math.trunc(decimals), XLM_DECIMALS));
  const negative = stroops < 0n;
  let absStroops = negative ? -stroops : stroops;

  // Round to `clampedDecimals` fraction digits using half-up rounding on the bigint.
  if (clampedDecimals < XLM_DECIMALS) {
    const trim = 10n ** BigInt(XLM_DECIMALS - clampedDecimals);
    absStroops = ((absStroops + trim / 2n) / trim) * trim;
  }

  const [intStr, rawFrac = ''] = fromStroops(absStroops).split('.');
  const fracStr = rawFrac.slice(0, clampedDecimals).replace(/0+$/, '');
  const sign = negative && absStroops > 0n ? '-' : '';

  const hasIntl = typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function';
  let intFormatted: string;
  let decimalSep = '.';

  if (hasIntl) {
    const intFormatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    intFormatted = intFormatter.format(BigInt(intStr));
    if (fracStr) {
      decimalSep =
        new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === 'decimal')
          ?.value ?? '.';
    }
  } else {
    intFormatted = intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  return fracStr ? `${sign}${intFormatted}${decimalSep}${fracStr}` : `${sign}${intFormatted}`;
}

/**
 * Format a price with a currency/asset symbol.
 *
 * @param amount   Decimal string
 * @param decimals Asset decimal places
 * @param symbol   Asset code or currency symbol (e.g. "USDC", "EURC", "XLM")
 * @param locale   BCP-47 locale string
 */
export function formatPriceWithSymbol(
  amount: string,
  decimals: number = XLM_DECIMALS,
  symbol: string = 'XLM',
  locale: string = 'en-US',
): string {
  const formatted = formatPrice(amount, decimals, locale);
  return `${formatted} ${symbol}`;
}

/**
 * Parse the asset code from a Stellar asset identifier.
 *
 * Accepts:
 *   - "XLM" (native)
 *   - "USDC-GDXY..." (alphanumeric with issuer)
 *   - "GDXY..." (pure issuer, returns first 4 chars)
 *
 * @param asset Asset string from the indexer
 */
export function parseAssetCode(asset: string | null | undefined): string {
  if (!asset || asset === 'native') return 'XLM';
  const dashIdx = asset.indexOf('-');
  if (dashIdx > 0) return asset.substring(0, dashIdx);
  // Pure issuer key — use first 4 chars as short code
  if (asset.length > 4) return asset.substring(0, 4);
  return asset;
}

/**
 * Format an amount with its detected asset code.
 *
 * Convenience wrapper that parses the asset code and formats with symbol.
 *
 * @param amount  Decimal string
 * @param asset   Asset identifier (e.g. "USDC-GDXY..." or "native")
 * @param locale  BCP-47 locale string
 */
export function formatAssetAmount(
  amount: string,
  asset: string | null | undefined,
  locale: string = 'en-US',
): string {
  const code = parseAssetCode(asset);
  const decimals = asset === 'native' || !asset ? XLM_DECIMALS : 7;
  return formatPriceWithSymbol(amount, decimals, code, locale);
}
