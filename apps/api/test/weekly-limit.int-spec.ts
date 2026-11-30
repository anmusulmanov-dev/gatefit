import type { AccessResultDto, MemberDto, OfflineSnapshotDto, PlanDto } from '@gatefit/shared';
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

// A weekly visit limit (docs/TZ.md F-2.2.1): a 12-visit month lets its holder in at most 3
// times a week, Monday to Sunday in the location's time zone, even on days in a row.
// Fixed dates lie in the future of the real clock, so the hourly status job never treats
// them as due. 1 March 2027 is a Monday; 10:00 in Tashkent is 05:00 UTC.
const day = (date: string) => `${date}T05:00:00Z`;

describe('Weekly visit limit (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let one: Location;
  let ownerUser: StaffFixture;
  let owner: ReturnType<typeof apiAs>;
  let twelve: PlanDto;

  const at = async (instant: string) => {
    t.clock.set(instant);
    owner = apiAs(t, org, await cookiesFor(t, org, ownerUser));
  };
  const enter = async (memberId: string) =>
    (
      await owner
        .post('/access/manual', { memberId, locationId: one.id, reason: 'Test' })
        .expect(200)
    ).body as AccessResultDto;

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Weekly');
    await admin.organization.update({ where: { id: org.id }, data: { saasPlanId: saasPlan.id } });
    one = await admin.location.create({
      data: { organizationId: org.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    ownerUser = await createStaff(admin, org, 'owner');
    await at(day('2027-03-01'));
    twelve = (
      await owner
        .post('/plans', {
          name: '12 kunlik',
          type: 'visits',
          term: 'calendar_month',
          durationValue: 1,
          durationUnit: 'month',
          visitLimit: 12,
          priceMinor: '0',
          restrictions: { dailyVisitLimit: 1, weeklyVisitLimit: 3 },
        })
        .expect(201)
    ).body as PlanDto;
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('keeps the limit on the plan', () => {
    expect(twelve.restrictions).toMatchObject({ dailyVisitLimit: 1, weeklyVisitLimit: 3 });
  });

  it('lets in three days in a row, refuses the fourth, and starts again on Monday', async () => {
    const member = (
      await owner
        .post('/members', {
          firstName: 'Test',
          lastName: 'Weekly',
          phone: uniquePhone(),
          homeLocationId: one.id,
        })
        .expect(201)
    ).body as MemberDto;
    await owner
      .post(`/members/${member.id}/memberships`, { planId: twelve.id, locationId: one.id })
      .expect(201);

    for (const date of ['2027-03-01', '2027-03-02', '2027-03-03']) {
      await at(day(date));
      await expect(enter(member.id)).resolves.toMatchObject({ allowed: true });
    }

    // By hand staff may still let them in, but the rules say no, and the audit shows it.
    await at(day('2027-03-04'));
    const fourth = await enter(member.id);
    expect(fourth.membership).toBeNull();
    const [audit] = await admin.auditLog.findMany({
      where: {
        organizationId: org.id,
        action: 'check_in.manual',
        entityId: fourth.checkInId ?? '',
      },
    });
    expect(audit?.after).toMatchObject({ refusal: 'weekly_limit' });
    // The screen's offline copy knows the week is used up too.
    const snapshot = (await owner.get(`/access/offline?locationId=${one.id}`).expect(200))
      .body as OfflineSnapshotDto;
    const offline = snapshot.members.find((item) => item.id === member.id);
    expect(offline?.memberships[0]?.visitsThisWeek).toBe(3);

    await at(day('2027-03-08'));
    await expect(enter(member.id)).resolves.toMatchObject({ allowed: true });
  });
});
