'use client';

import { type AttendanceDto, type AttendanceRowDto, isoWeekday, localDate } from '@gatefit/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Field } from '@/components/form';
import { Empty, LoadFailed, Loading } from '@/components/page-states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useApiGet } from '@/lib/use-api';
import { cn } from '@/lib/utils';

import type { MemberScope } from './members/member-scope';
import { useMemberLocations } from './members/member-ui';
import { weekdayKey } from './plans/plan-ui';

/** `all`, `morning`, or a training-days group such as `1,3,5`. */
type Filter = string;

/** Every day of a month, `YYYY-MM-DD`. */
function daysOf(firstDay: string, lastDay: string): string[] {
  const count = Number(lastDay.slice(8, 10));
  return Array.from(
    { length: count },
    (_, index) => `${firstDay.slice(0, 8)}${String(index + 1).padStart(2, '0')}`,
  );
}

type Mark = 'came' | 'cameOtherDay' | 'missed' | 'none' | 'outside';

/**
 * What a day shows for a member: green when they came (amber on a day off their training
 * days), red on a past day they were expected and did not, nothing otherwise.
 */
function markOf(row: AttendanceRowDto, day: string, today: string, visits: Set<string>): Mark {
  if (day < row.startsOn || day > row.endsOn) return 'outside';
  const expected = row.trainingDays.length === 0 || row.trainingDays.includes(isoWeekday(day));
  if (visits.has(day)) return expected ? 'came' : 'cameOtherDay';
  return day < today && expected ? 'missed' : 'none';
}

/** The attendance board (docs/TZ.md F-3.3.2): a month of ticks and crosses, by group. */
export function AttendanceBoard({ scope }: { scope: MemberScope }) {
  const t = useTranslations('attendance');
  const tWeek = useTranslations('plans.weekdays');
  const locations = useMemberLocations(scope);
  const [locationId, setLocationId] = useState(scope.currentLocationId ?? '');
  const location =
    locations.data?.find((item) => item.id === locationId) ?? locations.data?.[0] ?? null;
  const thisMonth = location ? localDate(new Date(), location.timezone).slice(0, 7) : '';
  const [month, setMonth] = useState('');
  const shown = month || thisMonth;
  const [filter, setFilter] = useState<Filter>('all');
  const board = useApiGet<AttendanceDto>(
    location && shown ? `/attendance?locationId=${location.id}&month=${shown}` : null,
  );

  if (locations.error) return <LoadFailed onRetry={locations.reload} />;
  if (!locations.data || !location) return null;

  const data = board.data;
  const groupName = (days: number[]) => days.map((day) => tWeek(weekdayKey(day))).join('–');
  const groups = data
    ? [
        ...new Set(
          data.rows
            .filter((row) => row.trainingDays.length > 0)
            .map((row) => row.trainingDays.join(',')),
        ),
      ].sort()
    : [];
  const rows = (data?.rows ?? []).filter((row) =>
    filter === 'all'
      ? true
      : filter === 'morning'
        ? row.morning
        : row.trainingDays.join(',') === filter,
  );
  const days = data ? daysOf(data.firstDay, data.lastDay) : [];

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: t('all') },
    { key: 'morning', label: t('morning') },
    ...groups.map((key) => ({ key, label: groupName(key.split(',').map(Number)) })),
  ];

  return (
    <section className="flex flex-col gap-4" aria-labelledby="attendance-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="attendance-title" className="text-xl font-bold">
          {t('title')}
        </h2>
        <div className="flex flex-wrap gap-3">
          {locations.data.length > 1 && (
            <Field id="attendance-location" label={t('location')}>
              <Select
                id="attendance-location"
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
          <Field id="attendance-month" label={t('month')}>
            <Input
              id="attendance-month"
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

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('filter')}>
        {filters.map((item) => (
          <Button
            key={item.key}
            size="sm"
            variant={filter === item.key ? 'default' : 'outline'}
            aria-pressed={filter === item.key}
            onClick={() => {
              setFilter(item.key);
            }}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {board.error ? (
        <LoadFailed onRetry={board.reload} />
      ) : !data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>{t('empty')}</Empty>
      ) : (
        <>
          <div
            className="overflow-x-auto rounded-lg border bg-card shadow-card"
            aria-busy={board.loading}
          >
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium"
                  >
                    {t('member')}
                  </th>
                  {days.map((day) => (
                    <th
                      key={day}
                      scope="col"
                      className={cn(
                        'min-w-7 px-0.5 py-1 text-center font-normal text-muted-foreground',
                        day === data.today && 'text-foreground font-semibold',
                      )}
                    >
                      <span className="block text-[0.7rem]">
                        {tWeek(weekdayKey(isoWeekday(day)))}
                      </span>
                      <span className="block tabular-nums">{Number(day.slice(8, 10))}</span>
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {t('visits')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const visits = new Set(row.visits);
                  return (
                    <tr key={row.member.id} className="border-b last:border-0 hover:bg-muted/40">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-card px-3 py-1.5 text-left font-normal"
                      >
                        <Link
                          href={`/members/${row.member.id}`}
                          className="block font-medium whitespace-nowrap hover:underline"
                        >
                          {row.member.lastName} {row.member.firstName}
                        </Link>
                        <span className="block text-xs whitespace-nowrap text-muted-foreground">
                          {row.planName}
                          {row.trainingDays.length > 0 && ` · ${groupName(row.trainingDays)}`}
                        </span>
                      </th>
                      {days.map((day) => (
                        <td key={day} className="px-0.5 py-1 text-center">
                          <Cell mark={markOf(row, day, data.today, visits)} />
                        </td>
                      ))}
                      <td className="px-3 py-1.5 text-right tabular-nums">{row.visits.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>
              <Cell mark="came" /> {t('legend.came')}
            </span>
            <span>
              <Cell mark="cameOtherDay" /> {t('legend.otherDay')}
            </span>
            <span>
              <Cell mark="missed" /> {t('legend.missed')}
            </span>
          </p>
        </>
      )}
    </section>
  );
}

function Cell({ mark }: { mark: Mark }) {
  const t = useTranslations('attendance.legend');
  if (mark === 'came') {
    return (
      <span className="font-bold text-ok-ink" title={t('came')}>
        ✓
      </span>
    );
  }
  if (mark === 'cameOtherDay') {
    return (
      <span className="font-bold text-warn-ink" title={t('otherDay')}>
        ✓
      </span>
    );
  }
  if (mark === 'missed') {
    return (
      <span className="font-bold text-no-ink" title={t('missed')}>
        ✗
      </span>
    );
  }
  if (mark === 'outside') {
    return <span className="text-muted-foreground/40">·</span>;
  }
  return null;
}
