'use client';

import { errorMessageKey } from '@gatefit/i18n/config';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { api } from '@/lib/api';

/** Telegram puts the signed launch data in the page's fragment: `#tgWebAppData=...`. */
function launchData(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get('tgWebAppData');
}

export function TelegramSignIn() {
  const t = useTranslations();
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const initData = launchData();
    if (!initData) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the URL
      setProblem(t('member.telegram.notInTelegram'));
      return;
    }
    // The launch data is a credential: it must not stay in the address or the history.
    window.history.replaceState(null, '', window.location.pathname);
    void api.post('/auth/telegram', { initData }).then((result) => {
      if (result.ok) {
        router.replace('/');
        router.refresh();
      } else {
        setProblem(t(errorMessageKey(result.error.code)));
      }
    });
  }, [router, t]);

  return (
    <div className="flex flex-col gap-4 text-center">
      {problem ? (
        <>
          <p role="alert">{problem}</p>
          <Link href="/login" className="font-semibold text-primary underline">
            {t('member.telegram.withPhone')}
          </Link>
        </>
      ) : (
        <p role="status" className="text-muted-foreground">
          {t('member.telegram.signingIn')}
        </p>
      )}
    </div>
  );
}
