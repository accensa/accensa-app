import { parseAssetCode } from '@accensa/sdk/currency';

/**
 * Decimal helpers for Stellar amounts.
 *
 * Amounts arrive from the API as decimal strings with 7 places, because that is
 * how they exist on the ledger. Everything here works in integer stroops via
 * bigint: no value passes through a float, so nothing is ever away.
 */

const SCALE = 7;
const SCALE_FACTOR = 10_000_000n;

/** Parses a decimal string into integer stroops. Returns null if unparseable. */
export function toStroops(amount: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(amount.trim());
  if (!match) return null;
  const [, sign, whole, frac = ''] = match;
  const padded = (frac + '0'.repeat(SCALE)).slice(0, SCALE);
  const value = BigInt(whole) * SCALE_FACTOR + BigInt(padded || '0');
  return sign === '-' ? -value : value;
}

/** Formats integer stroops as a decimal string with 7 places. */
export function fromStroops(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const frac = (abs % SCALE_FACTOR).toString().padStart(SCALE, '0');
  return `${negative ? '-' : ''}${abs / SCALE_FACTOR}.${frac}`;
}

export interface SkippedAmount {
  index: number;
  value: string;
}

export interface SumAmountsResult {
  total: string;
  skipped: SkippedAmount[];
}

export interface SumAmountsOptions {
  onSkipped?: (entry: SkippedAmount) => void;
}

/**
 * Sums decimal amount strings in integer stroops and reports any unparseable
 * entries (by index and raw value) rather than dropping them silently.
 */
export function sumAmountsWithSkipped(amounts: readonly string[]): SumAmountsResult {
  let total = 0n;
  const skipped: SkippedAmount[] = [];
  for (let index = 0; index < amounts.length; index++) {
    const value = amounts[index];
    const stroops = toStroops(value);
    if (stroops === null) {
      skipped.push({ index, value });
    } else {
      total += stroops;
    }
  }
  return { total: fromStroops(total), skipped };
}

/**
 * Sums decimal amount strings exactly in integer stroops.
 *
 * Pass `options.onSkipped` to observe any unparseable entry (with its index
 * and raw string) instead of silently omitting it, or use
 * `sumAmountsWithSkipped` for a structured `{ total, skipped }` result.
 */
export function sumAmounts(amounts: readonly string[], options?: SumAmountsOptions): string {
  const { total, skipped } = sumAmountsWithSkipped(amounts);
  if (options?.onSkipped) {
    for (const entry of skipped) {
      options.onSkipped(entry);
    }
  }
  return total;
}

/**
 * Formats an amount for display: thousands separators, at least `minDecimals`
 * places, trailing zeros beyond that trimmed.
 *
 * Grouping is applied to the integer part as a string, so large amounts are not
 * pushed through Number and corrupted.
 */
export function formatAmount(amount: string, minDecimals = 2): string {
  const clampedMinDecimals = Number.isFinite(minDecimals)
    ? Math.min(7, Math.max(0, Math.trunc(minDecimals)))
    : 0;
  const stroops = toStroops(amount);
  if (stroops === null) return amount;

  const fixed = fromStroops(stroops);
  const negative = fixed.startsWith('-');
  const [whole, frac = ''] = (negative ? fixed.slice(1) : fixed).split('.');

  let trimmed = frac.replace(/0+$/, '');
  if (trimmed.length < clampedMinDecimals) trimmed = trimmed.padEnd(clampedMinDecimals, '0');

  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${trimmed ? `.${trimmed}` : ''}`;
}

/** Human label for a SEP-11 asset identifier. */
export function assetLabel(asset: string | null): string {
  return parseAssetCode(asset);
}
