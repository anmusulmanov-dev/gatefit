import { getTranslations } from 'next-intl/server';

import { memberScope } from '../../members/member-scope';
import { RequirePermission } from '../require-permission';
import { SectionHeader } from '../section-header';
import { TelegramSettings } from './telegram-settings';

export default async function TelegramSettingsPage() {
  const t = await getTranslations('settings.nav');
  return (
    <RequirePermission permission="reports.daily">
      <SectionHeader title={t('telegram')} />
      <TelegramSettings scope={await memberScope()} />
    </RequirePermission>
  );
}
