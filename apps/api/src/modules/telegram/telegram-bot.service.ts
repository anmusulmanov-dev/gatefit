import type { Permission } from '@gatefit/shared';
import { localDate } from '@gatefit/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import { AppException } from '../../common/errors/app.exception';
import { canSeeLocation, type StaffCaller, staffCallerOf } from '../../common/http/staff-request';
import { PrismaService, type TenantTransaction } from '../../common/prisma/prisma.service';
import {
  type InlineKeyboard,
  TELEGRAM_PROVIDER,
  type TelegramProvider,
} from '../../common/telegram/telegram.provider';
import { TenantDb } from '../../common/tenancy/tenant-db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { MoneyReportsService } from '../reports/money-reports.service';
import { ReportsService } from '../reports/reports.service';
import { StaffAccessService } from '../staff/staff-access.service';
import { type TelegramContact, TelegramMemberBotService } from './telegram-member-bot.service';
import { OrganizationService } from '../tenancy/organization.service';
import { type LinkRow, hashCode, localeOf, TelegramLinksService } from './telegram-links.service';
import {
  attendanceText,
  BotTexts,
  cashText,
  debtsText,
  escapeHtml,
  plansText,
} from './telegram-texts';

export const REPORTS = ['attendance', 'plans', 'cash', 'debts'] as const;
export type BotReport = (typeof REPORTS)[number];

/** The permission each report needs, as its panel endpoint does. */
const REPORT_PERMISSION: Record<BotReport, Permission> = {
  attendance: 'reports.daily',
  plans: 'reports.financial',
  cash: 'reports.financial',
  debts: 'reports.financial',
};

/** The parts of a Telegram update the bot reads; everything else is ignored. */
export interface TelegramUpdate {
  message?: {
    chat: { id: number; type: string };
    from?: TelegramUser;
    text?: string;
    contact?: TelegramContact;
  };
  callback_query?: {
    id: string;
    data?: string;
    from?: TelegramUser;
    message?: { chat: { id: number; type: string } };
  };
}

interface TelegramUser {
  id?: number;
  /** The language of the user's Telegram app: speaks to a chat not linked yet. */
  language_code?: string;
}

interface Reply {
  text: string;
  keyboard?: InlineKeyboard;
}

/** A linked chat, ready to answer: the link, the staff member as a caller, their location. */
interface Session {
  link: LinkRow;
  caller: StaffCaller;
  texts: BotTexts;
  location: { id: string; name: string; timezone: string } | null;
  locations: { id: string; name: string }[];
}

class BotRefusal extends Error {
  constructor(readonly reply: (texts: BotTexts) => string) {
    super('refused');
  }
}

/**
 * The owner bot (docs/ADR/0017-telegram-bot.md). A chat is linked to one staff member of one
 * organization; every request is answered inside that organization under RLS, with the staff
 * member's current permissions and locations and the organization's current tariff.
 */
@Injectable()
export class TelegramBotService {
  private readonly logger = new Logger(TelegramBotService.name);

  constructor(
    @Inject(TELEGRAM_PROVIDER) private readonly telegram: TelegramProvider,
    private readonly prisma: PrismaService,
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
    private readonly links: TelegramLinksService,
    private readonly staffAccess: StaffAccessService,
    private readonly organizations: OrganizationService,
    private readonly entitlements: EntitlementsService,
    private readonly reports: ReportsService,
    private readonly moneyReports: MoneyReportsService,
    private readonly memberBot: TelegramMemberBotService,
  ) {}

  /** Handles one update. Never throws: Telegram would only send it again. */
  async handle(update: TelegramUpdate): Promise<void> {
    try {
      if (update.callback_query) {
        const query = update.callback_query;
        await this.telegram.answerCallback(query.id).catch(() => undefined);
        const chat = query.message?.chat;
        if (chat?.type === 'private' && query.data) {
          await this.onButton(BigInt(chat.id), query.data, strangerTexts(query.from));
        }
      } else if (update.message?.chat.type === 'private') {
        const message = update.message;
        const chatId = BigInt(message.chat.id);
        const stranger = strangerTexts(message.from);
        if (message.contact) {
          await this.onContact(chatId, message.contact, message.from?.id, stranger);
        } else if (message.text) {
          await this.onText(chatId, message.text.trim(), stranger);
        }
      }
    } catch (error) {
      this.logger.error(`Update failed: ${(error as Error).message}`);
    }
  }

