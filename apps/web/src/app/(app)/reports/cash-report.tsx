'use client';

import type { CashReportDto, PaymentMethod } from '@gatefit/shared';
import { useFormatter, useTranslations } from 'next-intl';

import { Empty, Loading } from '@/components/page-states';
import { useApiGet } from '@/lib/use-api';
import { cn } from '@/lib/utils';

import { useMethodName } from '../billing/billing-ui';
import { Stat } from '../daily-report';
import type { MemberScope } from '../members/member-scope';
import { useMoney, useSignedMoney } from '../plans/plan-ui';
import {
  Block,
  listClass,
  LocationField,
  PeriodFields,
  ReportFailed,
  SectionHeader,
  usePeriod,
  useReportLocation,
} from './report-ui';

/** Takings by method, purpose and staff, refunds and the cash shifts of a period (F-8.2.1). */
export function CashReport({ scope }: { scope: MemberScope }) {
  const t = useTranslations('reports.cash');
  const money = useMoney();
  const signed = useSignedMoney();
  const methodName = useMethodName();
  const format = useFormatter();
  const { locations, location, setLocationId, today } = useReportLocation(scope);
  const period = usePeriod(today);
  const report = useApiGet<CashReportDto>(
    location && period.to
      ? `/reports/cash?locationId=${location.id}&from=${period.from}&to=${period.to}`
      : null,
  );

  if (!locations.data) return <Loading />;
  if (!location) return null;
  const data = report.data;
  const when = (at: string) =>
    format.dateTime(new Date(at), { dateStyle: 'short', timeStyle: 'short' });

  return (
    <section className="flex flex-col gap-4" aria-labelledby="cash-report-title">
      <SectionHeader id="cash-report-title" title={t('title')}>
        <LocationField
          id="cash-report-location"
          locations={locations.data}
          value={location.id}
          onChange={setLocationId}
        />
        <PeriodFields id="cash-report" today={today} period={period} />
      </SectionHeader>
      {report.error ? (
        <ReportFailed error={report.error} onRetry={report.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-6" aria-busy={report.loading}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              hero
              label={t('net')}
              value={signed(data.netMinor, data.currency)}
              hint={
                data.refundsCount > 0
                  ? t('refunds', {
                      amount: money(data.refundsMinor, data.currency),
                      count: data.refundsCount,
                    })
                  : undefined
              }
            />
            <Stat label={t('invoicesPaid')} value={String(data.invoicesPaid)} />
            <Stat label={t('averageCheck')} value={money(data.averageCheckMinor, data.currency)} />
            <Stat
              label={t('shiftsDifference')}
              value={signed(data.shiftsDifferenceMinor, data.currency)}
              hint={t('shiftsCount', { count: data.shifts.length })}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Block title={t('byMethod')}>
              {data.revenue.length === 0 ? (
                <Empty>{t('noPayments')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.revenue.map((line) => (
                    <li key={line.method} className="flex justify-between gap-3 px-4 py-2 text-sm">
                      <span>
                        {methodName(line.method as PaymentMethod)} ·{' '}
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
            </Block>
            <Block title={t('byCategory')}>
              {data.byCategory.length === 0 ? (
                <Empty>{t('noPayments')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.byCategory.map((line) => (
                    <li
                      key={line.category}
                      className="flex justify-between gap-3 px-4 py-2 text-sm"
                    >
                      <span>
                        {t(`categories.${line.category}`)} ·{' '}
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
            </Block>
            <Block title={t('byStaff')}>
              {data.byStaff.length === 0 ? (
                <Empty>{t('noPayments')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.byStaff.map((line) => (
                    <li key={line.userId} className="flex justify-between gap-3 px-4 py-2 text-sm">
                      <span>
                        {line.name ?? t('unknownStaff')} ·{' '}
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
            </Block>
          </div>

          <Block title={t('shifts')}>
            {data.shifts.length === 0 ? (
              <Empty>{t('noShifts')}</Empty>
            ) : (
              <div className="overflow-x-auto rounded-lg border bg-card shadow-card">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">{t('opened')}</th>
                      <th className="px-4 py-2 font-medium">{t('closed')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('opening')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('cashIn')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('expected')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('counted')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('difference')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y tabular-nums">
                    {data.shifts.map((shift) => (
                      <tr key={shift.id}>
                        <td className="px-4 py-2">
                          {when(shift.openedAt)}
                          <div className="text-muted-foreground">{shift.openedBy ?? ''}</div>
                        </td>
                        <td className="px-4 py-2">
                          {shift.closedAt ? when(shift.closedAt) : t('stillOpen')}
                          <div className="text-muted-foreground">{shift.closedBy ?? ''}</div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          {money(shift.openingMinor, data.currency)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          {money(shift.cashInMinor, data.currency)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          {money(shift.expectedMinor, data.currency)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          {shift.countedMinor ? money(shift.countedMinor, data.currency) : '—'}
                        </td>
                        <td
                          className={cn(
                            'px-4 py-2 text-right font-medium',
                            shift.differenceMinor?.startsWith('-') && 'text-destructive',
                          )}
                        >
                          {shift.differenceMinor
                            ? signed(shift.differenceMinor, data.currency)
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Block>
        </div>
      )}
    </section>
  );
}
