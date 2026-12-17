import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STELLAR_EXPERT_ORIGIN,
  explorerContractUrl,
  explorerTxUrl,
  resolveStellarNetwork,
} from './explorer';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveStellarNetwork', () => {
  it('accepts testnet and mainnet, plus the public/pubnet aliases', () => {
    expect(resolveStellarNetwork('testnet')).toBe('testnet');
    expect(resolveStellarNetwork(' TESTNET ')).toBe('testnet');
    expect(resolveStellarNetwork('mainnet')).toBe('mainnet');
    expect(resolveStellarNetwork('public')).toBe('mainnet');
    expect(resolveStellarNetwork('PubNet')).toBe('mainnet');
  });

  it('throws on an unrecognised value rather than guessing', () => {
    expect(() => resolveStellarNetwork('futurenet')).toThrow(/not a known Stellar network/);
  });

  it('falls back to testnet when unset, without throwing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveStellarNetwork(undefined)).toBe('testnet');
    expect(resolveStellarNetwork('')).toBe('testnet');
  });
});

const VALID_TX_HASH = 'a'.repeat(64);
const VALID_CONTRACT_ID = 'C' + 'A'.repeat(55);

describe('explorer URL builders', () => {
  it('builds testnet links', () => {
    expect(explorerTxUrl(VALID_TX_HASH, 'testnet')).toBe(
      `${STELLAR_EXPERT_ORIGIN}/explorer/testnet/tx/${VALID_TX_HASH}`,
    );
    expect(explorerContractUrl(VALID_CONTRACT_ID, 'testnet')).toBe(
      `${STELLAR_EXPERT_ORIGIN}/explorer/testnet/contract/${VALID_CONTRACT_ID}`,
    );
  });

  it('builds mainnet links against the explorer’s "public" path', () => {
    expect(explorerTxUrl(VALID_TX_HASH, 'mainnet')).toBe(
      `${STELLAR_EXPERT_ORIGIN}/explorer/public/tx/${VALID_TX_HASH}`,
    );
    expect(explorerContractUrl(VALID_CONTRACT_ID, 'mainnet')).toBe(
      `${STELLAR_EXPERT_ORIGIN}/explorer/public/contract/${VALID_CONTRACT_ID}`,
    );
  });

  it('defaults the network from configuration when the argument is omitted', () => {
    // vitest.config.mjs sets NEXT_PUBLIC_STELLAR_NETWORK=testnet for the suite.
    expect(explorerTxUrl(VALID_TX_HASH)).toBe(
      `${STELLAR_EXPERT_ORIGIN}/explorer/testnet/tx/${VALID_TX_HASH}`,
    );
  });

  it.each([
    ['lowercase 64-char hex', '0123456789abcdef'.repeat(4)],
    ['uppercase 64-char hex', '0123456789ABCDEF'.repeat(4)],
    ['mixed-case 64-char hex', 'aB12cD34eF567890'.repeat(4)],
  ])('accepts valid tx hash (%s) without encoding the origin', (_label, hash) => {
    const url = explorerTxUrl(hash, 'testnet');
    expect(url).toBe(`${STELLAR_EXPERT_ORIGIN}/explorer/testnet/tx/${hash}`);
    expect(url.startsWith(`${STELLAR_EXPERT_ORIGIN}/`)).toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['too short', 'a'.repeat(63)],
    ['too long', 'a'.repeat(65)],
    ['non-hex characters', 'g'.repeat(64)],
    ['path traversal slash', '../../admin'],
    ['embedded slash', `${'a'.repeat(32)}/${'b'.repeat(31)}`],
    ['embedded space', `${'a'.repeat(32)} ${'b'.repeat(31)}`],
    ['query injection', `${'a'.repeat(64)}?foo=bar`],
    ['fragment injection', `${'a'.repeat(64)}#frag`],
  ])('refuses invalid or hostile tx hash (%s)', (_label, value) => {
    expect(() => explorerTxUrl(value, 'testnet')).toThrow(/Invalid Stellar transaction hash/);
  });

  it.each([
    ['standard C... contract id', 'CBHRJU7CF4XIFRNDITFHNQHABKBMFM2FYFHLGWN3JGSFYYCDSMDAWPRV'],
    ['base32 digits 2-7', `C${'A2B3C4D5E6F7'.repeat(4)}ABCDEFG`],
  ])('accepts valid contract id (%s) without encoding the origin', (_label, contractId) => {
    const url = explorerContractUrl(contractId, 'mainnet');
    expect(url).toBe(`${STELLAR_EXPERT_ORIGIN}/explorer/public/contract/${contractId}`);
    expect(url.startsWith(`${STELLAR_EXPERT_ORIGIN}/`)).toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['account key instead of contract', `G${'A'.repeat(55)}`],
    ['too short', `C${'A'.repeat(54)}`],
    ['too long', `C${'A'.repeat(56)}`],
    ['invalid base32 digit 0', `C${'0'.repeat(55)}`],
    ['lowercase contract id', `c${'a'.repeat(55)}`],
    ['path traversal slash', `C${'A'.repeat(55)}/../../evil`],
    ['embedded space', `C${'A'.repeat(27)} ${'A'.repeat(27)}`],
    ['query injection', `C${'A'.repeat(55)}?x=1`],
    ['fragment injection', `C${'A'.repeat(55)}#top`],
  ])('refuses invalid or hostile contract id (%s)', (_label, value) => {
    expect(() => explorerContractUrl(value, 'testnet')).toThrow(/Invalid Stellar contract id/);
  });
});
