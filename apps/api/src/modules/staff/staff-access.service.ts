import { isPermission, type Permission } from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../../common/http/app-request';
import type { TenantTransaction } from '../../common/prisma/prisma.service';

type StaffAccess = NonNullable<AccessContext['staff']>;

/** What a staff member may do: their role, its permissions and their locations. */
@Injectable()
export class StaffAccessService {
  /** Null when the user has no active staff record in the current organization. */
  async load(tx: TenantTransaction, userId: string): Promise<StaffAccess | null> {
    const found = await this.find(tx, { userId });
    if (!found) {
      return null;
    }
    // The request already knows its user; /me shows exactly the staff access.
    const { userId: _userId, ...access } = found;
    return access;
  }

  /** The same, with the user id, found by staff id: for work done outside a request. */
  async loadByStaffId(
    tx: TenantTransaction,
    staffId: string,
  ): Promise<(StaffAccess & { userId: string }) | null> {
    return this.find(tx, { id: staffId });
  }

  private async find(
    tx: TenantTransaction,
    by: { userId: string } | { id: string },
  ): Promise<(StaffAccess & { userId: string }) | null> {
    const staff = await tx.staff.findFirst({
      where: { ...by, status: 'active', deletedAt: null, role: { deletedAt: null } },
      include: {
        role: { include: { permissions: true } },
        locations: { include: { location: true } },
      },
    });
    if (!staff) {
      return null;
    }

    return {
      id: staff.id,
      userId: staff.userId,
      role: { id: staff.role.id, name: staff.role.name, isSystem: staff.role.isSystem },
      permissions: new Set<Permission>(
        staff.role.permissions.map((row) => row.permission).filter(isPermission),
      ),
      locations: staff.locations
        .map((link) => link.location)
        .filter((location) => !location.deletedAt)
        .map(({ id, name, timezone }) => ({ id, name, timezone })),
    };
  }
}
