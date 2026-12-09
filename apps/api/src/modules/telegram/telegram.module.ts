import { Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { StaffModule } from '../staff/staff.module';
import { OrganizationModule } from '../tenancy/organization.module';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramDigestJob } from './telegram-digest.job';
import { TelegramLinksService } from './telegram-links.service';
import { TelegramLinkController, TelegramWebhookController } from './telegram.controller';

/** The owner Telegram bot (docs/ADR/0017-telegram-bot.md). */
@Module({
  imports: [ReportsModule, StaffModule, OrganizationModule],
  controllers: [TelegramWebhookController, TelegramLinkController],
  providers: [TelegramLinksService, TelegramBotService, TelegramDigestJob],
  exports: [TelegramDigestJob],
})
export class TelegramBotModule {}
