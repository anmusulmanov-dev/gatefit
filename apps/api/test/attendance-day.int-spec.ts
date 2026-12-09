import type { AttendanceDayDto, MemberDto, MembershipDto, PlanDto, SaleDto } from '@gatefit/shared';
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

// The day's attendance report (docs/TZ.md F-8.1.2). Tashkent is UTC+5; 17 March 2027 is a
// Wednesday. Fixed dates lie in the future of the real clock, so the hourly status job
// never treats them as due.
const MARCH_1_TEN_AM = '2027-03-01T05:00:00Z';
const MARCH_2_TEN_AM = '2027-03-02T05:00:00Z';
const MARCH_17_TEN_AM = '2027-03-17T05:00:00Z';
const MARCH_17_NOON = '2027-03-17T07:00:00Z';
const MARCH_17_SIX_PM = '2027-03-17T13:00:00Z';
const MARCH_17_EIGHT_PM = '2027-03-17T15:00:00Z';

describe('Attendance day report (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let orgB: Organization;
  let one: Location;
  let ownerUser: StaffFixture;
  let ownerBUser: StaffFixture;
  let trainerUser: StaffFixture;
  let owner: ReturnType<typeof apiAs>;
  const people: Record<string, MemberDto> = {};

  const at = async (instant: string) => {
    t.clock.set(instant);
    owner = apiAs(t, org, await cookiesFor(t, org, ownerUser));
  };
  const person = (lastName: string): MemberDto => {
    const member = people[lastName];
    if (!member) throw new Error(`No member ${lastName}`);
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
  const createPlanVia = async (name: string, extra: object): Promise<PlanDto> =>
    (
      await owner
        .post('/plans', {
          name,
          type: 'duration',
          term: 'calendar_month',
          durationValue: 1,
          durationUnit: 'month',
          priceMinor: '0',
          freeze: { maxDays: 30, maxTimes: 2, minDays: 3, feeMinor: '0' },
          ...extra,
        })
        .expect(201)
    ).body as PlanDto;
  const sell = async (memberId: string, planId: string): Promise<MembershipDto> =>
    (
      (
        await owner
          .post(`/members/${memberId}/memberships`, { planId, locationId: one.id })
          .expect(201)
      ).body as SaleDto
    ).membership;
  const enter = (memberId: string) =>
    owner
      .post('/access/manual', { memberId, locationId: one.id, reason: 'Test' })
      .expect(200)
      .expect((res) => {
        expect((res.body as { allowed: boolean }).allowed).toBe(true);
      });
  const report = async (date?: string): Promise<AttendanceDayDto> =>
    (
      await owner
        .get(`/reports/attendance-day?locationId=${one.id}${date ? `&date=${date}` : ''}`)
        .expect(200)
    ).body as AttendanceDayDto;
  const names = (rows: AttendanceDayDto['came']) => rows.map((row) => row.member.lastName);

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Dayreport');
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
    trainerUser = await createStaff(admin, org, 'trainer');

    await at(MARCH_1_TEN_AM);
    const mwf = await createPlanVia('12 kunlik (ertalab)', {
      restrictions: { timeWindows: [{ from: '07:00', to: '17:00' }] },
      trainingDays: [1, 3, 5],
    });
    const monthly = await createPlanVia('Oylik', {});
    const tts = await createPlanVia('Se-Pa-Sh', { trainingDays: [2, 4, 6] });

    await sell((await createMember('Aziz')).id, mwf.id);
    await sell((await createMember('Bek')).id, monthly.id);
    const frozen = await sell((await createMember('Dilshod')).id, mwf.id);
    await owner
      .post(`/memberships/${frozen.id}/freeze`, {
        startsOn: '2027-03-10',
        days: 10,
        reason: 'Travel',
      })
      .expect(200);
    await sell((await createMember('Elbek')).id, mwf.id);
    await sell((await createMember('Farrux')).id, monthly.id);
    await sell((await createMember('Gulnora')).id, tts.id);
    await createMember('Hasan');

    await at(MARCH_2_TEN_AM);
    await enter(person('Farrux').id);

    await at(MARCH_17_TEN_AM);
    await enter(person('Aziz').id);
    await enter(person('Aziz').id);
    await at(MARCH_17_NOON);
    await enter(person('Gulnora').id);
    // No membership: let in by staff decision.
    await enter(person('Hasan').id);
    await at(MARCH_17_SIX_PM);
    await enter(person('Bek').id);
    await at(MARCH_17_EIGHT_PM);
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('counts who was expected by training days, who came and who came off schedule', async () => {
    const data = await report();
    expect(data).toMatchObject({
      date: '2027-03-17',
      today: '2027-03-17',
      location: { id: one.id, timezone: 'Asia/Tashkent' },
      inGymNow: 4,
      visits: { entries: 5, members: 4, refused: 0 },
      summary: {
        inForce: 5,
        frozen: 1,
        expected: 4,
        expectedCame: 2,
        offSchedule: 1,
        otherVisitors: 1,
      },
      byHour: [
        { hour: 10, entries: 2 },
        { hour: 12, entries: 2 },
        { hour: 18, entries: 1 },
      ],
    });
    expect(names(data.came)).toEqual(['Aziz', 'Gulnora', 'Hasan', 'Bek']);
    expect(data.came[0]).toMatchObject({
      planName: '12 kunlik (ertalab)',
      trainingDays: [1, 3, 5],
      morning: true,
      expected: true,
      frozen: false,
      firstEntryAt: expect.stringMatching(/^2027-03-17T05:00/) as string,
      entries: 2,
      lastVisitOn: '2027-03-17',
    });
    expect(data.came[1]).toMatchObject({ planName: 'Se-Pa-Sh', expected: false });
    expect(data.came[2]).toMatchObject({ planName: null, expected: false, trainingDays: [] });
  });

  it('lists the no-shows (frozen left out) and the long absent, never-came first', async () => {
    const data = await report();
    expect(names(data.missed)).toEqual(['Elbek', 'Farrux']);
    expect(names(data.longAbsent)).toEqual(['Elbek', 'Farrux']);
    expect(data.longAbsent.map((row) => row.lastVisitOn)).toEqual([null, '2027-03-02']);
    expect(data.missed[0]?.member.phone).toBe(person('Elbek').phone);
  });

  it('groups by training days and by plan', async () => {
    const data = await report();
    expect(data.byGroup).toEqual([
      { trainingDays: [], morning: false, members: 2, expected: true, came: 1 },
      { trainingDays: [1, 3, 5], morning: true, members: 2, expected: true, came: 1 },
      { trainingDays: [2, 4, 6], morning: false, members: 1, expected: false, came: 1 },
    ]);
    expect(data.byPlan).toEqual([
      { planName: '12 kunlik (ertalab)', members: 2, came: 1 },
      { planName: 'Oylik', members: 2, came: 1 },
      { planName: 'Se-Pa-Sh', members: 1, came: 1 },
    ]);
  });

  it('reads an earlier day without the live in-gym count', async () => {
    const data = await report('2027-03-02');
    expect(data).toMatchObject({
      date: '2027-03-02',
      inGymNow: null,
      visits: { entries: 1, members: 1 },
      // Tuesday: only the Tue-Thu-Sat and any-day holders are expected; nobody is frozen yet.
      summary: { inForce: 6, frozen: 0, expected: 3, expectedCame: 1, offSchedule: 0 },
    });
    expect(names(data.came)).toEqual(['Farrux']);
    expect(names(data.missed)).toEqual(['Bek', 'Gulnora']);
    expect(data.longAbsent).toEqual([]);
    // The trend compares with the same weekday a week earlier.
    expect(data.previous).toEqual({ date: '2027-02-23', entries: 0, members: 0 });
    expect((await report('2027-03-09')).previous).toEqual({
      date: '2027-03-02',
      entries: 1,
      members: 1,
    });
  });

  it('needs reports.daily and keeps other organizations out', async () => {
    await owner.get(`/reports/attendance-day?locationId=${one.id}&date=2027-3-17`).expect(400);
    const trainer = apiAs(t, org, await cookiesFor(t, org, trainerUser));
    await trainer.get(`/reports/attendance-day?locationId=${one.id}`).expect(403);
    const ownerB = apiAs(t, orgB, await cookiesFor(t, orgB, ownerBUser));
    await ownerB.get(`/reports/attendance-day?locationId=${one.id}`).expect(422);
  });
});
