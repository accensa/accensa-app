import { describe, expect, it } from 'vitest';
import { ROLES, isAdmin, parseRole, roleFromRequest, type Role } from './rbac';

function makeRequest(roleHeader?: string): Request {
  const headers = new Headers();
  if (roleHeader !== undefined) {
    headers.set('x-accensa-role', roleHeader);
  }
  return new Request('https://accensa.test/api/payments', { headers });
}

describe('ROLES', () => {
  it('lists the supported roles', () => {
    expect(ROLES).toEqual(['admin', 'viewer']);
  });
});

describe('parseRole', () => {
  it.each<[string, unknown, Role | null]>([
    ['admin string', 'admin', 'admin'],
    ['viewer string', 'viewer', 'viewer'],
    ['empty string', '', null],
    ['unknown role string', 'owner', null],
    ['wrong-case admin string', 'ADMIN', null],
    ['null', null, null],
    ['undefined', undefined, null],
    ['number', 42, null],
    ['boolean', true, null],
    ['object', { role: 'admin' }, null],
  ])('parses %s as %j', (_label, value, expected) => {
    expect(parseRole(value)).toBe(expected);
  });
});

describe('roleFromRequest', () => {
  it.each<[string, string | undefined, Role]>([
    ['admin header', 'admin', 'admin'],
    ['viewer header', 'viewer', 'viewer'],
    ['missing header (legacy default)', undefined, 'admin'],
    ['empty header (legacy default)', '', 'admin'],
    ['unknown header value (legacy default)', 'owner', 'admin'],
  ])('resolves %s to %s', (_label, headerValue, expected) => {
    expect(roleFromRequest(makeRequest(headerValue))).toBe(expected);
  });
});

describe('isAdmin', () => {
  it('returns false for a viewer request', () => {
    expect(isAdmin(makeRequest('viewer'))).toBe(false);
  });

  it.each<[string, string | undefined]>([
    ['admin header', 'admin'],
    ['missing header', undefined],
    ['empty header', ''],
    ['unknown header', 'owner'],
  ])('returns true for %s', (_label, headerValue) => {
    expect(isAdmin(makeRequest(headerValue))).toBe(true);
  });
});
