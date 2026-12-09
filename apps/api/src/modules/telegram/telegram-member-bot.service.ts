import { Inject, Injectable } from '@nestjs/common';
import { PrismaService, type TenantTransaction } from '../../common/prisma/prisma.service';
import {
  type InlineKeyboard,
  type ReplyOptions,
  TELEGRAM_PROVIDER,
  type TelegramProvider,
} from '../../common/telegram/telegram.provider';
import { TenantDb } from '../../common/tenancy/tenant-db.service';
import { AccessService } from '../access/access.service';
import { InvoicesService } from '../billing/invoices.service';
import { PaymentsService } from '../billing/payments.service';
import { type BotMember, MembersService } from '../members/members.service';
import { MembershipsService } from '../plans/memberships.service';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';
import { OrganizationService } from '../tenancy/organization.service';
import { localeOf } from './telegram-links.service';
import { TelegramMemberAccessService } from './telegram-member-access.service';
import { type MemberLinkRow, TelegramMemberLinksService } from './telegram-member-links.service';
import { membershipText, paymentsText, purchasesText, visitsText } from './telegram-member-texts';
import { BotTexts, escapeHtml } from './telegram-texts';

/** How many payments, purchases and visits a bot message lists. */
const RECENT = 5;
const MEMBERSHIPS = 20;

export const MEMBER_VIEWS = ['ms', 'v', 'p', 's'] as const;
type MemberView = (typeof MEMBER_VIEWS)[number];

/** A contact a user shared with the bot. */
export interface TelegramContact {
  phone_number: string;
  /** The Telegram user the number belongs to; absent for a contact typed in by hand. */
  user_id?: number;
}

interface Reply {
  text: string;
  keyboard?: InlineKeyboard;
  options?: ReplyOptions;
}

interface Gym {
  organizationId: string;
  name: string;
  selected: boolean;
}

/** A member's chat, ready to answer: the selected gym, the link and the member there. */
interface MemberSession {
  gym: Gym;
  gyms: Gym[];
  link: MemberLinkRow;
  member: BotMember;
  texts: BotTexts;
  /** The gym's member app inside Telegram, where the QR code is. */
  miniAppUrl: string;
}

/** Telegram sends numbers with or without a +; members are stored in E.164. */
export function normalizePhone(value: string): string {
  return `+${value.replace(/\D/g, '')}`;
}

/**
 * The member side of the Gatefit bot (docs/ADR/0018-member-telegram-bot.md). A member links
 * a chat by sharing their own phone number, which Telegram confirms; the chat is then linked
 * in every gym where that number is a member and the tariff includes `member_telegram`.
 * Every answer is built inside the selected gym under RLS and checks again that the member
 * is still there with the same phone.
 */
@Injectable()
export class TelegramMemberBotService {
  private readonly baseDomain: string;

  constructor(
    @Inject(TELEGRAM_PROVIDER) private readonly telegram: TelegramProvider,
    private readonly prisma: PrismaService,
    private readonly tenantDb: TenantDb,
    private readonly links: TelegramMemberLinksService,
    private readonly members: MembersService,
    private readonly memberships: MembershipsService,
    private readonly payments: PaymentsService,
    private readonly invoices: InvoicesService,
    private readonly access: AccessService,
    private readonly organizations: OrganizationService,
    private readonly telegramMembers: TelegramMemberAccessService,
    config: ConfigService<Env, true>,
  ) {
    this.baseDomain = config.get('APP_BASE_DOMAIN', { infer: true });
  }

  /** True when the chat is linked as a member in some gym. */
  async isLinked(chatId: bigint): Promise<boolean> {
    return (await this.gymsOf(chatId)).length > 0;
  }

  /** The greeting for a chat linked to nobody, with the button that shares the phone. */
  async sendHelp(chatId: bigint, texts: BotTexts): Promise<void> {
    await this.send(chatId, { text: texts.t.help, options: this.shareButton(texts) });
  }

