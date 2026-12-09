import type { TelegramLinkCodeDto, TelegramLinkDto } from '@gatefit/shared';
import request from 'supertest';
import type { Location, Organization, PrismaClient } from '../src/generated/prisma/client';
import { TenantDb } from '../src/common/tenancy/tenant-db.service';
import { TelegramDigestJob } from '../src/modules/telegram/telegram-digest.job';
import {
  apiAs,
  cookiesFor,
  createPlan,
  createStaff,
  createStaffWithPermissions,
  createTestApp,
  type StaffFixture,
  type TestApp,
} from './support/app';
import { createAdminClient, createOrganization } from './support/db';

// Owner Telegram bot (docs/ADR/0017-telegram-bot.md). Tashkent is UTC+5; fixed dates lie in
// the future of the real clock so the hourly jobs never treat them as due.
const JUNE_1_NOON = '2027-06-01T07:00:00Z';
const JUNE_1_20H = '2027-06-01T15:00:00Z';
const JUNE_1_21H = '2027-06-01T16:00:00Z';
const JUNE_1_23H = '2027-06-01T18:00:00Z';
const JUNE_2_21H = '2027-06-02T16:00:00Z';
const SECRET = 'dev-telegram-webhook-secret';

let nextChat = 7_000_000_000 + Math.floor(Math.random() * 1_000_000_000);
const newChat = () => (nextChat += 1);

