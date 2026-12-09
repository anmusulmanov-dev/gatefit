import { getTranslations } from 'next-intl/server';

import { memberScope } from '../members/member-scope';
import { RequirePermission } from '../settings/require-permission';
import { AttendanceDayReport } from './attendance-day-report';

export default async function ReportsPage() {
  const t = await getTranslations('reports');
  return (
    <RequirePermission permission="reports.daily">
      <div className="flex flex-col gap-6">
        <h1 className="text-3xl font-extrabold tracking-tight">{t('title')}</h1>
        <AttendanceDayReport scope={await memberScope()} />
      </div>
    </RequirePermission>
  );
}
