import {
  addDays,
  calendarMonthTerm,
  daysBetween,
  type EntryMembership,
  ErrorCode,
  type ExpiringMembershipDto,
  localDate,
  type MembershipCancelInput,
  type MembershipDto,
  type MembershipFreezeDto,
  type MembershipFreezeInput,
  type MembershipSellInput,
  type MembershipStatus,
  type MembershipSummaryDto,
  type MonthlySalesLineDto,
  type Page,
  type PageQuery,
  type SaleDto,
  startOfLocalDay,
  termEndDate,
} from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Clock } from '../../common/clock/clock';
import { conflict, forbidden, notFound, unprocessable } from '../../common/errors/domain-errors';
import { canSeeLocation, type StaffCaller } from '../../common/http/staff-request';
import { pageArgs, toPage } from '../../common/pagination/paginate';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { InvoicesService, toInvoiceDto } from '../billing/invoices.service';
import type { MembershipFacts } from '../members/member-status';
import { MembersService } from '../members/members.service';
import { OrganizationService } from '../tenancy/organization.service';
import {
  checkFreeze,
  countedFreezes,
  daysLeft,
  endFreeze,
  type FreezeSpan,
  freezeUsage,
  type MembershipTerms,
  nextStatusChange,
  statusOn,
} from './membership-rules';
import { PlansService, readRestrictions } from './plans.service';

/** How far back a sale may be dated (paper records brought in) and how far ahead. */
export const SELL_DAYS_BACK = 31;
export const SELL_DAYS_AHEAD = 90;

/** How long after its end a membership still shows at the desk as the reason for refusal. */
const ENTRY_LOOKBACK_DAYS = 31;

/** Memberships the status job handles per round inside one organization. */
const DUE_BATCH = 500;

export const membershipInclude = {
  location: { select: { id: true, name: true, timezone: true } },
  freezes: { where: { deletedAt: null }, orderBy: { startsOn: 'asc' } },
} as const satisfies Prisma.MembershipInclude;

export type MembershipRow = Prisma.MembershipGetPayload<{ include: typeof membershipInclude }>;
type FreezeRow = MembershipRow['freezes'][number];

/** `YYYY-MM-DD` of a DATE column (read as midnight UTC) and back. */
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
const dateColumn = (value: string) => new Date(`${value}T00:00:00Z`);

function freezeSpan(row: FreezeRow): FreezeSpan {
  return {
    startsOn: isoDate(row.startsOn),
    endsOn: isoDate(row.endsOn),
    days: row.days,
    cancelled: row.cancelledAt !== null,
  };
}

function termsOf(row: MembershipRow): MembershipTerms {
  return {
    startsOn: isoDate(row.startsOn),
    endsOn: isoDate(row.endsOn),
    visitsLeft: row.visitsLeft,
    cancelled: row.cancelledAt !== null,
    freezes: row.freezes.map(freezeSpan),
  };
}

/**
 * Memberships: selling a plan to a member, freezing and cancelling (docs/TZ.md F-2.3,
 * F-2.4). Dates follow the time zone of the location the membership was sold at. Staff
 * see a membership when they may see its member (docs/ADR/0006-member-visibility.md).
 */
@Injectable()
export class MembershipsService implements MembershipFacts {
  constructor(
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly members: MembersService,
    private readonly plans: PlansService,
    private readonly organizations: OrganizationService,
    private readonly invoices: InvoicesService,
  ) {}

  async listForMember(
    tx: TenantTransaction,
    caller: StaffCaller,
    memberId: string,
    query: PageQuery,
  ): Promise<Page<MembershipDto>> {
    await this.members.findVisible(tx, caller, memberId);
    const page = pageArgs(query, 'desc');
    const rows = await tx.membership.findMany({
      ...page,
      where: { ...page.where, memberId, deletedAt: null },
      include: membershipInclude,
    });
    const now = this.clock.now();
    return toPage(rows, query, (row) => toMembershipDto(row, now));
  }

  /** The signed-in member's own memberships, newest first (member app). */
  async listOwn(
    tx: TenantTransaction,
    userId: string,
    query: PageQuery,
  ): Promise<Page<MembershipDto>> {
    return this.listOfMember(tx, await this.members.requireMemberIdOfUser(tx, userId), query);
  }

  /** A member's memberships, newest first: the member app and the Telegram bot. */
  async listOfMember(
    tx: TenantTransaction,
    memberId: string,
    query: PageQuery,
  ): Promise<Page<MembershipDto>> {
    const page = pageArgs(query, 'desc');
    const rows = await tx.membership.findMany({
      ...page,
      where: { ...page.where, memberId, deletedAt: null },
      include: membershipInclude,
    });
    const now = this.clock.now();
    return toPage(rows, query, (row) => toMembershipDto(row, now));
  }

  async get(tx: TenantTransaction, caller: StaffCaller, id: string): Promise<MembershipDto> {
    return toMembershipDto(await this.findVisible(tx, caller, id), this.clock.now());
  }

