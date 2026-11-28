'use client';

import { localDate, type MonthlyReportDto, type PaymentMethod } from '@gatefit/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Field } from '@/components/form';
import { Empty, LoadFailed, Loading } from '@/components/page-states';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useApiGet } from '@/lib/use-api';

import { useMethodName } from './billing/billing-ui';
import { Stat } from './daily-report';
import type { MemberScope } from './members/member-scope';
import { useMemberLocations } from './members/member-ui';
import { useCalendarDate, useMoney } from './plans/plan-ui';

const listClass =
  'flex flex-col divide-y overflow-hidden rounded-lg border bg-card shadow-card [&>li]:transition-colors [&>li:hover]:bg-muted/50';

/** The month of a location on the home screen: the month-end summary (docs/TZ.md F-8.1.1). */
export function MonthlyReport({ scope }: { scope: MemberScope }) {
  const t = useTranslations('dashboard.monthly');
  const tDay = useTranslations('dashboard');
  const money = useMoney();
  const date = useCalendarDate();
  const methodName = useMethodName();
  const locations = useMemberLocations(scope);
  const [locationId, setLocationId] = useState(scope.currentLocationId ?? '');
  const location =
    locations.data?.find((item) => item.id === locationId) ?? locations.data?.[0] ?? null;
  const thisMonth = location ? localDate(new Date(), location.timezone).slice(0, 7) : '';
  const [month, setMonth] = useState('');
  const shown = month || thisMonth;
  const report = useApiGet<MonthlyReportDto>(
    location && shown ? `/reports/monthly?locationId=${location.id}&month=${shown}` : null,
  );

  if (locations.error) {
    return <LoadFailed onRetry={locations.reload} />;
  }
  if (!locations.data || !location) {
    return null;
  }
  const data = report.data;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="monthly-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="monthly-title" className="text-xl font-bold">
          {t('title')}
        </h2>
        <div className="flex flex-wrap gap-3">
          {locations.data.length > 1 && (
            <Field id="monthly-location" label={tDay('location')}>
              <Select
                id="monthly-location"
                className="w-48"
                value={location.id}
                onChange={(event) => {
                  setLocationId(event.target.value);
                }}
              >
                {locations.data.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field id="monthly-month" label={t('month')}>
            <Input
              id="monthly-month"
              type="month"
              className="w-44"
              value={shown}
              max={thisMonth}
              onChange={(event) => {
                setMonth(event.target.value);
              }}
            />
          </Field>
        </div>
      </div>

      {report.error ? (
        <LoadFailed onRetry={report.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-4" aria-busy={report.loading}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              hero
              label={tDay('net')}
              value={money(data.netMinor, data.currency)}
              hint={
                data.refundsMinor !== '0'
                  ? tDay('refunds', { amount: money(data.refundsMinor, data.currency) })
                  : undefined
              }
            />
            <Stat
              label={t('sold')}
              value={String(data.sales.reduce((sum, line) => sum + line.count, 0))}
              hint={t('newMembers', { count: data.newMembers })}
            />
            <Stat
              label={tDay('visits')}
              value={String(data.visits.entries)}
              hint={tDay('visitsHint', {
                members: data.visits.members,
                refused: data.visits.refused,
              })}
            />
            <Stat
              label={t('renewed')}
              value={`${String(data.ending.renewed)} / ${String(data.ending.total)}`}
              hint={t('renewedHint')}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <h3 className="font-semibold">{t('byPlan')}</h3>
                {data.sales.length === 0 ? (
                  <Empty>{t('noSales')}</Empty>
                ) : (
                  <ul className={listClass}>
                    {data.sales.map((line) => (
                      <li
                        key={line.planName}
                        className="flex justify-between gap-3 px-4 py-2 text-sm"
                      >
                        <span>
                          {line.planName} ·{' '}
                          <span className="text-muted-foreground">
                            {t('count', { count: line.count })}
                          </span>
                        </span>
                        <span className="font-medium tabular-nums">
                          {money(line.amountMinor, data.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <h3 className="font-semibold">{tDay('byMethod')}</h3>
                {data.revenue.length === 0 ? (
                  <Empty>{t('noPayments')}</Empty>
                ) : (
                  <ul className={listClass}>
                    {data.revenue.map((line) => (
                      <li
                        key={line.method}
                        className="flex justify-between gap-3 px-4 py-2 text-sm"
                      >
                        <span>
                          {methodName(line.method as PaymentMethod)} ·{' '}
                          <span className="text-muted-foreground">
                            {tDay('count', { count: line.count })}
                          </span>
                        </span>
                        <span className="font-medium tabular-nums">
                          {money(line.amountMinor, data.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold">{t('notRenewedTitle')}</h3>
              {data.ending.notRenewed.length === 0 ? (
                <Empty>{t('noneNotRenewed')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.ending.notRenewed.map((item) => (
                    <li
                      key={item.membershipId}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      <Link
                        href={`/members/${item.member.id}`}
                        className="font-medium hover:underline"
                      >
                        {item.member.lastName} {item.member.firstName}
                      </Link>
                      <span className="text-muted-foreground">
                        {item.planName} · {date(item.endsOn)} · {item.member.phone}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
