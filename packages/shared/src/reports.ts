import { z } from 'zod';

import { daysBetween } from './dates';

// ---------------------------------------------------------------------------
// A location's attendance on one day (docs/TZ.md F-8.1.2): who was expected by their
// training days, who came, who came on another day than theirs, who has not come for long.
// ---------------------------------------------------------------------------

/** Members with a membership in force and no visit for this many days are "long absent". */
export const LONG_ABSENT_DAYS = 14;

export const attendanceDayQuerySchema = z.object({
  locationId: z.uuid(),
  /** The location's calendar day; today there when omitted. */
  date: z.iso.date().optional(),
});
export type AttendanceDayQuery = z.infer<typeof attendanceDayQuerySchema>;

export interface AttendanceDayRowDto {
  member: { id: string; firstName: string; lastName: string; phone: string };
  /** The membership of this location in force that day; null: none (let in another way). */
  planName: string | null;
  /** ISO weekdays they are expected on; empty: any day. */
  trainingDays: number[];
  /** Their plan lets them in only in the morning (MORNING_ENDS_BY). */
  morning: boolean;
  /** The day is one of their training days: they were expected. */
  expected: boolean;
  /** Every membership of theirs in force that day was frozen. */
  frozen: boolean;
  /** First allowed entry that day; null: did not come. */
  firstEntryAt: string | null;
  /** Allowed entries that day. */
  entries: number;
  /** Their last day here up to and including the report's day; null: never. */
  lastVisitOn: string | null;
}

/** Holders of one training-day pattern (e.g. Mon–Wed–Fri, mornings). */
export interface AttendanceGroupDto {
  trainingDays: number[];
  morning: boolean;
  /** Members of the group with a membership in force, frozen ones left out. */
  members: number;
  /** The day is the group's training day. */
  expected: boolean;
  came: number;
}

export interface AttendancePlanLineDto {
  planName: string;
  /** Members on this plan that day, frozen ones left out. */
  members: number;
  came: number;
}

export interface AttendanceDayDto {
  date: string;
  /** Today in the location's calendar. */
  today: string;
  location: { id: string; name: string; timezone: string };
  /** People inside right now; null when the report is not for today. */
  inGymNow: number | null;
  visits: { entries: number; members: number; refused: number };
  summary: {
    /** Members with a membership of this location in force that day, frozen ones left out. */
    inForce: number;
    frozen: number;
    /** Of inForce: the day is one of their training days. */
    expected: number;
    /** Of expected: came. */
    expectedCame: number;
    /** Came although the day is not one of their training days. */
    offSchedule: number;
    /** Came without a membership of this location in force that day. */
    otherVisitors: number;
  };
  byGroup: AttendanceGroupDto[];
  byPlan: AttendancePlanLineDto[];
  /** Allowed entries by the hour they started, in the location's time; hours 0–23. */
  byHour: { hour: number; entries: number }[];
  /** The same weekday a week earlier, for the trend. */
  previous: { date: string; entries: number; members: number };
  /** Everyone who came, by first entry. */
  came: AttendanceDayRowDto[];
  /** Expected, not frozen, did not come (yet, when the day is today). */
  missed: AttendanceDayRowDto[];
  /** In force, not frozen, no visit in LONG_ABSENT_DAYS days up to the day; longest first. */
  longAbsent: AttendanceDayRowDto[];
}

// ---------------------------------------------------------------------------
// Money and plan reports of a location (docs/TZ.md F-8.2.1): plans, the cash desk, debts.
// ---------------------------------------------------------------------------

/** The longest period a report covers, in days. */
export const REPORT_MAX_DAYS = 366;

