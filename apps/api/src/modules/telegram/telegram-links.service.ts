import { createHash, randomBytes } from 'node:crypto';
import {
  ErrorCode,
  TELEGRAM_CODE_MINUTES,
  type TelegramLinkCodeDto,
  type TelegramLinkCreateInput,
  type TelegramLinkDto,
  type TelegramLinkUpdateInput,
  type TelegramLocale,
  TELEGRAM_LOCALES,
} from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock } from '../../common/clock/clock';
import { forbidden, notFound, unprocessable } from '../../common/errors/domain-errors';
import { canSeeLocation, type StaffCaller } from '../../common/http/staff-request';
import type { TenantTransaction } from '../../common/prisma/prisma.service';
import type { Env } from '../../config/env';
import { OrganizationService } from '../tenancy/organization.service';

export interface LinkRow {
  id: string;
  staffId: string;
  chatId: bigint | null;
  locale: string;
  locationId: string | null;
  digestEnabled: boolean;
  digestHour: number;
  lastDigestOn: Date | null;
  linkedAt: Date | null;
}

const linkSelect = {
  id: true,
  staffId: true,
  chatId: true,
  locale: true,
  locationId: true,
  digestEnabled: true,
  digestHour: true,
  lastDigestOn: true,
  linkedAt: true,
} as const;

/** SHA-256 of a link code, as stored: the code itself is never kept. */
export function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export function localeOf(value: string): TelegramLocale {
  return (TELEGRAM_LOCALES as readonly string[]).includes(value) ? (value as TelegramLocale) : 'uz';
}

/**
 * Owns telegram_links (docs/ADR/0017-telegram-bot.md): the panel makes one-time codes and
 * changes settings; the bot turns a code into a link to its chat and reads links by chat.
 */
@Injectable()
export class TelegramLinksService {
  private readonly botUsername: string;

  constructor(
    private readonly clock: Clock,
    private readonly organizations: OrganizationService,
    config: ConfigService<Env, true>,
  ) {
    this.botUsername = config.get('TELEGRAM_BOT_USERNAME', { infer: true });
  }

  // --- the panel: the signed-in staff member's own link ---

  async get(tx: TenantTransaction, caller: StaffCaller): Promise<TelegramLinkDto> {
    const link = await this.activeOfStaff(tx, caller.staffId);
    return {
      botUsername: this.botUsername,
      linked: link !== null,
      linkedAt: link?.linkedAt?.toISOString() ?? null,
      locale: localeOf(link?.locale ?? 'uz'),
      locationId: link?.locationId ?? null,
      digestEnabled: link?.digestEnabled ?? false,
      digestHour: link?.digestHour ?? 21,
    };
  }