  // --- incoming ---

  private async onText(chatId: bigint, text: string, stranger: BotTexts): Promise<void> {
    const [command = '', argument] = text.split(/\s+/, 2);
    if (command === '/start' && argument) {
      return this.onStartCode(chatId, argument, stranger);
    }
    const organizationId = await this.organizationOfChat(chatId);
    if (command === '/stop') {
      return organizationId
        ? this.onStop(chatId, stranger)
        : this.memberBot.onStop(chatId, stranger);
    }
    if (!organizationId) {
      // A member's chat, or one linked to nobody yet.
      return (await this.memberBot.isLinked(chatId))
        ? this.memberBot.onText(chatId, stranger)
        : this.memberBot.sendHelp(chatId, stranger);
    }
    await this.reply(chatId, organizationId, (session) => this.menu(session));
  }

  /** A shared phone number: links a member's chat. A staff chat stays a staff chat. */
  private async onContact(
    chatId: bigint,
    contact: TelegramContact,
    fromId: number | undefined,
    stranger: BotTexts,
  ): Promise<void> {
    if (await this.organizationOfChat(chatId)) {
      return this.send(chatId, { text: stranger.t.member.staffChat });
    }
    await this.memberBot.onContact(chatId, contact, fromId, stranger);
  }

  private async onStartCode(chatId: bigint, code: string, stranger: BotTexts): Promise<void> {
    // A chat is either a staff member's or a member's, never both.
    if ((await this.organizationOfChat(chatId)) || (await this.memberBot.isLinked(chatId))) {
      return this.send(chatId, { text: stranger.t.alreadyLinked });
    }
    const codeHash = hashCode(code);
    const [row] = await this.prisma.$queryRaw<{ organization_id: string }[]>`
      SELECT organization_id FROM telegram_organization_of_code(${codeHash}, ${this.clock.now()})`;
    if (!row) {
      return this.send(chatId, { text: stranger.t.codeInvalid });
    }
    const replies = await this.tenantDb.run(row.organization_id, async (tx) => {
      const link = await this.links.claimCode(tx, codeHash, chatId);
      if (!link) {
        return [{ text: stranger.t.codeInvalid }];
      }
      const organization = await this.organizations.get(tx, row.organization_id);
      const texts = new BotTexts(localeOf(link.locale));
      const greeting = {
        text: texts.fill(texts.t.linked, { organization: escapeHtml(organization.name) }),
      };
      const session = await this.sessionOf(tx, row.organization_id, link).catch(
        (error: unknown) => {
          if (error instanceof BotRefusal) return null;
          throw error;
        },
      );
      return session ? [greeting, this.menu(session)] : [greeting];
    });
    for (const reply of replies) {
      await this.send(chatId, reply);
    }
  }

  private async onStop(chatId: bigint, stranger: BotTexts): Promise<void> {
    const organizationId = await this.organizationOfChat(chatId);
    let locale: string = stranger.locale;
    if (organizationId) {
      await this.tenantDb.run(organizationId, async (tx) => {
        const link = await this.links.findByChat(tx, chatId);
        if (link) {
          locale = link.locale;
          await this.links.revoke(tx, link.id);
        }
      });
    }
    await this.send(chatId, { text: new BotTexts(localeOf(locale)).t.unlinked });
  }

