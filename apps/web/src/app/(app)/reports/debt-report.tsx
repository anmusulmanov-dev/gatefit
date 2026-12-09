'use client';

import type { DebtReportDto } from '@gatefit/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Empty, Loading } from '@/components/page-states';
import { useApiGet } from '@/lib/use-api';

import { Stat } from '../daily-report';
import type { MemberScope } from '../members/member-scope';
import { useCalendarDate, useMoney } from '../plans/plan-ui';
import {
  Block,
  listClass,
  LocationField,
  ReportFailed,
  SectionHeader,
  useReportLocation,
} from './report-ui';

/** What members owe now: memberships and goods, by age, per member, due soon (F-8.2.1). */
export function DebtReport({ scope }: { scope: MemberScope }) {
  const t = useTranslations('reports.debts');
  const money = useMoney();
  const date = useCalendarDate();
  const { locations, location, setLocationId } = useReportLocation(scope);
  const report = useApiGet<DebtReportDto>(
    location ? `/reports/debts?locationId=${location.id}` : null,
  );

  if (!locations.data) return <Loading />;
  if (!location) return null;
  const data = report.data;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="debt-report-title">
      <SectionHeader id="debt-report-title" title={t('title')}>
        <LocationField
          id="debt-report-location"
          locations={locations.data}
          value={location.id}
          onChange={setLocationId}
        />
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
              label={t('total')}
              value={money(data.totals.totalMinor, data.currency)}
              hint={t('members', { count: data.totals.members })}
            />
            <Stat
              label={t('membership')}
              value={money(data.totals.membershipMinor, data.currency)}
            />
            <Stat label={t('shop')} value={money(data.totals.shopMinor, data.currency)} />
            <Stat label={t('dueSoon')} value={String(data.dueSoon.length)} />
          </div>

          <Block title={t('aging')}>
            <div className="overflow-x-auto rounded-lg border bg-card shadow-card">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">{t('age')}</th>
                    <th className="px-4 py-2 text-right font-medium">{t('invoices')}</th>
                    <th className="px-4 py-2 text-right font-medium">{t('membership')}</th>
                    <th className="px-4 py-2 text-right font-medium">{t('shop')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y tabular-nums">
                  {data.aging.map((row) => (
                    <tr key={row.age}>
                      <td className="px-4 py-2">{t(`ages.${row.age}`)}</td>
                      <td className="px-4 py-2 text-right">{row.invoices}</td>
                      <td className="px-4 py-2 text-right">
                        {money(row.membershipMinor, data.currency)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {money(row.shopMinor, data.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Block>

          <div className="grid gap-4 lg:grid-cols-2">
            <Block title={t('debtors')}>
              {data.members.length === 0 ? (
                <Empty>{t('noDebts')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.members.map((row) => (
                    <li
                      key={row.member.id}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      <span className="flex flex-col">
                        <Link
                          href={`/members/${row.member.id}`}
                          className="font-medium hover:underline"
                        >
                          {row.member.lastName} {row.member.firstName}
                        </Link>
                        <span className="text-muted-foreground">
                          {row.member.phone} ·{' '}
                          {row.daysOverdue > 0
                            ? t('overdue', { days: row.daysOverdue })
                            : t('dueOn', { date: date(row.oldestDueOn) })}
                        </span>
                      </span>
                      <span className="flex flex-col items-end tabular-nums">
                        <span className="font-medium">{money(row.totalMinor, data.currency)}</span>
                        {row.shopMinor !== '0' && row.membershipMinor !== '0' && (
                          <span className="text-muted-foreground">
                            {t('split', {
                              membership: money(row.membershipMinor, data.currency),
                              shop: money(row.shopMinor, data.currency),
                            })}
                          </span>
                        )}
                        {row.shopMinor !== '0' && row.membershipMinor === '0' && (
                          <span className="text-muted-foreground">{t('shopOnly')}</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={t('dueSoonTitle')}>
              {data.dueSoon.length === 0 ? (
                <Empty>{t('noneDueSoon')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.dueSoon.map((bill) => (
                    <li
                      key={bill.invoiceId}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      <span className="flex flex-col">
                        <Link
                          href={`/members/${bill.member.id}`}
                          className="font-medium hover:underline"
                        >
                          {bill.member.lastName} {bill.member.firstName}
                        </Link>
                        <span className="text-muted-foreground">
                          {bill.member.phone} · {bill.number}
                        </span>
                      </span>
                      <span className="flex flex-col items-end tabular-nums">
                        <span className="font-medium">{money(bill.owedMinor, data.currency)}</span>
                        <span className="text-muted-foreground">{date(bill.dueOn)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
          </div>
        </div>
      )}
    </section>
  );
}
