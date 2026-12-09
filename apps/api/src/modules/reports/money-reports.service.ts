import {
  addDays,
  type CashReportDto,
  type DebtAge,
  DEBT_AGES,
  type DebtDueSoonDto,
  type DebtMemberDto,
  type DebtReportDto,
  type DebtReportQuery,
  daysBetween,
  eachDay,
  ErrorCode,
  localDate,
  type PaymentCategory,
  PAYMENT_CATEGORIES,
  type PeriodReportQuery,
  type PlanReportDto,
  type PlanReportLineDto,
  startOfLocalDay,
} from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import { forbidden, unprocessable } from '../../common/errors/domain-errors';
import { canSeeLocation, type StaffCaller } from '../../common/http/staff-request';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { CashShiftsService } from '../billing/cash-shifts.service';
import { InvoicesService } from '../billing/invoices.service';
import { PaymentsService } from '../billing/payments.service';
import { MembersService } from '../members/members.service';
import { MembershipsService } from '../plans/memberships.service';
import { StaffService } from '../staff/staff.service';
import { OrganizationService } from '../tenancy/organization.service';

/** How far ahead "ending soon" and "due soon" look, in days after today. */
const SOON_DAYS = 7;

/**
 * Plan, cash desk and debt reports of a location (docs/TZ.md F-8.2.1). Owns no tables:
 * every figure comes from the module that owns it (CLAUDE.md rule 7). Days are the
 * location's calendar days.
 */
@Injectable()
export class MoneyReportsService {
  constructor(
    private readonly clock: Clock,
    private readonly organizations: OrganizationService,
    private readonly payments: PaymentsService,
    private readonly invoices: InvoicesService,
    private readonly shifts: CashShiftsService,
    private readonly members: MembersService,
    private readonly memberships: MembershipsService,
    private readonly access: AccessService,
    private readonly staff: StaffService,
  ) {}

