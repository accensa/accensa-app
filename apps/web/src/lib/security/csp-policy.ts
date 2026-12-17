export const CSP_REPORT_GROUP = 'accensa-csp';
export const CSP_REPORT_ENDPOINT = '/api/security/csp-report';

const CSP_NONCE_MIN_LENGTH = 22;
const CSP_NONCE_MAX_LENGTH = 64;
const BASE64_NONCE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_NONCE_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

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

export function buildContentSecurityPolicy(nonce: string, allowDevelopmentEval = false): string {
  assertValidCspNonce(nonce);
  const developmentEval = allowDevelopmentEval ? " 'unsafe-eval'" : '';
  return `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${developmentEval}; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; connect-src 'self' https: wss:; upgrade-insecure-requests; report-uri ${CSP_REPORT_ENDPOINT}; report-to ${CSP_REPORT_GROUP}`;
}

export function reportingEndpointsHeader(): string {
  return `${CSP_REPORT_GROUP}="${CSP_REPORT_ENDPOINT}"`;
}
