'use client';

import { type ApiError, localDate } from '@gatefit/shared';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';

import { Field } from '@/components/form';
import { Empty, LoadFailed } from '@/components/page-states';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

import type { MemberScope } from '../members/member-scope';
import { useMemberLocations } from '../members/member-ui';

export const listClass =
  'flex flex-col divide-y overflow-hidden rounded-lg border bg-card shadow-card [&>li]:transition-colors [&>li:hover]:bg-muted/50';

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/** The locations the caller may report on and the one chosen. */
export function useReportLocation(scope: MemberScope) {
  const locations = useMemberLocations(scope);
  const [locationId, setLocationId] = useState(scope.currentLocationId ?? '');
  const location =
    locations.data?.find((item) => item.id === locationId) ?? locations.data?.[0] ?? null;
  const today = location ? localDate(new Date(), location.timezone) : '';
  return { locations, location, setLocationId, today };
}

export function LocationField({
  id,
  locations,
  value,
  onChange,
}: {
  id: string;
  locations: { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations('reports');
  if (locations.length < 2) return null;
  return (
    <Field id={id} label={t('location')}>
      <Select
        id={id}
        className="w-48"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {locations.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** A period of days, this month so far until changed. */
export function usePeriod(today: string) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const shownTo = to || today;
  const shownFrom = from || (shownTo ? `${shownTo.slice(0, 7)}-01` : '');
  return { from: shownFrom, to: shownTo, setFrom, setTo };
}

export function PeriodFields({
  id,
  today,
  period,
}: {
  id: string;
  today: string;
  period: ReturnType<typeof usePeriod>;
}) {
  const t = useTranslations('reports');
  return (
    <>
      <Field id={`${id}-from`} label={t('from')}>
        <Input
          id={`${id}-from`}
          type="date"
          className="w-44"
          value={period.from}
          max={period.to}
          onChange={(event) => {
            period.setFrom(event.target.value);
          }}
        />
      </Field>
      <Field id={`${id}-to`} label={t('to')}>
        <Input
          id={`${id}-to`}
          type="date"
          className="w-44"
          value={period.to}
          min={period.from}
          max={today}
          onChange={(event) => {
            period.setTo(event.target.value);
          }}
        />
      </Field>
    </>
  );
}

/** A report that did not load: the tariff may lack the module, or the request failed. */
export function ReportFailed({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const t = useTranslations('errors');
  if (error.code === 'MODULE_NOT_AVAILABLE') {
    return <Empty>{t('MODULE_NOT_AVAILABLE')}</Empty>;
  }
  return <LoadFailed onRetry={onRetry} />;
}

export function SectionHeader({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 id={id} className="text-xl font-bold">
        {title}
      </h2>
      <div className="flex flex-wrap gap-3">{children}</div>
    </div>
  );
}
