export const CSP_REPORT_GROUP = 'accensa-csp';
export const CSP_REPORT_ENDPOINT = '/api/security/csp-report';

/**
 * Explicit connect-src allowlist replacing bare `https:` / `wss:` scheme wildcards.
 *
 * - `'self'`: same-origin API routes (`/api/*`), SSE sync stream (`/api/sync/stream`),
 *   exchange-rate proxy (`/api/rates`), and CSP violation reporting.
 * - `https://soroban-testnet.stellar.org` / `https://mainnet.sorobanrpc.com`:
 *   Stellar Soroban RPC endpoints used by client-side anchor & refund transaction submission.
 * - `https://horizon.stellar.org` / `https://horizon-testnet.stellar.org`:
 *   Stellar Horizon indexer endpoints for ledger and transaction-fee lookups.
 * - `https://stellar.expert`: Stellar Expert explorer origin.
 * - `https://*.ingest.sentry.io` / `https://*.ingest.us.sentry.io` / `https://*.ingest.de.sentry.io`:
 *   Sentry error and performance analytics ingest endpoints.
 */
export const DEFAULT_CSP_CONNECT_SOURCES = [
  "'self'",
  'https://soroban-testnet.stellar.org',
  'https://mainnet.sorobanrpc.com',
  'https://horizon.stellar.org',
  'https://horizon-testnet.stellar.org',
  'https://stellar.expert',
  'https://*.ingest.sentry.io',
  'https://*.ingest.us.sentry.io',
  'https://*.ingest.de.sentry.io',
] as const;

const DEVELOPMENT_WS_CONNECT_SOURCES = ['ws://localhost:*', 'ws://127.0.0.1:*'] as const;

const CSP_NONCE_MIN_LENGTH = 22;
const CSP_NONCE_MAX_LENGTH = 64;
const BASE64_NONCE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_NONCE_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

export interface CspOriginOptions {
  rpcUrl?: string;
  sentryDsn?: string;
}

function assertValidCspNonce(nonce: string): void {
  if (
    typeof nonce !== 'string' ||
    nonce.length < CSP_NONCE_MIN_LENGTH ||
    nonce.length > CSP_NONCE_MAX_LENGTH ||
    (!BASE64_NONCE_PATTERN.test(nonce) && !BASE64URL_NONCE_PATTERN.test(nonce))
  ) {
    throw new Error(
      `Invalid CSP nonce: expected a base64 or base64url string of ${CSP_NONCE_MIN_LENGTH}-${CSP_NONCE_MAX_LENGTH} characters`,
    );
  }
}

function parseConnectOrigin(rawUrl: string | undefined, allowLocalHttp: boolean): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') {
      return parsed.origin;
    }
    if (
      allowLocalHttp &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function buildConnectSources(allowDevelopmentEval: boolean, options?: CspOriginOptions): string[] {
  const sources = new Set<string>(DEFAULT_CSP_CONNECT_SOURCES);
  const configuredUrls = [
    options?.rpcUrl ?? process.env.NEXT_PUBLIC_STELLAR_RPC_URL,
    options?.sentryDsn ?? process.env.NEXT_PUBLIC_SENTRY_DSN,
  ];

  for (const rawUrl of configuredUrls) {
    const origin = parseConnectOrigin(rawUrl, allowDevelopmentEval);
    if (origin) {
      sources.add(origin);
    }
  }

  if (allowDevelopmentEval) {
    for (const devSource of DEVELOPMENT_WS_CONNECT_SOURCES) {
      sources.add(devSource);
    }
  }

  return [...sources];
}

export function buildContentSecurityPolicy(
  nonce: string,
  allowDevelopmentEval = false,
  options?: CspOriginOptions,
): string {
  assertValidCspNonce(nonce);
  const developmentEval = allowDevelopmentEval ? " 'unsafe-eval'" : '';
  const connectSrc = buildConnectSources(allowDevelopmentEval, options).join(' ');
  return `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${developmentEval}; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; connect-src ${connectSrc}; upgrade-insecure-requests; report-uri ${CSP_REPORT_ENDPOINT}; report-to ${CSP_REPORT_GROUP}`;
}

export function reportingEndpointsHeader(): string {
  return `${CSP_REPORT_GROUP}="${CSP_REPORT_ENDPOINT}"`;
}
