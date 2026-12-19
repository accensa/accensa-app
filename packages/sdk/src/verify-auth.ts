/**
 * Server-Side Auth Verification (#141).
 *
 * Provides a verifyAuth method for the Accensa SDK that validates
 * authentication tokens on the server side. Useful for webhook handlers,
 * API middleware, and server-side rendering contexts.
 *
 * Usage:
 *   import { verifyAuth } from '@accensa/sdk/verify-auth';
 *
 *   // In your API route:
 *   const result = await verifyAuth(request, { secret: process.env.AUTH_SECRET });
 *   if (!result.valid) return new Response('Unauthorized', { status: 401 });
 */

export interface VerifyAuthOptions {
  /** The auth secret used to sign tokens. */
  secret: string;
  /** Expected issuer. */
  issuer?: string;
  /** Clock tolerance in seconds (default: 30). */
  clockTolerance?: number;
}

export interface VerifyAuthResult {
  valid: boolean;
  /** The decoded token payload if valid. */
  payload?: Record<string, unknown>;
  /** Error message if invalid. */
  error?: string;
  /** Token expiry timestamp when the token carries a valid `exp` claim. */
  expiresAt?: number;
}

/**
 * Verify an authentication token from an HTTP request.
 *
 * Extracts the token from the Authorization header (Bearer scheme)
 * and validates it using HMAC-SHA256.
 */
export async function verifyAuth(
  request: Request,
  options: VerifyAuthOptions,
): Promise<VerifyAuthResult> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) {
    return { valid: false, error: 'No authorization header' };
  }

  // The HTTP authentication scheme is case-insensitive (RFC 7235 §2.1):
  // clients may legitimately send `bearer` or `BEARER`.
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return { valid: false, error: 'Invalid authorization format' };
  }

  const token = parts[1];
  return verifyToken(token, options);
}

/**
 * Verify a JWT-like token using HMAC-SHA256.
 *
 * Format: base64url(header).base64url(payload).base64url(signature)
 */
export async function verifyToken(
  token: string,
  options: VerifyAuthOptions,
): Promise<VerifyAuthResult> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return { valid: false, error: 'Invalid token format' };
    }

    const [headerB64, payloadB64, signatureB64] = parts;

    // Decode payload
    const payloadJson = decodeBase64Url(payloadB64);
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;

    // Check expiry. The claim is required: a token minted without `exp`, or
    // with an `exp` that is not a positive number, would otherwise stay valid
    // for as long as the signing secret lives, because nothing else in this
    // check bounds its age.
    if (typeof payload.exp === 'undefined') {
      return { valid: false, error: 'Missing exp claim' };
    }
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= 0) {
      return { valid: false, error: 'Invalid exp claim' };
    }

    const now = Math.floor(Date.now() / 1000);
    const tolerance = options.clockTolerance ?? 30;
    if (now > payload.exp + tolerance) {
      return { valid: false, error: 'Token expired', expiresAt: payload.exp };
    }

    // Check not-before when present. The same clock tolerance applies in the
    // opposite direction: a token is accepted once now + tolerance reaches
    // nbf. A malformed nbf is rejected rather than compared loosely.
    if (typeof payload.nbf !== 'undefined') {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
        return { valid: false, error: 'Invalid nbf claim' };
      }
      if (payload.nbf > now + tolerance) {
        return { valid: false, error: 'Token not yet valid' };
      }
    }

    // Check issuer
    if (options.issuer && payload.iss !== options.issuer) {
      return { valid: false, error: 'Invalid issuer' };
    }

    // Verify signature
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(options.secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    const data = encoder.encode(`${headerB64}.${payloadB64}`);
    const signature = Uint8Array.from(decodeBase64Url(signatureB64), (c) => c.charCodeAt(0));

    const valid = await crypto.subtle.verify('HMAC', key, signature, data);

    if (!valid) {
      return { valid: false, error: 'Invalid signature' };
    }

    return {
      valid: true,
      payload,
      expiresAt: payload.exp as number | undefined,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Token verification failed',
    };
  }
}

/**
 * Decode one base64url segment of a token (header, payload or signature).
 *
 * base64url omits the `=` padding that `atob` requires, and this helper
 * restores it: an HMAC-SHA256 signature is always 43 base64 characters, so a
 * decoder that only accepts lengths which are a multiple of four would reject
 * the signature of every otherwise-valid token.
 *
 * The segment is validated first, so a character outside the base64url
 * alphabet - or a remainder of one character, which no amount of padding can
 * fix - raises this module's existing `Invalid token format` error instead of
 * an engine-specific `atob` message.
 *
 * @throws Error('Invalid token format') when the segment cannot be decoded.
 */
function decodeBase64Url(segment: string): string {
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) {
    throw new Error('Invalid token format');
  }

  const remainder = segment.length % 4;
  if (remainder === 1) {
    throw new Error('Invalid token format');
  }

  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  return atob(base64 + '='.repeat((4 - remainder) % 4));
}

function normalizeMerchantClaim(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length > 0 ? value : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

/**
 * Extract merchant ID from a verified token.
 *
 * Prefers `merchantId` and falls back to `sub`. Accepts non-empty strings
 * verbatim and converts finite numbers to their base-10 string form; empty
 * strings, non-finite numbers, and other claim types are treated as absent.
 */
export function extractMerchantId(payload: Record<string, unknown>): string | null {
  return normalizeMerchantClaim(payload.merchantId) ?? normalizeMerchantClaim(payload.sub);
}