  /** A fresh one-time code; earlier unused codes of the staff member stop working. */
  async createCode(
    tx: TenantTransaction,
    caller: StaffCaller,
    input: TelegramLinkCreateInput,
  ): Promise<TelegramLinkCodeDto> {
    const now = this.clock.now();
    await tx.telegramLink.updateMany({
      where: { staffId: caller.staffId, chatId: null, deletedAt: null },
      data: { deletedAt: now, codeHash: null },
    });
    const code = randomBytes(16).toString('base64url');
    const expiresAt = new Date(now.getTime() + TELEGRAM_CODE_MINUTES * 60_000);
    await tx.telegramLink.create({
      data: {
        organizationId: caller.organizationId,
        staffId: caller.staffId,
        codeHash: hashCode(code),
        codeExpiresAt: expiresAt,
        locale: input.locale,
      },
    });
    return {
      url: `https://t.me/${this.botUsername}?start=${code}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async update(
    tx: TenantTransaction,
    caller: StaffCaller,
    input: TelegramLinkUpdateInput,
  ): Promise<TelegramLinkDto> {
    const link = await this.activeOfStaff(tx, caller.staffId);
    if (!link) {
      throw notFound('Telegram link');
    }
    if (input.locationId) {
      const location = await this.organizations.findLocation(tx, input.locationId);
      if (!location) {
        throw unprocessable(ErrorCode.INVALID_REFERENCE, 'Unknown location');
      }
      if (!canSeeLocation(caller, location.id)) {
        throw forbidden(ErrorCode.LOCATION_NOT_ASSIGNED, 'You do not work at this location');
      }
    }
    await tx.telegramLink.update({
      where: { id: link.id },
      data: {
        locale: input.locale,
        locationId: input.locationId,
        digestEnabled: input.digestEnabled,
        digestHour: input.digestHour,
      },
    });
    return this.get(tx, caller);
  }

  /** Ends the staff member's link; returns the chat to tell, if there was one. */
  async unlink(tx: TenantTransaction, caller: StaffCaller): Promise<LinkRow | null> {
    const link = await this.activeOfStaff(tx, caller.staffId);
    if (link) {
      await this.revoke(tx, link.id);
    }
    return link;
  }

  // --- the bot ---

  /** Turns an unused code into a link to the chat; null when the code is not valid now. */
  async claimCode(
    tx: TenantTransaction,
    codeHash: string,
    chatId: bigint,
  ): Promise<LinkRow | null> {
    const now = this.clock.now();
    const pending = await tx.telegramLink.findFirst({
      where: {
        codeHash,
        chatId: null,
        revokedAt: null,
        deletedAt: null,
        codeExpiresAt: { gt: now },
      },
      select: linkSelect,
    });
    if (!pending) {
      return null;
    }
    // One chat per staff member: an earlier link of theirs ends.
    await tx.telegramLink.updateMany({
      where: { staffId: pending.staffId, chatId: { not: null }, revokedAt: null, deletedAt: null },
      data: { revokedAt: now },
    });
    return tx.telegramLink.update({
      where: { id: pending.id },
      data: { chatId, codeHash: null, linkedAt: now },
      select: linkSelect,
    });
  }

  async findByChat(tx: TenantTransaction, chatId: bigint): Promise<LinkRow | null> {
    return tx.telegramLink.findFirst({
      where: { chatId, revokedAt: null, deletedAt: null },
      select: linkSelect,
    });
  }

  async setLocation(tx: TenantTransaction, id: string, locationId: string): Promise<void> {
    await tx.telegramLink.update({ where: { id }, data: { locationId } });
  }

  async setDigest(tx: TenantTransaction, id: string, enabled: boolean): Promise<void> {
    await tx.telegramLink.update({ where: { id }, data: { digestEnabled: enabled } });
  }

  async revoke(tx: TenantTransaction, id: string): Promise<void> {
    await tx.telegramLink.update({ where: { id }, data: { revokedAt: this.clock.now() } });
  }

  /** Active links that asked for the daily digest. */
  async withDigest(tx: TenantTransaction): Promise<LinkRow[]> {
    return tx.telegramLink.findMany({
      where: { digestEnabled: true, chatId: { not: null }, revokedAt: null, deletedAt: null },
      select: linkSelect,
      orderBy: { id: 'asc' },
    });
  }

  /**
   * Marks the digest of a location day as sent, unless it already was: true for the one
   * caller that may send it, so a repeated or parallel run sends nothing twice.
   */
  async claimDigest(tx: TenantTransaction, id: string, day: string): Promise<boolean> {
    const dayColumn = new Date(`${day}T00:00:00Z`);
    const { count } = await tx.telegramLink.updateMany({
      where: { id, OR: [{ lastDigestOn: null }, { lastDigestOn: { lt: dayColumn } }] },
      data: { lastDigestOn: dayColumn },
    });
    return count === 1;
  }

  private async activeOfStaff(tx: TenantTransaction, staffId: string): Promise<LinkRow | null> {
    return tx.telegramLink.findFirst({
      where: { staffId, chatId: { not: null }, revokedAt: null, deletedAt: null },
      select: linkSelect,
      orderBy: { linkedAt: 'desc' },
    });
  }
}
