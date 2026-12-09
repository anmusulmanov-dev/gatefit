import type {
  CashReportDto,
  CashShiftDto,
  DebtReportDto,
  MemberDto,
  PlanDto,
  PlanReportDto,
  ProductDto,
  SaleDto,
} from '@gatefit/shared';
import type { Location, Organization, PrismaClient } from '../src/generated/prisma/client';
import {
  apiAs,
  cookiesFor,
  createPlan,
  createStaff,
  createTestApp,
  type StaffFixture,
  type TestApp,
} from './support/app';
import { createAdminClient, createOrganization, uniquePhone } from './support/db';

// Plan, cash desk and debt reports (docs/TZ.md F-8.2.1). Tashkent is UTC+5. Fixed dates lie
// in the future of the real clock, so the hourly jobs never treat them as due.
const MAY_1_TEN_AM = '2027-05-01T05:00:00Z';
const MAY_10_TEN_AM = '2027-05-10T05:00:00Z';
const MONTHLY = '40000000';
const VISITS = '30000000';

describe('Money reports (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let orgB: Organization;
  let orgStart: Organization;
  let one: Location;
  let startLocation: Location;
  let ownerUser: StaffFixture;
  let owner: ReturnType<typeof apiAs>;
  let monthly: PlanDto;
  let visits: PlanDto;
  const people: Record<string, MemberDto> = {};

  const at = async (instant: string) => {
    t.clock.set(instant);
    owner = apiAs(t, org, await cookiesFor(t, org, ownerUser));
  };
  const person = (name: string): MemberDto => {
    const member = people[name];
    if (!member) throw new Error(`No member ${name}`);
    return member;
  };
  const createMember = async (lastName: string): Promise<MemberDto> => {
    const member = (
      await owner
        .post('/members', {
          firstName: 'Test',
          lastName,
          phone: uniquePhone(),
          homeLocationId: one.id,
        })
        .expect(201)
    ).body as MemberDto;
    people[lastName] = member;
    return member;
  };
  const sell = async (memberId: string, planId: string, extra: object): Promise<SaleDto> =>
    (
      await owner
        .post(`/members/${memberId}/memberships`, { planId, locationId: one.id, ...extra })
        .expect(201)
    ).body as SaleDto;
  const get = async <T>(path: string): Promise<T> => (await owner.get(path).expect(200)).body as T;

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const standard = await createPlan(admin, 'standard');
    const start = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Moneyrep');
    orgB = await createOrganization(admin, 'Otherrep');
    orgStart = await createOrganization(admin, 'Startrep');
    for (const organization of [org, orgB]) {
      await admin.organization.update({
        where: { id: organization.id },
        data: { saasPlanId: standard.id },
      });
    }
    await admin.organization.update({
      where: { id: orgStart.id },
      data: { saasPlanId: start.id },
    });
    one = await admin.location.create({
      data: { organizationId: org.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    startLocation = await admin.location.create({
      data: { organizationId: orgStart.id, name: 'Start', timezone: 'Asia/Tashkent' },
    });
    ownerUser = await createStaff(admin, org, 'owner');

    await at(MAY_1_TEN_AM);
    monthly = (
      await owner
        .post('/plans', {
          name: 'Oylik',
          type: 'duration',
          durationValue: 1,
          durationUnit: 'month',
          priceMinor: MONTHLY,
        })
        .expect(201)
    ).body as PlanDto;
    visits = (
      await owner
        .post('/plans', {
          name: '12 tashrif',
          type: 'visits',
          durationValue: 1,
          durationUnit: 'month',
          visitLimit: 12,
          priceMinor: VISITS,
        })
        .expect(201)
    ).body as PlanDto;
    const water = (
      await owner
        .post('/shop/products', {
          name: 'Water',
          baseUnit: 'piece',
          units: [{ name: 'Bottle', baseQuantity: 1, priceMinor: '500000' }],
        })
        .expect(201)
    ).body as ProductDto;
    await owner
      .post('/shop/stock/receipts', {
        locationId: one.id,
        lines: [
          { productId: water.id, unitId: water.units[0]?.id, quantity: 10, costMinor: '2000000' },
        ],
      })
      .expect(201);
    const shift = (
      await owner.post('/cash-shifts/open', { locationId: one.id, openingMinor: '0' }).expect(201)
    ).body as CashShiftDto;

    await sell((await createMember('Aziz')).id, monthly.id, {
      payment: { method: 'cash', amountMinor: MONTHLY },
    });
    const bek = await sell((await createMember('Bek')).id, visits.id, {
      payment: { method: 'card_terminal', amountMinor: VISITS },
    });
    // Both come in before Bek's refund makes him owe again.
    for (const name of ['Aziz', 'Bek']) {
      await owner
        .post('/access/manual', { memberId: person(name).id, locationId: one.id, reason: 'Test' })
        .expect(200);
    }
    await owner
      .post(`/payments/${bek.payment?.id}/refund`, { amountMinor: '5000000', reason: 'Discount' })
      .expect(201);
    await sell((await createMember('Doniyor')).id, monthly.id, { dueOn: '2027-05-03' });
    await sell((await createMember('Elbek')).id, monthly.id, { dueOn: '2027-05-05' });
    // Two bottles on Doniyor's tab: goods owed at once.
    await owner
      .post('/shop/sales', {
        locationId: one.id,
        memberId: person('Doniyor').id,
        lines: [{ productId: water.id, unitId: water.units[0]?.id, quantity: 2 }],
      })
      .expect(201);
    await owner.post(`/cash-shifts/${shift.id}/close`, { countedMinor: '39000000' }).expect(200);
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('shows what is owed before it falls due, and the bills due within a week', async () => {
    const data = await get<DebtReportDto>(`/reports/debts?locationId=${one.id}`);
    expect(data).toMatchObject({
      today: '2027-05-01',
      currency: 'UZS',
      totals: { membershipMinor: '85000000', shopMinor: '1000000', totalMinor: '86000000' },
    });
    // Bek's refund put 5 000 000 of his paid bill back to be paid, owed at once.
    expect(data.aging).toEqual([
      { age: 'not_due', invoices: 2, membershipMinor: '80000000', shopMinor: '0' },
      { age: 'd0_7', invoices: 2, membershipMinor: '5000000', shopMinor: '1000000' },
      { age: 'd8_30', invoices: 0, membershipMinor: '0', shopMinor: '0' },
      { age: 'd31_60', invoices: 0, membershipMinor: '0', shopMinor: '0' },
      { age: 'd61_plus', invoices: 0, membershipMinor: '0', shopMinor: '0' },
    ]);
    expect(data.dueSoon.map((bill) => [bill.member.lastName, bill.dueOn, bill.kind])).toEqual([
      ['Doniyor', '2027-05-03', 'standard'],
      ['Elbek', '2027-05-05', 'standard'],
    ]);
  });

  it('ages debts by days past their last day to pay, most overdue member first', async () => {
    await at(MAY_10_TEN_AM);
    await sell((await createMember('Farrux')).id, monthly.id, { dueOn: '2027-05-14' });

    const data = await get<DebtReportDto>(`/reports/debts?locationId=${one.id}`);
    expect(data.totals).toEqual({
      membershipMinor: '125000000',
      shopMinor: '1000000',
      totalMinor: '126000000',
      members: 4,
    });
    expect(data.aging.slice(0, 3)).toEqual([
      { age: 'not_due', invoices: 1, membershipMinor: '40000000', shopMinor: '0' },
      { age: 'd0_7', invoices: 2, membershipMinor: '80000000', shopMinor: '0' },
      { age: 'd8_30', invoices: 2, membershipMinor: '5000000', shopMinor: '1000000' },
    ]);
    expect(data.members).toEqual([
      {
        member: expect.objectContaining({ lastName: 'Doniyor' }) as object,
        membershipMinor: '40000000',
        shopMinor: '1000000',
        totalMinor: '41000000',
        invoices: 2,
        oldestDueOn: '2027-05-01',
        daysOverdue: 9,
      },
      expect.objectContaining({
        member: expect.objectContaining({ lastName: 'Bek' }) as object,
        totalMinor: '5000000',
        daysOverdue: 9,
      }) as object,
      expect.objectContaining({ oldestDueOn: '2027-05-05', daysOverdue: 5 }) as object,
      expect.objectContaining({ oldestDueOn: '2027-05-14', daysOverdue: 0 }) as object,
    ]);
    expect(data.dueSoon.map((bill) => bill.member.lastName)).toEqual(['Farrux']);
  });

  it('sums the takings by method, purpose and staff, with refunds and the cash shifts', async () => {
    const data = await get<CashReportDto>(
      `/reports/cash?locationId=${one.id}&from=2027-05-01&to=2027-05-10`,
    );
    expect(data).toMatchObject({
      from: '2027-05-01',
      to: '2027-05-10',
      revenue: [
        { method: 'card_terminal', count: 1, amountMinor: VISITS },
        { method: 'cash', count: 1, amountMinor: MONTHLY },
      ],
      byCategory: [{ category: 'membership', count: 2, amountMinor: '70000000' }],
      byStaff: [
        { userId: ownerUser.userId, name: 'owner Test', count: 2, amountMinor: '70000000' },
      ],
      refundsMinor: '5000000',
      refundsCount: 1,
      netMinor: '65000000',
      invoicesPaid: 2,
      averageCheckMinor: '35000000',
      shiftsDifferenceMinor: '-1000000',
    });
    // Every day of the period for the chart; the money all came on May 1.
    expect(data.byDay).toHaveLength(10);
    expect(data.byDay[0]).toEqual({ date: '2027-05-01', netMinor: '65000000' });
    expect(data.byDay.slice(1).every((day) => day.netMinor === '0')).toBe(true);
    expect(data.previous).toEqual({
      from: '2027-04-21',
      to: '2027-04-30',
      netMinor: '0',
      invoicesPaid: 0,
    });
    expect(data.shifts).toEqual([
      expect.objectContaining({
        status: 'closed',
        openedBy: 'owner Test',
        openingMinor: '0',
        cashInMinor: MONTHLY,
        expectedMinor: MONTHLY,
        countedMinor: '39000000',
        differenceMinor: '-1000000',
      }) as object,
    ]);

    // This month so far by default; a later day has nothing.
    const later = await get<CashReportDto>(`/reports/cash?locationId=${one.id}&from=2027-05-02`);
    expect(later).toMatchObject({ from: '2027-05-02', to: '2027-05-10', invoicesPaid: 0 });
    // The trend compares with the nine days before, which hold May 1.
    expect(later.previous).toEqual({
      from: '2027-04-23',
      to: '2027-05-01',
      netMinor: '65000000',
      invoicesPaid: 2,
    });
    expect(later.shifts).toEqual([]);
  });

  it('lists each plan with holders today, sales and visits in the period', async () => {
    const data = await get<PlanReportDto>(`/reports/plans?locationId=${one.id}`);
    expect(data).toMatchObject({ from: '2027-05-01', to: '2027-05-10', today: '2027-05-10' });
    expect(data.plans).toEqual([
      {
        planName: 'Oylik',
        active: 4,
        frozen: 0,
        endingSoon: 0,
        sold: 4,
        soldMinor: '160000000',
        visits: 1,
      },
      {
        planName: '12 tashrif',
        active: 1,
        frozen: 0,
        endingSoon: 0,
        sold: 1,
        soldMinor: VISITS,
        visits: 1,
      },
    ]);
  });

  it('checks the period, the permission, the tariff module and the organization', async () => {
    await owner.get(`/reports/cash?locationId=${one.id}&from=2027-05-10&to=2027-05-01`).expect(400);
    await owner.get(`/reports/cash?locationId=${one.id}&from=2026-01-01&to=2027-05-01`).expect(400);
    const manager = apiAs(
      t,
      org,
      await cookiesFor(t, org, await createStaff(admin, org, 'manager')),
    );
    await manager.get(`/reports/debts?locationId=${one.id}`).expect(403);
    const ownerB = apiAs(
      t,
      orgB,
      await cookiesFor(t, orgB, await createStaff(admin, orgB, 'owner')),
    );
    for (const path of ['plans', 'cash', 'debts']) {
      await ownerB.get(`/reports/${path}?locationId=${one.id}`).expect(422);
    }
    const ownerStart = apiAs(
      t,
      orgStart,
      await cookiesFor(t, orgStart, await createStaff(admin, orgStart, 'owner')),
    );
    await ownerStart.get(`/reports/debts?locationId=${startLocation.id}`).expect(403);
  });
});
