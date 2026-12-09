import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock } from '../../common/clock/clock';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import type { Env } from '../../config/env';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type BotMember, MembersService } from '../members/members.service';
import { type MemberLinkRow, TelegramMemberLinksService } from './telegram-member-links.service';

/** How long Mini App launch data stays usable: the member opens the app from the bot. */
export const MINI_APP_MAX_AGE_SECONDS = 60 * 60;

/** A member's active Telegram link, checked: module on, member still there, same phone. */
export interface LinkedMember {
  link: MemberLinkRow;
  member: BotMember;
}

/**
 * What other modules may know about members' Telegram links (docs/ADR/0018-member-telegram-
 * bot.md): the member behind a chat, for Mini App sign-in and sign-in codes. Works inside
 * the current organization under RLS.
 */
@Injectable()
export class TelegramMemberAccessService {
  private readonly botToken: string | undefined;

  constructor(
    private readonly links: TelegramMemberLinksService,
    private readonly members: MembersService,
    private readonly entitlements: EntitlementsService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.botToken = config.get('TELEGRAM_BOT_TOKEN', { infer: true });
  }

  /** The member linked to the chat here; null when there is none or the link no longer holds. */
  async linkedMember(
    tx: TenantTransaction,
    organizationId: string,
    chatId: bigint,
  ): Promise<LinkedMember | null> {
    const link = await this.links.findByChat(tx, chatId);
    if (!link || !(await this.hasModule(tx, organizationId))) {
      return null;
    }
    const member = await this.members.findForBot(tx, link.memberId);
    return member?.phone === link.phone ? { link, member } : null;
  }

  /** The linked chat of the member with this phone here, for a sign-in code; or null. */
  async chatOfPhone(
    tx: TenantTransaction,
    organizationId: string,
    phone: string,
  ): Promise<{ chatId: bigint; locale: string } | null> {
    const link = await this.links.findByPhone(tx, phone);
    if (!link) {
      return null;
    }
    const linked = await this.linkedMember(tx, organizationId, link.chatId);
    return linked ? { chatId: link.chatId, locale: link.locale } : null;
  }

  async hasModule(tx: TenantTransaction, organizationId: string): Promise<boolean> {
    const entitlements = await this.entitlements.forOrganization(tx, organizationId);
    return entitlements?.modules.includes('member_telegram') ?? false;
  }

  /**
   * The Telegram user id from Mini App launch data, once its signature (keyed by the bot
   * token, as Telegram documents) and age check out; null otherwise.
   */
  verifyLaunchData(initData: string): bigint | null {
    if (!this.botToken) {
      return null;
    }
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash || !/^[0-9a-f]{64}$/.test(hash)) {
      return null;
    }
    params.delete('hash');
    const checkString = [...params.entries()]
      .map(([key, value]) => `${key}=${value}`)
      .sort()
      .join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(this.botToken).digest();
    const expected = createHmac('sha256', secret).update(checkString).digest();
    if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) {
      return null;
    }
    const authDate = Number(params.get('auth_date'));
    const age = this.clock.now().getTime() / 1000 - authDate;
    if (!Number.isFinite(authDate) || age > MINI_APP_MAX_AGE_SECONDS || age < -60) {
      return null;
    }
    try {
      const user = JSON.parse(params.get('user') ?? '') as { id?: unknown };
      return typeof user.id === 'number' && Number.isSafeInteger(user.id) ? BigInt(user.id) : null;
    } catch {
      return null;
    }
  }
}
