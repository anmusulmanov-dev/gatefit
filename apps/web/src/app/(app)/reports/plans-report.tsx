'use client';

import type { PlanReportDto } from '@gatefit/shared';
import { useTranslations } from 'next-intl';

import { Empty, Loading } from '@/components/page-states';
import { useApiGet } from '@/lib/use-api';

import type { MemberScope } from '../members/member-scope';
import { useMoney } from '../plans/plan-ui';
import {
  LocationField,
  PeriodFields,
  ReportFailed,
  SectionHeader,
  usePeriod,
  useReportLocation,
} from './report-ui';

/** Each plan: holders today, frozen, ending soon, sold and visits in a period (F-8.2.1). */
export function PlansReport({ scope }: { scope: MemberScope }) {
  const t = useTranslations('reports.plans');
  const money = useMoney();
  const { locations, location, setLocationId, today } = useReportLocation(scope);
  const period = usePeriod(today);
  const report = useApiGet<PlanReportDto>(
    location && period.to
      ? `/reports/plans?locationId=${location.id}&from=${period.from}&to=${period.to}`
      : null,
  );

  if (!locations.data) return <Loading />;
  if (!location) return null;
  const data = report.data;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="plans-report-title">
      <SectionHeader id="plans-report-title" title={t('title')}>
        <LocationField
          id="plans-report-location"
          locations={locations.data}
          value={location.id}
          onChange={setLocationId}
        />
        <PeriodFields id="plans-report" today={today} period={period} />
      </SectionHeader>
      {report.error ? (
        <ReportFailed error={report.error} onRetry={report.reload} />
      ) : !data ? (
        <Loading />
      ) : data.plans.length === 0 ? (
        <Empty>{t('empty')}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card shadow-card">
          <table className="w-full text-sm" aria-busy={report.loading}>
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">{t('plan')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('active')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('frozen')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('endingSoon')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('sold')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('soldAmount')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('visits')}</th>
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {data.plans.map((plan) => (
                <tr key={plan.planName}>
                  <td className="px-4 py-2 font-medium">{plan.planName}</td>
                  <td className="px-4 py-2 text-right">{plan.active}</td>
                  <td className="px-4 py-2 text-right">{plan.frozen}</td>
                  <td className="px-4 py-2 text-right">{plan.endingSoon}</td>
                  <td className="px-4 py-2 text-right">{plan.sold}</td>
                  <td className="px-4 py-2 text-right">{money(plan.soldMinor, data.currency)}</td>
                  <td className="px-4 py-2 text-right">{plan.visits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
