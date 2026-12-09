import type { DebtReportDto } from '@gatefit/shared';
import { BotTexts, debtsText, escapeHtml, LIST_LIMIT } from './telegram-texts';

describe('telegram texts', () => {
  it('escapes HTML from the database', () => {
    expect(escapeHtml('<Ali & Vali>')).toBe('&lt;Ali &amp; Vali&gt;');
  });

  it('cuts long lists', () => {
    const texts = new BotTexts('en');
    const lines = Array.from({ length: LIST_LIMIT + 3 }, (_, i) => `line ${i}`);
    expect(texts.list(lines)).toEqual([...lines.slice(0, LIST_LIMIT), '… and 3 more']);
    expect(texts.date('2027-06-01')).toBe('01.06.2027');
  });

  it('writes the debts report with the overdue part', () => {
    const report: DebtReportDto = {
      today: '2027-06-01',
      location: { id: 'l', name: 'One', timezone: 'Asia/Tashkent' },
      currency: 'UZS',
      totals: {
        membershipMinor: '40000000',
        shopMinor: '500000',
        totalMinor: '40500000',
        members: 1,
      },
      aging: [
        { age: 'not_due', invoices: 0, membershipMinor: '0', shopMinor: '0' },
        { age: 'd8_30', invoices: 2, membershipMinor: '40000000', shopMinor: '500000' },
      ],
      members: [
        {
          member: { id: 'm', firstName: 'Ali', lastName: '<Valiyev>', phone: '+998901234567' },
          membershipMinor: '40000000',
          shopMinor: '500000',
          totalMinor: '40500000',
          invoices: 2,
          oldestDueOn: '2027-05-20',
          daysOverdue: 12,
        },
      ],
      dueSoon: [],
    };
    const text = debtsText(new BotTexts('en'), report);
    expect(text).toContain('Debts · One');
    expect(text).toContain('&lt;Valiyev&gt; Ali · +998901234567');
    expect(text).toContain('12 days');
    expect(text).toContain(`Overdue: ${new BotTexts('en').money('40500000', 'UZS')}`);
  });
});
