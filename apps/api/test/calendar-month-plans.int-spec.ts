import type { MemberDto, MonthlyReportDto, PlanDto, SaleDto } from '@gatefit/shared';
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

// Calendar-month plans (docs/TZ.md F-2.1.1) and the monthly report (F-8.1.1). Fixed dates
// lie in the future of the real clock, so the hourly status job never treats them as due.
const MARCH_16_TASHKENT_NOON = '2027-03-16T07:00:00Z';

describe('Calendar-month plans and the monthly report (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let orgA: Organization;
  let orgB: Organization;
  let one: Location;
  let ownerUser: StaffFixture;
  let ownerBUser: StaffFixture;
  let owner: ReturnType<typeof apiAs>;
  let ownerB: ReturnType<typeof apiAs>;
  let twenty: PlanDto;
  let rolling: PlanDto;

  const signIn = async () => {
    owner = apiAs(t, orgA, await cookiesFor(t, orgA, ownerUser));
    ownerB = apiAs(t, orgB, await cookiesFor(t, orgB, ownerBUser));
  };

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

  const sell = async (memberId: string, plan: PlanDto, body: object = {}): Promise<SaleDto> =>
    (
      await owner
        .post(`/members/${memberId}/memberships`, {
          planId: plan.id,
          locationId: one.id,
          dueOn: '2099-12-31',
          ...body,
        })
        .expect(201)
    ).body as SaleDto;

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    orgA = await createOrganization(admin, 'A');
    orgB = await createOrganization(admin, 'B');
    for (const organization of [orgA, orgB]) {
      await admin.organization.update({
        where: { id: organization.id },
        data: { saasPlanId: saasPlan.id },
      });
    }
    one = await admin.location.create({
      data: { organizationId: orgA.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    ownerUser = await createStaff(admin, orgA, 'owner');
    ownerBUser = await createStaff(admin, orgB, 'owner');
    t.clock.set(MARCH_16_TASHKENT_NOON);
    await signIn();
    twenty = (
      await owner
        .post('/plans', {
          name: '20 kunlik',
          type: 'visits',
          term: 'calendar_month',
          durationValue: 1,
          durationUnit: 'month',
          visitLimit: 20,
          priceMinor: '46000000',
        })
        .expect(201)
    ).body as PlanDto;
    rolling = (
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
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('keeps the term on the plan; old plans stay rolling', () => {
    expect(twenty.term).toBe('calendar_month');
    expect(rolling.term).toBe('rolling');
  });

  it('refuses a calendar month for a single visit or a term in days', async () => {
    await owner
      .post('/plans', {
        name: 'Kunlik',
        type: 'single',
        term: 'calendar_month',
        durationValue: 1,
        durationUnit: 'month',
        priceMinor: '4500000',
      })
      .expect(400);
    await owner
      .post('/plans', {
        name: 'Ten days',
        type: 'duration',
        term: 'calendar_month',
        durationValue: 10,
        durationUnit: 'day',
        priceMinor: '4500000',
      })
      .expect(400);
    await owner
      .patch(`/plans/${rolling.id}`, { term: 'calendar_month', durationUnit: 'year' })
      .expect(422);
  });

  it('sells mid-month to the month end for the share of the month left', async () => {
    const member = await createMember();
    const sale = await sell(member.id, twenty);

    // 16 of March's 31 days: 460 000 * 16 / 31 = 237 419 -> 237 000; 20 * 16 / 31 -> 10.
    expect(sale.membership).toMatchObject({
      startsOn: '2027-03-16',
      endsOn: '2027-03-31',
      priceMinor: '23700000',
      visitLimit: 10,
      visitsLeft: 10,
    });
    expect(sale.invoice?.totalMinor).toBe('23700000');
    const [entry] = await admin.auditLog.findMany({
      where: { organizationId: orgA.id, action: 'membership.sell', entityId: sale.membership.id },
    });
    expect(entry?.after).toMatchObject({ planPriceMinor: '46000000', planVisitLimit: 20 });
  });

  it('charges the full month from the 1st, and next month when dated ahead', async () => {
    const member = await createMember();
    const march = await sell(member.id, twenty, { startsOn: '2027-03-01' });
    expect(march.membership).toMatchObject({
      endsOn: '2027-03-31',
      priceMinor: '46000000',
      visitLimit: 20,
    });
    const april = await sell(member.id, twenty, { startsOn: '2027-04-01' });
    expect(april.membership).toMatchObject({ endsOn: '2027-04-30', priceMinor: '46000000' });
  });

  it('leaves rolling plans as they were', async () => {
    const member = await createMember();
    const sale = await sell(member.id, rolling);
    expect(sale.membership).toMatchObject({
      startsOn: '2027-03-16',
      endsOn: '2027-04-15',
      priceMinor: '45000000',
    });
  });

  it('sums the month: sales by plan and who has not renewed', async () => {
    const report = (
      await owner.get(`/reports/monthly?locationId=${one.id}&month=2027-03`).expect(200)
    ).body as MonthlyReportDto;

    expect(report).toMatchObject({
      month: '2027-03',
      firstDay: '2027-03-01',
      lastDay: '2027-03-31',
    });
    // Sold on 16 March: two of "20 kunlik" this month (237 000 + 460 000 + 460 000 for
    // April, sold today too) and one rolling.
    expect(report.sales).toEqual([
      { planName: '20 kunlik', count: 3, amountMinor: '115700000' },
      { planName: 'Monthly', count: 1, amountMinor: '45000000' },
    ]);
    // Both March memberships end on the 31st: on the 16th neither has ended yet.
    expect(report.ending).toEqual({ total: 0, renewed: 0, notRenewed: [] });

    // The chart runs to today; its days add up to the month's takings.
    expect(report.byDay.map((day) => day.date)).toEqual(
      Array.from({ length: 16 }, (_, i) => `2027-03-${String(i + 1).padStart(2, '0')}`),
    );
    const charted = report.byDay.reduce((sum, day) => sum + BigInt(day.netMinor), 0n);
    expect(charted.toString()).toBe(report.netMinor);
    expect(report.previous).toMatchObject({ month: '2027-02', sold: 0, newMembers: 0 });

    // Next month has no days yet; its trend compares with March.
    const april = (
      await owner.get(`/reports/monthly?locationId=${one.id}&month=2027-04`).expect(200)
    ).body as MonthlyReportDto;
    expect(april.byDay).toEqual([]);
    expect(april.previous).toMatchObject({ month: '2027-03', sold: 4, netMinor: report.netMinor });
  });

  it('counts renewals of memberships once they have ended', async () => {
    const onDay = async (now: string) => {
      t.clock.set(now);
      await signIn();
      return (await owner.get(`/reports/monthly?locationId=${one.id}&month=2027-03`).expect(200))
        .body as MonthlyReportDto;
    };
    try {
      // The 31st is still the memberships' last day.
      expect((await onDay('2027-03-31T07:00:00Z')).ending.total).toBe(0);
      // From 1 April: the mid-month one (not renewed) and the 1 March one (renewed for April).
      const report = await onDay('2027-04-01T07:00:00Z');
      expect(report.ending.total).toBe(2);
      expect(report.ending.renewed).toBe(1);
      expect(report.ending.notRenewed).toHaveLength(1);
      expect(report.ending.notRenewed[0]?.endsOn).toBe('2027-03-31');
    } finally {
      t.clock.set(MARCH_16_TASHKENT_NOON);
      await signIn();
    }
  });

  it('is this month by default, refuses a bad month and other organizations', async () => {
    const report = (await owner.get(`/reports/monthly?locationId=${one.id}`).expect(200))
      .body as MonthlyReportDto;
    expect(report.month).toBe('2027-03');
    await owner.get(`/reports/monthly?locationId=${one.id}&month=2027-13`).expect(400);
    await ownerB.get(`/reports/monthly?locationId=${one.id}`).expect(422);
  });
});
