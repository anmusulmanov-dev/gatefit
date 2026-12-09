'use client';

import {
  TELEGRAM_CODE_MINUTES,
  TELEGRAM_LOCALES,
  type TelegramLinkCodeDto,
  type TelegramLinkDto,
  type TelegramLocale,
} from '@gatefit/shared';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';

import { CheckboxRow, Field, FormActions, FormMessage } from '@/components/form';
import { Loading } from '@/components/page-states';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { useApiAction, useApiGet } from '@/lib/use-api';

import type { MemberScope } from '../../members/member-scope';
import { useMemberLocations } from '../../members/member-ui';
import { ReportFailed } from '../../reports/report-ui';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const pad = (hour: number) => hour.toString().padStart(2, '0');

/** The staff member's own Telegram bot link (docs/ADR/0017-telegram-bot.md). */
export function TelegramSettings({ scope }: { scope: MemberScope }) {
  const t = useTranslations('telegramSettings');
  const link = useApiGet<TelegramLinkDto>('/telegram/link');

  if (link.error) {
    return <ReportFailed error={link.error} onRetry={link.reload} />;
  }
  if (!link.data) {
    return <Loading />;
  }
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <p className="text-sm text-muted-foreground">{t('description')}</p>
      {link.data.linked ? (
        <LinkedSettings
          key={JSON.stringify(link.data)}
          link={link.data}
          scope={scope}
          onChanged={link.reload}
        />
      ) : (
        <Connect onCheck={link.reload} />
      )}
    </div>
  );
}

function Connect({ onCheck }: { onCheck: () => void }) {
  const t = useTranslations('telegramSettings');
  const locale = useLocale();
  const action = useApiAction();
  const [code, setCode] = useState<TelegramLinkCodeDto | null>(null);
  // The panel speaks the same three languages as the bot.
  const botLocale: TelegramLocale = locale;

  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-card">
      <p>{t('notLinked')}</p>
      {code && (
        <div className="flex flex-col gap-2">
          <a
            href={code.url}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-primary underline"
          >
            {t('openBot')}
          </a>
          <p className="text-sm text-muted-foreground">
            {t('connectHint', { minutes: TELEGRAM_CODE_MINUTES })}
          </p>
        </div>
      )}
      <FormMessage error={action.error} />
      <FormActions>
        {code && (
          <Button variant="outline" onClick={onCheck}>
            {t('checkAgain')}
          </Button>
        )}
        <Button
          disabled={action.pending}
          onClick={() => {
            action.run(
              () => api.post<TelegramLinkCodeDto>('/telegram/link/code', { locale: botLocale }),
              setCode,
            );
          }}
        >
          {t('connect')}
        </Button>
      </FormActions>
    </section>
  );
}

function LinkedSettings({
  link,
  scope,
  onChanged,
}: {
  link: TelegramLinkDto;
  scope: MemberScope;
  onChanged: () => void;
}) {
  const t = useTranslations('telegramSettings');
  const tLocales = useTranslations('messages.locales');
  const format = useFormatter();
  const locations = useMemberLocations(scope);
  const action = useApiAction();
  const [saved, setSaved] = useState(false);
  const [locale, setLocale] = useState(link.locale);
  const [locationId, setLocationId] = useState(link.locationId ?? '');
  const [digestEnabled, setDigestEnabled] = useState(link.digestEnabled);
  const [digestHour, setDigestHour] = useState(link.digestHour);
  const touch = () => {
    setSaved(false);
  };

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4 shadow-card">
      <p>
        {t('linked', {
          date: link.linkedAt
            ? format.dateTime(new Date(link.linkedAt), { dateStyle: 'medium' })
            : '',
        })}
      </p>
      <Field id="telegram-locale" label={t('language')}>
        <Select
          id="telegram-locale"
          value={locale}
          onChange={(event) => {
            setLocale(event.target.value as TelegramLocale);
            touch();
          }}
        >
          {TELEGRAM_LOCALES.map((item) => (
            <option key={item} value={item}>
              {tLocales(item)}
            </option>
          ))}
        </Select>
      </Field>
      {(locations.data?.length ?? 0) > 1 && (
        <Field id="telegram-location" label={t('location')}>
          <Select
            id="telegram-location"
            value={locationId}
            onChange={(event) => {
              setLocationId(event.target.value);
              touch();
            }}
          >
            <option value="">{t('firstLocation')}</option>
            {locations.data?.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <CheckboxRow
        label={t('digest')}
        checked={digestEnabled}
        onChange={(event) => {
          setDigestEnabled(event.target.checked);
          touch();
        }}
      />
      {digestEnabled && (
        <Field id="telegram-hour" label={t('digestHour')}>
          <Select
            id="telegram-hour"
            value={digestHour}
            onChange={(event) => {
              setDigestHour(Number(event.target.value));
              touch();
            }}
          >
            {HOURS.map((hour) => (
              <option key={hour} value={hour}>
                {`${pad(hour)}:00`}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <FormMessage error={action.error} success={saved ? t('saved') : null} />
      <FormActions>
        <Button
          variant="outline"
          disabled={action.pending}
          onClick={() => {
            action.run(() => api.delete('/telegram/link'), onChanged);
          }}
        >
          {t('disconnect')}
        </Button>
        <Button
          disabled={action.pending}
          onClick={() => {
            action.run(
              () =>
                api.patch<TelegramLinkDto>('/telegram/link', {
                  locale,
                  locationId: locationId || null,
                  digestEnabled,
                  digestHour,
                }),
              () => {
                setSaved(true);
              },
            );
          }}
        >
          {t('save')}
        </Button>
      </FormActions>
    </section>
  );
}
