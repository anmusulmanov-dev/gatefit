import { getTranslations } from 'next-intl/server';

import { getSession } from '@/lib/session';

import { memberScope } from '../members/member-scope';
import { ReportsView } from './reports-view';

export default async function ReportsPage() {
  const t = await getTranslations('reports');
  const session = await getSession();
  const permissions = session.kind === 'authenticated' ? (session.me.staff?.permissions ?? []) : [];
  const allowed =
    permissions.includes('reports.daily') || permissions.includes('reports.financial');
  if (!allowed) {
    const tSettings = await getTranslations('settings');
    return <p className="text-muted-foreground">{tSettings('noAccess')}</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-3xl font-extrabold tracking-tight">{t('title')}</h1>
      <ReportsView scope={await memberScope()} />
    </div>
  );
}
