/**
 * Encryption primitives for the merchant support chat.
 *
 * Keys are derived with PBKDF2-HMAC-SHA256 from secret material held by the
 * merchant — such as a deterministic Ed25519 signature produced by the
 * merchant's Stellar wallet signing key over {@link buildKeyDerivationChallenge}
 * — combined with a per-session random salt stored alongside the session
 * transcript. Messages are sealed with AES-256-GCM via the platform Web Crypto
 * API using a fresh 96-bit nonce per message.
 *
 * Public Stellar addresses (`G...`, `C...`, `M...`) are published on chain and
 * are explicitly rejected as key material: knowing the address and the stored
 * salt must never be enough to recover the key.
 *
 * Threat model:
 * - Defends against passive storage compromise (reading persisted ciphertext,
 *   IVs, salt, and public merchant address without the merchant's signing key
 *   or secret material) and ciphertext/IV tampering (AES-GCM authentication).
 * - Does not defend against active XSS or a compromised browser runtime while
 *   the session is unlocked, or a compromised wallet signing key.
 */

/** PBKDF2 iteration count (OWASP recommendation for PBKDF2-HMAC-SHA256). */
export const PBKDF2_ITERATIONS = 310_000;

/** Domain-separation prefix for wallet-signed chat key derivation challenges. */
export const CHAT_KEY_DOMAIN = 'accensa:support-chat:key:v1';

/** AES-GCM recommended nonce length in bytes. */
const IV_LENGTH = 12;

/** Matches public on-chain Stellar StrKey addresses (account G, contract C, muxed M). */
const PUBLIC_STELLAR_ADDRESS_RE = /^(?:[GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/;

/** Secret input for chat key derivation (e.g. a wallet signature or merchant secret). */
export type KeySecretMaterial = string | Uint8Array<ArrayBuffer>;

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Returns true when `value` is a public on-chain Stellar StrKey address. */
export function isPublicStellarAddress(value: string): boolean {
  return PUBLIC_STELLAR_ADDRESS_RE.test(value.trim());
}

/**
 * Builds the domain-separated challenge a merchant signs with their Stellar
 * wallet signing key (deterministic Ed25519) to obtain secret key material
 * that is never published on chain.
 */
export function buildKeyDerivationChallenge(merchantAddress: string, salt: Uint8Array): string {
  return `${CHAT_KEY_DOMAIN}:${merchantAddress}:${toBase64(salt)}`;
}

function normalizeSecretMaterial(secretMaterial: KeySecretMaterial): Uint8Array<ArrayBuffer> {
  if (typeof secretMaterial === 'string') {
    if (secretMaterial.trim().length === 0) {
      throw new Error('Chat key derivation requires non-empty secret material');
    }
    if (isPublicStellarAddress(secretMaterial)) {
      throw new Error(
        'Refusing to derive chat key from a public Stellar address; provide a wallet signature or merchant-held secret',
      );
    }
    return new TextEncoder().encode(secretMaterial);
  }

  if (secretMaterial.byteLength === 0) {
    throw new Error('Chat key derivation requires non-empty secret material');
  }
  if (
    (secretMaterial.byteLength === 56 || secretMaterial.byteLength === 69) &&
    isPublicStellarAddress(new TextDecoder().decode(secretMaterial))
  ) {
    throw new Error(
      'Refusing to derive chat key from a public Stellar address; provide a wallet signature or merchant-held secret',
    );
  }
  return secretMaterial;
}

/**
 * Derives a non-extractable 256-bit AES-GCM key from merchant-held secret
 * material (such as a deterministic wallet signature over
 * {@link buildKeyDerivationChallenge}) and a per-session salt.
 *
 * Deterministic for a given (secretMaterial, salt) pair so the same merchant
 * secret unlocks the same conversation while a fresh per-session salt keeps
 * conversations independent. Public Stellar addresses are rejected.
 */
export async function deriveKey(
  secretMaterial: KeySecretMaterial,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const raw = normalizeSecretMaterial(secretMaterial);
  const material = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface EncryptedPayload {
  /** Base64-encoded ciphertext. */
  ciphertext: string;
  /** Base64-encoded AES-GCM nonce. */
  iv: string;
}

export async function encryptPayload(key: CryptoKey, plaintext: string): Promise<EncryptedPayload> {
  const iv = randomBytes(IV_LENGTH);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return { ciphertext: toBase64(new Uint8Array(ciphertext)), iv: toBase64(iv) };
}

export async function decryptPayload(key: CryptoKey, payload: EncryptedPayload): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(payload.iv) },
    key,
    fromBase64(payload.ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}
