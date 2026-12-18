import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildKeyDerivationChallenge,
  CHAT_KEY_DOMAIN,
  decryptPayload,
  deriveKey,
  encryptPayload,
  fromBase64,
  isPublicStellarAddress,
  randomBytes,
  toBase64,
} from './crypto';

describe('apps/web/src/lib/chat/crypto', () => {
  describe('randomBytes', () => {
    it('returns a Uint8Array of the requested length', () => {
      const empty = randomBytes(0);
      expect(empty).toBeInstanceOf(Uint8Array);
      expect(empty.length).toBe(0);

      const bytes16 = randomBytes(16);
      expect(bytes16).toBeInstanceOf(Uint8Array);
      expect(bytes16.length).toBe(16);

      const bytes32 = randomBytes(32);
      expect(bytes32).toBeInstanceOf(Uint8Array);
      expect(bytes32.length).toBe(32);
    });

    it('returns random distributions across invocations', () => {
      const a = randomBytes(32);
      const b = randomBytes(32);
      expect(a).not.toEqual(b);
      expect(a.some((byte) => byte !== 0)).toBe(true);
      expect(b.some((byte) => byte !== 0)).toBe(true);
    });
  });

  describe('toBase64 and fromBase64', () => {
    it('performs lossless roundtrip conversion across empty buffers', () => {
      const original = new Uint8Array(0);
      const encoded = toBase64(original);
      expect(encoded).toBe('');
      const decoded = fromBase64(encoded);
      expect(decoded).toEqual(original);
    });

    it('performs lossless roundtrip conversion across single-byte buffers', () => {
      for (const val of [0, 42, 127, 255]) {
        const original = new Uint8Array([val]);
        const encoded = toBase64(original);
        const decoded = fromBase64(encoded);
        expect(decoded).toEqual(original);
      }
    });

    it('performs lossless roundtrip conversion across multi-byte buffers', () => {
      const allBytes = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        allBytes[i] = i;
      }
      const encoded = toBase64(allBytes);
      const decoded = fromBase64(encoded);
      expect(decoded).toEqual(allBytes);
    });

    it('encodes correctly to standard base64', () => {
      const text = 'Hello, World!';
      const bytes = new TextEncoder().encode(text);
      expect(toBase64(bytes)).toBe(btoa(text));
    });
  });

  describe('isPublicStellarAddress and buildKeyDerivationChallenge', () => {
    it('identifies public on-chain Stellar addresses', () => {
      const account = 'GB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5';
      const contract = 'CB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5';
      const muxed = 'MB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5AAAAAAAAAAAAB';
      expect(isPublicStellarAddress(account)).toBe(true);
      expect(isPublicStellarAddress(contract)).toBe(true);
      expect(isPublicStellarAddress(muxed)).toBe(true);
      expect(isPublicStellarAddress(toBase64(randomBytes(64)))).toBe(false);
    });

    it('builds a domain-separated challenge bound to address and salt', () => {
      const address = 'GB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5';
      const salt = new Uint8Array([1, 2, 3, 4]);
      const challenge = buildKeyDerivationChallenge(address, salt);
      expect(challenge).toBe(`${CHAT_KEY_DOMAIN}:${address}:${toBase64(salt)}`);
    });
  });

  describe('deriveKey', () => {
    const publicAddress = 'GB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5';
    const walletSignature1 = randomBytes(64);
    const walletSignature2 = randomBytes(64);
    const testSalt1 = randomBytes(16);
    const testSalt2 = randomBytes(16);
    const fastIterations = 1000;

    it('produces valid CryptoKey with expected properties from secret bytes', async () => {
      const key = await deriveKey(walletSignature1, testSalt1, fastIterations);
      expect(key).toBeDefined();
      expect(key.type).toBe('secret');
      expect(key.extractable).toBe(false);
      expect(key.algorithm.name).toBe('AES-GCM');
      expect((key.algorithm as AesKeyAlgorithm).length).toBe(256);
      expect(key.usages).toEqual(expect.arrayContaining(['encrypt', 'decrypt']));
    });

    it('produces identical keys deterministically for identical secret and salt', async () => {
      const key1 = await deriveKey(walletSignature1, testSalt1, fastIterations);
      const key2 = await deriveKey(walletSignature1, testSalt1, fastIterations);

      const plaintext = 'deterministic key verification payload';
      const encrypted = await encryptPayload(key1, plaintext);
      const decrypted = await decryptPayload(key2, encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it('produces differing keys for differing secret material', async () => {
      const key1 = await deriveKey(walletSignature1, testSalt1, fastIterations);
      const key2 = await deriveKey(walletSignature2, testSalt1, fastIterations);

      const encrypted = await encryptPayload(key1, 'secret message');
      await expect(decryptPayload(key2, encrypted)).rejects.toThrow();
    });

    it('produces differing keys for differing salts', async () => {
      const key1 = await deriveKey(walletSignature1, testSalt1, fastIterations);
      const key2 = await deriveKey(walletSignature1, testSalt2, fastIterations);

      const encrypted = await encryptPayload(key1, 'secret message');
      await expect(decryptPayload(key2, encrypted)).rejects.toThrow();
    });

    it('rejects public on-chain Stellar addresses and empty key material', async () => {
      await expect(deriveKey(publicAddress, testSalt1, fastIterations)).rejects.toThrow(
        /public Stellar address/i,
      );
      await expect(
        deriveKey(new TextEncoder().encode(publicAddress), testSalt1, fastIterations),
      ).rejects.toThrow(/public Stellar address/i);
      await expect(deriveKey('', testSalt1, fastIterations)).rejects.toThrow(/non-empty/i);
      await expect(deriveKey(new Uint8Array(0), testSalt1, fastIterations)).rejects.toThrow(
        /non-empty/i,
      );
    });

    it('proves knowing the public address and salt is not enough to decrypt', async () => {
      const salt = randomBytes(16);
      const challenge = buildKeyDerivationChallenge(publicAddress, salt);
      // Simulated deterministic Ed25519 signature held only by the merchant's wallet signing key.
      const merchantSignature = randomBytes(64);
      const merchantKey = await deriveKey(merchantSignature, salt, fastIterations);
      const encrypted = await encryptPayload(merchantKey, 'confidential dispute details');

      // An attacker with storage access knows both publicAddress and salt (and the challenge).
      await expect(deriveKey(publicAddress, salt, fastIterations)).rejects.toThrow();

      // Even running PBKDF2 directly with the public address or challenge cannot decrypt.
      const addr = new TextEncoder().encode(publicAddress);
      const raw = await crypto.subtle.importKey('raw', addr, 'PBKDF2', false, ['deriveKey']);
      const rawAddressKey = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: fastIterations, hash: 'SHA-256' },
        raw,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
      );
      await expect(decryptPayload(rawAddressKey, encrypted)).rejects.toThrow();

      const challengeKey = await deriveKey(challenge, salt, fastIterations);
      await expect(decryptPayload(challengeKey, encrypted)).rejects.toThrow();

      // Holding the merchant signature + salt decrypts cleanly.
      const recoveredKey = await deriveKey(merchantSignature, salt, fastIterations);
      expect(await decryptPayload(recoveredKey, encrypted)).toBe('confidential dispute details');
    });
  });

  describe('encryptPayload and decryptPayload', () => {
    const fastIterations = 1000;
    let key: CryptoKey;

    beforeEach(async () => {
      key = await deriveKey(randomBytes(64), randomBytes(16), fastIterations);
    });

    it('successfully roundtrips plain ASCII text', async () => {
      const plaintext = 'Simple ASCII test string 1234567890 !@#$%^&*()';
      const payload = await encryptPayload(key, plaintext);
      expect(payload.ciphertext).toBeTypeOf('string');
      expect(payload.iv).toBeTypeOf('string');
      expect(payload.ciphertext.length).toBeGreaterThan(0);
      expect(payload.iv.length).toBeGreaterThan(0);

      const decrypted = await decryptPayload(key, payload);
      expect(decrypted).toBe(plaintext);
    });

    it('successfully roundtrips empty string', async () => {
      const plaintext = '';
      const payload = await encryptPayload(key, plaintext);
      const decrypted = await decryptPayload(key, payload);
      expect(decrypted).toBe(plaintext);
    });

    it('successfully roundtrips multi-byte Unicode strings', async () => {
      const plaintext = '🔐 Support chat: こんにちは 世界! 🚀✨ — é, à, ç, ü, ñ';
      const payload = await encryptPayload(key, plaintext);
      const decrypted = await decryptPayload(key, payload);
      expect(decrypted).toBe(plaintext);
    });

    it('successfully roundtrips JSON text payloads', async () => {
      const jsonPayload = JSON.stringify({
        roomId: 'room-12345',
        sender: 'GB3D5455X67U5P6W4R737OHGNDR236W254Q5K7R3Q4C6K2L2B2J3X4Y5',
        message: 'Dispute filed regarding transaction tx_98765',
        timestamp: Date.now(),
        metadata: {
          tags: ['dispute', 'urgent'],
          nested: { flag: true, count: 42 },
        },
      });
      const payload = await encryptPayload(key, jsonPayload);
      const decrypted = await decryptPayload(key, payload);
      expect(decrypted).toBe(jsonPayload);
      expect(JSON.parse(decrypted)).toEqual(JSON.parse(jsonPayload));
    });

    it('generates a fresh IV for each encryption call', async () => {
      const plaintext = 'repeated message';
      const payload1 = await encryptPayload(key, plaintext);
      const payload2 = await encryptPayload(key, plaintext);

      expect(payload1.iv).not.toBe(payload2.iv);
      expect(payload1.ciphertext).not.toBe(payload2.ciphertext);

      expect(await decryptPayload(key, payload1)).toBe(plaintext);
      expect(await decryptPayload(key, payload2)).toBe(plaintext);
    });

    it('rejects with an error when ciphertext is tampered with', async () => {
      const plaintext = 'tamper testing';
      const payload = await encryptPayload(key, plaintext);

      const rawCiphertext = fromBase64(payload.ciphertext);
      rawCiphertext[0] ^= 0xff;
      const tamperedPayload = {
        ...payload,
        ciphertext: toBase64(rawCiphertext),
      };

      await expect(decryptPayload(key, tamperedPayload)).rejects.toThrow();
    });

    it('rejects with an error when IV is tampered with', async () => {
      const plaintext = 'tamper iv testing';
      const payload = await encryptPayload(key, plaintext);

      const rawIv = fromBase64(payload.iv);
      rawIv[0] ^= 0xff;
      const tamperedPayload = {
        ...payload,
        iv: toBase64(rawIv),
      };

      await expect(decryptPayload(key, tamperedPayload)).rejects.toThrow();
    });

    it('rejects when invalid base64 data is provided', async () => {
      await expect(
        decryptPayload(key, { ciphertext: 'invalid base64!!!', iv: toBase64(randomBytes(12)) }),
      ).rejects.toThrow();
    });
  });
});
