import { PERMISSIONS, requiresTotp, SYSTEM_ROLE_PERMISSIONS } from './permissions';

describe('requiresTotp', () => {
  it.each([
    ['owner', true],
    ['accountant', true],
    ['manager', false],
    ['receptionist', false],
    ['trainer', false],
  ] as const)('standard role %s: %s', (role, expected) => {
    expect(requiresTotp(SYSTEM_ROLE_PERMISSIONS[role])).toBe(expected);
  });

  it('follows the permissions, not the role', () => {
    expect(requiresTotp(['members.read', 'payments.refund'])).toBe(true);
    expect(requiresTotp(['members.read', 'payments.accept'])).toBe(false);
    expect(requiresTotp([])).toBe(false);
  });

  it('is required for a role holding everything', () => {
    expect(requiresTotp(PERMISSIONS)).toBe(true);
  });
});
