import { PageFrame } from '@/components/page-frame';

import { TelegramSignIn } from './telegram-sign-in';

/**
 * Where the Telegram bot opens the member app (docs/ADR/0018-member-telegram-bot.md): signs
 * the member in with Telegram's launch data and goes on to the entry code.
 */
export default function TelegramPage() {
  return (
    <PageFrame>
      <TelegramSignIn />
    </PageFrame>
  );
}
