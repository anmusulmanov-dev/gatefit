import { calendarMonthTerm, daysLeftInMonth, firstOfNextMonth } from './calendar-month';

const twentyVisits = { priceMinor: '46000000', currency: 'UZS', visitLimit: 20 };

describe('calendarMonthTerm', () => {
  it('charges the full price from the 1st and ends on the last day of the month', () => {
    expect(calendarMonthTerm('2026-11-01', 1, twentyVisits)).toEqual({
      endsOn: '2026-11-30',
      firstMonthDays: 30,
      firstMonthLength: 30,
      full: true,
      priceMinor: '46000000',
      visitLimit: 20,
    });
  });

  it('charges half from the middle of a 30-day month', () => {
    const term = calendarMonthTerm('2026-11-16', 1, twentyVisits);
    expect(term).toMatchObject({ endsOn: '2026-11-30', firstMonthDays: 15, full: false });
    expect(term.priceMinor).toBe('23000000');
    expect(term.visitLimit).toBe(10);
  });

  it('rounds the price to 1000 sum and the visits to a whole number', () => {
    // 460 000 * 16 / 31 = 237 419.35; 20 * 16 / 31 = 10.3.
    const term = calendarMonthTerm('2026-12-16', 1, twentyVisits);
    expect(term.priceMinor).toBe('23700000');
    expect(term.visitLimit).toBe(10);
  });

  it('leaves at least one visit on the last day', () => {
    const term = calendarMonthTerm('2026-11-30', 1, twentyVisits);
    expect(term.priceMinor).toBe('1500000');
    expect(term.visitLimit).toBe(1);
  });

  it('keeps unlimited visits unlimited', () => {
    const term = calendarMonthTerm('2026-11-16', 1, { ...twentyVisits, visitLimit: null });
    expect(term.visitLimit).toBeNull();
  });

  it('counts later months whole, across the year end', () => {
    const six = { priceMinor: '150000000', currency: 'UZS', visitLimit: null };
    // 1 500 000 * (15 + 5 * 30) / (6 * 30) = 1 375 000.
    expect(calendarMonthTerm('2026-11-16', 6, six)).toMatchObject({
      endsOn: '2027-04-30',
      priceMinor: '137500000',
    });
    expect(calendarMonthTerm('2026-12-01', 2, six).endsOn).toBe('2027-01-31');
  });

  it('knows leap Februaries', () => {
    const term = calendarMonthTerm('2028-02-15', 1, { ...twentyVisits, priceMinor: '30000000' });
    // 300 000 * 15 / 29 = 155 172.4.
    expect(term).toMatchObject({ endsOn: '2028-02-29', firstMonthLength: 29 });
    expect(term.priceMinor).toBe('15500000');
  });

  it('rounds to one unit in other currencies', () => {
    const term = calendarMonthTerm('2026-11-16', 1, {
      priceMinor: '4999',
      currency: 'USD',
      visitLimit: null,
    });
    // 49.99 * 15 / 30 = 24.995 -> 25.00.
    expect(term.priceMinor).toBe('2500');
  });

  it('never charges nothing for a priced plan', () => {
    const cheap = { priceMinor: '1000000', currency: 'UZS', visitLimit: null };
    // 10 000 / 30 = 333 sum, which rounds to 0 thousand: the exact share is charged.
    expect(calendarMonthTerm('2026-11-30', 1, cheap).priceMinor).toBe('33333');
  });
});

describe('month helpers', () => {
  it('counts the days left and finds the next month', () => {
    expect(daysLeftInMonth('2026-11-21')).toBe(10);
    expect(daysLeftInMonth('2026-11-30')).toBe(1);
    expect(firstOfNextMonth('2026-11-21')).toBe('2026-12-01');
    expect(firstOfNextMonth('2026-12-31')).toBe('2027-01-01');
  });
});
