import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  CSP_REPORT_ENDPOINT,
  CSP_REPORT_GROUP,
  DEFAULT_CSP_CONNECT_SOURCES,
  reportingEndpointsHeader,
} from './csp-policy';

function extractDirective(policy: string, directiveName: string): string {
  const match = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${directiveName} `));
  if (!match) {
    throw new Error(`Missing directive: ${directiveName}`);
  }
  return match;
}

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

  it('does not include bare https: or wss: scheme wildcards in connect-src', () => {
    const prodPolicy = buildContentSecurityPolicy(validBase64Nonce);
    const devPolicy = buildContentSecurityPolicy(validBase64Nonce, true);

    for (const policy of [prodPolicy, devPolicy]) {
      const connectDirective = extractDirective(policy, 'connect-src');
      const tokens = connectDirective.split(/\s+/).slice(1);
      expect(tokens).not.toContain('https:');
      expect(tokens).not.toContain('http:');
      expect(tokens).not.toContain('wss:');
      expect(tokens).not.toContain('ws:');
      expect(tokens).not.toContain('*');
    }
  });

  it('names required RPC, indexer, explorer, and analytics origins in connect-src', () => {
    const policy = buildContentSecurityPolicy(validBase64Nonce);
    const connectDirective = extractDirective(policy, 'connect-src');
    const tokens = connectDirective.split(/\s+/).slice(1);

    for (const origin of DEFAULT_CSP_CONNECT_SOURCES) {
      expect(tokens).toContain(origin);
    }
    expect(tokens).toContain("'self'");
    expect(tokens).toContain('https://soroban-testnet.stellar.org');
    expect(tokens).toContain('https://mainnet.sorobanrpc.com');
    expect(tokens).toContain('https://horizon.stellar.org');
    expect(tokens).toContain('https://horizon-testnet.stellar.org');
    expect(tokens).toContain('https://stellar.expert');
    expect(tokens).toContain('https://*.ingest.sentry.io');
  });

  it('sanitizes configured RPC and Sentry DSN origins without leaking credentials', () => {
    const policy = buildContentSecurityPolicy(validBase64Nonce, false, {
      rpcUrl: 'https://rpc.custom-stellar.example/soroban/rpc',
      sentryDsn: 'https://secretkey123@o99999.ingest.custom-sentry.example/42',
    });
    const connectDirective = extractDirective(policy, 'connect-src');
    const tokens = connectDirective.split(/\s+/).slice(1);

    expect(tokens).toContain('https://rpc.custom-stellar.example');
    expect(tokens).toContain('https://o99999.ingest.custom-sentry.example');
    expect(connectDirective).not.toContain('secretkey123');
    expect(connectDirective).not.toContain('/soroban/rpc');
  });

  it('rejects non-https custom origins in production and allows localhost in dev', () => {
    const prodPolicy = buildContentSecurityPolicy(validBase64Nonce, false, {
      rpcUrl: 'http://localhost:8000',
    });
    const devPolicy = buildContentSecurityPolicy(validBase64Nonce, true, {
      rpcUrl: 'http://localhost:8000',
    });

    expect(extractDirective(prodPolicy, 'connect-src')).not.toContain('http://localhost:8000');
    expect(extractDirective(devPolicy, 'connect-src')).toContain('http://localhost:8000');
    expect(extractDirective(devPolicy, 'connect-src')).toContain('ws://localhost:*');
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
