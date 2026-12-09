import { messages } from '@gatefit/i18n';
import {
  type AttendanceDayDto,
  type CashReportDto,
  type DebtReportDto,
  formatMinor,
  LONG_ABSENT_DAYS,
  type PlanReportDto,
  renderTemplate,
  type TelegramLocale,
} from '@gatefit/shared';

/** How many names a list in a bot message shows before "… and N more". */
export const LIST_LIMIT = 10;

/** Text of a bot message is HTML: anything from the database is escaped. */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The bot's wording in one language, with `{name}` filling and money formatting. */
export class BotTexts {
  readonly t;
  private readonly methods;
  private readonly statuses;
  private readonly weekdays;

  constructor(readonly locale: TelegramLocale) {
    this.t = messages[locale].telegram;
    this.methods = messages[locale].billing.methods;
    this.statuses = messages[locale].memberships.status;
    this.weekdays = messages[locale].plans.weekdays;
  }

  membershipStatus(status: string): string {
    const names: Partial<Record<string, string>> = this.statuses;
    return names[status] ?? status;
  }

  /** ISO weekday 1-7, short. */
  weekday(day: number): string {
    const names: Partial<Record<string, string>> = this.weekdays;
    return names[String(day)] ?? String(day);
  }

  fill(template: string, values: Record<string, string | number> = {}): string {
    return renderTemplate(
      template,
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)])),
    );
  }

  money(minor: string, currency: string): string {
    return minor.startsWith('-')
      ? `−${formatMinor(minor.slice(1), currency, this.locale)}`
      : formatMinor(minor, currency, this.locale);
  }

  /** `YYYY-MM-DD` as DD.MM.YYYY. */
  date(value: string): string {
    return `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}`;
  }

  method(method: string): string {
    const names: Partial<Record<string, string>> = this.methods;
    return names[method] ?? method;
  }

  /** Up to LIST_LIMIT lines, then "… and N more". */
  list(lines: string[]): string[] {
    return lines.length > LIST_LIMIT
      ? [
          ...lines.slice(0, LIST_LIMIT),
          this.fill(this.t.more, { count: lines.length - LIST_LIMIT }),
        ]
      : lines;
  }
}

export function attendanceText(texts: BotTexts, data: AttendanceDayDto): string {
  const t = texts.t.attendance;
  const s = data.summary;
  const lines = [
    texts.fill(t.title, { location: escapeHtml(data.location.name), date: texts.date(data.date) }),
  ];
  if (data.inGymNow !== null) lines.push(texts.fill(t.inGym, { count: data.inGymNow }));
  lines.push(
    texts.fill(t.came, { members: data.visits.members, entries: data.visits.entries }),
    texts.fill(t.expected, { came: s.expectedCame, expected: s.expected }),
    texts.fill(t.offSchedule, { count: s.offSchedule }),
  );
  if (s.otherVisitors > 0) lines.push(texts.fill(t.otherVisitors, { count: s.otherVisitors }));
  if (s.frozen > 0) lines.push(texts.fill(t.frozen, { count: s.frozen }));
  lines.push(texts.fill(t.longAbsent, { days: LONG_ABSENT_DAYS, count: data.longAbsent.length }));
  if (data.missed.length > 0) {
    lines.push('', texts.fill(t.missed, { count: data.missed.length }));
    lines.push(
      ...texts.list(
        data.missed.map(
          (row) =>
            `${escapeHtml(`${row.member.lastName} ${row.member.firstName}`)} · ${row.member.phone}`,
        ),
      ),
    );
  }
  return lines.join('\n');
}

export function plansText(texts: BotTexts, data: PlanReportDto): string {
  const t = texts.t.plans;
  const lines = [
    texts.fill(t.title, {
      location: escapeHtml(data.location.name),
      from: texts.date(data.from),
      to: texts.date(data.to),
    }),
  ];
  if (data.plans.length === 0) {
    lines.push(t.empty);
  }
  for (const plan of data.plans) {
    let line = texts.fill(t.line, {
      plan: escapeHtml(plan.planName),
      active: plan.active,
      sold: plan.sold,
      amount: texts.money(plan.soldMinor, data.currency),
      visits: plan.visits,
    });
    if (plan.frozen > 0) line += texts.fill(t.frozen, { count: plan.frozen });
    if (plan.endingSoon > 0) line += texts.fill(t.endingSoon, { count: plan.endingSoon });
    lines.push(line);
  }
  return lines.join('\n');
}

/** Today's cash desk, with the month so far in one line. */
export function cashText(texts: BotTexts, day: CashReportDto, month: CashReportDto): string {
  const t = texts.t.cash;
  const lines = [
    texts.fill(t.title, { location: escapeHtml(day.location.name), date: texts.date(day.to) }),
  ];
  if (day.revenue.length === 0 && day.refundsCount === 0) {
    lines.push(t.none);
  } else {
    lines.push(texts.fill(t.net, { amount: texts.money(day.netMinor, day.currency) }));
    for (const line of day.revenue) {
      lines.push(
        texts.fill(t.method, {
          method: texts.method(line.method),
          amount: texts.money(line.amountMinor, day.currency),
          count: line.count,
        }),
      );
    }
    if (day.refundsCount > 0) {
      lines.push(texts.fill(t.refunds, { amount: texts.money(day.refundsMinor, day.currency) }));
    }
    lines.push(texts.fill(t.average, { amount: texts.money(day.averageCheckMinor, day.currency) }));
  }
  for (const shift of day.shifts) {
    lines.push(
      shift.status === 'open'
        ? t.shiftOpen
        : texts.fill(t.shiftClosed, {
            amount: texts.money(shift.differenceMinor ?? '0', day.currency),
          }),
    );
  }
  lines.push('', texts.fill(t.month, { amount: texts.money(month.netMinor, month.currency) }));
  return lines.join('\n');
}

export function debtsText(texts: BotTexts, data: DebtReportDto): string {
  const t = texts.t.debts;
  const lines = [texts.fill(t.title, { location: escapeHtml(data.location.name) })];
  if (data.totals.members === 0) {
    lines.push(t.none);
    return lines.join('\n');
  }
  const overdue = data.aging
    .filter((row) => row.age !== 'not_due')
    .reduce((sum, row) => sum + BigInt(row.membershipMinor) + BigInt(row.shopMinor), 0n);
  lines.push(
    texts.fill(t.total, {
      amount: texts.money(data.totals.totalMinor, data.currency),
      members: data.totals.members,
    }),
    texts.fill(t.membership, { amount: texts.money(data.totals.membershipMinor, data.currency) }),
    texts.fill(t.shop, { amount: texts.money(data.totals.shopMinor, data.currency) }),
    texts.fill(t.overdue, { amount: texts.money(overdue.toString(), data.currency) }),
    texts.fill(t.dueSoon, { count: data.dueSoon.length }),
  );
  const late = data.members.filter((row) => row.daysOverdue > 0);
  if (late.length > 0) {
    lines.push('', t.top);
    lines.push(
      ...texts.list(
        late.map((row) =>
          texts.fill(t.member, {
            name: escapeHtml(`${row.member.lastName} ${row.member.firstName}`),
            phone: row.member.phone,
            amount: texts.money(row.totalMinor, data.currency),
            days: row.daysOverdue,
          }),
        ),
      ),
    );
  }
  return lines.join('\n');
}
