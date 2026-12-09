import {
  addDays,
  type AttendanceDayDto,
  type AttendanceDayQuery,
  type AttendanceDayRowDto,
  type AttendanceDto,
  type AttendanceGroupDto,
  type AttendancePlanLineDto,
  isoWeekday,
  LONG_ABSENT_DAYS,
  type AttendanceQuery,
  MORNING_ENDS_BY,
  type DailyReportDto,
  type DailyReportQuery,
  ErrorCode,
  daysInMonth,
  eachDay,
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

/** How far back the day's report looks for a member's last visit. */
const LAST_VISIT_LOOKBACK_DAYS = 365;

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
    const weekAgo = addDays(date, -7);
    const weekAgoFrom = startOfLocalDay(weekAgo, zone);
    const weekAgoTo = startOfLocalDay(addDays(weekAgo, 1), zone);
    const [currency, money, newMembers, visits, expiring, before] = await Promise.all([
      this.organizations.currency(tx, caller.organizationId),
      this.payments.dayTotals(tx, location.id, from, to),
      this.members.countAdded(tx, location.id, from, to),
      this.access.dayVisits(tx, location.id, from, to),
      this.memberships.endingBetween(tx, location.id, date, addDays(date, ENDING_SOON_DAYS)),
      Promise.all([
        this.payments.dayTotals(tx, location.id, weekAgoFrom, weekAgoTo),
        this.members.countAdded(tx, location.id, weekAgoFrom, weekAgoTo),
        this.access.dayVisits(tx, location.id, weekAgoFrom, weekAgoTo),
      ]),
    ]);
    const [beforeMoney, beforeNew, beforeVisits] = before;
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
      previous: {
        date: weekAgo,
        netMinor: netOf(beforeMoney).toString(),
        newMembers: beforeNew,
        entries: beforeVisits.entries,
      },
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
    const today = localDate(this.clock.now(), zone);
    const chartTo = today < lastDay ? today : lastDay;
    const previousMonth = addDays(firstDay, -1).slice(0, 7);
    const previousBounds = monthBounds(previousMonth);
    const previousFrom = startOfLocalDay(previousBounds.firstDay, zone);
    const [netByDay, entriesByDay, before] = await Promise.all([
      this.payments.netByDay(tx, location.id, from, to, zone),
      this.access.entriesByDay(tx, location.id, from, to, zone),
      Promise.all([
        this.payments.dayTotals(tx, location.id, previousFrom, from),
        this.memberships.salesBetween(tx, location.id, previousFrom, from),
        this.members.countAdded(tx, location.id, previousFrom, from),
        this.access.dayVisits(tx, location.id, previousFrom, from),
      ]),
    ]);
    const [beforeMoney, beforeSales, beforeNew, beforeVisits] = before;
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
      byDay:
        chartTo < firstDay
          ? []
          : eachDay(firstDay, chartTo).map((day) => ({
              date: day,
              netMinor: (netByDay.get(day) ?? 0n).toString(),
              entries: entriesByDay.get(day) ?? 0,
            })),
      previous: {
        month: previousMonth,
        netMinor: netOf(beforeMoney).toString(),
        newMembers: beforeNew,
        entries: beforeVisits.entries,
        sold: beforeSales.reduce((sum, line) => sum + line.count, 0),
      },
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
              morning: isMorning(line.timeWindows),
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

  /**
   * A location's attendance on one day (docs/TZ.md F-8.1.2): members with a membership in
   * force, whether the day is one of their training days, who came, who did not, who came on
   * another day than theirs, by group, plan and hour, and who has not come for long.
   */
  async attendanceDay(
    tx: TenantTransaction,
    caller: StaffCaller,
    query: AttendanceDayQuery,
  ): Promise<AttendanceDayDto> {
    const location = await this.locationFor(tx, caller, query.locationId);
    const zone = location.timezone;
    const now = this.clock.now();
    const today = localDate(now, zone);
    const date = query.date ?? today;
    const from = startOfLocalDay(date, zone);
    const to = startOfLocalDay(addDays(date, 1), zone);
    const weekday = isoWeekday(date);

    const weekAgo = addDays(date, -7);
    const [lines, entered, visits, inGym, before] = await Promise.all([
      this.memberships.onDay(tx, location.id, date, to),
      this.access.entriesBetween(tx, location, from, to),
      this.access.dayVisits(tx, location.id, from, to),
      date === today ? this.access.occupancy(tx, caller, location.id) : null,
      this.access.dayVisits(
        tx,
        location.id,
        startOfLocalDay(weekAgo, zone),
        startOfLocalDay(addDays(weekAgo, 1), zone),
      ),
    ]);
    const lineOf = new Map(lines.map((line) => [line.memberId, line]));
    const ids = [...new Set([...lineOf.keys(), ...entered.members.keys()])];
    const [contacts, lastVisits] = await Promise.all([
      this.members.contactsOf(tx, ids),
      this.access.lastVisitDays(
        tx,
        zone,
        ids,
        startOfLocalDay(addDays(date, -LAST_VISIT_LOOKBACK_DAYS), zone),
        to,
      ),
    ]);

    const rows: AttendanceDayRowDto[] = ids.flatMap((id) => {
      const member = contacts.get(id);
      if (!member) {
        return [];
      }
      const line = lineOf.get(id);
      const entry = entered.members.get(id);
      const trainingDays = line?.trainingDays ?? [];
      return [
        {
          member,
          planName: line?.planName ?? null,
          trainingDays,
          morning: line ? isMorning(line.timeWindows) : false,
          expected:
            line !== undefined && (trainingDays.length === 0 || trainingDays.includes(weekday)),
          frozen: line?.frozen ?? false,
          firstEntryAt: entry ? entry.firstAt.toISOString() : null,
          entries: entry?.entries ?? 0,
          lastVisitOn: lastVisits.get(id) ?? null,
        },
      ];
    });
    const byName = (a: AttendanceDayRowDto, b: AttendanceDayRowDto) =>
      a.member.lastName.localeCompare(b.member.lastName) ||
      a.member.firstName.localeCompare(b.member.firstName);
    const active = rows.filter((row) => row.planName !== null && !row.frozen);
    const came = rows
      .filter((row) => row.firstEntryAt !== null)
      .sort((a, b) => (a.firstEntryAt ?? '').localeCompare(b.firstEntryAt ?? '') || byName(a, b));
    const missed = active.filter((row) => row.expected && row.firstEntryAt === null).sort(byName);
    // Absent since before this day: none of the last LONG_ABSENT_DAYS days, the day included.
    const absentSince = addDays(date, 1 - LONG_ABSENT_DAYS);
    const longAbsent = active
      .filter((row) => {
        if (row.lastVisitOn !== null) {
          return row.lastVisitOn < absentSince;
        }
        const startsOn = lineOf.get(row.member.id)?.startsOn ?? date;
        return startsOn < absentSince;
      })
      .sort((a, b) => (a.lastVisitOn ?? '').localeCompare(b.lastVisitOn ?? '') || byName(a, b));

    const groups = new Map<string, AttendanceGroupDto>();
    const plans = new Map<string, AttendancePlanLineDto>();
    for (const row of active) {
      const key = `${row.morning ? 'm' : 'a'}:${row.trainingDays.join(',')}`;
      const group = groups.get(key) ?? {
        trainingDays: row.trainingDays,
        morning: row.morning,
        members: 0,
        expected: row.expected,
        came: 0,
      };
      group.members += 1;
      group.came += row.firstEntryAt !== null ? 1 : 0;
      groups.set(key, group);
      const planName = row.planName ?? '';
      const plan = plans.get(planName) ?? { planName, members: 0, came: 0 };
      plan.members += 1;
      plan.came += row.firstEntryAt !== null ? 1 : 0;
      plans.set(planName, plan);
    }

    return {
      date,
      today,
      location: { id: location.id, name: location.name, timezone: zone },
      inGymNow: inGym?.count ?? null,
      visits,
      summary: {
        inForce: active.length,
        frozen: rows.filter((row) => row.planName !== null && row.frozen).length,
        expected: active.filter((row) => row.expected).length,
        expectedCame: active.filter((row) => row.expected && row.firstEntryAt !== null).length,
        offSchedule: active.filter((row) => !row.expected && row.firstEntryAt !== null).length,
        otherVisitors: came.filter((row) => row.planName === null).length,
      },
      byGroup: [...groups.values()].sort(
        (a, b) =>
          Number(b.expected) - Number(a.expected) ||
          b.members - a.members ||
          a.trainingDays.join(',').localeCompare(b.trainingDays.join(',')),
      ),
      byPlan: [...plans.values()].sort(
        (a, b) => b.members - a.members || a.planName.localeCompare(b.planName),
      ),
      byHour: entered.byHour,
      previous: { date: weekAgo, entries: before.entries, members: before.members },
      came,
      missed,
      longAbsent,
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

/** A plan whose entry hours all end by MORNING_ENDS_BY makes its holders the morning group. */
function isMorning(timeWindows: readonly { from: string; to: string }[]): boolean {
  return timeWindows.length > 0 && timeWindows.every((window) => window.to <= MORNING_ENDS_BY);
}

/** The first and last day of a `YYYY-MM` month. */
/** Taken less given back. */
function netOf(money: { revenue: { amountMinor: string }[]; refundsMinor: string }): bigint {
  const taken = money.revenue.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
  return taken - BigInt(money.refundsMinor);
}

function monthBounds(month: string): { firstDay: string; lastDay: string } {
  const days = daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
  return { firstDay: `${month}-01`, lastDay: `${month}-${String(days).padStart(2, '0')}` };
}
