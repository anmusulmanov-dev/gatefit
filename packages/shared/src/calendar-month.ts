import { daysInMonth } from './dates';
import { currencyDigits } from './money';

// Calendar-month plans (docs/TZ.md F-2.1.1): a membership runs to the end of a calendar
// month whatever day it starts, and a late start pays for, and gets the visits of, the part
// of the first month that is left. Integer arithmetic only (CLAUDE.md rule 2).

/** In the last this many days of a month the desk is told a monthly sale is a poor buy. */
export const MONTH_END_WARNING_DAYS = 10;

/** A prorated price is rounded to this many whole units of the currency; others to one unit. */
const ROUNDING_UNITS: Readonly<Record<string, bigint>> = { UZS: 1000n };

export interface CalendarMonthTerm {
  /** The last day of the last month, inclusive. */
  endsOn: string;
  /** Days of the first month from the start, the start included, and the days it has. */
  firstMonthDays: number;
  firstMonthLength: number;
  /** True when it starts on the 1st: the full price and visits. */
  full: boolean;
  priceMinor: string;
  visitLimit: number | null;
}

function parts(date: string): [number, number, number] {
  const [year = 0, month = 0, day = 0] = date.split('-').map(Number);
  return [year, month, day];
}

function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Half-up division of non-negative integers. */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** The first day of the month after the one `date` is in. */
export function firstOfNextMonth(date: string): string {
  const [year, month] = parts(date);
  return month === 12 ? isoOf(year + 1, 1, 1) : isoOf(year, month + 1, 1);
}

/** Days left in the month of `date`, `date` included: 1 on its last day. */
export function daysLeftInMonth(date: string): number {
  const [year, month, day] = parts(date);
  return daysInMonth(year, month) - day + 1;
}

/**
 * The dates, price and visits of a calendar-month membership of `months` months that starts
 * on `startsOn`. The first month counts for the share of its days that are left; later
 * months count whole. The price is rounded half up to the currency's rounding unit (1000
 * sum for UZS), the visits half up and at least one. Neither exceeds the plan's own.
 */
export function calendarMonthTerm(
  startsOn: string,
  months: number,
  plan: { priceMinor: string; currency: string; visitLimit: number | null },
): CalendarMonthTerm {
  const [year, month, day] = parts(startsOn);
  const length = daysInMonth(year, month);
  const left = length - day + 1;
  const index = year * 12 + (month - 1) + (months - 1);
  const endYear = Math.floor(index / 12);
  const endMonth = (index % 12) + 1;
  const endsOn = isoOf(endYear, endMonth, daysInMonth(endYear, endMonth));

  // The share paid: (days left + whole months after the first) / all months.
  const numerator = BigInt(left + (months - 1) * length);
  const denominator = BigInt(months * length);
  const price = BigInt(plan.priceMinor);
  const unit = (ROUNDING_UNITS[plan.currency] ?? 1n) * 10n ** BigInt(currencyDigits(plan.currency));
  const exact = divideHalfUp(price * numerator, denominator);
  let priceMinor = divideHalfUp(exact, unit) * unit;
  if (priceMinor > price) priceMinor = price;
  if (priceMinor === 0n && price > 0n) priceMinor = exact;

  const visitLimit =
    plan.visitLimit === null
      ? null
      : Math.max(
          1,
          Math.min(
            plan.visitLimit,
            Number(divideHalfUp(BigInt(plan.visitLimit) * numerator, denominator)),
          ),
        );

  return {
    endsOn,
    firstMonthDays: left,
    firstMonthLength: length,
    full: day === 1,
    priceMinor: priceMinor.toString(),
    visitLimit,
  };
}
