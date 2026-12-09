import {
  ErrorCode,
  formatMinor,
  type MemberPaymentsDto,
  type Page,
  type PageQuery,
  type PaymentDto,
  type PaymentMethod,
  type PaymentListQuery,
  type ReceiptDto,
  type RefundCreateInput,
  type RefundDto,
} from '@gatefit/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Clock } from '../../common/clock/clock';
import { conflict, notFound, unprocessable } from '../../common/errors/domain-errors';
import { FISCAL_PROVIDER, type FiscalProvider } from '../../common/fiscal/fiscal.provider';
import { canSeeLocation, type StaffCaller } from '../../common/http/staff-request';
import { pageArgs, toPage } from '../../common/pagination/paginate';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import { MembersService } from '../members/members.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OrganizationService } from '../tenancy/organization.service';
import { CashShiftsService } from './cash-shifts.service';
import {
  balanceOf,
  invoiceStatus,
  InvoicesService,
  paymentInclude,
  toPaymentDto,
} from './invoices.service';

/**
 * The payments journal, refunds and receipts (docs/TZ.md F-4.2, F-4.3). Staff see the
 * payments of the locations they work at; organization-wide roles see all.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly invoices: InvoicesService,
    private readonly shifts: CashShiftsService,
    private readonly members: MembersService,
    private readonly organizations: OrganizationService,
    private readonly notifications: NotificationsService,
    @Inject(FISCAL_PROVIDER) private readonly fiscal: FiscalProvider,
  ) {}

  async list(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: PaymentListQuery,
  ): Promise<Page<PaymentDto>> {
    if (query.locationId && !canSeeLocation(caller, query.locationId)) {
      return { items: [], nextCursor: null };
    }
    const page = pageArgs(query, 'desc');
    const rows = await tx.payment.findMany({
      ...page,
      where: {
        ...page.where,
        locationId:
          query.locationId ??
          (caller.locationIds === null ? undefined : { in: [...caller.locationIds] }),
        memberId: query.memberId,
        method: query.method,
        cashShiftId: query.cashShiftId,
        createdAt: {
          gte: query.from ? new Date(query.from) : undefined,
          lt: query.to ? new Date(query.to) : undefined,
        },
      },
      include: paymentInclude,
    });
    return toPage(rows, query, toPaymentDto);
  }

  /** Money taken and given back at a location in a time range, for the daily report. */
  async dayTotals(
    tx: TenantTransaction,
    locationId: string,
    from: Date,
    to: Date,
  ): Promise<{
    revenue: { method: string; count: number; amountMinor: string }[];
    refundsMinor: string;
  }> {
    const [payments, refunds] = await Promise.all([
      tx.payment.groupBy({
        by: ['method'],
        where: { locationId, createdAt: { gte: from, lt: to } },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      tx.refund.aggregate({
        where: { locationId, createdAt: { gte: from, lt: to } },
        _sum: { amountMinor: true },
      }),
    ]);
    return {
      revenue: payments
        .map((row) => ({
          method: row.method,
          count: row._count._all,
          amountMinor: (row._sum.amountMinor ?? 0n).toString(),
        }))
        .sort((a, b) => a.method.localeCompare(b.method)),
      refundsMinor: (refunds._sum.amountMinor ?? 0n).toString(),
    };
  }

  /**
   * Taken less given back at a location, per calendar day in `timezone`, for the report
   * charts. Days without money are left out.
   */
  async netByDay(
    tx: TenantTransaction,
    locationId: string,
    from: Date,
    to: Date,
    timezone: string,
  ): Promise<Map<string, bigint>> {
    const rows = await tx.$queryRaw<{ day: string; amount: bigint }[]>`
      SELECT day, SUM(amount)::bigint AS amount FROM (
        SELECT to_char(created_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS day, amount_minor AS amount
        FROM payments
        WHERE location_id = ${locationId}::uuid AND status = 'succeeded'
          AND created_at >= ${from} AND created_at < ${to}
        UNION ALL
        SELECT to_char(created_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD'), -amount_minor
        FROM refunds
        WHERE location_id = ${locationId}::uuid AND created_at >= ${from} AND created_at < ${to}
      ) money
      GROUP BY day`;
    return new Map(rows.map((row) => [row.day, row.amount]));
  }

  /**
   * Payments and refunds at a location between two instants, for the cash report: by method,
   * by what was paid for (the bill's first item; goods for a shop bill), by who took them,
   * and how many bills were paid into.
   */
  async periodTotals(
    tx: TenantTransaction,
    locationId: string,
    from: Date,
    to: Date,
  ): Promise<{
    revenue: { method: string; count: number; amountMinor: string }[];
    byCategory: { category: string; count: number; amountMinor: bigint }[];
    byStaff: { userId: string; count: number; amountMinor: bigint }[];
    taken: bigint;
    invoicesPaid: number;
    refunds: bigint;
    refundsCount: number;
  }> {
    const [byMethod, byCategory, byStaff, invoices, refunds] = await Promise.all([
      tx.payment.groupBy({
        by: ['method'],
        where: { locationId, status: 'succeeded', createdAt: { gte: from, lt: to } },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      tx.$queryRaw<{ category: string; count: bigint; amount: bigint }[]>`
        SELECT CASE WHEN i.kind = 'shop' THEN 'shop'
                    ELSE COALESCE((SELECT it.kind::text FROM invoice_items it
                                   WHERE it.invoice_id = i.id
                                   ORDER BY it.created_at, it.id LIMIT 1), 'other') END AS category,
               COUNT(*)::bigint AS count, SUM(p.amount_minor)::bigint AS amount
        FROM payments p JOIN invoices i ON i.id = p.invoice_id
        WHERE p.location_id = ${locationId}::uuid AND p.status = 'succeeded'
          AND p.created_at >= ${from} AND p.created_at < ${to}
        GROUP BY 1`,
      tx.payment.groupBy({
        by: ['receivedBy'],
        where: { locationId, status: 'succeeded', createdAt: { gte: from, lt: to } },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      tx.payment.groupBy({
        by: ['invoiceId'],
        where: { locationId, status: 'succeeded', createdAt: { gte: from, lt: to } },
      }),
      tx.refund.aggregate({
        where: { locationId, createdAt: { gte: from, lt: to } },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
    ]);
    return {
      revenue: byMethod
        .map((row) => ({
          method: row.method,
          count: row._count._all,
          amountMinor: (row._sum.amountMinor ?? 0n).toString(),
        }))
        .sort((a, b) => a.method.localeCompare(b.method)),
      // A product item makes a standard bill's payment a shop one too.
      byCategory: byCategory.map((row) => ({
        category: row.category === 'product' ? 'shop' : row.category,
        count: Number(row.count),
        amountMinor: row.amount,
      })),
      byStaff: byStaff.map((row) => ({
        userId: row.receivedBy,
        count: row._count._all,
        amountMinor: row._sum.amountMinor ?? 0n,
      })),
      taken: byMethod.reduce((sum, row) => sum + (row._sum.amountMinor ?? 0n), 0n),
      invoicesPaid: invoices.length,
      refunds: refunds._sum.amountMinor ?? 0n,
      refundsCount: refunds._count._all,
    };
  }

  /** The signed-in member's own payments, newest first, and what they still owe (member app). */
  async listOwn(
    tx: TenantTransaction,
    userId: string,
    query: PageQuery,
  ): Promise<MemberPaymentsDto> {
    return this.listOfMember(tx, await this.members.requireMemberIdOfUser(tx, userId), query);
  }

  /** A member's payments, newest first, and what they owe: the member app and the bot. */
  async listOfMember(
    tx: TenantTransaction,
    memberId: string,
    query: PageQuery,
  ): Promise<MemberPaymentsDto> {
    const page = pageArgs(query, 'desc');
    const [rows, unpaid] = await Promise.all([
      tx.payment.findMany({
        ...page,
        where: { ...page.where, memberId },
        include: paymentInclude,
      }),
      tx.invoice.findMany({
        where: { memberId, status: { in: ['open', 'partially_paid'] }, deletedAt: null },
        select: { totalMinor: true, paidMinor: true, currency: true },
      }),
    ]);
    const owed = new Map<string, bigint>();
    for (const invoice of unpaid) {
      const balance = invoice.totalMinor - invoice.paidMinor;
      owed.set(invoice.currency, (owed.get(invoice.currency) ?? 0n) + balance);
    }
    return {
      ...toPage(rows, query, (row) => {
        const payment = toPaymentDto(row);
        return {
          id: payment.id,
          createdAt: payment.createdAt,
          amountMinor: payment.amountMinor,
          refundedMinor: payment.refundedMinor,
          currency: payment.currency,
          method: payment.method,
          invoiceNumber: payment.invoice.number,
          location: payment.location,
        };
      }),
      owed: [...owed]
        .filter(([, amount]) => amount > 0n)
        .map(([currency, amount]) => ({ amountMinor: amount.toString(), currency })),
    };
  }

  async get(tx: TenantTransaction, caller: StaffCaller, id: string): Promise<PaymentDto> {
    return toPaymentDto(await this.findVisible(tx, caller, id));
  }

  /**
   * Gives money back, at most what is left of the payment. Cash comes out of the open
   * shift's drawer. The membership is not cancelled here; that is a separate action.
   */
  async refund(
    tx: TenantTransaction,
    caller: StaffCaller,
    id: string,
    input: RefundCreateInput,
  ): Promise<RefundDto> {
    const payment = await this.findVisible(tx, caller, id);
    const invoice = await this.invoices.lock(tx, payment.invoiceId);
    // Re-read the refunds under the invoice lock: two refunds cannot both pass the check.
    const done = await tx.refund.aggregate({
      where: { paymentId: id },
      _sum: { amountMinor: true },
    });
    const left = payment.amountMinor - (done._sum.amountMinor ?? 0n);
    const amount = BigInt(input.amountMinor);
    if (amount > left) {
      throw unprocessable(ErrorCode.REFUND_EXCEEDS_PAYMENT, 'More than is left of the payment', {
        refundableMinor: left.toString(),
      });
    }
    const shiftId = await this.shifts.openShiftId(tx, payment.locationId);
    if (payment.method === 'cash' && !shiftId) {
      throw conflict(ErrorCode.CASH_SHIFT_NOT_OPEN, 'Open a cash shift to give cash back');
    }

    const refund = await tx.refund.create({
      data: {
        organizationId: caller.organizationId,
        paymentId: id,
        invoiceId: invoice.id,
        locationId: payment.locationId,
        cashShiftId: shiftId,
        method: payment.method,
        amountMinor: amount,
        currency: payment.currency,
        reason: input.reason,
        refundedBy: caller.actor.userId,
        createdAt: this.clock.now(),
      },
    });
    const paid = invoice.paidMinor - amount;
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        paidMinor: paid,
        status: invoiceStatus(
          invoice.totalMinor,
          paid,
          invoice.status === 'void',
          invoice.creditedMinor,
        ),
      },
    });
    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'refund.create',
      entity: 'payment',
      entityId: id,
      after: {
        refundId: refund.id,
        amountMinor: amount.toString(),
        currency: refund.currency,
        method: refund.method,
        reason: input.reason,
      },
    });
    await this.fiscal.register({
      organizationId: caller.organizationId,
      kind: 'refund',
      id: refund.id,
      amountMinor: amount,
      currency: refund.currency,
      items: [{ description: input.reason, quantity: 1, totalMinor: amount }],
    });
    if (payment.memberId) {
      await this.members.refreshStatus(tx, payment.memberId);
    }
    return {
      id: refund.id,
      paymentId: id,
      amountMinor: amount.toString(),
      currency: refund.currency,
      method: refund.method,
      reason: refund.reason,
      createdAt: refund.createdAt.toISOString(),
    };
  }

  async receipt(tx: TenantTransaction, caller: StaffCaller, id: string): Promise<ReceiptDto> {
    const payment = await this.findVisible(tx, caller, id);
    // The parts of one payment share their moment (InvoicesService.takePayments, settle);
    // a member's settled tab spans several invoices.
    const rows = await tx.payment.findMany({
      where: payment.memberId
        ? {
            memberId: payment.memberId,
            locationId: payment.locationId,
            createdAt: payment.createdAt,
          }
        : { invoiceId: payment.invoiceId, createdAt: payment.createdAt },
      orderBy: { id: 'asc' },
      select: { method: true, amountMinor: true, invoiceId: true },
    });
    const byMethod = new Map<PaymentMethod, bigint>();
    for (const row of rows) {
      byMethod.set(row.method, (byMethod.get(row.method) ?? 0n) + row.amountMinor);
    }
    const together = [...byMethod].map(([method, amountMinor]) => ({ method, amountMinor }));
    const invoiceIds = [...new Set(rows.map((row) => row.invoiceId))].filter(
      (id) => id !== payment.invoiceId,
    );
    const others = await Promise.all(
      invoiceIds.map((id) => this.invoices.findVisible(tx, caller, id)),
    );
    const [invoice, organization, location] = await Promise.all([
      this.invoices.findVisible(tx, caller, payment.invoiceId),
      this.organizations.get(tx, caller.organizationId),
      tx.location.findUniqueOrThrow({
        where: { id: payment.locationId },
        select: { name: true, address: true },
      }),
    ]);
    return {
      organization: { name: organization.name },
      location,
      invoiceNumber: [invoice, ...others].map((row) => row.number).join(', '),
      paymentId: payment.id,
      paidAt: payment.createdAt.toISOString(),
      method: payment.method,
      amountMinor: payment.amountMinor.toString(),
      payments: together.map((part) => ({
        method: part.method,
        amountMinor: part.amountMinor.toString(),
      })),
      paidNowMinor: together.reduce((sum, part) => sum + part.amountMinor, 0n).toString(),
      currency: payment.currency,
      member: payment.member && {
        firstName: payment.member.firstName,
        lastName: payment.member.lastName,
        phone: payment.member.phone,
      },
      items: [invoice, ...others].flatMap((row) =>
        row.items.map((item) => ({
          kind: item.kind,
          description: item.description,
          quantity: item.quantity,
          totalMinor: item.totalMinor.toString(),
        })),
      ),
      invoiceTotalMinor: [invoice, ...others]
        .reduce((sum, row) => sum + row.totalMinor, 0n)
        .toString(),
      balanceMinor: [invoice, ...others].reduce((sum, row) => sum + balanceOf(row), 0n).toString(),
    };
  }

  /**
   * Texts the receipt to the member, in the organization's language and with the club's
   * wording (docs/TZ.md F-4.2). Only when staff ask; sent through the notifications queue.
   */
  async sendReceiptSms(tx: TenantTransaction, caller: StaffCaller, id: string): Promise<void> {
    const receipt = await this.receipt(tx, caller, id);
    const payment = await this.findVisible(tx, caller, id);
    if (!payment.memberId || !receipt.member) {
      throw unprocessable(ErrorCode.RECEIPT_NO_MEMBER, 'The buyer is not a member: no phone');
    }
    await this.notifications.send(tx, caller.organizationId, {
      kind: 'payment_receipt',
      template: 'payment_receipt',
      memberId: payment.memberId,
      to: receipt.member.phone,
      values: (locale) => ({
        amount: formatMinor(receipt.paidNowMinor, receipt.currency, locale),
        number: receipt.invoiceNumber,
        balance: formatMinor(receipt.balanceMinor, receipt.currency, locale),
      }),
    });
  }

  /**
   * Takes `amount` off an invoice as goods come back (docs/TZ.md F-4.8). Money paid beyond
   * the new total is given back from the latest payments first, each in its own method;
   * what was still owed simply shrinks. Returns the refunds made.
   */
  async creditInvoice(
    tx: TenantTransaction,
    caller: StaffCaller,
    invoiceId: string,
    amount: bigint,
    reason: string,
  ): Promise<RefundDto[]> {
    const invoice = await this.invoices.lock(tx, invoiceId);
    if (invoice.status === 'void') {
      throw conflict(ErrorCode.INVOICE_VOID, 'This invoice was written off');
    }
    let excess = invoice.paidMinor - (invoice.totalMinor - invoice.creditedMinor - amount);
    const refunds: RefundDto[] = [];
    if (excess > 0n) {
      const payments = await tx.payment.findMany({
        where: { invoiceId },
        orderBy: { id: 'desc' },
        include: { refunds: { select: { amountMinor: true } } },
      });
      for (const payment of payments) {
        const left =
          payment.amountMinor - payment.refunds.reduce((sum, row) => sum + row.amountMinor, 0n);
        const take = left < excess ? left : excess;
        if (take > 0n) {
          refunds.push(
            await this.refund(tx, caller, payment.id, { amountMinor: take.toString(), reason }),
          );
          excess -= take;
        }
        if (excess === 0n) {
          break;
        }
      }
    }
    await this.invoices.credit(tx, caller, invoiceId, amount, reason);
    return refunds;
  }

  private async findVisible(tx: TenantTransaction, caller: StaffCaller, id: string) {
    const row = await tx.payment.findFirst({ where: { id }, include: paymentInclude });
    if (!row || !canSeeLocation(caller, row.locationId)) {
      throw notFound('Payment');
    }
    return row;
  }
}
