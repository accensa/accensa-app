import { SignJWT, decodeJwt } from 'jose';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_STORE_TOKEN_AUDIENCE,
  ACTIVE_STORE_TOKEN_ISSUER,
  activeStoreAddress,
  signActiveStoreToken,
} from './activeStoreToken';

const ORGANIZATION = `G${'A'.repeat(55)}`;
const STORE = `G${'B'.repeat(55)}`;
const TEST_SECRET = 'store-token-test-secret';

function testKey(): Uint8Array {
  return new TextEncoder().encode(TEST_SECRET);
}

describe('active store token', () => {
  beforeEach(() => {
    process.env.JWT_SECRET_KEY = TEST_SECRET;
  });

  it('binds the selected store to the authenticated organization with issuer and audience', async () => {
    const token = await signActiveStoreToken(ORGANIZATION, STORE);
    const decoded = decodeJwt(token);
    expect(decoded.iss).toBe(ACTIVE_STORE_TOKEN_ISSUER);
    expect(decoded.aud).toBe(ACTIVE_STORE_TOKEN_AUDIENCE);
    expect(await activeStoreAddress(token, ORGANIZATION)).toBe(STORE);
    expect(await activeStoreAddress(token, `G${'C'.repeat(55)}`)).toBeNull();
    expect(await activeStoreAddress(`${token}forged`, ORGANIZATION)).toBeNull();
  });

  it('rejects tokens missing issuer or audience', async () => {
    const tokenWithoutClaims = await new SignJWT({
      organizationAddress: ORGANIZATION,
      storeAddress: STORE,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(testKey());

    const tokenWithoutAudience = await new SignJWT({
      organizationAddress: ORGANIZATION,
      storeAddress: STORE,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ACTIVE_STORE_TOKEN_ISSUER)
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(testKey());

    const tokenWithoutIssuer = await new SignJWT({
      organizationAddress: ORGANIZATION,
      storeAddress: STORE,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(ACTIVE_STORE_TOKEN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(testKey());

    expect(await activeStoreAddress(tokenWithoutClaims, ORGANIZATION)).toBeNull();
    expect(await activeStoreAddress(tokenWithoutAudience, ORGANIZATION)).toBeNull();
    expect(await activeStoreAddress(tokenWithoutIssuer, ORGANIZATION)).toBeNull();
  });

  it('rejects tokens signed with the same secret but a different audience or issuer', async () => {
    const wrongAudienceToken = await new SignJWT({
      organizationAddress: ORGANIZATION,
      storeAddress: STORE,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ACTIVE_STORE_TOKEN_ISSUER)
      .setAudience('accensa-session')
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(testKey());

    const wrongIssuerToken = await new SignJWT({
      organizationAddress: ORGANIZATION,
      storeAddress: STORE,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('other-issuer')
      .setAudience(ACTIVE_STORE_TOKEN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(testKey());

    expect(await activeStoreAddress(wrongAudienceToken, ORGANIZATION)).toBeNull();
    expect(await activeStoreAddress(wrongIssuerToken, ORGANIZATION)).toBeNull();
  });

  it('ignores absent or malformed selection cookies', async () => {
    expect(await activeStoreAddress(undefined, ORGANIZATION)).toBeNull();
    expect(await activeStoreAddress('not-a-token', ORGANIZATION)).toBeNull();
  });
});
