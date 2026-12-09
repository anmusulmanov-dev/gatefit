import { Global, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';

/**
 * Rows of buttons under a message. Pressing one sends its `data` back to the bot, or opens
 * `webApp` (an https page) inside Telegram as a Mini App.
 */
export type InlineKeyboard = (
  { text: string; data: string } | { text: string; webApp: string }
)[][];

/** Buttons under the message box instead of inline ones. */
export interface ReplyOptions {
  /** One button that sends the user's own phone number to the bot, with this label. */
  requestContact?: string;
  /** Takes such buttons away again. */
  removeKeyboard?: boolean;
}

/** Port for the owner bot's Telegram side. Drivers: console (development) and the Bot API. */
export interface TelegramProvider {
  sendMessage(
    chatId: string,
    html: string,
    keyboard?: InlineKeyboard,
    options?: ReplyOptions,
  ): Promise<void>;
  /** Stops the button's spinner in the chat. */
  answerCallback(callbackId: string): Promise<void>;
}

export const TELEGRAM_PROVIDER = Symbol('TELEGRAM_PROVIDER');

/** Development driver: prints messages instead of sending them. */
@Injectable()
export class ConsoleTelegramProvider implements TelegramProvider {
  sendMessage(
    chatId: string,
    html: string,
    keyboard?: InlineKeyboard,
    options?: ReplyOptions,
  ): Promise<void> {
    const inline = keyboard
      ? `\n  [${keyboard.map((row) => row.map((button) => button.text).join(' | ')).join('] [')}]`
      : '';
    const buttons = options?.requestContact ? `${inline}\n  <${options.requestContact}>` : inline;
    process.stdout.write(`[telegram:console] to ${chatId}:\n${html}${buttons}\n`);
    return Promise.resolve();
  }

  answerCallback(): Promise<void> {
    return Promise.resolve();
  }
}

/** The Telegram Bot API over HTTPS. The token never appears in errors or logs. */
export class BotApiTelegramProvider implements TelegramProvider {
  constructor(
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async sendMessage(
    chatId: string,
    html: string,
    keyboard?: InlineKeyboard,
    options?: ReplyOptions,
  ): Promise<void> {
    await this.call('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...replyMarkup(keyboard, options),
    });
  }

  async answerCallback(callbackId: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: callbackId });
  }

  async setWebhook(url: string, secret: string): Promise<void> {
    await this.call('setWebhook', {
      url,
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
    });
  }

  private async call(method: string, body: object): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      // The message of a fetch error can carry the URL, and with it the token: neither the
      // message nor the error itself is passed on.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Telegram ${method} failed: ${(error as Error).name}`);
    }
    if (!response.ok) {
      const reply = (await response.json().catch(() => null)) as { description?: string } | null;
      throw new Error(
        `Telegram ${method} failed: ${response.status} ${reply?.description ?? ''}`.trim(),
      );
    }
  }
}

function replyMarkup(keyboard?: InlineKeyboard, options?: ReplyOptions): object {
  if (keyboard) {
    return {
      reply_markup: {
        inline_keyboard: keyboard.map((row) =>
          row.map((button) =>
            'webApp' in button
              ? { text: button.text, web_app: { url: button.webApp } }
              : { text: button.text, callback_data: button.data },
          ),
        ),
      },
    };
  }
  if (options?.requestContact) {
    return {
      reply_markup: {
        keyboard: [[{ text: options.requestContact, request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    };
  }
  return options?.removeKeyboard ? { reply_markup: { remove_keyboard: true } } : {};
}

/** Registers the webhook with Telegram at start, when a public URL is configured. */
@Injectable()
class TelegramWebhookRegistrar implements OnModuleInit {
  private readonly logger = new Logger('Telegram');

  constructor(private readonly config: ConfigService<Env, true>) {}

  async onModuleInit(): Promise<void> {
    const token = this.config.get('TELEGRAM_BOT_TOKEN', { infer: true });
    const url = this.config.get('TELEGRAM_WEBHOOK_URL', { infer: true });
    if (this.config.get('TELEGRAM_DRIVER', { infer: true }) !== 'telegram' || !token || !url) {
      return;
    }
    try {
      await new BotApiTelegramProvider(token).setWebhook(
        url,
        this.config.get('TELEGRAM_WEBHOOK_SECRET', { infer: true }),
      );
    } catch (error) {
      // The API still starts: the bot is not worth an outage.
      this.logger.error(`Webhook not registered: ${(error as Error).message}`);
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: TELEGRAM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): TelegramProvider => {
        const token = config.get('TELEGRAM_BOT_TOKEN', { infer: true });
        return config.get('TELEGRAM_DRIVER', { infer: true }) === 'telegram' && token
          ? new BotApiTelegramProvider(token)
          : new ConsoleTelegramProvider();
      },
    },
    TelegramWebhookRegistrar,
  ],
  exports: [TELEGRAM_PROVIDER],
})
export class TelegramModule {}