  /**
   * Sells a plan to a member, bills it and takes any payment, all in one transaction. It
   * starts today in the location's time zone unless dated.
   */
  async sell(
    tx: TenantTransaction,
    caller: StaffCaller,
    memberId: string,
    input: MembershipSellInput,
  ): Promise<SaleDto> {
    const member = await this.members.findEditable(tx, caller, memberId);
    const plan = await this.plans.find(tx, input.planId);
    if (!plan.isActive) {
      throw unprocessable(ErrorCode.PLAN_INACTIVE, 'This plan is no longer sold');
    }
    const locationId = input.locationId ?? member.homeLocationId;
    const location = await this.organizations.findLocation(tx, locationId);
    if (!location) {
      throw unprocessable(ErrorCode.INVALID_REFERENCE, 'Unknown location');
    }
    if (!canSeeLocation(caller, locationId)) {
      throw forbidden(
        ErrorCode.LOCATION_NOT_ASSIGNED,
        'You can only sell at locations you work at',
      );
    }
    const restrictions = readRestrictions(plan.restrictions);
    if (restrictions.locationIds.length > 0 && !restrictions.locationIds.includes(locationId)) {
      throw unprocessable(ErrorCode.PLAN_NOT_AT_LOCATION, 'This plan is not valid at the location');
    }
    if (plan.type === 'trial') {
      const used = await tx.membership.findFirst({
        where: { memberId, planType: 'trial', cancelledAt: null, deletedAt: null },
        select: { id: true },
      });
      if (used) {
        throw conflict(ErrorCode.TRIAL_ALREADY_USED, 'The member has already had a trial');
      }
    }

    const now = this.clock.now();
    const today = localDate(now, location.timezone);
    const startsOn = input.startsOn ?? today;
    const offset = daysBetween(today, startsOn);
    const planVisits = plan.type === 'single' ? 1 : plan.visitLimit;
    // A calendar-month plan ends with the month; a late start pays for what is left of it.
    const monthly =
      plan.term === 'calendar_month'
        ? calendarMonthTerm(startsOn, plan.durationValue, {
            priceMinor: plan.priceMinor.toString(),
            currency: plan.currency,
            visitLimit: planVisits,
          })
        : null;
    const endsOn = monthly
      ? monthly.endsOn
      : termEndDate(startsOn, plan.durationValue, plan.durationUnit);
    const priceMinor = monthly ? BigInt(monthly.priceMinor) : plan.priceMinor;
    const visitLimit = monthly ? monthly.visitLimit : planVisits;
    if (offset < -SELL_DAYS_BACK || offset > SELL_DAYS_AHEAD || endsOn < today) {
      throw unprocessable(
        ErrorCode.INVALID_START_DATE,
        `Start within ${SELL_DAYS_BACK} days back and ${SELL_DAYS_AHEAD} days ahead, and end today or later`,
        {
          minStartsOn: addDays(today, -SELL_DAYS_BACK),
          maxStartsOn: addDays(today, SELL_DAYS_AHEAD),
        },
      );
    }
    const terms: MembershipTerms = {
      startsOn,
      endsOn,
      visitsLeft: visitLimit,
      cancelled: false,
      freezes: [],
    };

    const row = await tx.membership.create({
      data: {
        organizationId: caller.organizationId,
        memberId,
        planId: plan.id,
        locationId,
        planName: plan.name,
        planType: plan.type,
        visitLimit,
        priceMinor,
        currency: plan.currency,
        restrictions,
        trainingDays: plan.trainingDays,
        freezeMaxDays: plan.freezeMaxDays,
        freezeMaxTimes: plan.freezeMaxTimes,
        freezeMinDays: plan.freezeMinDays,
        freezeFeeMinor: plan.freezeFeeMinor,
        startsOn: dateColumn(startsOn),
        endsOn: dateColumn(endsOn),
        startsAt: startOfLocalDay(startsOn, location.timezone),
        endsAt: startOfLocalDay(addDays(endsOn, 1), location.timezone),
        visitsLeft: visitLimit,
        status: statusOn(terms, today),
        statusChangesAt: nextStatusChange(terms, now, location.timezone),
        soldBy: caller.actor.userId,
        createdAt: now,
      },
      include: membershipInclude,
    });

    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'membership.sell',
      entity: 'membership',
      entityId: row.id,
      after: {
        memberId,
        planId: plan.id,
        locationId,
        priceMinor: row.priceMinor.toString(),
        currency: row.currency,
        startsOn,
        endsOn,
        status: row.status,
        ...(monthly && !monthly.full
          ? { planPriceMinor: plan.priceMinor.toString(), planVisitLimit: planVisits }
          : {}),
      },
    });
    let invoice: SaleDto['invoice'] = null;
    let payment: SaleDto['payment'] = null;
    if (priceMinor > 0n) {
      const charged = await this.invoices.charge(tx, caller, {
        memberId,
        locationId,
        dueOn: input.dueOn,
        payment: input.payment,
        payments: input.payments,
        items: [
          {
            kind: 'membership',
            description: plan.name,
            quantity: 1,
            unitMinor: priceMinor,
            membershipId: row.id,
          },
        ],
      });
      invoice = toInvoiceDto(charged.invoice, now);
      payment = charged.payment && (await this.invoices.paymentDto(tx, charged.payment.id));
    } else {
      await this.refreshMember(tx, memberId);
    }
    return { membership: toMembershipDto(row, now), invoice, payment };
  }

  /**
   * Writes a membership brought in from another system (docs/TZ.md F-1.4.1): the plan's
   * terms as they are now, the dates and visits left as the file gives them, no sale and
   * no money. What is still owed is billed by the caller.
   */
  async createImported(
    tx: TenantTransaction,
    caller: StaffCaller,
    input: {
      importId: string;
      importRow: number;
      memberId: string;
      planId: string;
      locationId: string;
      timeZone: string;
      startsOn: string;
      endsOn: string;
      visitsLeft: number | null;
    },
  ): Promise<MembershipRow> {
    const plan = await this.plans.find(tx, input.planId);
    const restrictions = readRestrictions(plan.restrictions);
    const visitLimit = plan.type === 'single' ? 1 : plan.visitLimit;
    const now = this.clock.now();
    const terms: MembershipTerms = {
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      visitsLeft: input.visitsLeft,
      cancelled: false,
      freezes: [],
    };
    const row = await tx.membership.create({
      data: {
        organizationId: caller.organizationId,
        memberId: input.memberId,
        planId: plan.id,
        locationId: input.locationId,
        planName: plan.name,
        planType: plan.type,
        visitLimit,
        priceMinor: plan.priceMinor,
        currency: plan.currency,
        restrictions,
        trainingDays: plan.trainingDays,
        freezeMaxDays: plan.freezeMaxDays,
        freezeMaxTimes: plan.freezeMaxTimes,
        freezeMinDays: plan.freezeMinDays,
        freezeFeeMinor: plan.freezeFeeMinor,
        startsOn: dateColumn(input.startsOn),
        endsOn: dateColumn(input.endsOn),
        startsAt: startOfLocalDay(input.startsOn, input.timeZone),
        endsAt: startOfLocalDay(addDays(input.endsOn, 1), input.timeZone),
        visitsLeft: input.visitsLeft,
        status: statusOn(terms, localDate(now, input.timeZone)),
        statusChangesAt: nextStatusChange(terms, now, input.timeZone),
        soldBy: caller.actor.userId,
        importId: input.importId,
        importRow: input.importRow,
      },
      include: membershipInclude,
    });
    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'membership.import',
      entity: 'membership',
      entityId: row.id,
      after: {
        importId: input.importId,
        importRow: input.importRow,
        memberId: input.memberId,
        planId: plan.id,
        locationId: input.locationId,
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        visitsLeft: input.visitsLeft,
        status: row.status,
      },
    });
    return row;
  }

  /** First and last days of the members' memberships that are not cancelled. */
  async spansOf(
    tx: TenantTransaction,
    memberIds: readonly string[],
    exceptImportId?: string,
  ): Promise<Map<string, { startsOn: string; endsOn: string }[]>> {
    const spans = new Map<string, { startsOn: string; endsOn: string }[]>();
    const unique = [...new Set(memberIds)];
    for (let start = 0; start < unique.length; start += 1000) {
      const rows = await tx.membership.findMany({
        where: {
          memberId: { in: unique.slice(start, start + 1000) },
          cancelledAt: null,
          deletedAt: null,
          ...(exceptImportId
            ? { OR: [{ importId: null }, { importId: { not: exceptImportId } }] }
            : {}),
        },
        select: { memberId: true, startsOn: true, endsOn: true },
      });
      for (const row of rows) {
        const list = spans.get(row.memberId) ?? [];
        list.push({ startsOn: isoDate(row.startsOn), endsOn: isoDate(row.endsOn) });
        spans.set(row.memberId, list);
      }
    }
    return spans;
  }

  /** Rows of an import already written, so a repeated run skips them. */
  async importedRows(tx: TenantTransaction, importId: string): Promise<Set<number>> {
    const rows = await tx.membership.findMany({
      where: { importId },
      select: { importRow: true },
    });
    return new Set(rows.flatMap((row) => (row.importRow === null ? [] : [row.importRow])));
  }

  /** Ids of the memberships an import wrote. */
  async idsOfImport(tx: TenantTransaction, importId: string): Promise<string[]> {
    const rows = await tx.membership.findMany({ where: { importId }, select: { id: true } });
    return rows.map((row) => row.id);
  }

  /**
   * Cancels memberships an import wrote that are not cancelled yet, up to `limit` of them,
   * and writes off what is owed on them. Returns how many it cancelled.
   */
  async cancelImported(
    tx: TenantTransaction,
    caller: StaffCaller,
    importId: string,
    reason: string,
    limit: number,
  ): Promise<number> {
    const rows = await tx.membership.findMany({
      where: { importId, cancelledAt: null, deletedAt: null },
      include: membershipInclude,
      orderBy: { id: 'asc' },
      take: limit,
    });
    const now = this.clock.now();
    const members = new Set<string>();
    for (const row of rows) {
      await tx.membership.update({
        where: { id: row.id },
        data: {
          status: 'cancelled',
          statusChangesAt: null,
          cancelledAt: now,
          cancelledBy: caller.actor.userId,
          cancelReason: reason,
        },
      });
      await this.audit.record(tx, caller.organizationId, caller.actor, {
        action: 'membership.cancel',
        entity: 'membership',
        entityId: row.id,
        before: { status: row.status },
        after: { status: 'cancelled', reason, importId },
      });
      await this.invoices.voidForMembership(tx, caller, row.id, reason);
      members.add(row.memberId);
    }
    for (const memberId of members) {
      await this.refreshMember(tx, memberId);
    }
    return rows.length;
  }

  /** Freezes a membership from a day on; its last day moves later by the frozen days. */
  async freeze(
    tx: TenantTransaction,
    caller: StaffCaller,
    id: string,
    input: MembershipFreezeInput,
  ): Promise<MembershipDto> {
    const row = await this.findChangeable(tx, caller, id);
    const timeZone = row.location.timezone;
    const now = this.clock.now();
    const today = localDate(now, timeZone);
    const terms = termsOf(row);
    const status = statusOn(terms, today);
    if (status !== 'active' && status !== 'frozen') {
      throw conflict(ErrorCode.MEMBERSHIP_NOT_IN_FORCE, 'Only a membership in force can be frozen');
    }

    const limits = {
      maxDays: row.freezeMaxDays,
      maxTimes: row.freezeMaxTimes,
      minDays: row.freezeMinDays,
    };
    const refusal = checkFreeze(terms, limits, input, today);
    if (refusal) {
      const usage = freezeUsage(terms.freezes);
      switch (refusal.code) {
        case 'FREEZE_NOT_ALLOWED':
          throw unprocessable(ErrorCode.FREEZE_NOT_ALLOWED, 'This plan cannot be frozen');
        case 'INVALID_FREEZE_DATES':
          throw unprocessable(
            ErrorCode.INVALID_FREEZE_DATES,
            'A freeze starts today or later, before the membership ends',
            {
              minStartsOn: today > terms.startsOn ? today : terms.startsOn,
              maxStartsOn: terms.endsOn,
            },
          );
        case 'FREEZE_LIMIT_EXCEEDED':
          throw unprocessable(ErrorCode.FREEZE_LIMIT_EXCEEDED, 'The freeze is outside the limits', {
            ...limits,
            ...usage,
          });
        case 'FREEZE_OVERLAP':
          throw conflict(ErrorCode.FREEZE_OVERLAP, 'Another freeze covers some of these days', {
            startsOn: refusal.with.startsOn,
            endsOn: refusal.with.endsOn,
          });
      }
    }

    const freezeEndsOn = addDays(input.startsOn, input.days - 1);
    const created = await tx.membershipFreeze.create({
      data: {
        organizationId: caller.organizationId,
        membershipId: id,
        startsOn: dateColumn(input.startsOn),
        endsOn: dateColumn(freezeEndsOn),
        startsAt: startOfLocalDay(input.startsOn, timeZone),
        endsAt: startOfLocalDay(addDays(freezeEndsOn, 1), timeZone),
        days: input.days,
        reason: input.reason,
        source: input.source,
        feeMinor: row.freezeFeeMinor,
        currency: row.currency,
        createdBy: caller.actor.userId,
      },
    });
    const updated = await this.moveEnd(tx, row, input.days, now, [freezeSpan(created)]);

    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'membership.freeze',
      entity: 'membership',
      entityId: id,
      before: { endsOn: terms.endsOn, status: row.status },
      after: {
        freezeId: created.id,
        startsOn: input.startsOn,
        days: input.days,
        source: input.source,
        feeMinor: created.feeMinor.toString(),
        endsOn: isoDate(updated.endsOn),
        status: updated.status,
      },
    });
    if (row.freezeFeeMinor > 0n) {
      // The plan's fee is billed with the freeze; unpaid, it is owed at once.
      await this.invoices.charge(tx, caller, {
        memberId: row.memberId,
        locationId: row.locationId,
        payment: input.payment,
        payments: input.payments,
        items: [
          {
            kind: 'freeze_fee',
            description: row.planName,
            quantity: 1,
            unitMinor: row.freezeFeeMinor,
            membershipId: id,
            freezeId: created.id,
          },
        ],
      });
    } else {
      await this.refreshMember(tx, row.memberId);
    }
    return toMembershipDto(updated, now);
  }

  /**
   * Ends the freeze in progress (keeping the days used) or, if none, drops the next planned
   * one. The membership's last day moves back by the days given back.
   */
  async unfreeze(tx: TenantTransaction, caller: StaffCaller, id: string): Promise<MembershipDto> {
    const row = await this.findChangeable(tx, caller, id);
    const timeZone = row.location.timezone;
    const now = this.clock.now();
    const today = localDate(now, timeZone);
    const terms = termsOf(row);
    if (terms.cancelled || statusOn(terms, today) === 'expired') {
      throw conflict(ErrorCode.MEMBERSHIP_NOT_IN_FORCE, 'The membership is no longer in force');
    }
    const ending = endFreeze(terms.freezes, today);
    const freezeRow =
      ending &&
      row.freezes.find(
        (f) => isoDate(f.startsOn) === ending.freeze.startsOn && f.cancelledAt === null,
      );
    if (!ending || !freezeRow) {
      throw conflict(ErrorCode.NO_FREEZE_TO_END, 'There is no freeze to end');
    }

    const changed =
      ending.kind === 'ended_early'
        ? await tx.membershipFreeze.update({
            where: { id: freezeRow.id },
            data: {
              endsOn: dateColumn(ending.endsOn),
              endsAt: startOfLocalDay(today, timeZone),
              days: ending.daysKept,
              endedEarlyAt: now,
            },
          })
        : await tx.membershipFreeze.update({
            where: { id: freezeRow.id },
            data: { cancelledAt: now },
          });
    const others = row.freezes.filter((f) => f.id !== freezeRow.id).map(freezeSpan);
    const updated = await this.moveEnd(
      tx,
      row,
      -ending.daysReturned,
      now,
      [...others, freezeSpan(changed)],
      true,
    );

    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'membership.unfreeze',
      entity: 'membership',
      entityId: id,
      before: { endsOn: terms.endsOn, status: row.status },
      after: {
        freezeId: freezeRow.id,
        kind: ending.kind,
        daysReturned: ending.daysReturned,
        endsOn: isoDate(updated.endsOn),
        status: updated.status,
      },
    });
    await this.refreshMember(tx, row.memberId);
    return toMembershipDto(updated, now);
  }

  /** Ends a membership before its time. Refunds belong to payments (stage M4). */
  async cancel(
    tx: TenantTransaction,
    caller: StaffCaller,
    id: string,
    input: MembershipCancelInput,
  ): Promise<MembershipDto> {
    const row = await this.findChangeable(tx, caller, id);
    const now = this.clock.now();
    const today = localDate(now, row.location.timezone);
    const before = statusOn(termsOf(row), today);
    if (before === 'cancelled' || before === 'expired') {
      throw conflict(ErrorCode.MEMBERSHIP_NOT_IN_FORCE, 'The membership has already ended');
    }
    const updated = await tx.membership.update({
      where: { id },
      data: {
        status: 'cancelled',
        statusChangesAt: null,
        cancelledAt: now,
        cancelledBy: caller.actor.userId,
        cancelReason: input.reason,
      },
      include: membershipInclude,
    });
    await this.audit.record(tx, caller.organizationId, caller.actor, {
      action: 'membership.cancel',
      entity: 'membership',
      entityId: id,
      before: { status: before },
      after: { status: 'cancelled', reason: input.reason },
    });
    // Nothing more is owed for a cancelled membership; refunds are a separate step.
    await this.invoices.voidForMembership(tx, caller, id, input.reason);
    await this.refreshMember(tx, row.memberId);
    return toMembershipDto(updated, now);
  }

  /**
   * Brings memberships whose status was due to change by `now` up to date, inside the
   * current organization. Safe to run again or alongside another run: a row is updated
   * only if it still holds what was read. Returns how many changed status.
   */
  async applyDueChanges(tx: TenantTransaction, organizationId: string, now: Date): Promise<number> {
    let changedCount = 0;
    const seen = new Set<string>();
    for (;;) {
      const rows = await tx.membership.findMany({
        where: { statusChangesAt: { lte: now }, deletedAt: null, id: { notIn: [...seen] } },
        include: membershipInclude,
        orderBy: { id: 'asc' },
        take: DUE_BATCH,
      });
      const members = new Set<string>();
      for (const row of rows) {
        seen.add(row.id);
        const terms = termsOf(row);
        const timeZone = row.location.timezone;
        const status = statusOn(terms, localDate(now, timeZone));
        const { count } = await tx.membership.updateMany({
          where: { id: row.id, status: row.status, statusChangesAt: row.statusChangesAt },
          data: { status, statusChangesAt: nextStatusChange(terms, now, timeZone) },
        });
        if (count === 1 && status !== row.status) {
          changedCount += 1;
          members.add(row.memberId);
          await this.audit.record(tx, organizationId, null, {
            action: 'membership.status',
            entity: 'membership',
            entityId: row.id,
            before: { status: row.status },
            after: { status },
          });
        }
      }
      for (const memberId of members) {
        await this.refreshMember(tx, memberId);
      }
      if (rows.length < DUE_BATCH) {
        return changedCount;
      }
    }
  }

  // --- MembershipFacts, for the members module ---

  async statusesOf(tx: TenantTransaction, memberId: string): Promise<MembershipStatus[]> {
    const rows = await tx.membership.findMany({
      where: { memberId, deletedAt: null },
      select: { status: true },
    });
    return rows.map((row) => row.status);
  }

  async summariesOf(
    tx: TenantTransaction,
    memberIds: readonly string[],
  ): Promise<Map<string, MembershipSummaryDto>> {
    const summaries = new Map<string, MembershipSummaryDto>();
    if (memberIds.length === 0) {
      return summaries;
    }
    const rows = await tx.membership.findMany({
      where: {
        memberId: { in: [...memberIds] },
        deletedAt: null,
        status: { in: ['active', 'frozen', 'scheduled'] },
      },
      include: { location: { select: { timezone: true } } },
      // In force before scheduled, then the one that ends first (docs/TZ.md section 6).
      orderBy: [{ startsOn: 'asc' }, { endsOn: 'asc' }],
    });
    const now = this.clock.now();
    const rank = (status: MembershipStatus) => (status === 'scheduled' ? 1 : 0);
    for (const row of rows) {
      const current = summaries.get(row.memberId);
      const endsOn = isoDate(row.endsOn);
      if (
        current &&
        (rank(current.status) < rank(row.status) ||
          (rank(current.status) === rank(row.status) && current.endsOn <= endsOn))
      ) {
        continue;
      }
      summaries.set(row.memberId, {
        id: row.id,
        planName: row.planName,
        status: row.status,
        endsOn,
        daysLeft: daysLeft(row.status, endsOn, localDate(now, row.location.timezone)),
        visitsLeft: row.visitsLeft,
      });
    }
    return summaries;
  }

  /**
   * Memberships sold at a location whose last day falls between two calendar days
   * (inclusive), not cancelled: for the daily report's "ending soon". `expired` counts too,
   * so a report for a past day still lists what was ending then.
   */
  async endingBetween(
    tx: TenantTransaction,
    locationId: string,
    firstDay: string,
    lastDay: string,
  ): Promise<ExpiringMembershipDto[]> {
    const rows = await tx.membership.findMany({
      where: {
        locationId,
        cancelledAt: null,
        deletedAt: null,
        status: { in: ['active', 'frozen', 'expired'] },
        endsOn: { gte: dateColumn(firstDay), lte: dateColumn(lastDay) },
      },
      orderBy: [{ endsOn: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    const contacts = await this.members.contactsOf(
      tx,
      rows.map((row) => row.memberId),
    );
    return rows.flatMap((row) => {
      const member = contacts.get(row.memberId);
      return member
        ? [{ membershipId: row.id, member, planName: row.planName, endsOn: isoDate(row.endsOn) }]
        : [];
    });
  }

  /**
   * One line per member with a membership of this location in force on any day between
   * two calendar days: for the attendance board. Several memberships of one member merge:
   * the span covers them all, the plan is the one that starts latest.
   */
  async inForceBetween(
    tx: TenantTransaction,
    locationId: string,
    firstDay: string,
    lastDay: string,
  ): Promise<
    {
      memberId: string;
      planName: string;
      trainingDays: number[];
      timeWindows: { from: string; to: string }[];
      startsOn: string;
      endsOn: string;
    }[]
  > {
    const rows = await tx.membership.findMany({
      where: {
        locationId,
        cancelledAt: null,
        deletedAt: null,
        startsOn: { lte: dateColumn(lastDay) },
        endsOn: { gte: dateColumn(firstDay) },
      },
      select: {
        memberId: true,
        planName: true,
        trainingDays: true,
        restrictions: true,
        startsOn: true,
        endsOn: true,
      },
      orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
    });
    const byMember = new Map<string, ReturnType<typeof lineOf>>();
    for (const row of rows) {
      const line = lineOf(row);
      const seen = byMember.get(row.memberId);
      byMember.set(
        row.memberId,
        seen
          ? {
              ...line,
              startsOn: seen.startsOn < line.startsOn ? seen.startsOn : line.startsOn,
              endsOn: seen.endsOn > line.endsOn ? seen.endsOn : line.endsOn,
            }
          : line,
      );
    }
    return [...byMember.values()];
  }

  /**
   * Members with a membership of a location in force on one calendar day, one line each (the
   * latest-starting membership gives the plan), and whether all of theirs were frozen that
   * day: for the day's attendance report. A freeze ended early before the day was over does
   * not count. `dayEnd` is the instant the day ends in the location's time zone.
   */
  async onDay(
    tx: TenantTransaction,
    locationId: string,
    day: string,
    dayEnd: Date,
  ): Promise<
    {
      memberId: string;
      planName: string;
      trainingDays: number[];
      timeWindows: { from: string; to: string }[];
      startsOn: string;
      frozen: boolean;
    }[]
  > {
    const rows = await tx.membership.findMany({
      where: {
        locationId,
        cancelledAt: null,
        deletedAt: null,
        startsOn: { lte: dateColumn(day) },
        endsOn: { gte: dateColumn(day) },
      },
      select: {
        memberId: true,
        planName: true,
        trainingDays: true,
        restrictions: true,
        startsOn: true,
        endsOn: true,
        freezes: {
          where: {
            cancelledAt: null,
            deletedAt: null,
            startsOn: { lte: dateColumn(day) },
            endsOn: { gte: dateColumn(day) },
            OR: [{ endedEarlyAt: null }, { endedEarlyAt: { gte: dayEnd } }],
          },
          select: { id: true },
        },
      },
      orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
    });
    const byMember = new Map<
      string,
      {
        memberId: string;
        planName: string;
        trainingDays: number[];
        timeWindows: { from: string; to: string }[];
        startsOn: string;
        frozen: boolean;
      }
    >();
    for (const row of rows) {
      const line = lineOf(row);
      const seen = byMember.get(row.memberId);
      byMember.set(row.memberId, {
        memberId: line.memberId,
        planName: line.planName,
        trainingDays: line.trainingDays,
        timeWindows: line.timeWindows,
        startsOn: seen && seen.startsOn < line.startsOn ? seen.startsOn : line.startsOn,
        frozen: (seen?.frozen ?? true) && row.freezes.length > 0,
      });
    }
    return [...byMember.values()];
  }

  /** The plan name each membership was sold under. */
  async planNamesOf(tx: TenantTransaction, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await tx.membership.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, planName: true },
    });
    return new Map(rows.map((row) => [row.id, row.planName]));
  }

  /**
   * Memberships sold at a location between two instants, by plan, at the price they were
   * sold for: for the monthly report. Imported and cancelled ones are left out.
   */
  async salesBetween(
    tx: TenantTransaction,
    locationId: string,
    from: Date,
    to: Date,
  ): Promise<MonthlySalesLineDto[]> {
    const groups = await tx.membership.groupBy({
      by: ['planName'],
      where: {
        locationId,
        importId: null,
        cancelledAt: null,
        deletedAt: null,
        createdAt: { gte: from, lt: to },
      },
      _count: { _all: true },
      _sum: { priceMinor: true },
    });
    return groups
      .map((group) => ({
        planName: group.planName,
        count: group._count._all,
        amountMinor: (group._sum.priceMinor ?? 0n).toString(),
      }))
      .sort((a, b) => b.count - a.count || a.planName.localeCompare(b.planName));
  }

  /**
   * Memberships of a location whose last day falls between two calendar days (inclusive),
   * and which of them the member has renewed: a later-ending membership anywhere in the
   * organization. Those not renewed are listed, one per member, for the desk to call.
   */
  async renewalsBetween(
    tx: TenantTransaction,
    locationId: string,
    firstDay: string,
    lastDay: string,
  ): Promise<{ total: number; renewed: number; notRenewed: ExpiringMembershipDto[] }> {
    const ending = await tx.membership.findMany({
      where: {
        locationId,
        cancelledAt: null,
        deletedAt: null,
        endsOn: { gte: dateColumn(firstDay), lte: dateColumn(lastDay) },
      },
      select: { id: true, memberId: true, planName: true, endsOn: true },
      orderBy: [{ endsOn: 'asc' }, { id: 'asc' }],
    });
    const memberIds = [...new Set(ending.map((row) => row.memberId))];
    const latest = await tx.membership.groupBy({
      by: ['memberId'],
      where: { memberId: { in: memberIds }, cancelledAt: null, deletedAt: null },
      _max: { endsOn: true },
    });
    const lastEnd = new Map(latest.map((row) => [row.memberId, row._max.endsOn]));
    const open = ending.filter((row) => {
      const last = lastEnd.get(row.memberId);
      return !last || last.getTime() <= row.endsOn.getTime();
    });
    const byMember = new Map(open.map((row) => [row.memberId, row]));
    const shown = [...byMember.values()].slice(0, 200);
    const contacts = await this.members.contactsOf(
      tx,
      shown.map((row) => row.memberId),
    );
    return {
      total: ending.length,
      renewed: ending.length - open.length,
      notRenewed: shown.flatMap((row) => {
        const member = contacts.get(row.memberId);
        return member
          ? [{ membershipId: row.id, member, planName: row.planName, endsOn: isoDate(row.endsOn) }]
          : [];
      }),
    };
  }

  // --- for entry control (the access module) ---

  /**
   * Memberships that could let each member in: not cancelled and not long over. Read from their
   * terms, not the stored status, so a membership that ended at midnight is over even
   * before the hourly job has run. `locationId`, when given, keeps only those valid there.
   */
  async entryMemberships(
    tx: TenantTransaction,
    filter: { memberIds: readonly string[] } | { locationId: string },
    now: Date,
  ): Promise<Map<string, EntryMembership[]>> {
    const rows = await tx.membership.findMany({
      where: {
        deletedAt: null,
        cancelledAt: null,
        // Recently ended ones too, so the desk can say "expired" rather than "no membership";
        // the rules decide exactly.
        endsAt: { gt: new Date(now.getTime() - ENTRY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000) },
        ...('memberIds' in filter ? { memberId: { in: [...filter.memberIds] } } : {}),
      },
      include: membershipInclude,
      orderBy: { id: 'asc' },
    });
    const byMember = new Map<string, EntryMembership[]>();
    for (const row of rows) {
      const entry = toEntryMembership(row);
      if (
        'locationId' in filter &&
        entry.restrictions.locationIds.length > 0 &&
        !entry.restrictions.locationIds.includes(filter.locationId)
      ) {
        continue;
      }
      const list = byMember.get(row.memberId) ?? [];
      list.push(entry);
      byMember.set(row.memberId, list);
    }
    return byMember;
  }

  /**
   * Spends one visit of a membership with a visit count; unlimited ones are untouched.
   * The last visit ends the membership. Returns the visits left (null: unlimited).
   */
  async takeVisit(tx: TenantTransaction, membershipId: string, now: Date): Promise<number | null> {
    const taken = await tx.membership.updateMany({
      where: { id: membershipId, visitsLeft: { gt: 0 } },
      data: { visitsLeft: { decrement: 1 } },
    });
    const row = await tx.membership.findUniqueOrThrow({
      where: { id: membershipId },
      include: membershipInclude,
    });
    if (taken.count === 1 && row.visitsLeft === 0) {
      const terms = termsOf(row);
      const timeZone = row.location.timezone;
      await tx.membership.update({
        where: { id: row.id },
        data: {
          status: statusOn(terms, localDate(now, timeZone)),
          statusChangesAt: nextStatusChange(terms, now, timeZone),
        },
      });
      await this.refreshMember(tx, row.memberId);
    }
    return row.visitsLeft;
  }

  // --- helpers ---

  /** Moves the last day by `days` (negative: earlier) and recomputes the status. */
  private async moveEnd(
    tx: TenantTransaction,
    row: MembershipRow,
    days: number,
    now: Date,
    freezes: FreezeSpan[],
    replaceFreezes = false,
  ): Promise<MembershipRow> {
    const timeZone = row.location.timezone;
    const endsOn = addDays(isoDate(row.endsOn), days);
    const terms: MembershipTerms = {
      ...termsOf(row),
      endsOn,
      freezes: replaceFreezes ? freezes : [...row.freezes.map(freezeSpan), ...freezes],
    };
    return tx.membership.update({
      where: { id: row.id },
      data: {
        endsOn: dateColumn(endsOn),
        endsAt: startOfLocalDay(addDays(endsOn, 1), timeZone),
        status: statusOn(terms, localDate(now, timeZone)),
        statusChangesAt: nextStatusChange(terms, now, timeZone),
      },
      include: membershipInclude,
    });
  }

  private async refreshMember(tx: TenantTransaction, memberId: string): Promise<void> {
    await this.members.refreshStatus(tx, memberId);
  }

  private async findVisible(
    tx: TenantTransaction,
    caller: StaffCaller,
    id: string,
  ): Promise<MembershipRow> {
    const row = await tx.membership.findFirst({
      where: { id, deletedAt: null },
      include: membershipInclude,
    });
    if (!row) {
      throw notFound('Membership');
    }
    // 404 when the member is out of the caller's sight, as for the member itself.
    await this.members.findVisible(tx, caller, row.memberId);
    return row;
  }

  /** A visible membership whose member is not archived. */
  private async findChangeable(
    tx: TenantTransaction,
    caller: StaffCaller,
    id: string,
  ): Promise<MembershipRow> {
    const row = await this.findVisible(tx, caller, id);
    await this.members.findEditable(tx, caller, row.memberId);
    return row;
  }
}

