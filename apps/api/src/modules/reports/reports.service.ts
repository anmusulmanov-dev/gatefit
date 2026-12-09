import {
  addDays,
  type AttendanceDto,
  type AttendanceQuery,
  MORNING_ENDS_BY,
  type DailyReportDto,
  type DailyReportQuery,
  ErrorCode,
  daysInMonth,
  localDate,
  type MonthlyReportDto,
  type MonthlyReportQuery,
  startOfLocalDay,
} from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import { forbidden, unprocessable } from '../../common/errors/domain-errors';
import { canSeeLocation, type StaffCaller } from '../../common/http/staff-request';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { PaymentsService } from '../billing/payments.service';
import { MembersService } from '../members/members.service';
import { MembershipsService } from '../plans/memberships.service';
import { OrganizationService } from '../tenancy/organization.service';

/** How far ahead "ending soon" looks, in days after the report's day. */
const ENDING_SOON_DAYS = 7;

/**
 * The daily summary of a location (docs/TZ.md F-8.1). Owns no tables: every figure comes
 * from the module that owns it (CLAUDE.md rule 7). The day is the location's calendar day.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly clock: Clock,
    private readonly organizations: OrganizationService,
    private readonly payments: PaymentsService,
    private readonly members: MembersService,
    private readonly access: AccessService,
    private readonly memberships: MembershipsService,
  ) {}

  async daily(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: DailyReportQuery,
  ): Promise<DailyReportDto> {
    const location = await this.locationFor(tx, caller, query.locationId);
    const zone = location.timezone;
    const date = query.date ?? localDate(this.clock.now(), zone);
    const from = startOfLocalDay(date, zone);
    const to = startOfLocalDay(addDays(date, 1), zone);
    const [currency, money, newMembers, visits, expiring] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.payments.dayTotals(tx, location.id, from, to),
      this.members.countAdded(tx, location.id, from, to),
      this.access.dayVisits(tx, location.id, from, to),
      this.memberships.endingBetween(tx, location.id, date, addDays(date, ENDING_SOON_DAYS)),
    ]);
    const taken = money.revenue.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
    return {
      date,
      location: { id: location.id, name: location.name, timezone: zone },
      currency,
      revenue: money.revenue,
      refundsMinor: money.refundsMinor,
      netMinor: (taken - BigInt(money.refundsMinor)).toString(),
      newMembers,
      visits,
      expiring,
    };
  }

  /**
   * The month-end summary of a location (docs/TZ.md F-8.1.1): takings, memberships sold by
   * plan, new members, visits, and who has not renewed a membership that ended in the month.
   */
  async monthly(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: MonthlyReportQuery,
  ): Promise<MonthlyReportDto> {
    const location = await this.locationFor(tx, caller, query.locationId);
    const zone = location.timezone;
    const month = query.month ?? localDate(this.clock.now(), zone).slice(0, 7);
    const { firstDay, lastDay } = monthBounds(month);
    const from = startOfLocalDay(firstDay, zone);
    const to = startOfLocalDay(addDays(lastDay, 1), zone);
    // "Ended in the month" (F-8.1.1): a membership is in force through its last day, so only
    // those whose last day is before today have ended; later ones are not yet due to renew.
    const yesterday = addDays(localDate(this.clock.now(), zone), -1);
    const endedBy = yesterday < lastDay ? yesterday : lastDay;
    const [currency, money, sales, newMembers, visits, ending] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.payments.dayTotals(tx, location.id, from, to),
      this.memberships.salesBetween(tx, location.id, from, to),
      this.members.countAdded(tx, location.id, from, to),
      this.access.dayVisits(tx, location.id, from, to),
      endedBy < firstDay
        ? { total: 0, renewed: 0, notRenewed: [] }
        : this.memberships.renewalsBetween(tx, location.id, firstDay, endedBy),
    ]);
    const taken = money.revenue.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
    return {
      month,
      firstDay,
      lastDay,
      location: { id: location.id, name: location.name, timezone: zone },
      currency,
      revenue: money.revenue,
      refundsMinor: money.refundsMinor,
      netMinor: (taken - BigInt(money.refundsMinor)).toString(),
      sales,
      newMembers,
      visits,
      ending,
    };
  }

  /**
   * The attendance board of a location's month (docs/TZ.md F-3.3.2): each member with a
   * membership in force that month, their plan's training days and the days they came.
   */
  async attendance(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: AttendanceQuery,
  ): Promise<AttendanceDto> {
    const location = await this.locationFor(tx, caller, query.locationId);
    const zone = location.timezone;
    const today = localDate(this.clock.now(), zone);
    const month = query.month ?? today.slice(0, 7);
    const { firstDay, lastDay } = monthBounds(month);
    const lines = await this.memberships.inForceBetween(tx, location.id, firstDay, lastDay);
    const ids = lines.map((line) => line.memberId);
    const [contacts, visits] = await Promise.all([
      this.members.contactsOf(tx, ids),
      this.access.visitDays(
        tx,
        location,
        ids,
        startOfLocalDay(firstDay, zone),
        startOfLocalDay(addDays(lastDay, 1), zone),
      ),
    ]);
    const rows = lines.flatMap((line) => {
      const member = contacts.get(line.memberId);
      return member
        ? [
            {
              member,
              planName: line.planName,
              trainingDays: line.trainingDays,
              morning:
                line.timeWindows.length > 0 &&
                line.timeWindows.every((window) => window.to <= MORNING_ENDS_BY),
              startsOn: line.startsOn < firstDay ? firstDay : line.startsOn,
              endsOn: line.endsOn > lastDay ? lastDay : line.endsOn,
              visits: visits.get(line.memberId) ?? [],
            },
          ]
        : [];
    });
    rows.sort(
      (a, b) =>
        a.member.lastName.localeCompare(b.member.lastName) ||
        a.member.firstName.localeCompare(b.member.firstName),
    );
    return {
      month,
      firstDay,
      lastDay,
      today,
      location: { id: location.id, name: location.name, timezone: zone },
      rows,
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

/** The first and last day of a `YYYY-MM` month. */
function monthBounds(month: string): { firstDay: string; lastDay: string } {
  const days = daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
  return { firstDay: `${month}-01`, lastDay: `${month}-${String(days).padStart(2, '0')}` };
}
