import { localDate, type MembershipDto, type MemberPaymentsDto } from '@gatefit/shared';
import type { MemberVisits } from '../access/access.service';
import type { MemberPurchase } from '../billing/invoices.service';
import { type BotTexts, escapeHtml } from './telegram-texts';

/** Memberships that still matter to the member: in force, frozen or starting later. */
const CURRENT = new Set(['active', 'frozen', 'scheduled']);

function time(at: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  }).format(new Date(at));
}

function weekdays(texts: BotTexts, days: readonly number[]): string {
  return days.map((day) => texts.weekday(day)).join(', ');
}

export function membershipText(
  texts: BotTexts,
  memberships: MembershipDto[],
  visits: MemberVisits,
): string {
  const t = texts.t.member.membership;
  const lines = [t.title];
  const current = memberships.filter((membership) => CURRENT.has(membership.status));
  if (current.length === 0) {
    lines.push(t.none);
    const last = memberships[0];
    if (last) {
      lines.push(
        texts.fill(t.lastEnded, {
          plan: escapeHtml(last.plan.name),
          date: texts.date(last.endsOn),
        }),
      );
    }
    return lines.join('\n');
  }
  for (const membership of current) {
    const restrictions = membership.restrictions;
    lines.push(
      '',
      texts.fill(t.plan, {
        plan: escapeHtml(membership.plan.name),
        status: texts.membershipStatus(membership.status),
      }),
      texts.fill(t.location, { name: escapeHtml(membership.location.name) }),
      texts.fill(t.period, {
        from: texts.date(membership.startsOn),
        to: texts.date(membership.endsOn),
      }),
    );
    if (membership.daysLeft !== null) {
      lines.push(texts.fill(t.daysLeft, { days: membership.daysLeft }));
    }
    if (membership.visitLimit !== null && membership.visitsLeft !== null) {
      lines.push(
        texts.fill(t.visitsLeft, { left: membership.visitsLeft, limit: membership.visitLimit }),
      );
    }
    if (restrictions.weeklyVisitLimit !== null) {
      lines.push(
        texts.fill(t.weekly, {
          used: visits.thisWeekByMembership.get(membership.id) ?? 0,
          limit: restrictions.weeklyVisitLimit,
        }),
      );
    }
    if (membership.trainingDays.length > 0) {
      lines.push(texts.fill(t.trainingDays, { days: weekdays(texts, membership.trainingDays) }));
    }
    if (restrictions.weekdays.length > 0) {
      lines.push(texts.fill(t.allowedDays, { days: weekdays(texts, restrictions.weekdays) }));
    }
    if (restrictions.timeWindows.length > 0) {
      lines.push(
        texts.fill(t.hours, {
          hours: restrictions.timeWindows.map((window) => `${window.from}–${window.to}`).join(', '),
        }),
      );
    }
  }
  return lines.join('\n');
}

export function visitsText(texts: BotTexts, visits: MemberVisits): string {
  const t = texts.t.member.visits;
  const lines = [t.title, texts.fill(t.counts, { month: visits.thisMonth, week: visits.thisWeek })];
  if (visits.recent.length === 0) {
    lines.push(t.none);
    return lines.join('\n');
  }
  lines.push('', t.recent);
  for (const visit of visits.recent) {
    lines.push(
      texts.fill(t.line, {
        date: texts.date(localDate(new Date(visit.at), visit.timezone)),
        time: time(visit.at, visit.timezone),
        location: escapeHtml(visit.location),
      }),
    );
  }
  return lines.join('\n');
}

export function paymentsText(texts: BotTexts, data: MemberPaymentsDto, timezone: string): string {
  const t = texts.t.member.payments;
  const lines = [t.title];
  if (data.owed.length === 0) {
    lines.push(t.noDebt);
  }
  for (const owed of data.owed) {
    lines.push(texts.fill(t.owed, { amount: texts.money(owed.amountMinor, owed.currency) }));
  }
  if (data.items.length === 0) {
    lines.push(t.none);
    return lines.join('\n');
  }
  lines.push('');
  for (const payment of data.items) {
    let line = texts.fill(t.line, {
      date: texts.date(localDate(new Date(payment.createdAt), timezone)),
      amount: texts.money(payment.amountMinor, payment.currency),
      method: texts.method(payment.method),
      number: escapeHtml(payment.invoiceNumber),
    });
    if (payment.refundedMinor !== '0') {
      line += texts.fill(t.refunded, {
        amount: texts.money(payment.refundedMinor, payment.currency),
      });
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function purchasesText(
  texts: BotTexts,
  purchases: MemberPurchase[],
  timezone: string,
): string {
  const t = texts.t.member.purchases;
  const lines = [t.title];
  if (purchases.length === 0) {
    lines.push(t.none);
    return lines.join('\n');
  }
  for (const purchase of purchases) {
    let line = texts.fill(t.line, {
      date: texts.date(localDate(new Date(purchase.createdAt), timezone)),
      amount: texts.money(purchase.totalMinor, purchase.currency),
      number: escapeHtml(purchase.number),
    });
    if (purchase.owedMinor !== '0') {
      line += texts.fill(t.owed, { amount: texts.money(purchase.owedMinor, purchase.currency) });
    }
    lines.push('', line);
    for (const item of purchase.items) {
      lines.push(
        texts.fill(t.item, {
          name: escapeHtml(item.description),
          quantity: item.quantity,
          amount: texts.money(item.totalMinor, purchase.currency),
        }),
      );
    }
  }
  return lines.join('\n');
}
