'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { useCan } from '@/components/staff-session';

import type { MemberScope } from '../members/member-scope';
import { AttendanceDayReport } from './attendance-day-report';
import { CashReport } from './cash-report';
import { DebtReport } from './debt-report';
import { PlansReport } from './plans-report';

type Tab = 'attendance' | 'plans' | 'cash' | 'debts';

/** The reports page: one report at a time, those the caller may read. */
export function ReportsView({ scope }: { scope: MemberScope }) {
  const t = useTranslations('reports.tabs');
  const daily = useCan('reports.daily');
  const financial = useCan('reports.financial');
  const tabs: Tab[] = [
    ...(daily ? (['attendance'] as const) : []),
    ...(financial ? (['plans', 'cash', 'debts'] as const) : []),
  ];
  const [chosen, setChosen] = useState<Tab | null>(null);
  const tab = chosen && tabs.includes(chosen) ? chosen : tabs[0];

  return (
    <div className="flex flex-col gap-6">
      {tabs.length > 1 && (
        <div role="tablist" className="flex flex-wrap gap-1">
          {tabs.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={item === tab}
              aria-current={item === tab ? 'page' : undefined}
              className="gf-nav-link px-3 py-1.5 text-sm font-semibold"
              onClick={() => {
                setChosen(item);
              }}
            >
              {t(item)}
            </button>
          ))}
        </div>
      )}
      {tab === 'attendance' && <AttendanceDayReport scope={scope} />}
      {tab === 'plans' && <PlansReport scope={scope} />}
      {tab === 'cash' && <CashReport scope={scope} />}
      {tab === 'debts' && <DebtReport scope={scope} />}
    </div>
  );
}