/** A period of a location's calendar days, both included; this month so far by default. */
export const periodReportQuerySchema = z
  .object({
    locationId: z.uuid(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: 'from must not be after to',
    path: ['from'],
  })
  .refine(
    (query) => !query.from || !query.to || daysBetween(query.from, query.to) < REPORT_MAX_DAYS,
    {
      message: `At most ${REPORT_MAX_DAYS} days`,
      path: ['to'],
    },
  );
export type PeriodReportQuery = z.infer<typeof periodReportQuerySchema>;

export const debtReportQuerySchema = z.object({ locationId: z.uuid() });
export type DebtReportQuery = z.infer<typeof debtReportQuerySchema>;

interface ReportLocationDto {
  id: string;
  name: string;
  timezone: string;
}

export interface PlanReportLineDto {
  planName: string;
  /** Members on this plan today, frozen ones left out. */
  active: number;
  frozen: number;
  /** Of active: the last day is within the next 7 days. */
  endingSoon: number;
  /** Sold in the period (imported and cancelled ones left out). */
  sold: number;
  soldMinor: string;
  /** Allowed entries in the period on memberships of this plan. */
  visits: number;
}

export interface PlanReportDto {
  from: string;
  to: string;
  today: string;
  location: ReportLocationDto;
  currency: string;
  plans: PlanReportLineDto[];
}

export const PAYMENT_CATEGORIES = ['membership', 'freeze_fee', 'shop', 'other'] as const;
export type PaymentCategory = (typeof PAYMENT_CATEGORIES)[number];

export interface CashReportShiftDto {
  id: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  openedBy: string | null;
  closedBy: string | null;
  openingMinor: string;
  cashInMinor: string;
  cashRefundsMinor: string;
  expectedMinor: string;
  countedMinor: string | null;
  /** Counted less expected; negative when cash was missing. */
  differenceMinor: string | null;
}

export interface CashReportDto {
  from: string;
  to: string;
  location: ReportLocationDto;
  currency: string;
  revenue: { method: string; count: number; amountMinor: string }[];
  /** What the payments were for. */
  byCategory: { category: PaymentCategory; count: number; amountMinor: string }[];
  /** Who took the payments. */
  byStaff: { userId: string; name: string | null; count: number; amountMinor: string }[];
  refundsMinor: string;
  refundsCount: number;
  /** Taken less given back. */
  netMinor: string;
  /** Bills paid into in the period, and the average taken per bill. */
  invoicesPaid: number;
  averageCheckMinor: string;
  /** Cash shifts opened in the period, oldest first. */
  shifts: CashReportShiftDto[];
  /** Sum of the closed shifts' differences. */
  shiftsDifferenceMinor: string;
  /** Every day of the period, oldest first: taken less given back (charts). */
  byDay: { date: string; netMinor: string }[];
  /** The as long period right before, for the trend. */
  previous: { from: string; to: string; netMinor: string; invoicesPaid: number };
}

/** How long past its last day to pay a debt is. */
export const DEBT_AGES = ['not_due', 'd0_7', 'd8_30', 'd31_60', 'd61_plus'] as const;
export type DebtAge = (typeof DEBT_AGES)[number];

export interface DebtMemberDto {
  member: { id: string; firstName: string; lastName: string; phone: string };
  /** Owed for memberships, freezes and other services. */
  membershipMinor: string;
  /** Owed for goods (open tab and goods sold on credit). */
  shopMinor: string;
  totalMinor: string;
  invoices: number;
  /** The earliest last day to pay among the member's unpaid bills. */
  oldestDueOn: string;
  /** Days since that day; 0 when it is today or later. */
  daysOverdue: number;
}

export interface DebtDueSoonDto {
  invoiceId: string;
  number: string;
  kind: 'standard' | 'shop';
  member: { id: string; firstName: string; lastName: string; phone: string };
  owedMinor: string;
  dueOn: string;
}

export interface DebtReportDto {
  today: string;
  location: ReportLocationDto;
  currency: string;
  totals: { membershipMinor: string; shopMinor: string; totalMinor: string; members: number };
  aging: { age: DebtAge; invoices: number; membershipMinor: string; shopMinor: string }[];
  /** Most overdue first. */
  members: DebtMemberDto[];
  /** Not yet due, last day to pay within the next 7 days. */
  dueSoon: DebtDueSoonDto[];
}
