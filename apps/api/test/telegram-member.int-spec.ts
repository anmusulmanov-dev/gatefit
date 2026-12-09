import { createHmac } from 'node:crypto';
import type { MemberDto, PlanDto, ProductDto, TelegramLinkCodeDto } from '@gatefit/shared';
import request from 'supertest';
import type { Location, Organization, PrismaClient } from '../src/generated/prisma/client';
import { TenantDb } from '../src/common/tenancy/tenant-db.service';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import {
  apiAs,
  cookiesFor,
  createPlan,
  createStaff,
  cookiesFrom,
  createTestApp,
  hostOf,
  type StaffFixture,
  type TestApp,
} from './support/app';
import { createAdminClient, createOrganization, uniquePhone } from './support/db';

// Member side of the Telegram bot (docs/ADR/0018-member-telegram-bot.md). Tashkent is UTC+5;
// 1 June 2027 is a Tuesday. Fixed dates lie in the future of the real clock.
const JUNE_1_NOON = '2027-06-01T07:00:00Z';
const SECRET = 'dev-telegram-webhook-secret';
// Mini App launch data is signed with the bot's token (sign-in is off without one).
const BOT_TOKEN = '123456:test-bot-token';
process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;

/** Launch data as Telegram signs it: an HMAC keyed by HMAC("WebAppData", token). */
function launchData(fields: Record<string, string>, token = BOT_TOKEN): string {
  const params = new URLSearchParams(fields);
  const check = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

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
    expect(
      menu?.keyboard?.flat().map((button) => ('data' in button ? button.data : button.webApp)),
    ).toEqual([
      `https://${orgA.slug}-my.localhost/telegram`,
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

  describe('inside Telegram', () => {
    const http = () => request(t.app.getHttpServer());
    const signIn = (organization: Organization, initData: string) =>
      http()
        .post('/api/v1/auth/telegram')
        .set('Host', hostOf(organization))
        .set('x-gatefit-client', 'member')
        .send({ initData });
    const opened = (chatId: number, secondsAgo = 5) =>
      launchData({
        auth_date: String(Math.floor(new Date(JUNE_1_NOON).getTime() / 1000) - secondsAgo),
        query_id: 'AAE',
        user: JSON.stringify({ id: chatId, first_name: 'Ali', language_code: 'en' }),
      });

    it('signs the member in from the bot, where the QR code is', async () => {
      const chatId = newChat();
      await share(chatId, phone);
      t.telegram.take(chatId);

      const response = await signIn(orgA, opened(chatId)).expect(204);
      const me = await http()
        .get('/api/v1/me/member')
        .set('Host', hostOf(orgA))
        .set('x-gatefit-client', 'member')
        .set('Cookie', cookiesFrom(response))
        .expect(200);
      expect(me.body).toMatchObject({ id: memberA.id, phone });
      // The member's own QR code, as in the member app.
      await http()
        .get('/api/v1/me/qr')
        .set('Host', hostOf(orgA))
        .set('x-gatefit-client', 'member')
        .set('Cookie', cookiesFrom(response))
        .expect(200);
      await say(chatId, '/stop');
      t.telegram.take(chatId);
    });

    it('refuses forged, stale, foreign or unlinked launch data', async () => {
      const chatId = newChat();
      await share(chatId, phone);
      t.telegram.take(chatId);
      const refused = async (initData: string, organization = orgA) => {
        const response = await signIn(organization, initData).expect(401);
        expect(response.body).toMatchObject({ code: 'TELEGRAM_SIGN_IN_FAILED' });
      };
      const user = JSON.stringify({ id: chatId });
      const now = String(Math.floor(new Date(JUNE_1_NOON).getTime() / 1000));
      await refused(launchData({ auth_date: now, user }, '654321:another-bot'));
      await refused(opened(chatId).replace(/hash=[0-9a-f]{2}/, 'hash=00'));
      await refused(opened(chatId, 2 * 60 * 60));
      await refused(opened(newChat()));
      // Linked in Alfagym and Betagym only.
      await refused(opened(chatId), orgStart);
      await say(chatId, '/stop');
      t.telegram.take(chatId);
      await refused(opened(chatId));
    });

    it('sends the sign-in code by Telegram to a linked member, by SMS to others', async () => {
      const chatId = newChat();
      await share(chatId, phone);
      t.telegram.take(chatId);
      t.sms.sent.length = 0;
      await http()
        .post('/api/v1/auth/otp/request')
        .set('Host', hostOf(orgA))
        .send({ phone })
        .expect(204);
      const [message] = t.telegram.take(chatId);
      const code = message?.text.match(/<b>(\d{6})<\/b>/)?.[1];
      expect(code).toBeDefined();
      expect(message?.text).toContain('Gatefit sign-in code');
      expect(t.sms.sent.filter((sms) => sms.to === phone)).toEqual([]);
      await http()
        .post('/api/v1/auth/otp/verify')
        .set('Host', hostOf(orgA))
        .set('x-gatefit-client', 'member')
        .send({ phone, code })
        .expect(204);

      // Without a link (earlier tests left other chats linked) the code goes by SMS again.
      await say(chatId, '/stop');
      t.telegram.take(chatId);
      await admin.telegramMemberLink.updateMany({
        where: { phone, revokedAt: null },
        data: { revokedAt: new Date(JUNE_1_NOON) },
      });
      await http()
        .post('/api/v1/auth/otp/request')
        .set('Host', hostOf(orgA))
        .send({ phone })
        .expect(204);
      expect(t.sms.lastCode(phone)).toMatch(/^\d{6}$/);
      expect(t.telegram.take(chatId)).toEqual([]);
    });
  });

  describe('reminders and receipts', () => {
    /** Logs a reminder to member A and waits until the queue has sent it. */
    const remind = async (key: string) => {
      const sent = await t.app.get(TenantDb).run(orgA.id, (tx) =>
        t.app.get(NotificationsService).send(tx, orgA.id, {
          kind: 'expiry_reminder',
          template: 'expiry_reminder',
          memberId: memberA.id,
          to: phone,
          values: () => ({ name: 'Ali <&>', plan: 'Monthly', date: '30.06.2026', days: '3' }),
          dedupeKey: `test:${key}`,
        }),
      );
      for (let i = 0; i < 100; i += 1) {
        const row = await admin.notification.findUniqueOrThrow({ where: { id: sent.id } });
        if (row.status === 'sent') {
          return row;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('The reminder was not sent');
    };
    const smsTo = () => t.sms.sent.filter((sms) => sms.to === phone);

    beforeEach(() => {
      t.sms.sent.length = 0;
      t.telegram.failNext = 0;
    });

    it('go to the linked chat instead of SMS, and by SMS when Telegram refuses', async () => {
      // Earlier tests may have left other chats linked to the phone.
      await admin.telegramMemberLink.updateMany({
        where: { phone, revokedAt: null },
        data: { revokedAt: new Date(JUNE_1_NOON) },
      });
      const chatId = newChat();
      await share(chatId, phone);
      t.telegram.take(chatId);

      const byTelegram = await remind('telegram');
      expect(byTelegram.channel).toBe('telegram');
      const [message] = t.telegram.take(chatId);
      expect(message?.text).toContain('Ali &lt;&amp;&gt;');
      expect(message?.text).toContain('Monthly');
      expect(smsTo()).toEqual([]);

      t.telegram.failNext = 1;
      const fallback = await remind('fallback');
      expect(fallback.channel).toBe('sms');
      expect(smsTo()).toHaveLength(1);
      expect(t.telegram.take(chatId)).toEqual([]);

      // Unlinked since: SMS.
      await say(chatId, '/stop');
      t.telegram.take(chatId);
      const unlinked = await remind('unlinked');
      expect(unlinked.channel).toBe('sms');
      expect(smsTo()).toHaveLength(2);
    });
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
