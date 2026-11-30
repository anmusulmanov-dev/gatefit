import type { AttendanceDto, MemberDto, PlanDto } from '@gatefit/shared';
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

// The attendance board (docs/TZ.md F-3.3.2) and plans' training days, which mark the days
// a member is expected on but never refuse entry. Fixed dates lie in the future of the
// real clock, so the hourly status job never treats them as due.
const TUE_MARCH_2_TEN_AM = '2027-03-02T05:00:00Z';
const WED_MARCH_3_TEN_AM = '2027-03-03T05:00:00Z';
const SAT_MARCH_6_NOON = '2027-03-06T07:00:00Z';

describe('Attendance board (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let orgB: Organization;
  let one: Location;
  let ownerUser: StaffFixture;
  let ownerBUser: StaffFixture;
  let owner: ReturnType<typeof apiAs>;
  let ownerB: ReturnType<typeof apiAs>;
  let mwf: PlanDto;
  let monthly: PlanDto;

  const at = async (instant: string) => {
    t.clock.set(instant);
    owner = apiAs(t, org, await cookiesFor(t, org, ownerUser));
    ownerB = apiAs(t, orgB, await cookiesFor(t, orgB, ownerBUser));
  };
  const createMember = async (lastName: string): Promise<MemberDto> =>
    (
      await owner
        .post('/members', {
          firstName: 'Test',
          lastName,
          phone: uniquePhone(),
          homeLocationId: one.id,
        })
        .expect(201)
    ).body as MemberDto;
  const enter = (memberId: string) =>
    owner
      .post('/access/manual', { memberId, locationId: one.id, reason: 'Test' })
      .expect(200)
      .expect((res) => {
        expect((res.body as { allowed: boolean }).allowed).toBe(true);
      });
  const board = async () =>
    (await owner.get(`/attendance?locationId=${one.id}&month=2027-03`).expect(200))
      .body as AttendanceDto;

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Board');
    orgB = await createOrganization(admin, 'Other');
    for (const organization of [org, orgB]) {
      await admin.organization.update({
        where: { id: organization.id },
        data: { saasPlanId: saasPlan.id },
      });
    }
    one = await admin.location.create({
      data: { organizationId: org.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    ownerUser = await createStaff(admin, org, 'owner');
    ownerBUser = await createStaff(admin, orgB, 'owner');
    await at('2027-03-01T05:00:00Z');
    mwf = (
      await owner
        .post('/plans', {
          name: '12 kunlik (ertalab)',
          type: 'visits',
          term: 'calendar_month',
          durationValue: 1,
          durationUnit: 'month',
          visitLimit: 12,
          priceMinor: '0',
          restrictions: { timeWindows: [{ from: '07:00', to: '17:00' }] },
          trainingDays: [5, 1, 3, 3],
        })
        .expect(201)
    ).body as PlanDto;
    monthly = (
      await owner
        .post('/plans', {
          name: 'Oylik',
          type: 'duration',
          durationValue: 1,
          durationUnit: 'month',
          priceMinor: '0',
        })
        .expect(201)
    ).body as PlanDto;
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('keeps training days on the plan, each once and in order', () => {
    expect(mwf.trainingDays).toEqual([1, 3, 5]);
    expect(monthly.trainingDays).toEqual([]);
  });

  it('shows who came on which day, with their group; training days never refuse entry', async () => {
    const aziz = await createMember('Aliyev');
    const bek = await createMember('Botirov');
    await owner
      .post(`/members/${aziz.id}/memberships`, { planId: mwf.id, locationId: one.id })
      .expect(201);
    await owner
      .post(`/members/${bek.id}/memberships`, { planId: monthly.id, locationId: one.id })
      .expect(201);

    // Tuesday is not one of Aziz's days, yet he is let in.
    await at(TUE_MARCH_2_TEN_AM);
    await enter(aziz.id);
    await at(WED_MARCH_3_TEN_AM);
    await enter(aziz.id);
    await enter(aziz.id);
    await enter(bek.id);
    await at(SAT_MARCH_6_NOON);

    const data = await board();
    expect(data).toMatchObject({
      month: '2027-03',
      firstDay: '2027-03-01',
      lastDay: '2027-03-31',
      today: '2027-03-06',
    });
    const [first, second] = data.rows;
    expect(first).toMatchObject({
      member: { id: aziz.id },
      planName: '12 kunlik (ertalab)',
      trainingDays: [1, 3, 5],
      morning: true,
      startsOn: '2027-03-01',
      endsOn: '2027-03-31',
      // Twice on Wednesday counts as one day.
      visits: ['2027-03-02', '2027-03-03'],
    });
    expect(second).toMatchObject({
      member: { id: bek.id },
      trainingDays: [],
      morning: false,
      visits: ['2027-03-03'],
    });
  });

  it('is this month by default and keeps other organizations out', async () => {
    const data = (await owner.get(`/attendance?locationId=${one.id}`).expect(200))
      .body as AttendanceDto;
    expect(data.month).toBe('2027-03');
    await owner.get(`/attendance?locationId=${one.id}&month=2027-3`).expect(400);
    await ownerB.get(`/attendance?locationId=${one.id}`).expect(422);
  });
});
