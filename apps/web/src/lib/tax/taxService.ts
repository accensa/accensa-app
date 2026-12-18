import { useMemo } from 'react';
import { fromStroops, toStroops } from '../money';

const STROOPS_PER_CENT = 100_000n;

/** Converts a decimal rate to an exact fraction from its decimal representation. */
function rateToFraction(rate: number): { numerator: bigint; denominator: bigint } {
  if (!Number.isFinite(rate) || rate <= 0) return { numerator: 0n, denominator: 1n };
  const text = rate.toString().toLowerCase();
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(text);
  if (!match) return { numerator: 0n, denominator: 1n };
  const whole = match[1];
  const fraction = match[2] ?? '';
  const exponent = match[3] ? Number(match[3]) : 0;
  let numerator = BigInt(whole + fraction);
  let denominator = 10n ** BigInt(fraction.length);
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
  else denominator *= 10n ** BigInt(-exponent);
  return { numerator, denominator };
}

/**
 * Integer division with round half-up (away from zero) for non-negative
 * numerators and positive denominators: remainders >= half the denominator
 * round up to the next minor unit (cent).
 */
function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

function formatStroopsDecimal(stroops: bigint): string {
  const fixed = fromStroops(stroops);
  const [whole, frac = ''] = fixed.split('.');
  const trimmed = frac.replace(/0+$/, '');
  const decimals = trimmed.length > 2 ? trimmed : trimmed.padEnd(2, '0');
  return `${whole}.${decimals}`;
}

function formatBpsAsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(Math.abs(bps % 100)).padStart(2, '0');
  return `${whole}.${frac}%`;
}

export type ProductTaxClassification = 'standard' | 'digital_service' | 'physical_goods' | 'exempt';

export type TaxRuleType = 'EU_VAT' | 'US_STATE' | 'STANDARD_GLOBAL';

export class UnknownTaxJurisdictionError extends Error {
  readonly country: string;
  readonly postalCode: string;

  constructor(country: string, postalCode: string) {
    const trimmed = postalCode.trim();
    const detail = trimmed ? `postal code "${trimmed}"` : 'missing postal code';
    super(
      `Cannot compute US state sales tax for ${detail}: state is not in US_STATE_RATES and no merchant standardRate or customRates override was provided`,
    );
    this.name = 'UnknownTaxJurisdictionError';
    this.country = country;
    this.postalCode = postalCode;
  }
}

export interface MerchantTaxRule {
  type: TaxRuleType;
  standardRate?: number; // e.g. 0.10 for 10%
  customRates?: Record<string, number>;
  exemptClassifications?: ProductTaxClassification[];
}

export interface TaxCalculationInput {
  subtotal: string;
  country?: string;
  postalCode?: string;
  classification?: ProductTaxClassification;
  rule?: MerchantTaxRule;
}

export interface TaxBreakdown {
  jurisdiction: string;
  type: TaxRuleType;
  rate: number;
  percentage: number;
  amount: string;
  subtotal: string;
  totalWithTax: string;
  receiptMetadata: {
    tax_type: string;
    tax_jurisdiction: string;
    tax_rate_bps: number;
    tax_amount: string;
  };
  accountingExport: {
    jurisdiction: string;
    rule: TaxRuleType;
    rate_formatted: string;
    taxable_subtotal: string;
    tax_collected: string;
    currency: string;
  };
}

export const EU_VAT_RATES: Record<string, number> = {
  AT: 0.2,
  BE: 0.21,
  BG: 0.2,
  CY: 0.19,
  CZ: 0.21,
  DE: 0.19,
  DK: 0.25,
  EE: 0.22,
  ES: 0.21,
  FI: 0.255,
  FR: 0.2,
  GR: 0.24,
  HR: 0.25,
  HU: 0.27,
  IE: 0.23,
  IT: 0.22,
  LT: 0.21,
  LU: 0.17,
  LV: 0.21,
  MT: 0.18,
  NL: 0.21,
  PL: 0.23,
  PT: 0.23,
  RO: 0.19,
  SE: 0.25,
  SI: 0.22,
  SK: 0.2,
};

export const US_STATE_RATES: Record<string, number> = {
  CA: 0.0725,
  NY: 0.04,
  TX: 0.0625,
  FL: 0.06,
  WA: 0.065,
  IL: 0.0625,
  PA: 0.06,
  OR: 0.0,
  DE: 0.0,
  MT: 0.0,
  NH: 0.0,
  AK: 0.0,
};

