import type {
  InGymDto,
  MemberDto,
  OccupancyDto,
  ProductDto,
  ReceiptDto,
  ShopTabDto,
  ShopTabSettledDto,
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

// Who is in the gym now (docs/TZ.md F-3.3.1) and the open tab settled on the way out
// (F-4.8.1). Goods put on a member's account are paid at the exit, or left owed.

describe('In the gym now and the open tab (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let orgB: Organization;
  let one: Location;
  let owner: ReturnType<typeof apiAs>;
  let ownerB: ReturnType<typeof apiAs>;
  let water: ProductDto;

  const createMember = async (): Promise<MemberDto> => {
    const member = (
      await owner
        .post('/members', {
          firstName: 'Aziz',
          lastName: 'Karimov',
          phone: uniquePhone(),
          homeLocationId: one.id,
        })
        .expect(201)
    ).body as MemberDto;
    return member;
  };
  const enter = (memberId: string) =>
    owner.post('/access/manual', { memberId, locationId: one.id, reason: 'Test' }).expect(200);
  const inGym = async () =>
    (await owner.get(`/locations/${one.id}/in-gym`).expect(200)).body as InGymDto;
  const putOnTab = (memberId: string, quantity: number) =>
    owner
      .post('/shop/sales', {
        locationId: one.id,
        memberId,
        lines: [{ productId: water.id, unitId: water.units[0]?.id, quantity }],
      })
      .expect(201);

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    const saasPlan = await createPlan(admin, 'start');
    org = await createOrganization(admin, 'Gym');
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
    owner = apiAs(t, org, await cookiesFor(t, org, await createStaff(admin, org, 'owner')));
    ownerB = apiAs(t, orgB, await cookiesFor(t, orgB, await createStaff(admin, orgB, 'owner')));
    water = (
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
          { productId: water.id, unitId: water.units[0]?.id, quantity: 50, costMinor: '10000000' },
        ],
      })
      .expect(201);
    await owner.post('/cash-shifts/open', { locationId: one.id, openingMinor: '0' }).expect(201);
  });

  afterAll(async () => {
    await admin.$disconnect();
    await t.app.close();
  });

  it('lists who came in and has not left, with what they owe for goods', async () => {
    const aziz = await createMember();
    const bekzod = await createMember();
    await enter(aziz.id);
    await enter(bekzod.id);
    await putOnTab(aziz.id, 2);

    const list = await inGym();
    const row = list.members.find((item) => item.member.id === aziz.id);
    expect(row).toMatchObject({ tabMinor: '1000000' });
    expect(list.members.some((item) => item.member.id === bekzod.id)).toBe(true);
    const occupancy = (await owner.get(`/locations/${one.id}/occupancy`).expect(200))
      .body as OccupancyDto;
    expect(occupancy.count).toBe(list.members.length);

    await owner.post('/access/exit', { memberId: bekzod.id, locationId: one.id }).expect(200);
    expect((await inGym()).members.some((item) => item.member.id === bekzod.id)).toBe(false);
  });

  it('settles the tab on the way out over several sales and methods, one receipt', async () => {
    const member = await createMember();
    await enter(member.id);
    await putOnTab(member.id, 1);
    await putOnTab(member.id, 3);

    const tab = (await owner.get(`/shop/tabs/${member.id}?locationId=${one.id}`).expect(200))
      .body as ShopTabDto;
    expect(tab.balanceMinor).toBe('2000000');
    expect(tab.invoices).toHaveLength(2);

    const settled = (
      await owner
        .post(`/shop/tabs/${member.id}/settle`, {
          locationId: one.id,
          payments: [
            { method: 'cash', amountMinor: '700000' },
            { method: 'card_terminal', amountMinor: '1300000' },
          ],
        })
        .expect(201)
    ).body as ShopTabSettledDto;
    expect(settled.tab).toMatchObject({ balanceMinor: '0', invoices: [] });

    const receipt = (await owner.get(`/payments/${settled.payment?.id ?? ''}/receipt`).expect(200))
      .body as ReceiptDto;
    expect(receipt.paidNowMinor).toBe('2000000');
    expect(receipt.payments).toEqual([
      { method: 'cash', amountMinor: '700000' },
      { method: 'card_terminal', amountMinor: '1300000' },
    ]);
    expect(receipt.items).toHaveLength(2);
    expect(receipt.balanceMinor).toBe('0');

    await owner.post('/access/exit', { memberId: member.id, locationId: one.id }).expect(200);
    expect((await inGym()).members.some((item) => item.member.id === member.id)).toBe(false);
  });

  it('leaves part owed, and refuses paying more than the tab', async () => {
    const member = await createMember();
    await putOnTab(member.id, 2);
    await owner
      .post(`/shop/tabs/${member.id}/settle`, {
        locationId: one.id,
        payments: [{ method: 'cash', amountMinor: '1000001' }],
      })
      .expect(422)
      .expect((res) => {
        expect(res.body).toMatchObject({ code: 'AMOUNT_EXCEEDS_BALANCE' });
      });
    const settled = (
      await owner
        .post(`/shop/tabs/${member.id}/settle`, {
          locationId: one.id,
          payments: [{ method: 'transfer', amountMinor: '400000' }],
        })
        .expect(201)
    ).body as ShopTabSettledDto;
    expect(settled.tab.balanceMinor).toBe('600000');
    // Goods owed never stop a member at the door.
    const status = ((await owner.get(`/members/${member.id}`).expect(200)).body as MemberDto)
      .status;
    expect(status).not.toBe('debtor');
  });

  it('keeps other organizations out', async () => {
    await ownerB.get(`/locations/${one.id}/in-gym`).expect(422);
    const member = await createMember();
    await ownerB.get(`/shop/tabs/${member.id}?locationId=${one.id}`).expect(422);
  });
});
