import { getTranslations } from 'next-intl/server';

import { getSession } from '@/lib/session';

import { AttendanceBoard } from './attendance-board';
import { DailyReport } from './daily-report';
import { memberScope } from './members/member-scope';
import { MonthlyReport } from './monthly-report';
import { InGymAtHome } from './reception/in-gym';

export default async function HomePage() {
  const t = await getTranslations();
  const session = await getSession();
  const canReport =
    session.kind === 'authenticated' &&
    (session.me.staff?.permissions.includes('reports.daily') ?? false);
  const canSeeInGym =
    session.kind === 'authenticated' &&
    (session.me.staff?.permissions.includes('access.read') ?? false);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-extrabold tracking-tight">{t('web.home.title')}</h1>
        {!canReport && <p className="text-muted-foreground">{t('web.home.subtitle')}</p>}
      </div>
      {canSeeInGym && <InGymAtHome scope={await memberScope()} />}
      {canSeeInGym && <AttendanceBoard scope={await memberScope()} />}
      {canReport && <DailyReport scope={await memberScope()} />}
      {canReport && <MonthlyReport scope={await memberScope()} />}
    </div>
  );
}