export function lookupUSStateByPostalCode(postalCode: string): string | null {
  const match = /^(\d{5})(?:-\d{4})?$/.exec(postalCode.trim());
  if (!match) return null;
  const zip = match[1];

  if (zip >= '90000' && zip <= '96199') return 'CA';
  if (zip >= '10000' && zip <= '14999') return 'NY';
  if (zip >= '75000' && zip <= '79999') return 'TX';
  if (zip >= '32000' && zip <= '34999') return 'FL';
  if (zip >= '98000' && zip <= '99499') return 'WA';
  if (zip >= '60000' && zip <= '62999') return 'IL';
  if (zip >= '19000' && zip <= '19699') return 'PA';
  if (zip >= '97000' && zip <= '97999') return 'OR';
  if (zip >= '19700' && zip <= '19999') return 'DE';
  if (zip >= '59000' && zip <= '59999') return 'MT';
  if (zip >= '03000' && zip <= '03899') return 'NH';
  if (zip >= '99500' && zip <= '99999') return 'AK';

  return null;
}

/**
 * Calculates tax in integer minor units (stroops and basis points) from a
 * decimal string subtotal. Half-cent ties are rounded half-up (away from zero):
 * any remainder >= 0.5 cent rounds up to the next cent.
 */
export function calculateTax({
  subtotal,
  country = 'US',
  postalCode = '',
  classification = 'standard',
  rule,
}: TaxCalculationInput): TaxBreakdown {
  const subtotalStroops = toStroops(subtotal) ?? 0n;
  const normCountry = country.trim().toUpperCase();
  const ruleType =
    rule?.type ??
    (normCountry === 'US'
      ? 'US_STATE'
      : EU_VAT_RATES[normCountry] !== undefined
        ? 'EU_VAT'
        : 'STANDARD_GLOBAL');

  const isExempt =
    classification === 'exempt' ||
    (rule?.exemptClassifications && rule.exemptClassifications.includes(classification));

  let rate = 0;
  let jurisdiction = normCountry;

  if (!isExempt && subtotalStroops > 0n) {
    if (rule?.customRates && rule.customRates[normCountry] !== undefined) {
      rate = rule.customRates[normCountry];
    } else if (ruleType === 'EU_VAT') {
      if (EU_VAT_RATES[normCountry] !== undefined) {
        rate = EU_VAT_RATES[normCountry];
        jurisdiction = `EU-${normCountry}`;
      } else {
        rate = rule?.standardRate ?? 0.2;
        jurisdiction = 'EU-VAT';
      }
    } else if (ruleType === 'US_STATE' && normCountry === 'US') {
      const state = postalCode ? lookupUSStateByPostalCode(postalCode) : null;
      if (state && US_STATE_RATES[state] !== undefined) {
        rate = US_STATE_RATES[state];
        jurisdiction = `US-${state}`;
      } else if (rule?.standardRate !== undefined) {
        rate = rule.standardRate;
        jurisdiction = 'US-CUSTOM';
      } else {
        throw new UnknownTaxJurisdictionError(normCountry, postalCode);
      }
    } else if (ruleType === 'STANDARD_GLOBAL') {
      rate = rule?.standardRate ?? 0.08;
      jurisdiction = `${normCountry}-GLOBAL`;
    } else {
      rate = rule?.standardRate ?? 0;
      jurisdiction = normCountry;
    }
  }

  const taxRateBps = Math.round(rate * 10_000);
  const percentage = taxRateBps / 100;
  const rateFraction = rateToFraction(rate);
  const taxCents =
    subtotalStroops > 0n && rateFraction.numerator > 0n
      ? divideRoundHalfUp(
          subtotalStroops * rateFraction.numerator,
          rateFraction.denominator * STROOPS_PER_CENT,
        )
      : 0n;
  const taxStroops = taxCents * STROOPS_PER_CENT;
  const totalStroops = subtotalStroops + taxStroops;

  const formattedSubtotal = formatStroopsDecimal(subtotalStroops);
  const formattedAmount = formatStroopsDecimal(taxStroops);
  const formattedTotal = formatStroopsDecimal(totalStroops);

  return {
    jurisdiction,
    type: ruleType,
    rate,
    percentage,
    amount: formattedAmount,
    subtotal: formattedSubtotal,
    totalWithTax: formattedTotal,
    receiptMetadata: {
      tax_type: ruleType,
      tax_jurisdiction: jurisdiction,
      tax_rate_bps: taxRateBps,
      tax_amount: formattedAmount,
    },
    accountingExport: {
      jurisdiction,
      rule: ruleType,
      rate_formatted: formatBpsAsPercent(taxRateBps),
      taxable_subtotal: formattedSubtotal,
      tax_collected: formattedAmount,
      currency: 'USDC',
    },
  };
}

export function useTaxCalculation(input: TaxCalculationInput): TaxBreakdown {
  const { subtotal, country, postalCode, classification, rule } = input;
  return useMemo(
    () => calculateTax({ subtotal, country, postalCode, classification, rule }),
    [subtotal, country, postalCode, classification, rule],
  );
}
