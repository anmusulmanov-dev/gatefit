import {
  ErrorCode,
  type ShopTabDto,
  type ShopTabSettledDto,
  type ShopTabSettleInput,
} from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import { unprocessable } from '../../common/errors/domain-errors';
import type { StaffCaller } from '../../common/http/staff-request';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import {
  balanceOf,
  InvoicesService,
  paymentParts,
  toInvoiceDto,
} from '../billing/invoices.service';
import { MembersService } from '../members/members.service';
import { OrganizationService } from '../tenancy/organization.service';
import { ProductsService } from './products.service';

/**
 * A member's open tab (docs/TZ.md F-4.8.1): goods sold to them at a location and not yet
 * paid. Owns no tables: the sales are billing's shop invoices (CLAUDE.md rule 7).
 */
@Injectable()
export class TabsService {
  constructor(
    private readonly clock: Clock,
    private readonly invoices: InvoicesService,
    private readonly members: MembersService,
    private readonly organizations: OrganizationService,
    private readonly products: ProductsService,
  ) {}

  async get(
    tx: TenantTransaction,
    caller: StaffCaller,
    memberId: string,
    locationId: string,
  ): Promise<ShopTabDto> {
    await this.products.assertLocation(tx, caller, locationId);
    await this.members.findEditable(tx, caller, memberId);
    return this.tabOf(tx, caller, memberId, locationId);
  }

  /** Pays the tab, all of it or part, with one payment split over methods. */
  async settle(
    tx: TenantTransaction,
    caller: StaffCaller,
    memberId: string,
    input: ShopTabSettleInput,
  ): Promise<ShopTabSettledDto> {
    await this.products.assertLocation(tx, caller, input.locationId);
    await this.members.findEditable(tx, caller, memberId);
    const open = await this.invoices.openShopInvoices(tx, memberId, input.locationId);
    const parts = paymentParts({ payments: input.payments });
    if (open.length === 0 || parts.length === 0) {
      throw unprocessable(ErrorCode.VALIDATION_FAILED, 'Nothing to pay', {
        issues: [{ path: 'payments', message: 'Nothing to pay' }],
      });
    }
    const payments = await this.invoices.settle(
      tx,
      caller,
      open.map((invoice) => invoice.id),
      parts,
    );
    const last = payments.at(-1);
    return {
      tab: await this.tabOf(tx, caller, memberId, input.locationId),
      payment: last ? await this.invoices.paymentDto(tx, last.id) : null,
    };
  }

  private async tabOf(
    tx: TenantTransaction,
    caller: StaffCaller,
    memberId: string,
    locationId: string,
  ): Promise<ShopTabDto> {
    const [open, currency] = await Promise.all([
      this.invoices.openShopInvoices(tx, memberId, locationId),
      this.organizations.currency(tx, caller.organizationId),
    ]);
    const now = this.clock.now();
    return {
      memberId,
      locationId,
      currency,
      balanceMinor: open.reduce((sum, row) => sum + balanceOf(row), 0n).toString(),
      invoices: open.map((row) => toInvoiceDto(row, now)),
    };
  }
}