  private async onButton(chatId: bigint, data: string, stranger: BotTexts): Promise<void> {
    const organizationId = await this.organizationOfChat(chatId);
    if (!organizationId) {
      return data.startsWith('m:')
        ? this.memberBot.onButton(chatId, data, stranger)
        : this.onText(chatId, '', stranger);
    }
    const [action = '', value] = data.split(':', 2);
    switch (action) {
      case 'r': {
        const reports = value === 'all' ? [...REPORTS] : REPORTS.filter((r) => r === value);
        for (const report of reports) {
          await this.reply(chatId, organizationId, (session, tx) =>
            this.report(tx, session, report, reports.length > 1),
          );
        }
        return;
      }
      case 'loc':
        return this.reply(chatId, organizationId, async (session, tx) => {
          if (!value) {
            return {
              text: session.texts.t.chooseLocation,
              keyboard: session.locations.map((location) => [
                { text: location.name, data: `loc:${location.id}` },
              ]),
            };
          }
          if (session.locations.some((location) => location.id === value)) {
            await this.links.setLocation(tx, session.link.id, value);
            return this.menu(
              await this.sessionOf(tx, organizationId, { ...session.link, locationId: value }),
            );
          }
          return this.menu(session);
        });
      case 'dg':
        return this.reply(chatId, organizationId, async (session, tx) => {
          const enabled = !session.link.digestEnabled;
          await this.links.setDigest(tx, session.link.id, enabled);
          const texts = session.texts;
          const notice = enabled
            ? texts.fill(texts.t.digestOn, { hour: pad(session.link.digestHour) })
            : texts.t.digestOff;
          const menu = this.menu({ ...session, link: { ...session.link, digestEnabled: enabled } });
          return { text: `${notice}\n\n${menu.text}`, keyboard: menu.keyboard };
        });
      default:
        return this.reply(chatId, organizationId, (session) => this.menu(session));
    }
  }

  // --- the daily digest ---

  /**
   * Sends the digest of every link in the organization whose hour has come and that has not
   * had today's yet. Each link is claimed for the day before sending, so a repeated run
   * sends nothing twice (a send that fails is not retried that day). Returns digests sent.
   */
  async sendDigests(organizationId: string, now: Date = this.clock.now()): Promise<number> {
    const links = await this.tenantDb.run(organizationId, (tx) => this.links.withDigest(tx));
    let sent = 0;
    for (const link of links) {
      if (link.chatId === null) continue;
      try {
        const replies = await this.tenantDb.run(organizationId, async (tx) => {
          const session = await this.sessionOf(tx, organizationId, link);
          if (!session.location) return [];
          const today = localDate(now, session.location.timezone);
          const hour = Number(
            new Intl.DateTimeFormat('en-GB', {
              hour: '2-digit',
              hourCycle: 'h23',
              timeZone: session.location.timezone,
            }).format(now),
          );
          if (hour < link.digestHour || !(await this.links.claimDigest(tx, link.id, today))) {
            return [];
          }
          const title = {
            text: session.texts.fill(session.texts.t.digestTitle, {
              date: session.texts.date(today),
            }),
          };
          const reports: Reply[] = [title];
          for (const report of REPORTS) {
            reports.push(await this.report(tx, session, report, true));
          }
          return reports;
        });
        for (const reply of replies) {
          await this.send(link.chatId, reply);
        }
        if (replies.length > 0) sent += 1;
      } catch (error) {
        if (!(error instanceof BotRefusal)) {
          this.logger.error(`Digest of link ${link.id} failed: ${(error as Error).message}`);
        }
      }
    }
    return sent;
  }

  // --- building replies ---

  /** Runs `build` for the chat's link inside its organization and sends what it returns. */
  private async reply(
    chatId: bigint,
    organizationId: string,
    build: (session: Session, tx: TenantTransaction) => Promise<Reply> | Reply,
  ): Promise<void> {
    let locale = 'uz';
    const reply = await this.tenantDb.run(organizationId, async (tx) => {
      const link = await this.links.findByChat(tx, chatId);
      if (!link) {
        return { text: new BotTexts('uz').t.help };
      }
      locale = link.locale;
      try {
        return await build(await this.sessionOf(tx, organizationId, link), tx);
      } catch (error) {
        if (error instanceof BotRefusal) {
          return { text: error.reply(new BotTexts(localeOf(locale))) };
        }
        throw error;
      }
    });
    await this.send(chatId, reply);
  }