  async onContact(
    chatId: bigint,
    contact: TelegramContact,
    fromId: number | undefined,
    stranger: BotTexts,
  ): Promise<void> {
    // Only the sender's own number, which Telegram has confirmed, links anything: a contact
    // forwarded or typed in carries someone else's user id or none.
    if (fromId === undefined || contact.user_id !== fromId) {
      return this.send(chatId, {
        text: stranger.t.member.shareOwn,
        options: this.shareButton(stranger),
      });
    }
    const phone = normalizePhone(contact.phone_number);
    const organizations = await this.prisma.$queryRaw<{ organization_id: string }[]>`
      SELECT organization_id FROM telegram_member_organizations_by_phone(${phone})`;
    const outcomes: ('linked' | 'no_module' | 'no_member')[] = [];
    for (const { organization_id: organizationId } of organizations) {
      outcomes.push(
        await this.tenantDb.run(organizationId, async (tx) => {
          if (!(await this.hasModule(tx, organizationId))) {
            return 'no_module';
          }
          const member = await this.members.findByPhone(tx, phone);
          if (!member) {
            return 'no_member';
          }
          await this.links.upsert(tx, {
            organizationId,
            memberId: member.id,
            chatId,
            phone,
            locale: stranger.locale,
          });
          return 'linked';
        }),
      );
    }
    const withoutModule = outcomes.includes('no_module');
    if (!outcomes.includes('linked')) {
      return this.send(chatId, {
        text: withoutModule ? stranger.t.member.notInPlan : stranger.t.member.notFound,
        options: { removeKeyboard: true },
      });
    }
    const gyms = await this.gymsOf(chatId);
    await this.send(chatId, {
      text: stranger.fill(stranger.t.member.linked, {
        gyms: gyms.map((gym) => escapeHtml(gym.name)).join(', '),
      }),
      options: { removeKeyboard: true },
    });
    await this.answer(chatId, stranger, (session) => [this.menu(session)]);
  }

  /** Any text from a member's chat: the menu. */
  async onText(chatId: bigint, stranger: BotTexts): Promise<void> {
    await this.answer(chatId, stranger, (session) => [this.menu(session)]);
  }

  /** Ends the chat's links in every gym. */
  async onStop(chatId: bigint, stranger: BotTexts): Promise<void> {
    let locale: string = stranger.locale;
    for (const gym of await this.gymsOf(chatId)) {
      await this.tenantDb.run(gym.organizationId, async (tx) => {
        const link = await this.links.findByChat(tx, chatId);
        if (link?.selected) locale = link.locale;
        await this.links.revokeChat(tx, chatId);
      });
    }
    const texts = new BotTexts(localeOf(locale));
    await this.send(chatId, { text: texts.t.member.unlinked, options: this.shareButton(texts) });
  }

  /** A member button: `m:<view>`, `m:all`, `m:gym`, `m:g:<organization id>` or `m:menu`. */
  async onButton(chatId: bigint, data: string, stranger: BotTexts): Promise<void> {
    const [, action = '', value] = data.split(':', 3);
    if (action === 'g' && value) {
      const gyms = await this.gymsOf(chatId);
      if (gyms.some((gym) => gym.organizationId === value)) {
        await this.select(chatId, gyms, value);
      }
      return this.answer(chatId, stranger, (session) => [this.menu(session)]);
    }
    if (action === 'gym') {
      return this.answer(chatId, stranger, (session) => [
        {
          text: session.texts.t.member.chooseGym,
          keyboard: session.gyms.map((gym) => [
            { text: gym.name, data: `m:g:${gym.organizationId}` },
          ]),
        },
      ]);
    }
    const views: MemberView[] =
      action === 'all' ? [...MEMBER_VIEWS] : MEMBER_VIEWS.filter((view) => view === action);
    if (views.length === 0) {
      return this.answer(chatId, stranger, (session) => [this.menu(session)]);
    }
    await this.answer(chatId, stranger, async (session, tx) => {
      const replies: Reply[] = [];
      for (const view of views) {
        replies.push({ text: await this.view(tx, session, view) });
      }
      const last = replies.at(-1);
      if (last) {
        last.keyboard = [[{ text: session.texts.t.member.buttons.menu, data: 'm:menu' }]];
      }
      return replies;
    });
  }

  // --- building replies ---

