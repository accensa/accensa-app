/** @vitest-environment node */
import { createHash } from 'crypto';
import type { Client } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateBackupCodes,
  generateTotpSecret,
  generateTotpUri,
  hashBackupCode,
  hashBackupCodes,
  redeemBackupCode,
  verifyBackupCodeHash,
  verifyTotpToken,
} from './totp';

// RFC 4226 test secret: ASCII "12345678901234567890" encoded as base32.
const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('TOTP helpers', () => {
  it('accepts the known current-step code and either adjacent step', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(150_000)); // RFC HOTP counter 5.

    // RFC 4226 vectors for counters 4, 5, and 6: 338314, 254676, 287922.
    expect(verifyTotpToken('254676', rfcSecret)).toBe(true);
    expect(verifyTotpToken('338314', rfcSecret)).toBe(true);
    expect(verifyTotpToken('287922', rfcSecret)).toBe(true);
  });

  it('rejects codes outside the one-step drift window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(150_000)); // Counter 5; counters 3 and 7 are too far away.

    expect(verifyTotpToken('969429', rfcSecret)).toBe(false);
    expect(verifyTotpToken('162583', rfcSecret)).toBe(false);
  });

  it('rejects malformed tokens and invalid base32 secrets without throwing', () => {
    expect(() => verifyTotpToken('123456', 'NOT*BASE32')).not.toThrow();
    expect(verifyTotpToken('123456', 'NOT*BASE32')).toBe(false);
    expect(verifyTotpToken('12345', rfcSecret)).toBe(false);
  });

  it('round-trips encrypted secrets and rejects a modified ciphertext tag', () => {
    vi.stubEnv('JWT_SECRET_KEY', 'totp-test-key-only');
    const stored = encryptTotpSecret(rfcSecret);
    expect(decryptTotpSecret(stored)).toBe(rfcSecret);

    const [version, iv, tag, ciphertext] = stored.split(':');
    const changedCiphertext = Buffer.from(ciphertext!, 'base64');
    changedCiphertext[0] = changedCiphertext[0]! ^ 0xff;
    const tampered = [version, iv, tag, changedCiphertext.toString('base64')].join(':');

    expect(() => decryptTotpSecret(tampered)).toThrow();
  });

  it('builds an otpauth URI with the account, issuer, secret, and period', () => {
    const uri = new URL(generateTotpUri(rfcSecret, 'merchant@example.com', 'Example Issuer'));

    expect(uri.protocol).toBe('otpauth:');
    expect(decodeURIComponent(uri.pathname)).toBe('/Example Issuer:merchant@example.com');
    expect(uri.searchParams.get('secret')).toBe(rfcSecret);
    expect(uri.searchParams.get('issuer')).toBe('Example Issuer');
    expect(uri.searchParams.get('period')).toBe('30');
  });

  it('generates 80-bit Base32 backup codes in XXXX-XXXX-XXXX-XXXX form', () => {
    const codes = generateBackupCodes(10);
    expect(codes).toHaveLength(10);
    // 16 Base32 chars (5 bits each) = 80 bits of entropy, grouped as 4-4-4-4.
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
      expect(code.replace(/-/g, '')).toHaveLength(16);
    }
    expect(new Set(codes).size).toBe(10);
  });

  it('stores salted scrypt hashes and verifies independent of case and whitespace', () => {
    const first = hashBackupCode('ABCD-EFGH-IJKL-MNOP');
    const second = hashBackupCode('ABCD-EFGH-IJKL-MNOP');

    expect(first).toMatch(/^scrypt:v1:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
    expect(verifyBackupCodeHash(' abcd-efgh-ijkl-mnop ', first)).toBe(true);
    expect(verifyBackupCodeHash('ABCD-EFGH-IJKL-MNOP', first)).toBe(true);
    expect(verifyBackupCodeHash('ZZZZ-ZZZZ-ZZZZ-ZZZZ', first)).toBe(false);
  });

  it('redeems both new scrypt-hashed codes and legacy unsalted SHA-256 codes', async () => {
    const [newCode] = generateBackupCodes(1);
    const newHash = hashBackupCodes([newCode!])[0]!;
    const legacyCode = 'A1B2-C3D4E5';
    const legacyHash = createHash('sha256').update(legacyCode, 'utf8').digest('hex');

    let storedHashes = [newHash, legacyHash];
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT secret_encrypted')) {
        return {
          rows: [{ secret_encrypted: 'enc', backup_code_hashes: [...storedHashes], enabled: true }],
        };
      }
      if (sql.includes('UPDATE merchant_totp')) {
        expect(sql).toContain('array_remove(backup_code_hashes, $2::text)');
        expect(sql).toContain('backup_code_hashes @> ARRAY[$2::text]');
        expect(params).toHaveLength(2);
        const consumed = params?.[1] as string;
        if (!storedHashes.includes(consumed)) return { rowCount: 0, rows: [] };
        storedHashes = storedHashes.filter((h) => h !== consumed);
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const client = { query } as unknown as Client;

    // Legacy 40-bit SHA-256 code still redeems once, then cannot be reused.
    expect(await redeemBackupCode(client, 1, ' a1b2-c3d4e5 ')).toBe(true);
    expect(storedHashes).toEqual([newHash]);
    expect(await redeemBackupCode(client, 1, legacyCode)).toBe(false);

    // New 80-bit scrypt-hashed code redeems once, then cannot be reused.
    expect(await redeemBackupCode(client, 1, newCode!.toLowerCase())).toBe(true);
    expect(storedHashes).toEqual([]);
    expect(await redeemBackupCode(client, 1, newCode!)).toBe(false);
  });

  it('allows only one success for concurrent redemptions of the same code', async () => {
    const [codeA, codeB] = generateBackupCodes(2);
    const [hashA, hashB] = hashBackupCodes([codeA!, codeB!]);

    let storedHashes = [hashA!, hashB!];
    let selectsCompleted = 0;
    let releaseSelects!: () => void;
    const bothSelected = new Promise<void>((resolve) => {
      releaseSelects = resolve;
    });

    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT secret_encrypted')) {
        const snapshot = [...storedHashes];
        selectsCompleted += 1;
        if (selectsCompleted === 2) releaseSelects();
        await bothSelected;
        return {
          rows: [{ secret_encrypted: 'enc', backup_code_hashes: snapshot, enabled: true }],
        };
      }
      if (sql.includes('UPDATE merchant_totp')) {
        // Models PostgreSQL READ COMMITTED row-lock serialization of atomic array_remove.
        const consumed = params?.[1] as string;
        if (!storedHashes.includes(consumed)) return { rowCount: 0, rows: [] };
        storedHashes = storedHashes.filter((h) => h !== consumed);
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const client = { query } as unknown as Client;

    const results = await Promise.all([
      redeemBackupCode(client, 1, codeA!),
      redeemBackupCode(client, 1, codeA!),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((ok) => !ok)).toHaveLength(1);
    expect(storedHashes).toEqual([hashB]);
  });

  it('preserves both removals for concurrent redemptions of different codes', async () => {
    const [codeA, codeB, codeC] = generateBackupCodes(3);
    const [hashA, hashB, hashC] = hashBackupCodes([codeA!, codeB!, codeC!]);

    let storedHashes = [hashA!, hashB!, hashC!];
    let selectsCompleted = 0;
    let releaseSelects!: () => void;
    const bothSelected = new Promise<void>((resolve) => {
      releaseSelects = resolve;
    });

    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT secret_encrypted')) {
        const snapshot = [...storedHashes];
        selectsCompleted += 1;
        if (selectsCompleted === 2) releaseSelects();
        await bothSelected;
        return {
          rows: [{ secret_encrypted: 'enc', backup_code_hashes: snapshot, enabled: true }],
        };
      }
      if (sql.includes('UPDATE merchant_totp')) {
        // Models PostgreSQL READ COMMITTED re-evaluation of array_remove against committed row.
        const consumed = params?.[1] as string;
        if (!storedHashes.includes(consumed)) return { rowCount: 0, rows: [] };
        storedHashes = storedHashes.filter((h) => h !== consumed);
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const client = { query } as unknown as Client;

    const [okA, okB] = await Promise.all([
      redeemBackupCode(client, 1, codeA!),
      redeemBackupCode(client, 1, codeB!),
    ]);

    expect(okA).toBe(true);
    expect(okB).toBe(true);
    expect(storedHashes).toEqual([hashC]);
  });

  it('generateTotpSecret produces a verifiable secret at a pinned clock', () => {
    vi.stubEnv('JWT_SECRET_KEY', 'totp-test-key-only');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));

    const generated = generateTotpSecret('merchant@example.com', 'Accensa');
    expect(generated.secret).toMatch(/^[A-Z2-7]+$/);
    expect(decryptTotpSecret(generated.secretEncrypted)).toBe(generated.secret);
    expect(generated.uri).toContain('otpauth://totp/');
    expect(generated.uri).toContain('Accensa');
    expect(generated.uri).toContain(encodeURIComponent('merchant@example.com'));

    // Wrong 6-digit code is rejected; a corrupt secret returns false instead of throwing
    // (the private base32Decode throw is swallowed by verifyTotpToken).
    expect(verifyTotpToken('000000', generated.secret)).toBe(false);
    expect(() => verifyTotpToken('123456', '@@@@')).not.toThrow();
  });

  it('encryptTotpSecret refuses to run without JWT_SECRET_KEY', () => {
    vi.stubEnv('JWT_SECRET_KEY', '');
    expect(() => encryptTotpSecret(rfcSecret)).toThrow(/JWT_SECRET_KEY/);
  });

  it('decryptTotpSecret throws on a malformed payload', () => {
    vi.stubEnv('JWT_SECRET_KEY', 'totp-test-key-only');
    expect(() => decryptTotpSecret('not-a-secret')).toThrow();
  });
});
