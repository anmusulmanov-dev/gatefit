'use client';

import {
  type AttendanceDayDto,
  type AttendanceDayRowDto,
  LONG_ABSENT_DAYS,
  localDate,
} from '@gatefit/shared';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';

import { Field } from '@/components/form';
import { Empty, LoadFailed, Loading } from '@/components/page-states';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useApiGet } from '@/lib/use-api';

import { Stat } from '../daily-report';
import type { MemberScope } from '../members/member-scope';
import { useMemberLocations } from '../members/member-ui';
import { useCalendarDate, weekdayKey } from '../plans/plan-ui';

const listClass =
  'flex flex-col divide-y overflow-hidden rounded-lg border bg-card shadow-card [&>li]:transition-colors [&>li:hover]:bg-muted/50';

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/**
 * A location's day of visits (docs/TZ.md F-8.1.2): who was expected by their training days
 * and who came, who came on another day than theirs, the no-shows and the long absent.
 */
export function AttendanceDayReport({ scope }: { scope: MemberScope }) {
  const t = useTranslations('reports.attendanceDay');
  const tWeek = useTranslations('plans.weekdays');
  const format = useFormatter();
  const date = useCalendarDate();
  const locations = useMemberLocations(scope);
  const [locationId, setLocationId] = useState(scope.currentLocationId ?? '');
  const location =
    locations.data?.find((item) => item.id === locationId) ?? locations.data?.[0] ?? null;
  const today = location ? localDate(new Date(), location.timezone) : '';
  const [day, setDay] = useState('');
  const shown = day || today;
  const report = useApiGet<AttendanceDayDto>(
    location && shown ? `/reports/attendance-day?locationId=${location.id}&date=${shown}` : null,
  );

  if (locations.error) {
    return <LoadFailed onRetry={locations.reload} />;
  }
  if (!locations.data) {
    return <Loading />;
  }
  if (!location) {
    return <Empty>{t('noLocation')}</Empty>;
  }

  const time = (at: string) => format.dateTime(new Date(at), { timeStyle: 'short' });
  const groupName = (days: number[], morning: boolean) => {
    const name =
      days.length === 0 ? t('anyDay') : days.map((item) => tWeek(weekdayKey(item))).join('–');
    return morning ? `${name} · ${t('morning')}` : name;
  };
  const memberLink = (row: AttendanceDayRowDto) => (
    <Link href={`/members/${row.member.id}`} className="font-medium hover:underline">
      {row.member.lastName} {row.member.firstName}
    </Link>
  );
  const data = report.data;
  const isToday = data?.date === data?.today;
  const maxHour = Math.max(1, ...(data?.byHour.map((line) => line.entries) ?? []));

  return (
    <section className="flex flex-col gap-4" aria-labelledby="attendance-day-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="attendance-day-title" className="text-xl font-bold">
          {t('title')}
        </h2>
        <div className="flex flex-wrap gap-3">
          {locations.data.length > 1 && (
            <Field id="attendance-day-location" label={t('location')}>
              <Select
                id="attendance-day-location"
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
          <Field id="attendance-day-date" label={t('date')}>
            <Input
              id="attendance-day-date"
              type="date"
              className="w-44"
              value={shown}
              max={today}
              onChange={(event) => {
                setDay(event.target.value);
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
        <div className="flex flex-col gap-6" aria-busy={report.loading}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Stat
              hero
              label={t('expectedCame')}
              value={`${data.summary.expectedCame} / ${data.summary.expected}`}
              hint={t('missedHint', { count: data.missed.length })}
            />
            <Stat
              label={t('came')}
              value={String(data.visits.members)}
              hint={t('cameHint', { entries: data.visits.entries, refused: data.visits.refused })}
            />
            {data.inGymNow !== null && <Stat label={t('inGymNow')} value={String(data.inGymNow)} />}
            <Stat
              label={t('offSchedule')}
              value={String(data.summary.offSchedule)}
              hint={
                data.summary.otherVisitors > 0
                  ? t('otherVisitors', { count: data.summary.otherVisitors })
                  : undefined
              }
            />
            <Stat
              label={t('inForce')}
              value={String(data.summary.inForce)}
              hint={
                data.summary.frozen > 0 ? t('frozen', { count: data.summary.frozen }) : undefined
              }
            />
            <Stat
              label={t('longAbsent', { days: LONG_ABSENT_DAYS })}
              value={String(data.longAbsent.length)}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Block title={t('byGroup')}>
              {data.byGroup.length === 0 ? (
                <Empty>{t('noMembers')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.byGroup.map((group) => (
                    <li
                      key={`${group.morning ? 'm' : 'a'}${group.trainingDays.join(',')}`}
                      className="flex justify-between gap-3 px-4 py-2 text-sm"
                    >
                      <span>
                        {groupName(group.trainingDays, group.morning)}
                        {!group.expected && (
                          <span className="text-muted-foreground"> · {t('notTheirDay')}</span>
                        )}
                      </span>
                      <span className="font-medium tabular-nums">
                        {t('cameOf', { came: group.came, members: group.members })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={t('byPlan')}>
              {data.byPlan.length === 0 ? (
                <Empty>{t('noMembers')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.byPlan.map((plan) => (
                    <li
                      key={plan.planName}
                      className="flex justify-between gap-3 px-4 py-2 text-sm"
                    >
                      <span>{plan.planName}</span>
                      <span className="font-medium tabular-nums">
                        {t('cameOf', { came: plan.came, members: plan.members })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={t('byHour')}>
              {data.byHour.length === 0 ? (
                <Empty>{t('noVisits')}</Empty>
              ) : (
                <ul className="flex flex-col gap-1 rounded-lg border bg-card p-3 shadow-card">
                  {data.byHour.map((line) => (
                    <li key={line.hour} className="flex items-center gap-2 text-sm">
                      <span className="w-12 shrink-0 tabular-nums text-muted-foreground">
                        {String(line.hour).padStart(2, '0')}:00
                      </span>
                      <span
                        className="h-3 rounded-sm bg-primary"
                        style={{ width: `${(line.entries / maxHour) * 100}%` }}
                        aria-hidden
                      />
                      <span className="shrink-0 tabular-nums">{line.entries}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Block title={t('cameTitle')}>
              {data.came.length === 0 ? (
                <Empty>{t('noVisits')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.came.map((row) => (
                    <li
                      key={row.member.id}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      <span>
                        <span className="tabular-nums text-muted-foreground">
                          {row.firstEntryAt ? time(row.firstEntryAt) : ''}
                        </span>{' '}
                        {memberLink(row)}
                      </span>
                      <span className="text-muted-foreground">
                        {row.planName === null
                          ? t('noMembership')
                          : row.expected
                            ? row.planName
                            : `${row.planName} · ${t('offScheduleTag')}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={isToday ? t('missedTodayTitle') : t('missedTitle')}>
              {data.missed.length === 0 ? (
                <Empty>{t('noneMissed')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.missed.map((row) => (
                    <li
                      key={row.member.id}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      {memberLink(row)}
                      <span className="text-muted-foreground">
                        {groupName(row.trainingDays, row.morning)} · {row.member.phone}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Block>
            <Block title={t('longAbsentTitle')}>
              {data.longAbsent.length === 0 ? (
                <Empty>{t('noneLongAbsent')}</Empty>
              ) : (
                <ul className={listClass}>
                  {data.longAbsent.map((row) => (
                    <li
                      key={row.member.id}
                      className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm"
                    >
                      {memberLink(row)}
                      <span className="text-muted-foreground">
                        {row.lastVisitOn
                          ? t('lastVisit', { date: date(row.lastVisitOn) })
                          : t('neverCame')}{' '}
                        · {row.member.phone}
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
