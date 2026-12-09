import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import type { TenantTransaction } from '../../common/prisma/prisma.service';

export interface MemberLinkRow {
  id: string;
  memberId: string;
  chatId: bigint;
  phone: string;
  locale: string;
  selected: boolean;
}

const memberLinkSelect = {
  id: true,
  memberId: true,
  chatId: true,
  phone: true,
  locale: true,
  selected: true,
} as const;

const active = { revokedAt: null, deletedAt: null } as const;

/**
 * Owns telegram_member_links (docs/ADR/0018-member-telegram-bot.md): a member's chat in the
 * current organization. Every method works inside one organization under RLS.
 */
@Injectable()
export class TelegramMemberLinksService {
  constructor(private readonly clock: Clock) {}

  /** Links the chat to the member here, or brings an existing link up to date. */
  async upsert(
    tx: TenantTransaction,
    input: {
      organizationId: string;
      memberId: string;
      chatId: bigint;
      phone: string;
      locale: string;
    },
  ): Promise<MemberLinkRow> {
    const existing = await this.findByChat(tx, input.chatId);
    if (existing) {
      return tx.telegramMemberLink.update({
        where: { id: existing.id },
        data: { memberId: input.memberId, phone: input.phone, locale: input.locale },
        select: memberLinkSelect,
      });
    }
    return tx.telegramMemberLink.create({
      data: { ...input, linkedAt: this.clock.now() },
      select: memberLinkSelect,
    });
  }

  async findByChat(tx: TenantTransaction, chatId: bigint): Promise<MemberLinkRow | null> {
    return tx.telegramMemberLink.findFirst({
      where: { chatId, ...active },
      select: memberLinkSelect,
    });
  }

  /** The active link of a member's phone here (the latest, if several chats). */
  async findByPhone(tx: TenantTransaction, phone: string): Promise<MemberLinkRow | null> {
    return tx.telegramMemberLink.findFirst({
      where: { phone, ...active },
      select: memberLinkSelect,
      orderBy: { linkedAt: 'desc' },
    });
  }

  /** Marks this organization as the chat's gym, or not. */
  async setSelected(tx: TenantTransaction, chatId: bigint, selected: boolean): Promise<void> {
    await tx.telegramMemberLink.updateMany({ where: { chatId, ...active }, data: { selected } });
  }

  async revoke(tx: TenantTransaction, id: string): Promise<void> {
    await tx.telegramMemberLink.update({
      where: { id },
      data: { revokedAt: this.clock.now(), selected: false },
    });
  }

  async revokeChat(tx: TenantTransaction, chatId: bigint): Promise<void> {
    await tx.telegramMemberLink.updateMany({
      where: { chatId, ...active },
      data: { revokedAt: this.clock.now(), selected: false },
    });
  }
}
