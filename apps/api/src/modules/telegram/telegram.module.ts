import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { BillingModule } from '../billing/billing.module';
import { MembersModule } from '../members/members.module';
import { PlansModule } from '../plans/plans.module';
import { ReportsModule } from '../reports/reports.module';
import { StaffModule } from '../staff/staff.module';
import { OrganizationModule } from '../tenancy/organization.module';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramDigestJob } from './telegram-digest.job';
import { TelegramLinksService } from './telegram-links.service';
import { TelegramMemberBotService } from './telegram-member-bot.service';
import { TelegramMemberLinksService } from './telegram-member-links.service';
import { TelegramLinkController, TelegramWebhookController } from './telegram.controller';

/** The owner Telegram bot (docs/ADR/0017-telegram-bot.md). */
@Module({
  imports: [
    ReportsModule,
    StaffModule,
    OrganizationModule,
    MembersModule,
    PlansModule,
    BillingModule,
    AccessModule,
  ],
  controllers: [TelegramWebhookController, TelegramLinkController],
  providers: [
    TelegramLinksService,
    TelegramBotService,
    TelegramDigestJob,
    TelegramMemberLinksService,
    TelegramMemberBotService,
  ],
  exports: [TelegramDigestJob],
})
export class TelegramBotModule {}
