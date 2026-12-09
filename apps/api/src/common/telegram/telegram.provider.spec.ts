import { BotApiTelegramProvider } from './telegram.provider';

const TOKEN = '123456:secret-token';

describe('BotApiTelegramProvider', () => {
  it('sends HTML with the buttons as an inline keyboard', async () => {
    const fetchFn = jest.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    await new BotApiTelegramProvider(TOKEN, fetchFn).sendMessage('42', '<b>Hi</b>', [
      [{ text: 'Cash', data: 'r:cash' }],
    ]);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(init.body as string)).toMatchObject({
      chat_id: '42',
      text: '<b>Hi</b>',
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: 'Cash', callback_data: 'r:cash' }]] },
    });
  });

  it('never puts the token in an error', async () => {
    const down = jest.fn().mockRejectedValue(new TypeError(`fetch failed for bot${TOKEN}`));
    const refused = jest
      .fn()
      .mockResolvedValue(new Response('{"description":"Forbidden"}', { status: 403 }));
    for (const fetchFn of [down, refused]) {
      const error = (await new BotApiTelegramProvider(TOKEN, fetchFn)
        .answerCallback('cb')
        .catch((caught: unknown) => caught)) as Error;
      expect(error.message).toMatch(/^Telegram answerCallbackQuery failed/);
      expect(error.message).not.toContain('secret-token');
    }
  });
});