  private async sessionOf(
    tx: TenantTransaction,
    organizationId: string,
    link: LinkRow,
  ): Promise<Session> {
    const staff = await this.staffAccess.loadByStaffId(tx, link.staffId);
    if (!staff) {
      // Dismissed or blocked staff lose the bot along with the panel.
      await this.links.revoke(tx, link.id);
      throw new BotRefusal((texts) => texts.t.staffInactive);
    }
    try {
      await this.entitlements.assertModule(tx, organizationId, 'reports_extended');
    } catch {
      throw new BotRefusal((texts) => texts.t.notInPlan);
    }
    const caller = staffCallerOf(organizationId, staff.userId, staff);
    if (!caller.permissions.has('reports.daily')) {
      throw new BotRefusal((texts) => texts.t.noAccess);
    }
    const locations = (await this.organizations.listLocations(tx, false))
      .filter((location) => canSeeLocation(caller, location.id))
      .map(({ id, name, timezone }) => ({ id, name, timezone }));
    const location =
      locations.find((candidate) => candidate.id === link.locationId) ?? locations[0] ?? null;
    return { link, caller, texts: new BotTexts(localeOf(link.locale)), location, locations };
  }

  private menu(session: Session): Reply {
    const { texts, link } = session;
    const b = texts.t.buttons;
    if (!session.location) {
      return { text: texts.t.noLocation };
    }
    const keyboard: InlineKeyboard = [
      [
        { text: b.attendance, data: 'r:attendance' },
        { text: b.plans, data: 'r:plans' },
      ],
      [
        { text: b.cash, data: 'r:cash' },
        { text: b.debts, data: 'r:debts' },
      ],
      [{ text: b.all, data: 'r:all' }],
    ];
    if (session.locations.length > 1) {
      keyboard.push([
        { text: texts.fill(b.location, { name: session.location.name }), data: 'loc' },
      ]);
    }
    keyboard.push([
      {
        text: link.digestEnabled
          ? texts.fill(b.digestOn, { hour: pad(link.digestHour) })
          : b.digestOff,
        data: 'dg',
      },
    ]);
    return {
      text: texts.fill(texts.t.menu, { location: escapeHtml(session.location.name) }),
      keyboard,
    };
  }

  /** One report for the session's location; a refusal becomes a line of text. */
  private async report(
    tx: TenantTransaction,
    session: Session,
    report: BotReport,
    quiet: boolean,
  ): Promise<Reply> {
    const { texts, caller, location } = session;
    if (!location) {
      return { text: texts.t.noLocation };
    }
    if (!caller.permissions.has(REPORT_PERMISSION[report])) {
      return { text: `${texts.t.buttons[report]}: ${texts.t.noAccess}` };
    }
    const menuButton = quiet ? undefined : [[{ text: texts.t.buttons.menu, data: 'menu' }]];
    try {
      const locationId = location.id;
      switch (report) {
        case 'attendance':
          return {
            text: attendanceText(
              texts,
              await this.reports.attendanceDay(tx, caller, { locationId }),
            ),
            keyboard: menuButton,
          };
        case 'plans':
          return {
            text: plansText(texts, await this.moneyReports.plans(tx, caller, { locationId })),
            keyboard: menuButton,
          };
        case 'cash': {
          const today = localDate(this.clock.now(), location.timezone);
          const [day, month] = await Promise.all([
            this.moneyReports.cash(tx, caller, { locationId, from: today, to: today }),
            this.moneyReports.cash(tx, caller, { locationId }),
          ]);
          return { text: cashText(texts, day, month), keyboard: menuButton };
        }
        case 'debts':
          return {
            text: debtsText(texts, await this.moneyReports.debts(tx, caller, { locationId })),
            keyboard: menuButton,
          };
      }
    } catch (error) {
      if (error instanceof AppException) {
        return { text: `${texts.t.buttons[report]}: ${texts.t.noAccess}` };
      }
      throw error;
    }
  }

  // --- plumbing ---

  private async organizationOfChat(chatId: bigint): Promise<string | null> {
    const [row] = await this.prisma.$queryRaw<{ organization_id: string }[]>`
      SELECT organization_id FROM telegram_organization_of_chat(${chatId})`;
    return row?.organization_id ?? null;
  }

  private async send(chatId: bigint, reply: Reply): Promise<void> {
    await this.telegram.sendMessage(chatId.toString(), reply.text, reply.keyboard);
  }
}

/** Texts for a chat not linked yet: in the language of the user's Telegram app. */
function strangerTexts(user: TelegramUser | undefined): BotTexts {
  return new BotTexts(localeOf(user?.language_code?.slice(0, 2) ?? 'uz'));
}

function pad(hour: number): string {
  return hour.toString().padStart(2, '0');
}