  /** Each plan: holders today, frozen, ending soon, sold and visits in the period. */
  async plans(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: PeriodReportQuery,
  ): Promise<PlanReportDto> {
    const { location, today, firstDay, lastDay, from, to } = await this.period(tx, caller, query);
    const zone = location.timezone;
    const [currency, holders, ending, sales, visits] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.memberships.onDay(tx, location.id, today, startOfLocalDay(addDays(today, 1), zone)),
      this.memberships.endingBetween(tx, location.id, today, addDays(today, SOON_DAYS)),
      this.memberships.salesBetween(tx, location.id, from, to),
      this.access.visitsByMembership(tx, location.id, from, to),
    ]);
    const planOf = await this.memberships.planNamesOf(tx, [...visits.keys()]);

    const lines = new Map<string, PlanReportLineDto>();
    const line = (planName: string) => {
      const found = lines.get(planName);
      if (found) return found;
      const created: PlanReportLineDto = {
        planName,
        active: 0,
        frozen: 0,
        endingSoon: 0,
        sold: 0,
        soldMinor: '0',
        visits: 0,
      };
      lines.set(planName, created);
      return created;
    };
    for (const holder of holders) {
      const item = line(holder.planName);
      if (holder.frozen) item.frozen += 1;
      else item.active += 1;
    }
    for (const membership of ending) {
      line(membership.planName).endingSoon += 1;
    }
    for (const sale of sales) {
      const item = line(sale.planName);
      item.sold = sale.count;
      item.soldMinor = sale.amountMinor;
    }
    for (const [membershipId, count] of visits) {
      const planName = planOf.get(membershipId);
      if (planName !== undefined) line(planName).visits += count;
    }

    return {
      from: firstDay,
      to: lastDay,
      today,
      location: { id: location.id, name: location.name, timezone: zone },
      currency,
      plans: [...lines.values()].sort(
        (a, b) => b.active - a.active || b.sold - a.sold || a.planName.localeCompare(b.planName),
      ),
    };
  }

  /** Takings by method, purpose and staff, refunds, the average bill and the cash shifts. */
  async cash(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: PeriodReportQuery,
  ): Promise<CashReportDto> {
    const { location, firstDay, lastDay, from, to } = await this.period(tx, caller, query);
    const zone = location.timezone;
    // The as long period right before, for the trend.
    const previousTo = addDays(firstDay, -1);
    const previousFrom = addDays(previousTo, -daysBetween(firstDay, lastDay));
    const [currency, totals, shifts, netByDay, before] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.payments.periodTotals(tx, location.id, from, to),
      this.shifts.openedBetween(tx, location.id, from, to),
      this.payments.netByDay(tx, location.id, from, to, zone),
      this.payments.periodTotals(tx, location.id, startOfLocalDay(previousFrom, zone), from),
    ]);
    const names = await this.staff.namesByUser(tx, [
      ...new Set([
        ...totals.byStaff.map((row) => row.userId),
        ...shifts.flatMap((shift) =>
          shift.closedBy ? [shift.openedBy, shift.closedBy] : [shift.openedBy],
        ),
      ]),
    ]);

    const categories = new Map<PaymentCategory, { count: number; amount: bigint }>();
    for (const row of totals.byCategory) {
      const category = (PAYMENT_CATEGORIES as readonly string[]).includes(row.category)
        ? (row.category as PaymentCategory)
        : 'other';
      const seen = categories.get(category) ?? { count: 0, amount: 0n };
      categories.set(category, {
        count: seen.count + row.count,
        amount: seen.amount + row.amountMinor,
      });
    }

    return {
      from: firstDay,
      to: lastDay,
      location: { id: location.id, name: location.name, timezone: location.timezone },
      currency,
      revenue: totals.revenue,
      byCategory: PAYMENT_CATEGORIES.flatMap((category) => {
        const row = categories.get(category);
        return row ? [{ category, count: row.count, amountMinor: row.amount.toString() }] : [];
      }),
      byStaff: [...totals.byStaff]
        .sort((a, b) => compareMinor(b.amountMinor, a.amountMinor))
        .map((row) => ({
          userId: row.userId,
          name: names.get(row.userId) ?? null,
          count: row.count,
          amountMinor: row.amountMinor.toString(),
        })),
      refundsMinor: totals.refunds.toString(),
      refundsCount: totals.refundsCount,
      netMinor: (totals.taken - totals.refunds).toString(),
      invoicesPaid: totals.invoicesPaid,
      averageCheckMinor:
        totals.invoicesPaid > 0 ? (totals.taken / BigInt(totals.invoicesPaid)).toString() : '0',
      shifts: shifts.map((shift) => ({
        id: shift.id,
        status: shift.status,
        openedAt: shift.openedAt.toISOString(),
        closedAt: shift.closedAt?.toISOString() ?? null,
        openedBy: names.get(shift.openedBy) ?? null,
        closedBy: shift.closedBy ? (names.get(shift.closedBy) ?? null) : null,
        openingMinor: shift.openingMinor.toString(),
        cashInMinor: shift.cashIn.toString(),
        cashRefundsMinor: shift.cashRefunds.toString(),
        expectedMinor: shift.expectedMinor.toString(),
        countedMinor: shift.countedMinor?.toString() ?? null,
        differenceMinor: shift.differenceMinor?.toString() ?? null,
      })),
      shiftsDifferenceMinor: shifts
        .reduce((sum, shift) => sum + (shift.differenceMinor ?? 0n), 0n)
        .toString(),
      byDay: eachDay(firstDay, lastDay).map((day) => ({
        date: day,
        netMinor: (netByDay.get(day) ?? 0n).toString(),
      })),
      previous: {
        from: previousFrom,
        to: previousTo,
        netMinor: (before.taken - before.refunds).toString(),
        invoicesPaid: before.invoicesPaid,
      },
    };
  }

  /**
   * What members owe at a location now: membership and goods debts apart, by how long past
   * their last day to pay, per member (most overdue first), and bills due within a week.
   */
  async debts(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: DebtReportQuery,
  ): Promise<DebtReportDto> {
    const location = await this.locationFor(tx, caller, query.locationId);
    const now = this.clock.now();
    const today = localDate(now, location.timezone);
    const [currency, unpaid] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.invoices.unpaidAt(tx, location),
    ]);
    const owing = unpaid.filter((bill) => bill.memberId !== null);
    const contacts = await this.members.contactsOf(tx, [
      ...new Set(owing.map((bill) => bill.memberId ?? '')),
    ]);

    const aging = new Map<DebtAge, { invoices: number; membership: bigint; shop: bigint }>(
      DEBT_AGES.map((age) => [age, { invoices: 0, membership: 0n, shop: 0n }]),
    );
    const byMember = new Map<
      string,
      { membership: bigint; shop: bigint; invoices: number; oldestDueOn: string }
    >();
    const dueSoon: DebtDueSoonDto[] = [];
    const soonUntil = addDays(today, SOON_DAYS);
    for (const bill of owing) {
      const memberId = bill.memberId ?? '';
      const member = contacts.get(memberId);
      if (!member) continue;
      const shop = bill.kind === 'shop';
      const overdue = bill.dueAt <= now;
      const age = overdue ? ageOf(Math.max(0, daysBetween(bill.lastDay, today))) : 'not_due';
      const bucket = aging.get(age);
      if (bucket) {
        bucket.invoices += 1;
        if (shop) bucket.shop += bill.owed;
        else bucket.membership += bill.owed;
      }
      const seen = byMember.get(memberId) ?? {
        membership: 0n,
        shop: 0n,
        invoices: 0,
        oldestDueOn: bill.lastDay,
      };
      byMember.set(memberId, {
        membership: seen.membership + (shop ? 0n : bill.owed),
        shop: seen.shop + (shop ? bill.owed : 0n),
        invoices: seen.invoices + 1,
        oldestDueOn: bill.lastDay < seen.oldestDueOn ? bill.lastDay : seen.oldestDueOn,
      });
      if (!overdue && bill.lastDay <= soonUntil) {
        dueSoon.push({
          invoiceId: bill.id,
          number: bill.number,
          kind: bill.kind,
          member,
          owedMinor: bill.owed.toString(),
          dueOn: bill.lastDay,
        });
      }
    }

    const members: DebtMemberDto[] = [...byMember.entries()].flatMap(([memberId, debt]) => {
      const member = contacts.get(memberId);
      return member
        ? [
            {
              member,
              membershipMinor: debt.membership.toString(),
              shopMinor: debt.shop.toString(),
              totalMinor: (debt.membership + debt.shop).toString(),
              invoices: debt.invoices,
              oldestDueOn: debt.oldestDueOn,
              daysOverdue: Math.max(0, daysBetween(debt.oldestDueOn, today)),
            },
          ]
        : [];
    });
    members.sort(
      (a, b) =>
        b.daysOverdue - a.daysOverdue ||
        compareMinor(b.totalMinor, a.totalMinor) ||
        a.member.lastName.localeCompare(b.member.lastName),
    );
    dueSoon.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.number.localeCompare(b.number));
    const sum = (pick: (debt: DebtMemberDto) => string) =>
      members.reduce((total, debt) => total + BigInt(pick(debt)), 0n);
    const membershipTotal = sum((debt) => debt.membershipMinor);
    const shopTotal = sum((debt) => debt.shopMinor);

    return {
      today,
      location: { id: location.id, name: location.name, timezone: location.timezone },
      currency,
      totals: {
        membershipMinor: membershipTotal.toString(),
        shopMinor: shopTotal.toString(),
        totalMinor: (membershipTotal + shopTotal).toString(),
        members: members.length,
      },
      aging: DEBT_AGES.map((age) => {
        const bucket = aging.get(age) ?? { invoices: 0, membership: 0n, shop: 0n };
        return {
          age,
          invoices: bucket.invoices,
          membershipMinor: bucket.membership.toString(),
          shopMinor: bucket.shop.toString(),
        };
      }),
      members,
      dueSoon,
    };
  }

  /** The location and the period's days and instants; this month so far by default. */
  private async period(tx: TenantTransaction, caller: StaffCaller, query: PeriodReportQuery) {
    const location = await this.locationFor(tx, caller, query.locationId);
    const today = localDate(this.clock.now(), location.timezone);
    const lastDay = query.to ?? (query.from && query.from > today ? query.from : today);
    const firstDay = query.from ?? `${lastDay.slice(0, 7)}-01`;
    if (firstDay > lastDay) {
      throw unprocessable(ErrorCode.VALIDATION_FAILED, 'from must not be after to');
    }
    return {
      location,
      today,
      firstDay,
      lastDay,
      from: startOfLocalDay(firstDay, location.timezone),
      to: startOfLocalDay(addDays(lastDay, 1), location.timezone),
    };
  }

  private async locationFor(tx: TenantTransaction, caller: StaffCaller, locationId: string) {
    const location = await this.organizations.findLocation(tx, locationId);
    if (!location) {
      throw unprocessable(ErrorCode.INVALID_REFERENCE, 'Unknown location');
    }
    if (!canSeeLocation(caller, location.id)) {
      throw forbidden(ErrorCode.LOCATION_NOT_ASSIGNED, 'You do not work at this location');
    }
    return location;
  }
}

function ageOf(days: number): DebtAge {
  if (days <= 7) return 'd0_7';
  if (days <= 30) return 'd8_30';
  if (days <= 60) return 'd31_60';
  return 'd61_plus';
}

function compareMinor(a: string | bigint, b: string | bigint): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x > y ? 1 : x < y ? -1 : 0;
}
