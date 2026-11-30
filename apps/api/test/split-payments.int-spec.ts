import type {
  CashShiftDto,
  InvoiceDto,
  MemberDto,
  Page,
  PaymentDto,
  PlanDto,
  ReceiptDto,
  SaleDto,
} from '@gatefit/shared';
import type { Location, Organization, PrismaClient } from '../src/generated/prisma/client';
import {
  apiAs,
  cookiesFor,
  createPlan,
  createStaff,
  createTestApp,
  type TestApp,
} from './support/app';
import { createAdminClient, createOrganization, uniquePhone } from './support/db';

// One payment split over several methods (docs/TZ.md F-4.1.1): part cash, part card
// terminal, part card transfer, taken together or not at all.

describe('Split payments (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let one: Location;
  let owner: ReturnType<typeof apiAs>;
  let plan: PlanDto;

  const createMember = async (): Promise<MemberDto> =>
    (
      await owner
        .post('/members', {
          firstName: 'Aziz',
          lastName: 'Karimov',
          phone: uniquePhone(),
          homeLocationId: one.id,
        })
        .expect(201)
    ).body as MemberDto;
  const paymentsOf = async (memberId: string) =>
    ((await owner.get(`/payments?memberId=${memberId}`).expect(200)).body as Page<PaymentDto>)
      .items;

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Split');
    await admin.organization.update({ where: { id: org.id }, data: { saasPlanId: saasPlan.id } });
    one = await admin.location.create({
      data: { organizationId: org.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    owner = apiAs(t, org, await cookiesFor(t, org, await createStaff(admin, org, 'owner')));
    plan = (
      await owner
        .post('/plans', {
          name: 'Monthly',
          type: 'duration',
          durationValue: 1,
          durationUnit: 'month',
          priceMinor: '45000000',
        })
        .expect(201)
    ).body as PlanDto;
    await owner.post('/cash-shifts/open', { locationId: one.id, openingMinor: '0' }).expect(201);
  });

  afterAll(async () => {
    await admin.$disconnect();
    await t.app.close();
  });

  it('sells for cash, terminal and transfer at once, with one receipt of all three', async () => {
    const member = await createMember();
    const sale = (
      await owner
        .post(`/members/${member.id}/memberships`, {
          planId: plan.id,
          payments: [
            { method: 'cash', amountMinor: '20000000' },
            { method: 'card_terminal', amountMinor: '15000000' },
            { method: 'transfer', amountMinor: '10000000' },
          ],
        })
        .expect(201)
    ).body as SaleDto;

    expect(sale.invoice).toMatchObject({ status: 'paid', paidMinor: '45000000' });
    const payments = await paymentsOf(member.id);
    expect(payments.map((payment) => [payment.method, payment.amountMinor]).sort()).toEqual([
      ['card_terminal', '15000000'],
      ['cash', '20000000'],
      ['transfer', '10000000'],
    ]);

    const receipt = (await owner.get(`/payments/${sale.payment?.id ?? ''}/receipt`).expect(200))
      .body as ReceiptDto;
    expect(receipt.paidNowMinor).toBe('45000000');
    expect(receipt.payments).toHaveLength(3);
    expect(receipt.balanceMinor).toBe('0');

    const shift = (
      (await owner.get(`/cash-shifts/current?locationId=${one.id}`).expect(200)).body as {
        shift: CashShiftDto;
      }
    ).shift;
    // Only the cash part goes into the drawer.
    expect(shift.totals).toMatchObject({
      cashInMinor: '20000000',
      cardTerminalMinor: '15000000',
      transferMinor: '10000000',
    });
  });

  it('takes nothing when the parts together are more than is owed', async () => {
    const member = await createMember();
    await owner
      .post(`/members/${member.id}/memberships`, {
        planId: plan.id,
        payments: [
          { method: 'cash', amountMinor: '40000000' },
          { method: 'card_terminal', amountMinor: '10000000' },
        ],
      })
      .expect(422)
      .expect((res) => {
        expect(res.body).toMatchObject({ code: 'AMOUNT_EXCEEDS_BALANCE' });
      });
    await expect(paymentsOf(member.id)).resolves.toEqual([]);
    await expect(
      admin.membership.count({ where: { organizationId: org.id, memberId: member.id } }),
    ).resolves.toBe(0);
  });

  it('refuses a method twice, and payment with payments', async () => {
    const member = await createMember();
    await owner
      .post(`/members/${member.id}/memberships`, {
        planId: plan.id,
        payments: [
          { method: 'cash', amountMinor: '100' },
          { method: 'cash', amountMinor: '100' },
        ],
      })
      .expect(400);
    await owner
      .post(`/members/${member.id}/memberships`, {
        planId: plan.id,
        payment: { method: 'cash', amountMinor: '100' },
        payments: [{ method: 'card_terminal', amountMinor: '100' }],
      })
      .expect(422);
  });

  it('pays an invoice in parts, leaving the rest owed', async () => {
    const member = await createMember();
    const sale = (
      await owner
        .post(`/members/${member.id}/memberships`, { planId: plan.id, dueOn: '2099-12-31' })
        .expect(201)
    ).body as SaleDto;
    const invoiceId = sale.invoice?.id ?? '';
    const paid = (
      await owner
        .post(`/invoices/${invoiceId}/payments`, {
          payments: [
            { method: 'card_terminal', amountMinor: '30000000' },
            { method: 'transfer', amountMinor: '5000000' },
          ],
        })
        .expect(201)
    ).body as InvoiceDto;
    expect(paid).toMatchObject({
      status: 'partially_paid',
      paidMinor: '35000000',
      balanceMinor: '10000000',
    });
    // A single method still works as before.
    await owner
      .post(`/invoices/${invoiceId}/payments`, { method: 'cash', amountMinor: '10000000' })
      .expect(201);
    expect(
      ((await owner.get(`/invoices/${invoiceId}`).expect(200)).body as InvoiceDto).status,
    ).toBe('paid');
  });
});
