import { Module } from '@nestjs/common';
import { MembersModule } from '../members/members.module';
import { TelegramMemberAccessService } from './telegram-member-access.service';
import { TelegramMemberLinksService } from './telegram-member-links.service';

/**
 * Members' Telegram links, apart from the bot so that sign-in (AuthModule) can use them
 * without depending on the bot and everything it reports on.
 */
@Module({
  imports: [MembersModule],
  providers: [TelegramMemberLinksService, TelegramMemberAccessService],
  exports: [TelegramMemberLinksService, TelegramMemberAccessService],
})
export class TelegramMembersModule {}
