import { z } from 'zod';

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
  /** Everyone who came, by first entry. */
  came: AttendanceDayRowDto[];
  /** Expected, not frozen, did not come (yet, when the day is today). */
  missed: AttendanceDayRowDto[];
  /** In force, not frozen, no visit in LONG_ABSENT_DAYS days up to the day; longest first. */
  longAbsent: AttendanceDayRowDto[];
}
