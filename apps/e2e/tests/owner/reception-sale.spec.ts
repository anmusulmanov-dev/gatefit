import { expect, test } from '@playwright/test';
import { SALE_MEMBER } from '../../support/env.ts';
import { t } from '../../support/i18n.ts';

// Acceptance criterion 2 (docs/TZ.md section 11): the desk adds a member, sells a
// membership and takes the payment within 60 seconds. The member is used by the member
// app and offline reception flows that follow.

test('the desk adds a member, sells a membership and takes the payment in 60 s', async ({
  page,
}) => {
  const started = Date.now();

  await page.goto('/members/new');
  await page.getByLabel(t('members.fields.lastName'), { exact: true }).fill(SALE_MEMBER.lastName);
  await page.getByLabel(t('members.fields.firstName'), { exact: true }).fill(SALE_MEMBER.firstName);
  await page.getByLabel(t('members.fields.phone'), { exact: true }).fill(SALE_MEMBER.phone);
  await page.getByRole('button', { name: t('common.save') }).click();
  await expect(page).toHaveURL(/\/members\/[0-9a-f-]{36}$/);

  await page.getByRole('button', { name: t('memberships.sell.action') }).click();
  const dialog = page.getByRole('dialog', { name: t('memberships.sell.title') });
  await dialog
    .getByLabel(t('memberships.sell.plan'), { exact: true })
    .selectOption({ label: 'Oylik' });
  // A card payment needs no open cash shift.
  await dialog
    .getByLabel(t('billing.method'), { exact: true })
    .selectOption({ label: t('billing.methods.card_terminal') });
  const [before, after] = t('billing.sale.sellAndPay').split('{amount}');
  await dialog
    .getByRole('button', { name: new RegExp(`^${escape(before ?? '')}.+${escape(after ?? '')}$`) })
    .click();

  await expect(page.getByText(t('billing.sale.doneTitle'))).toBeVisible();
  expect(Date.now() - started).toBeLessThan(60_000);

  // The payment shows on the location's clock (Tashkent), though the server runs in UTC.
  await page.getByRole('button', { name: t('common.close'), exact: true }).click();
  const paidAt = Date.now();
  const tashkent = [paidAt - 60_000, paidAt].map((at) => clockIn('Asia/Tashkent', at));
  await expect(
    page.getByText(new RegExp(`(^|\\D)(${tashkent.join('|')})(\\D|$)`)).first(),
  ).toBeVisible();
});

/** A pattern for H:MM in a time zone; the panel may or may not pad the hour. */
function clockIn(timeZone: string, at: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '';
  return `0?${hour}:${minute}`;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
