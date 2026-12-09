import { z } from 'zod';

// ---------------------------------------------------------------------------
// Owner Telegram bot (docs/ADR/0017-telegram-bot.md): a staff member links their chat
// from the panel and reads reports in the bot, one at a time or all at once.
// ---------------------------------------------------------------------------

export const TELEGRAM_LOCALES = ['uz', 'ru', 'en'] as const;
export type TelegramLocale = (typeof TELEGRAM_LOCALES)[number];

/** How long a link code from the panel stays usable, in minutes. */
export const TELEGRAM_CODE_MINUTES = 15;

export const telegramLinkCreateSchema = z.object({
  /** Language of the bot's messages: the panel's language by default. */
  locale: z.enum(TELEGRAM_LOCALES).default('uz'),
});
export type TelegramLinkCreateInput = z.infer<typeof telegramLinkCreateSchema>;

export const telegramLinkUpdateSchema = z
  .object({
    locale: z.enum(TELEGRAM_LOCALES),
    /** The location reports are about; null: the first the staff member may see. */
    locationId: z.uuid().nullable(),
    digestEnabled: z.boolean(),
    /** Hour of the day, in the location's time zone, the daily digest goes out. */
    digestHour: z.number().int().min(0).max(23),
  })
  .partial();
export type TelegramLinkUpdateInput = z.infer<typeof telegramLinkUpdateSchema>;

export interface TelegramLinkDto {
  /** The bot's name, for t.me links. */
  botUsername: string;
  linked: boolean;
  linkedAt: string | null;
  locale: TelegramLocale;
  locationId: string | null;
  digestEnabled: boolean;
  digestHour: number;
}

export interface TelegramLinkCodeDto {
  /** Opens the bot with the code: https://t.me/<bot>?start=<code>. */
  url: string;
  expiresAt: string;
}