describe('Telegram bot (integration)', () => {
  let t: TestApp;
  let admin: PrismaClient;
  let org: Organization;
  let orgB: Organization;
  let orgStart: Organization;
  let one: Location;
  let ownerUser: StaffFixture;
  let standardPlanId: string;
  let startPlanId: string;

  const as = async (organization: Organization, staff: StaffFixture) =>
    apiAs(t, organization, await cookiesFor(t, organization, staff));
  const update = (body: object, secret: string | null = SECRET) => {
    const call = request(t.app.getHttpServer()).post('/api/v1/telegram/webhook');
    return (secret === null ? call : call.set('x-telegram-bot-api-secret-token', secret)).send(
      body,
    );
  };
  const say = (chatId: number, text: string) =>
    update({
      message: { chat: { id: chatId, type: 'private' }, from: { language_code: 'en' }, text },
    }).expect(200);
  const press = (chatId: number, data: string) =>
    update({
      callback_query: { id: 'cb', data, message: { chat: { id: chatId, type: 'private' } } },
    }).expect(200);
  const codeOf = (link: TelegramLinkCodeDto) => link.url.split('?start=')[1] ?? '';

  /** Links a new chat to the staff member; returns the chat id. */
  const link = async (organization: Organization, staff: StaffFixture, locale = 'en') => {
    const api = await as(organization, staff);
    const code = (await api.post('/telegram/link/code', { locale }).expect(201))
      .body as TelegramLinkCodeDto;
    const chatId = newChat();
    await say(chatId, `/start ${codeOf(code)}`);
    t.telegram.take(chatId);
    return chatId;
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = createAdminClient();
    standardPlanId = (await createPlan(admin, 'standard')).id;
    startPlanId = (await createPlan(admin, 'start')).id;
    org = await createOrganization(admin, 'Botgym');
    orgB = await createOrganization(admin, 'Botother');
    orgStart = await createOrganization(admin, 'Botstart');
    for (const organization of [org, orgB]) {
      await admin.organization.update({
        where: { id: organization.id },
        data: { saasPlanId: standardPlanId },
      });
    }
    await admin.organization.update({
      where: { id: orgStart.id },
      data: { saasPlanId: startPlanId },
    });
    one = await admin.location.create({
      data: { organizationId: org.id, name: 'One', timezone: 'Asia/Tashkent' },
    });
    await admin.location.create({
      data: { organizationId: orgB.id, name: 'B', timezone: 'Asia/Tashkent' },
    });
    ownerUser = await createStaff(admin, org, 'owner');
    t.clock.set(JUNE_1_NOON);
  });

  afterAll(async () => {
    await admin.$disconnect();
    await t.app.close();
  });

  it('refuses updates without the webhook secret', async () => {
    await update({ message: { chat: { id: 1, type: 'private' }, text: '/start' } }, null).expect(
      401,
    );
    await update(
      { message: { chat: { id: 1, type: 'private' }, text: '/start' } },
      'wrong-secret-value',
    ).expect(401);
  });

  it('is part of the extended reports module', async () => {
    const startOwner = await createStaff(admin, orgStart, 'owner');
    const api = await as(orgStart, startOwner);
    const response = await api.get('/telegram/link').expect(403);
    expect(response.body).toMatchObject({ code: 'MODULE_NOT_AVAILABLE' });
  });

  it('links a chat with a one-time code and answers with the menu', async () => {
    const api = await as(org, ownerUser);
    expect((await api.get('/telegram/link').expect(200)).body).toMatchObject({
      linked: false,
      botUsername: expect.any(String) as string,
    });
    const code = (await api.post('/telegram/link/code', { locale: 'en' }).expect(201))
      .body as TelegramLinkCodeDto;
    expect(code.url).toMatch(/^https:\/\/t\.me\/\w+\?start=[\w-]{22}$/);

    // The code is stored only as its hash.
    const stored = await admin.telegramLink.findFirstOrThrow({
      where: { organizationId: org.id, staffId: ownerUser.staffId },
    });
    expect(stored.codeHash).not.toContain(codeOf(code));

    const chatId = newChat();
    await say(chatId, `/start ${codeOf(code)}`);
    const [greeting, menu] = t.telegram.take(chatId);
    expect(greeting?.text).toContain('Botgym');
    expect(menu?.text).toContain('One');
    expect(
      menu?.keyboard?.flat().map((button) => ('data' in button ? button.data : button.webApp)),
    ).toEqual(
      expect.arrayContaining(['r:attendance', 'r:plans', 'r:cash', 'r:debts', 'r:all', 'dg']),
    );
    expect((await api.get('/telegram/link').expect(200)).body).toMatchObject({
      linked: true,
      locale: 'en',
      digestEnabled: false,
    });

    // A used code does not work twice, in another chat either.
    const other = newChat();
    await say(other, `/start ${codeOf(code)}`);
    expect(t.telegram.take(other)[0]?.text).toContain('expired or was already used');

    // A linked chat cannot take another account's code.
    const code2 = (await api.post('/telegram/link/code', {}).expect(201))
      .body as TelegramLinkCodeDto;
    await say(chatId, `/start ${codeOf(code2)}`);
    expect(t.telegram.take(chatId)[0]?.text).toContain('/stop');

    await api.delete('/telegram/link').expect(204);
  });

  it('refuses an expired code', async () => {
    const api = await as(org, ownerUser);
    const code = (await api.post('/telegram/link/code', {}).expect(201))
      .body as TelegramLinkCodeDto;
    t.clock.set('2027-06-01T07:16:00Z');
    const chatId = newChat();
    await say(chatId, `/start ${codeOf(code)}`);
    expect(t.telegram.take(chatId)[0]?.text).toContain('expired or was already used');
    t.clock.set(JUNE_1_NOON);
  });

  it('sends one report or all of them', async () => {
    const chatId = await link(org, ownerUser);
    await press(chatId, 'r:debts');
    const [debts] = t.telegram.take(chatId);
    expect(debts?.text).toContain('Debts · One');
    expect(debts?.text).toContain('Nobody owes anything.');

    await press(chatId, 'r:all');
    const all = t.telegram.take(chatId).map((message) => message.text);
    expect(all).toHaveLength(4);
    expect(all[0]).toContain('Attendance · One · 01.06.2027');
    expect(all[1]).toContain('Plans · One');
    expect(all[2]).toContain('Cash desk · One · 01.06.2027');
    expect(all[3]).toContain('Debts · One');
    await (await as(org, ownerUser)).delete('/telegram/link').expect(204);
    expect(t.telegram.take(chatId)[0]?.text).toContain('disconnected');
  });

  it("uses the staff member's own permissions", async () => {
    const manager = await createStaffWithPermissions(admin, org, 'Bot manager', ['reports.daily']);
    await admin.staffLocation.create({
      data: { organizationId: org.id, staffId: manager.staffId, locationId: one.id },
    });
    const chatId = await link(org, manager);
    await press(chatId, 'r:all');
    const all = t.telegram.take(chatId).map((message) => message.text);
    expect(all[0]).toContain('Attendance');
    expect(all.slice(1)).toEqual([
      'Plans: You may not see this report.',
      'Cash desk: You may not see this report.',
      'Debts: You may not see this report.',
    ]);

    // Without reports.daily the bot answers nothing.
    const cashier = await createStaffWithPermissions(admin, org, 'Bot cashier', ['reports.daily']);
    const cashierChat = await link(org, cashier);
    await admin.rolePermission.deleteMany({ where: { roleId: cashier.roleId } });
    await press(cashierChat, 'r:attendance');
    expect(t.telegram.take(cashierChat)[0]?.text).toBe('You may not see this report.');
  });

  it('stops working for dismissed staff and for a tariff without the module', async () => {
    const leaving = await createStaff(admin, org, 'owner');
    const chatId = await link(org, leaving);
    await admin.staff.update({ where: { id: leaving.staffId }, data: { status: 'inactive' } });
    await press(chatId, 'r:cash');
    expect(t.telegram.take(chatId)[0]?.text).toContain('not active');
    // The link is gone: the chat is a stranger now.
    await say(chatId, 'hello');
    expect(t.telegram.take(chatId)[0]?.text).toContain('Gatefit');

    const chat2 = await link(org, ownerUser);
    await admin.organization.update({ where: { id: org.id }, data: { saasPlanId: startPlanId } });
    try {
      await press(chat2, 'r:cash');
      expect(t.telegram.take(chat2)[0]?.text).toContain('tariff does not include');
    } finally {
      await admin.organization.update({
        where: { id: org.id },
        data: { saasPlanId: standardPlanId },
      });
    }
    await say(chat2, '/stop');
    expect(t.telegram.take(chat2)[0]?.text).toContain('disconnected');
    expect((await (await as(org, ownerUser)).get('/telegram/link').expect(200)).body).toMatchObject(
      {
        linked: false,
      },
    );
  });

  it('sends the daily digest once a day at its hour', async () => {
    const api = await as(org, ownerUser);
    const chatId = await link(org, ownerUser);
    const settings = (
      await api
        .patch('/telegram/link', { digestEnabled: true, digestHour: 21, locationId: one.id })
        .expect(200)
    ).body as TelegramLinkDto;
    expect(settings).toMatchObject({ digestEnabled: true, digestHour: 21, locationId: one.id });
    const job = t.app.get(TelegramDigestJob);

    await expect(job.run(new Date(JUNE_1_20H))).resolves.toBe(0);
    await expect(job.run(new Date(JUNE_1_21H))).resolves.toBe(1);
    const digest = t.telegram.take(chatId).map((message) => message.text);
    expect(digest).toHaveLength(5);
    expect(digest[0]).toContain('Daily digest · 01.06.2027');
    // Running again, or later the same day, sends nothing more.
    await expect(job.run(new Date(JUNE_1_21H))).resolves.toBe(0);
    await expect(job.run(new Date(JUNE_1_23H))).resolves.toBe(0);
    await expect(job.run(new Date(JUNE_2_21H))).resolves.toBe(1);
    t.telegram.take(chatId);

    // The button turns it off.
    await press(chatId, 'dg');
    expect(t.telegram.take(chatId)[0]?.text).toContain('The daily digest is off.');
    await expect(job.run(new Date('2027-06-03T16:00:00Z'))).resolves.toBe(0);
    await api.delete('/telegram/link').expect(204);
  });

  it('refuses a location the staff member does not work at', async () => {
    const api = await as(org, ownerUser);
    await link(org, ownerUser);
    const elsewhere = await admin.location.findFirstOrThrow({ where: { organizationId: orgB.id } });
    await api.patch('/telegram/link', { locationId: elsewhere.id }).expect(422);
    await api.delete('/telegram/link').expect(204);
  });

  it('keeps links apart between organizations (RLS)', async () => {
    const chatId = await link(org, ownerUser);
    const ownerB = await createStaff(admin, orgB, 'owner');
    const apiB = await as(orgB, ownerB);
    expect((await apiB.get('/telegram/link').expect(200)).body).toMatchObject({ linked: false });

    const seen = await t.app.get(TenantDb).run(orgB.id, async (tx) => ({
      all: await tx.telegramLink.count(),
      byChat: await tx.telegramLink.count({ where: { chatId: BigInt(chatId) } }),
    }));
    expect(seen).toEqual({ all: 0, byChat: 0 });
    await expect(
      t.app.get(TenantDb).run(orgB.id, (tx) =>
        tx.telegramLink.create({
          data: { organizationId: org.id, staffId: ownerUser.staffId, locale: 'uz' },
        }),
      ),
    ).rejects.toThrow();
  });
});
