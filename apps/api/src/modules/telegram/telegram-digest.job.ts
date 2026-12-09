import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { Clock } from '../../common/clock/clock';
import { PrismaService } from '../../common/prisma/prisma.service';
import { QueueService } from '../../common/queue/queue.service';
import type { Env } from '../../config/env';
import { TelegramBotService } from './telegram-bot.service';

const QUEUE_NAME = 'telegram-digest';

/**
 * Hourly: the daily digest to every linked chat whose hour has come in its location's time
 * zone (docs/ADR/0017-telegram-bot.md). A chat gets one digest a day however often it runs.
 */
@Injectable()
export class TelegramDigestJob implements OnModuleInit {
  private readonly logger = new Logger(TelegramDigestJob.name);
  private queue!: Queue<object>;

  constructor(
    private readonly queues: QueueService,
    private readonly prisma: PrismaService,
    private readonly bot: TelegramBotService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queue = this.queues.queue<object>(QUEUE_NAME);
    this.queues.worker<object>(QUEUE_NAME, () => this.run());
    if (this.config.get('NODE_ENV', { infer: true }) !== 'test') {
      // A few minutes past the hour, after the hourly status jobs.
      await this.queue.upsertJobScheduler('hourly', { pattern: '5 * * * *', tz: 'UTC' });
    }
  }

  /** One pass over every organization with digests switched on. Returns digests sent. */
  async run(now: Date = this.clock.now()): Promise<number> {
    // Organization ids only (SECURITY DEFINER, see the telegram_links migration).
    const organizations = await this.prisma.$queryRaw<{ organization_id: string }[]>`
      SELECT organization_id FROM jobs_organizations_with_telegram_digests()`;
    let sent = 0;
    for (const { organization_id: organizationId } of organizations) {
      try {
        sent += await this.bot.sendDigests(organizationId, now);
      } catch (error) {
        this.logger.error(`Digests of ${organizationId} failed: ${(error as Error).message}`);
      }
    }
    return sent;
  }
}
