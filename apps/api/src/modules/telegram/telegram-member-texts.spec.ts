import type { MemberPaymentsDto } from '@gatefit/shared';
import { normalizePhone } from './telegram-member-bot.service';
import { paymentsText, purchasesText, visitsText } from './telegram-member-texts';
import { BotTexts } from './telegram-texts';

describe('member bot texts', () => {
  const texts = new BotTexts('en');

  it('normalizes the phone Telegram sends', () => {
    expect(normalizePhone('998901234567')).toBe('+998901234567');
    expect(normalizePhone('+998 90 123-45-67')).toBe('+998901234567');
  });

  it("shows visits on the location's clock", () => {
    const text = visitsText(texts, {
      recent: [{ at: '2027-06-01T19:30:00Z', location: 'One', timezone: 'Asia/Tashkent' }],
      thisMonth: 1,
      thisWeek: 1,
      thisWeekByMembership: new Map(),
    });
    expect(text).toContain('02.06.2027 00:30 · One');
  });

  it('marks refunds and says when nothing is owed', () => {
    const data: MemberPaymentsDto = {
      items: [
        {
          id: 'p',
          createdAt: '2027-06-01T07:00:00Z',
          amountMinor: '30000000',
          refundedMinor: '5000000',
          currency: 'UZS',
          method: 'cash',
          invoiceNumber: '2027-000001',
          location: { id: 'l', name: 'One' },
        },
      ],
      nextCursor: null,
      owed: [],
    };
    const text = paymentsText(texts, data, 'Asia/Tashkent');
    expect(text).toContain('You owe nothing.');
    expect(text).toContain('01.06.2027');
    expect(text).toContain('Cash · №2027-000001 (refunded');
  });

  it('lists what was bought and escapes it', () => {
    const text = purchasesText(
      texts,
      [
        {
          number: 'S-1',
          createdAt: '2027-06-01T07:00:00Z',
          totalMinor: '1000000',
          owedMinor: '0',
          currency: 'UZS',
          items: [{ description: '<Water>', quantity: 2, totalMinor: '1000000' }],
        },
      ],
      'Asia/Tashkent',
    );
    expect(text).toContain('&lt;Water&gt; × 2');
    expect(text).not.toContain('unpaid');
  });
});
