import { timingSafeEqual } from 'node:crypto';
import {
  ErrorCode,
  type TelegramLinkCodeDto,
  type TelegramLinkCreateInput,
  telegramLinkCreateSchema,
  type TelegramLinkDto,
  type TelegramLinkUpdateInput,
  telegramLinkUpdateSchema,
} from '@gatefit/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBody, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppException } from '../../common/errors/app.exception';
import type { AppRequest } from '../../common/http/app-request';
import { staffCaller } from '../../common/http/staff-request';
import { TELEGRAM_PROVIDER, type TelegramProvider } from '../../common/telegram/telegram.provider';
import { TenantDb } from '../../common/tenancy/tenant-db.service';
import { ZodPipe, zodBody } from '../../common/validation/zod';
import type { Env } from '../../config/env';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { RequireModule } from '../entitlements/entitlements.service';
import { TelegramBotService, type TelegramUpdate } from './telegram-bot.service';
import { localeOf, TelegramLinksService } from './telegram-links.service';
import { BotTexts } from './telegram-texts';

/** Updates from Telegram (docs/ADR/0017-telegram-bot.md). */
@ApiTags('telegram')
@Controller('telegram')
export class TelegramWebhookController {
  private readonly secret: Buffer;

  constructor(
    private readonly bot: TelegramBotService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = Buffer.from(config.get('TELEGRAM_WEBHOOK_SECRET', { infer: true }));
  }

  @Post('webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async webhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: TelegramUpdate,
  ): Promise<{ ok: true }> {
    const given = Buffer.from(secret ?? '');
    if (given.length !== this.secret.length || !timingSafeEqual(given, this.secret)) {
      throw new AppException(ErrorCode.UNAUTHORIZED, 'Unknown sender', HttpStatus.UNAUTHORIZED);
    }
    await this.bot.handle(update);
    return { ok: true };
  }
}

/** The signed-in staff member's own bot link, from the panel. */
@ApiTags('telegram')
@Controller('telegram/link')
@RequireModule('reports_extended')
export class TelegramLinkController {
  constructor(
    private readonly links: TelegramLinksService,
    private readonly tenantDb: TenantDb,
    @Inject(TELEGRAM_PROVIDER) private readonly telegram: TelegramProvider,
  ) {}

  @Get()
  @RequirePermission('reports.daily')
  @ApiOperation({ summary: 'Whether my Telegram chat is linked, and its settings' })
  get(@Req() req: AppRequest): Promise<TelegramLinkDto> {
    return this.links.get(this.tenantDb.tx, staffCaller(req));
  }

  @Post('code')
  @RequirePermission('reports.daily')
  @ApiOperation({ summary: 'A one-time link that connects the bot to my Telegram chat' })
  @ApiBody(zodBody(telegramLinkCreateSchema))
  createCode(
    @Body(new ZodPipe(telegramLinkCreateSchema)) body: TelegramLinkCreateInput,
    @Req() req: AppRequest,
  ): Promise<TelegramLinkCodeDto> {
    return this.links.createCode(this.tenantDb.tx, staffCaller(req), body);
  }

  @Patch()
  @RequirePermission('reports.daily')
  @ApiOperation({ summary: 'Change the bot language, location or daily digest' })
  @ApiBody(zodBody(telegramLinkUpdateSchema))
  update(
    @Body(new ZodPipe(telegramLinkUpdateSchema)) body: TelegramLinkUpdateInput,
    @Req() req: AppRequest,
  ): Promise<TelegramLinkDto> {
    return this.links.update(this.tenantDb.tx, staffCaller(req), body);
  }

  @Delete()
  @RequirePermission('reports.daily')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect the bot from my Telegram chat' })
  async unlink(@Req() req: AppRequest): Promise<void> {
    const link = await this.links.unlink(this.tenantDb.tx, staffCaller(req));
    const chatId = link?.chatId;
    if (link && chatId !== null && chatId !== undefined) {
      const text = new BotTexts(localeOf(link.locale)).t.unlinked;
      this.tenantDb.afterCommit(() => {
        void this.telegram.sendMessage(chatId.toString(), text).catch(() => undefined);
      });
    }
  }
}
