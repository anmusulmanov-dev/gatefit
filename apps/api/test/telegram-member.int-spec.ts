import type { MemberDto, PlanDto, ProductDto, TelegramLinkCodeDto } from '@gatefit/shared';
import request from 'supertest';
import type { Location, Organization, PrismaClient } from '../src/generated/prisma/client';
import { TenantDb } from '../src/common/tenancy/tenant-db.service';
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

// Member side of the Telegram bot (docs/ADR/0018-member-telegram-bot.md). Tashkent is UTC+5;
// 1 June 2027 is a Tuesday. Fixed dates lie in the future of the real clock.
const JUNE_1_NOON = '2027-06-01T07:00:00Z';
const SECRET = 'dev-telegram-webhook-secret';

let nextChat = 8_000_000_000 + Math.floor(Math.random() * 1_000_000_000);
const newChat = () => (nextChat += 1);

describe('Telegram bot for members (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let orgA: Organization;
  let orgB: Organization;
  let orgStart: Organization;
  let locationA: Location;
  let ownerA: StaffFixture;
  let standardPlanId: string;
  let startPlanId: string;
  const phone = uniquePhone();
  let memberA: MemberDto;

  const as = async (organization: Organization, staff: StaffFixture) =>
    apiAs(t, organization, await cookiesFor(t, organization, staff));
  const update = (body: object) =>
    request(t.app.getHttpServer())
      .post('/api/v1/telegram/webhook')
      .set('x-telegram-bot-api-secret-token', SECRET)
      .send(body)
      .expect(200);
  const from = (chatId: number) => ({ id: chatId, language_code: 'en' });
  const say = (chatId: number, text: string) =>
    update({ message: { chat: { id: chatId, type: 'private' }, from: from(chatId), text } });
  const share = (chatId: number, phoneNumber: string, userId: number = chatId) =>
    update({
      message: {
        chat: { id: chatId, type: 'private' },
        from: from(chatId),
        contact: { phone_number: phoneNumber, user_id: userId },
      },
    });
  const press = (chatId: number, data: string) =>
    update({
      callback_query: {
        id: 'cb',
        data,
        from: from(chatId),
        message: { chat: { id: chatId, type: 'private' } },
      },
    });
  const texts = (chatId: number) => t.telegram.take(chatId).map((message) => message.text);

  /** A gym with a location, an owner and a member with the shared phone. */
  const gym = async (name: string, planId: string) => {
    const organization = await createOrganization(admin, name);
    await admin.organization.update({
      where: { id: organization.id },
      data: { saasPlanId: planId },
    });
    const location = await admin.location.create({
      data: { organizationId: organization.id, name: `${name} One`, timezone: 'Asia/Tashkent' },
    });
    const owner = await createStaff(admin, organization, 'owner');
    const api = await as(organization, owner);
    const member = (
      await api
        .post('/members', {
          firstName: 'Ali',
          lastName: 'Valiyev',
          phone,
          homeLocationId: location.id,
        })
        .expect(201)
    ).body as MemberDto;
    return { organization, location, owner, api, member };
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    t.clock.set(JUNE_1_NOON);
    standardPlanId = (await createPlan(admin, 'standard')).id;
    startPlanId = (await createPlan(admin, 'start')).id;

    const a = await gym('Alfagym', standardPlanId);
    const b = await gym('Betagym', standardPlanId);
    const start = await gym('Startgym', startPlanId);
    orgA = a.organization;
    orgB = b.organization;
    orgStart = start.organization;
    locationA = a.location;
    ownerA = a.owner;
    memberA = a.member;

    // In gym A: 12 visits, at most 3 a week, Mon-Wed-Fri, paid by card; one visit today;
    // two bottles of water on the tab.
    const plan = (
      await a.api
        .post('/plans', {
          name: '12 <visits>',
          type: 'visits',
          durationValue: 1,
          durationUnit: 'month',
          visitLimit: 12,
          priceMinor: '30000000',
          restrictions: { weeklyVisitLimit: 3 },
          trainingDays: [1, 3, 5],
        })
        .expect(201)
    ).body as PlanDto;
    await a.api
      .post(`/members/${memberA.id}/memberships`, {
        planId: plan.id,
        locationId: locationA.id,
        payment: { method: 'card_terminal', amountMinor: '30000000' },
      })
      .expect(201);
    await a.api
      .post('/access/manual', { memberId: memberA.id, locationId: locationA.id, reason: 'Test' })
      .expect(200);
    const water = (
      await a.api
        .post('/shop/products', {
          name: 'Water',
          baseUnit: 'piece',
          units: [{ name: 'Bottle', baseQuantity: 1, priceMinor: '500000' }],
        })
        .expect(201)
    ).body as ProductDto;
    await a.api
      .post('/shop/stock/receipts', {
        locationId: locationA.id,
        lines: [
          { productId: water.id, unitId: water.units[0]?.id, quantity: 10, costMinor: '2000000' },
        ],
      })
      .expect(201);
    await a.api
      .post('/shop/sales', {
        locationId: locationA.id,
        memberId: memberA.id,
        lines: [{ productId: water.id, unitId: water.units[0]?.id, quantity: 2 }],
      })
      .expect(201);
  });

  afterAll(async () => {
    t.clock.reset();
    await admin.$disconnect();
    await t.app.close();
  });

  it('greets a stranger with the button that shares the phone', async () => {
    const chatId = newChat();
    await say(chatId, 'hello');
    const [greeting] = t.telegram.take(chatId);
    expect(greeting?.text).toContain('Send my phone number');
    expect(greeting?.options).toEqual({ requestContact: '📱 Send my phone number' });
  });

  it("links only the sender's own, confirmed number", async () => {
    const chatId = newChat();
    await share(chatId, phone, chatId + 1);
    expect(texts(chatId)).toEqual(['Please send your own number with the button below.']);
    await share(chatId, uniquePhone());
    expect(texts(chatId)[0]).toContain('No gym has a member with this number');
    expect(await admin.telegramMemberLink.count({ where: { chatId: BigInt(chatId) } })).toBe(0);
  });

  it('links every gym with the module and shows everything the member asked for', async () => {
    const chatId = newChat();
    // Telegram sends the number without the plus.
    await share(chatId, phone.slice(1));
    const [linked, menu] = t.telegram.take(chatId);
    expect(linked?.text).toBe('The bot is connected: Alfagym, Betagym.');
    expect(linked?.options).toEqual({ removeKeyboard: true });
    expect(menu?.text).toContain('<b>Alfagym</b> · Ali Valiyev');
    expect(menu?.keyboard?.flat().map((button) => button.data)).toEqual([
      'm:ms',
      'm:v',
      'm:p',
      'm:s',
      'm:all',
      'm:gym',
    ]);
    // The Start tariff lacks the module: no link there.
    expect(await admin.telegramMemberLink.count({ where: { organizationId: orgStart.id } })).toBe(
      0,
    );

    await press(chatId, 'm:all');
    const [membership, visits, payments, purchases] = texts(chatId);
    expect(membership).toContain('<b>12 &lt;visits&gt;</b> · Active');
    expect(membership).toContain('Valid: 01.06.2027 – 30.06.2027');
    expect(membership).toContain('Visits left: 11 of 12');
    expect(membership).toContain('This week: 1 of 3');
    expect(membership).toContain('Training days: Mon, Wed, Fri');
    expect(visits).toContain('This month: 1, this week: 1');
    expect(visits).toMatch(/01\.06\.2027 12:00 · Alfagym One/);
    expect(payments).toContain('You owe: <b>');
    expect(payments).toContain('Card terminal');
    expect(purchases).toContain('Water');
    expect(purchases).toContain('× 2');
    expect(purchases).toContain('(unpaid');
  });

  it('switches between gyms', async () => {
    const chatId = newChat();
    await share(chatId, phone);
    t.telegram.take(chatId);
    await press(chatId, 'm:gym');
    const [choice] = t.telegram.take(chatId);
    expect(choice?.keyboard?.flat().map((button) => button.text)).toEqual(['Alfagym', 'Betagym']);

    await press(chatId, `m:g:${orgB.id}`);
    expect(texts(chatId)[0]).toContain('<b>Betagym</b>');
    await press(chatId, 'm:ms');
    expect(texts(chatId)[0]).toContain('No membership in force.');
    // A gym the chat is not linked to is ignored.
    await press(chatId, `m:g:${orgStart.id}`);
    expect(texts(chatId)[0]).toContain('<b>Betagym</b>');
    await say(chatId, '/stop');
  });

  it('keeps staff chats and member chats apart', async () => {
    const memberChat = newChat();
    await share(memberChat, phone);
    t.telegram.take(memberChat);
    const code = (
      await (await as(orgA, ownerA)).post('/telegram/link/code', { locale: 'en' }).expect(201)
    ).body as TelegramLinkCodeDto;
    await say(memberChat, `/start ${code.url.split('?start=')[1] ?? ''}`);
    expect(texts(memberChat)[0]).toContain('/stop');

    const staffChat = newChat();
    await say(staffChat, `/start ${code.url.split('?start=')[1] ?? ''}`);
    t.telegram.take(staffChat);
    await share(staffChat, phone);
    expect(texts(staffChat)[0]).toContain('connected as gym staff');
    await say(staffChat, '/stop');
    await say(memberChat, '/stop');
    t.telegram.take(staffChat);
    t.telegram.take(memberChat);
  });

  it('ends the link when the gym changes the number or archives the member', async () => {
    const chatId = newChat();
    await share(chatId, phone);
    t.telegram.take(chatId);
    await admin.member.update({ where: { id: memberA.id }, data: { phone: uniquePhone() } });
    try {
      await press(chatId, 'm:ms');
      const [reply] = t.telegram.take(chatId);
      expect(reply?.text).toContain('phone number at the gym has changed');
      expect(reply?.options).toEqual({ requestContact: '📱 Send my phone number' });
      const link = await admin.telegramMemberLink.findFirstOrThrow({
        where: { organizationId: orgA.id, chatId: BigInt(chatId) },
      });
      expect(link.revokedAt).not.toBeNull();
    } finally {
      await admin.member.update({ where: { id: memberA.id }, data: { phone } });
    }
    // Betagym is still linked and now the chat's gym.
    await press(chatId, 'm:menu');
    expect(texts(chatId)[0]).toContain('<b>Betagym</b>');
    await say(chatId, '/stop');
    expect(texts(chatId)[0]).toContain('The bot is disconnected.');
    await say(chatId, 'hello');
    expect(texts(chatId)[0]).toContain('Send my phone number');
  });

  it('stops answering when the tariff loses the module', async () => {
    const chatId = newChat();
    await share(chatId, phone);
    t.telegram.take(chatId);
    await admin.organization.update({ where: { id: orgA.id }, data: { saasPlanId: startPlanId } });
    try {
      await press(chatId, 'm:ms');
      expect(texts(chatId)).toEqual(['Your gym has not switched on the member bot yet.']);
    } finally {
      await admin.organization.update({
        where: { id: orgA.id },
        data: { saasPlanId: standardPlanId },
      });
    }
    await say(chatId, '/stop');
    t.telegram.take(chatId);
  });

  it('keeps member links apart between organizations (RLS)', async () => {
    const chatId = newChat();
    await share(chatId, phone);
    t.telegram.take(chatId);
    const db = t.app.get(TenantDb);
    const seenFromB = await db.run(orgB.id, (tx) =>
      tx.telegramMemberLink.findMany({ select: { organizationId: true } }),
    );
    expect(seenFromB.length).toBeGreaterThan(0);
    expect(seenFromB.every((row) => row.organizationId === orgB.id)).toBe(true);
    expect(await db.run(orgStart.id, (tx) => tx.telegramMemberLink.count())).toBe(0);
    await expect(
      db.run(orgB.id, (tx) =>
        tx.telegramMemberLink.create({
          data: {
            organizationId: orgA.id,
            memberId: memberA.id,
            chatId: BigInt(newChat()),
            phone,
            linkedAt: new Date(JUNE_1_NOON),
          },
        }),
      ),
    ).rejects.toThrow();
    await say(chatId, '/stop');
  });
});
