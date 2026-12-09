import type { TelegramSignInInput } from '@gatefit/shared';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock/clock';
import type { ResolvedTenant } from '../../common/http/app-request';
import { uuidv7 } from '../../common/ids/uuid-v7';
import { TenantDb } from '../../common/tenancy/tenant-db.service';
import { MemberAccountsService } from '../members/member-accounts.service';
import { TelegramMemberAccessService } from '../telegram/telegram-member-access.service';
import type { SessionTokens } from './auth.cookies';
import { telegramSignInFailed } from './auth.errors';
import { type ClientMeta, SessionService } from './session.service';

/**
 * Member sign-in inside Telegram (docs/ADR/0018-member-telegram-bot.md). The bot opens the
 * member app as a Mini App; Telegram signs the launch data with the bot's token. A private
 * chat's id is the user's id, so a verified user whose chat is linked to a member here is
 * that member: the same trust as a code sent to their phone, which Telegram confirmed.
 */
@Injectable()
export class TelegramSignInService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly telegramMembers: TelegramMemberAccessService,
    private readonly memberAccounts: MemberAccountsService,
    private readonly sessions: SessionService,
    private readonly clock: Clock,
  ) {}

  async signIn(
    tenant: ResolvedTenant,
    input: TelegramSignInInput,
    meta: ClientMeta,
  ): Promise<SessionTokens> {
    const telegramUserId = this.telegramMembers.verifyLaunchData(input.initData);
    if (telegramUserId === null) {
      throw telegramSignInFailed();
    }
    const tokens = await this.tenantDb.run(tenant.id, async (tx) => {
      const linked = await this.telegramMembers.linkedMember(tx, tenant.id, telegramUserId);
      const account = linked && (await this.memberAccounts.findByPhone(tx, linked.member.phone));
      if (!linked || !account) {
        return null;
      }
      const [user] = await tx.$queryRaw<{ id: string | null }[]>`
        SELECT auth_find_or_create_user(${uuidv7(this.clock.now())}::uuid, ${linked.member.phone}) AS id`;
      if (!user?.id) {
        return null;
      }
      await this.memberAccounts.linkUser(tx, account, user.id);
      return this.sessions.issue(tx, tenant.id, { userId: user.id, audience: 'member' }, meta);
    });
    if (!tokens) {
      throw telegramSignInFailed();
    }
    return tokens;
  }
}