  /** Runs `build` inside the chat's selected gym and sends what it returns. */
  private async answer(
    chatId: bigint,
    stranger: BotTexts,
    build: (session: MemberSession, tx: TenantTransaction) => Promise<Reply[]> | Reply[],
  ): Promise<void> {
    const gyms = await this.gymsOf(chatId);
    let gym = gyms.find((candidate) => candidate.selected);
    if (!gym) {
      gym = gyms[0];
      if (!gym) {
        return this.sendHelp(chatId, stranger);
      }
      await this.select(chatId, gyms, gym.organizationId);
      gym = { ...gym, selected: true };
    }
    const current = gym;
    const replies = await this.tenantDb.run(current.organizationId, async (tx) => {
      const link = await this.links.findByChat(tx, chatId);
      if (!link) {
        return [{ text: stranger.t.help, options: this.shareButton(stranger) }];
      }
      const texts = new BotTexts(localeOf(link.locale));
      if (!(await this.hasModule(tx, current.organizationId))) {
        return [{ text: texts.t.member.notInPlan }];
      }
      const member = await this.members.findForBot(tx, link.memberId);
      if (member?.phone !== link.phone) {
        // Archived, or the gym changed the number: the person in this chat may no longer be
        // the member, so the link ends until the right number is shared again.
        await this.links.revoke(tx, link.id);
        return [{ text: texts.t.member.phoneChanged, options: this.shareButton(texts) }];
      }
      const { slug } = await this.organizations.get(tx, current.organizationId);
      const miniAppUrl = `https://${slug}-my.${this.baseDomain}/telegram`;
      return build({ gym: current, gyms, link, member, texts, miniAppUrl }, tx);
    });
    for (const reply of replies) {
      await this.send(chatId, reply);
    }
  }

  private menu(session: MemberSession): Reply {
    const { texts, member } = session;
    const b = texts.t.member.buttons;
    const keyboard: InlineKeyboard = [
      [{ text: b.qr, webApp: session.miniAppUrl }],
      [
        { text: b.membership, data: 'm:ms' },
        { text: b.visits, data: 'm:v' },
      ],
      [
        { text: b.payments, data: 'm:p' },
        { text: b.purchases, data: 'm:s' },
      ],
      [{ text: b.all, data: 'm:all' }],
    ];
    if (session.gyms.length > 1) {
      keyboard.push([{ text: texts.fill(b.gym, { name: session.gym.name }), data: 'm:gym' }]);
    }
    return {
      text: texts.fill(texts.t.member.menu, {
        gym: escapeHtml(session.gym.name),
        name: escapeHtml(`${member.firstName} ${member.lastName}`),
      }),
      keyboard,
    };
  }

  private async view(tx: TenantTransaction, session: MemberSession, view: MemberView) {
    const { texts, member } = session;
    const timezone = member.homeLocation.timezone;
    switch (view) {
      case 'ms': {
        const [memberships, visits] = await Promise.all([
          this.memberships.listOfMember(tx, member.id, { limit: MEMBERSHIPS }),
          this.access.memberVisits(tx, member.id, timezone, 1),
        ]);
        return membershipText(texts, memberships.items, visits);
      }
      case 'v':
        return visitsText(texts, await this.access.memberVisits(tx, member.id, timezone, RECENT));
      case 'p':
        return paymentsText(
          texts,
          await this.payments.listOfMember(tx, member.id, { limit: RECENT }),
          timezone,
        );
      case 's':
        return purchasesText(
          texts,
          await this.invoices.purchasesOfMember(tx, member.id, RECENT),
          timezone,
        );
    }
  }

  // --- plumbing ---

  /** The gyms the chat is linked to as a member. */
  private async gymsOf(chatId: bigint): Promise<Gym[]> {
    const rows = await this.prisma.$queryRaw<
      { organization_id: string; name: string; selected: boolean }[]
    >`SELECT organization_id, name, selected FROM telegram_member_links_of_chat(${chatId})`;
    return rows.map((row) => ({
      organizationId: row.organization_id,
      name: row.name,
      selected: row.selected,
    }));
  }

  /** Makes one gym the chat's selected one: the others first, so one stays selected. */
  private async select(chatId: bigint, gyms: Gym[], organizationId: string): Promise<void> {
    for (const gym of gyms) {
      if (gym.organizationId !== organizationId) {
        await this.tenantDb.run(gym.organizationId, (tx) =>
          this.links.setSelected(tx, chatId, false),
        );
      }
    }
    await this.tenantDb.run(organizationId, (tx) => this.links.setSelected(tx, chatId, true));
  }

  private hasModule(tx: TenantTransaction, organizationId: string): Promise<boolean> {
    return this.telegramMembers.hasModule(tx, organizationId);
  }

  private shareButton(texts: BotTexts): ReplyOptions {
    return { requestContact: texts.t.member.shareButton };
  }

  private async send(chatId: bigint, reply: Reply): Promise<void> {
    await this.telegram.sendMessage(chatId.toString(), reply.text, reply.keyboard, reply.options);
  }
}
