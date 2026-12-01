import type { TenantDb } from '../../../common/tenancy/tenant-db.service';
import type { MembershipsService } from '../memberships.service';
import { MembershipImportsService } from './membership-imports.service';

type Args = ConstructorParameters<typeof MembershipImportsService>;

function serviceWith(row: object | null, cancelImported: jest.Mock): MembershipImportsService {
  const tenantDb = {
    run: (_organizationId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ membershipImport: { findUnique: () => Promise.resolve(row) } }),
  } as unknown as TenantDb;
  const memberships = { cancelImported } as unknown as MembershipsService;
  const unused = {} as never;
  const args = [
    unused,
    tenantDb,
    unused,
    unused,
    unused,
    unused,
    unused,
    memberships,
    unused,
    unused,
    unused,
  ] as unknown as Args;
  return new MembershipImportsService(...args);
}

const revertJob = {
  data: { organizationId: 'org', importId: 'import', kind: 'revert' },
  attemptsMade: 0,
  opts: { attempts: 8 },
} as unknown as Parameters<MembershipImportsService['process']>[0];

const imported = {
  id: 'import',
  createdBy: 'user',
  revertedBy: 'user',
  revertReason: 'Wrong file',
};

describe('MembershipImportsService undo job', () => {
  it('retries while the revert has not been committed yet', async () => {
    const cancelImported = jest.fn();
    const service = serviceWith({ ...imported, revertedAt: null }, cancelImported);
    await expect(service.process(revertJob)).rejects.toThrow('not committed');
    expect(cancelImported).not.toHaveBeenCalled();
  });

  it('does nothing for an import that is gone', async () => {
    const cancelImported = jest.fn();
    const service = serviceWith(null, cancelImported);
    await expect(service.process(revertJob)).resolves.toBeUndefined();
    expect(cancelImported).not.toHaveBeenCalled();
  });

  it('cancels the memberships once the revert is committed', async () => {
    const cancelImported = jest.fn().mockResolvedValue(0);
    const service = serviceWith({ ...imported, revertedAt: new Date() }, cancelImported);
    await expect(service.process(revertJob)).resolves.toBeUndefined();
    expect(cancelImported).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'import',
      'Wrong file',
      expect.any(Number),
    );
  });
});