function toFreezeDto(row: FreezeRow): MembershipFreezeDto {
  return {
    id: row.id,
    startsOn: isoDate(row.startsOn),
    endsOn: isoDate(row.endsOn),
    days: row.days,
    reason: row.reason,
    source: row.source,
    feeMinor: row.feeMinor.toString(),
    currency: row.currency,
    endedEarly: row.endedEarlyAt !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

function lineOf(row: {
  memberId: string;
  planName: string;
  trainingDays: number[];
  restrictions: Prisma.JsonValue;
  startsOn: Date;
  endsOn: Date;
}) {
  return {
    memberId: row.memberId,
    planName: row.planName,
    trainingDays: row.trainingDays,
    timeWindows: readRestrictions(row.restrictions).timeWindows,
    startsOn: isoDate(row.startsOn),
    endsOn: isoDate(row.endsOn),
  };
}

export function toEntryMembership(row: MembershipRow): EntryMembership {
  return {
    id: row.id,
    planName: row.planName,
    planType: row.planType,
    startsOn: isoDate(row.startsOn),
    endsOn: isoDate(row.endsOn),
    visitsLeft: row.visitsLeft,
    timeZone: row.location.timezone,
    restrictions: readRestrictions(row.restrictions),
    freezes: countedFreezes(row.freezes.map(freezeSpan)).map(({ startsOn, endsOn }) => ({
      startsOn,
      endsOn,
    })),
  };
}

export function toMembershipDto(row: MembershipRow, now: Date): MembershipDto {
  const terms = termsOf(row);
  const today = localDate(now, row.location.timezone);
  const counted = row.freezes.filter((freeze) => freeze.cancelledAt === null);
  return {
    id: row.id,
    memberId: row.memberId,
    plan: { id: row.planId, name: row.planName, type: row.planType },
    location: row.location,
    status: row.status,
    startsOn: terms.startsOn,
    endsOn: terms.endsOn,
    endsAt: row.endsAt.toISOString(),
    daysLeft: daysLeft(row.status, terms.endsOn, today),
    visitLimit: row.visitLimit,
    visitsLeft: row.visitsLeft,
    priceMinor: row.priceMinor.toString(),
    currency: row.currency,
    restrictions: readRestrictions(row.restrictions),
    trainingDays: row.trainingDays,
    freeze: {
      maxDays: row.freezeMaxDays,
      maxTimes: row.freezeMaxTimes,
      minDays: row.freezeMinDays,
      feeMinor: row.freezeFeeMinor.toString(),
      ...freezeUsage(terms.freezes),
    },
    freezes: counted.map(toFreezeDto),
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    importId: row.importId,
    createdAt: row.createdAt.toISOString(),
  };
}
