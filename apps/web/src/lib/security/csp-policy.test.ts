import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  CSP_REPORT_ENDPOINT,
  CSP_REPORT_GROUP,
  reportingEndpointsHeader,
} from './csp-policy';

describe('CSP reporting policy', () => {
  const validBase64Nonce = btoa('550e8400-e29b-41d4-a716-446655440000');
  const validBase64UrlNonce = 'AbCdEfGhIjKlMnOpQrStUv-_';

  it('preserves the nonce policy and registers both report formats', () => {
    const policy = buildContentSecurityPolicy(validBase64Nonce);

    expect(policy).toContain(`script-src 'self' 'nonce-${validBase64Nonce}' 'strict-dynamic'`);
    expect(policy).toContain(`report-uri ${CSP_REPORT_ENDPOINT}`);
    expect(policy).toContain(`report-to ${CSP_REPORT_GROUP}`);
    expect(reportingEndpointsHeader()).toBe(`${CSP_REPORT_GROUP}="${CSP_REPORT_ENDPOINT}"`);
  });

  it('accepts base64url nonces of valid length', () => {
    const policy = buildContentSecurityPolicy(validBase64UrlNonce);
    expect(policy).toContain(`script-src 'self' 'nonce-${validBase64UrlNonce}' 'strict-dynamic'`);
  });

  it('allows eval only when explicitly building the development policy', () => {
    expect(buildContentSecurityPolicy(validBase64Nonce)).not.toContain("'unsafe-eval'");
    expect(buildContentSecurityPolicy(validBase64Nonce, true)).toContain("'unsafe-eval'");
  });

  it('rejects nonces containing quotes, spaces, semicolons, or invalid lengths', () => {
    expect(() => buildContentSecurityPolicy(`${validBase64Nonce}' 'unsafe-inline`)).toThrow(
      /Invalid CSP nonce/,
    );
    expect(() => buildContentSecurityPolicy(`${validBase64Nonce} extra`)).toThrow(
      /Invalid CSP nonce/,
    );
    expect(() => buildContentSecurityPolicy(`${validBase64Nonce}; script-src *`)).toThrow(
      /Invalid CSP nonce/,
    );
    expect(() => buildContentSecurityPolicy('too-short')).toThrow(/Invalid CSP nonce/);
    expect(() => buildContentSecurityPolicy('a'.repeat(65))).toThrow(/Invalid CSP nonce/);
    expect(() => buildContentSecurityPolicy('')).toThrow(/Invalid CSP nonce/);
  });
});
