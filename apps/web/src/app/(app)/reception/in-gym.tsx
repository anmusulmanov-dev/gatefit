'use client';

import {
  type InGymDto,
  type InGymMemberDto,
  newIdempotencyKey,
  type ShopTabDto,
  type ShopTabSettledDto,
} from '@gatefit/shared';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { type SubmitEvent, useEffect, useState } from 'react';

import { FormActions, FormMessage } from '@/components/form';
import { Empty, LoadFailed, Loading } from '@/components/page-states';
import { useCan } from '@/components/staff-session';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useApiAction, useApiGet } from '@/lib/use-api';

import { compareMinor, openReceipt, useItemLabel } from '../billing/billing-ui';
import {
  paymentFields,
  type PaymentRow,
  PaymentSplitFields,
  singleRow,
  splitSum,
} from '../billing/payment-split';
import type { MemberScope } from '../members/member-scope';
import { useMemberLocations } from '../members/member-ui';
import { useMoney } from '../plans/plan-ui';
import { ShopSaleDialog } from '../shop/sale-dialog';

/** How often the list asks again when nothing else tells it that someone came or went. */
const REFRESH_MS = 30_000;

/**
 * Who is in the building now (docs/TZ.md F-3.3.1), with what each owes for goods taken
 * (their open tab, F-4.8.1). Staff put goods on a member's tab and let them out, settling
 * the tab on the way or leaving it owed. `version` changes when the desk sees a movement.
 */
export function InGym({
  location,
  version,
}: {
  location: { id: string; timezone: string };
  version?: string | number | null;
}) {
  const t = useTranslations('access.inGym');
  const money = useMoney();
  const format = useFormatter();
  const time = (at: string) => format.dateTime(new Date(at), { timeStyle: 'short' });
  const canExit = useCan('access.manual');
  const canSell = useCan('shop.sell');
  const list = useApiGet<InGymDto>(`/locations/${location.id}/in-gym`);
  const { reload } = list;
  const [leaving, setLeaving] = useState<InGymMemberDto | null>(null);
  const [selling, setSelling] = useState<InGymMemberDto | null>(null);

  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [reload]);
  useEffect(() => {
    if (version !== undefined && version !== null) reload();
  }, [version, reload]);

  const data = list.data;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="in-gym-title">
      <h2 id="in-gym-title" className="flex items-center gap-2 text-lg font-semibold">
        {t('title')}
        {data && <Badge tone="brand">{data.members.length}</Badge>}
      </h2>
      {list.error ? (
        <LoadFailed onRetry={reload} />
      ) : !data ? (
        <Loading />
      ) : data.members.length === 0 ? (
        <Empty>{t('empty')}</Empty>
      ) : (
        <ul className="flex flex-col divide-y overflow-hidden rounded-lg border bg-card shadow-card">
          {data.members.map((entry) => (
            <li
              key={entry.member.id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm"
            >
              <span className="flex min-w-0 flex-col">
                <Link href={`/members/${entry.member.id}`} className="font-medium hover:underline">
                  {entry.member.lastName} {entry.member.firstName}
                </Link>
                <span className="text-muted-foreground">
                  {t('since', { time: time(entry.enteredAt) })}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {entry.tabMinor !== '0' && (
                  <Badge tone="warning">
                    {t('tab', { amount: money(entry.tabMinor, data.currency) })}
                  </Badge>
                )}
                {canSell && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelling(entry);
                    }}
                  >
                    {t('addGoods')}
                  </Button>
                )}
                {canExit && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setLeaving(entry);
                    }}
                  >
                    {t('exit')}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {leaving && data && (
        <ExitDialog
          location={location}
          entry={leaving}
          onClose={() => {
            setLeaving(null);
          }}
          onDone={() => {
            setLeaving(null);
            reload();
          }}
        />
      )}
      {selling && (
        <ShopSaleDialog
          location={location}
          member={selling.member}
          onClose={() => {
            setSelling(null);
          }}
          onDone={() => {
            setSelling(null);
            reload();
          }}
        />
      )}
    </section>
  );
}

/** The in-gym list on the home screen, for the staff member's current location. */
export function InGymAtHome({ scope }: { scope: MemberScope }) {
  const locations = useMemberLocations(scope);
  const location =
    locations.data?.find((item) => item.id === scope.currentLocationId) ??
    locations.data?.[0] ??
    null;
  return location ? <InGym location={location} /> : null;
}

/**
 * Lets a member out. With goods on their tab it shows them and takes the payment (split
 * over methods if need be), or lets them leave owing it.
 */
function ExitDialog({
  location,
  entry,
  onClose,
  onDone,
}: {
  location: { id: string };
  entry: InGymMemberDto;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations();
  const money = useMoney();
  const itemLabel = useItemLabel();
  const canPay = useCan('payments.accept');
  const action = useApiAction();
  const [idempotencyKey] = useState(newIdempotencyKey);
  const hasTab = entry.tabMinor !== '0';
  const tab = useApiGet<ShopTabDto>(
    hasTab ? `/shop/tabs/${entry.member.id}?locationId=${location.id}` : null,
  );
  const [rows, setRows] = useState<PaymentRow[] | null>(null);
  const [paid, setPaid] = useState<ShopTabSettledDto | null>(null);
  const owed = tab.data?.balanceMinor ?? '0';
  const currency = tab.data?.currency ?? 'UZS';
  const paymentRows = rows ?? singleRow(owed, currency);
  const amountMinor = splitSum(paymentRows, currency);
  const name = `${entry.member.lastName} ${entry.member.firstName}`;

  const letOut = () =>
    api.post('/access/exit', { memberId: entry.member.id, locationId: location.id });

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasTab || owed === '0' || !canPay) {
      action.run(letOut, onDone);
      return;
    }
    if (amountMinor === null || amountMinor === '0' || compareMinor(amountMinor, owed) > 0) {
      action.fail(t('billing.invalidAmount'));
      return;
    }
    action.run(async () => {
      const settled = await api.post<ShopTabSettledDto>(
        `/shop/tabs/${entry.member.id}/settle`,
        { locationId: location.id, ...paymentFieldsAsParts(paymentFields(paymentRows, currency)) },
        { idempotencyKey },
      );
      if (!settled.ok) return settled;
      const out = await letOut();
      return out.ok ? settled : { ok: false as const, status: out.status, error: out.error };
    }, setPaid);
  }

  if (paid) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onDone();
        }}
        title={t('access.inGym.leftTitle', { name })}
      >
        <p className="text-sm">
          {paid.tab.balanceMinor === '0'
            ? t('access.inGym.paidAll')
            : t('access.inGym.stillOwes', { amount: money(paid.tab.balanceMinor, currency) })}
        </p>
        <FormActions>
          {paid.payment && (
            <Button
              variant="outline"
              onClick={() => {
                if (paid.payment) openReceipt(paid.payment.id);
              }}
            >
              {t('billing.receipt.print')}
            </Button>
          )}
          <Button onClick={onDone}>{t('common.close')}</Button>
        </FormActions>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('access.inGym.exitTitle', { name })}
    >
      {hasTab && tab.error ? (
        <LoadFailed onRetry={tab.reload} />
      ) : hasTab && !tab.data ? (
        <Loading />
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          {tab.data && tab.data.balanceMinor !== '0' ? (
            <>
              <ul className="flex flex-col divide-y rounded-md border text-sm">
                {tab.data.invoices.flatMap((invoice) =>
                  invoice.items.map((item) => (
                    <li key={item.id} className="flex justify-between gap-3 px-3 py-2">
                      <span>
                        {itemLabel(item)} × {item.quantity}
                      </span>
                      <span className="tabular-nums">{money(item.totalMinor, currency)}</span>
                    </li>
                  )),
                )}
                <li className="flex justify-between gap-3 px-3 py-2 font-semibold">
                  <span>{t('access.inGym.owes')}</span>
                  <span className="tabular-nums">{money(owed, currency)}</span>
                </li>
              </ul>
              {canPay && (
                <PaymentSplitFields
                  idPrefix="exit-pay"
                  rows={paymentRows}
                  onChange={setRows}
                  currency={currency}
                  totalMinor={owed}
                  amountHint={t('billing.amountHint', { currency })}
                />
              )}
            </>
          ) : (
            <p className="text-sm">{t('access.inGym.nothingOwed')}</p>
          )}
          <FormMessage error={action.error} />
          <FormActions>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            {tab.data && owed !== '0' && (
              <Button
                type="button"
                variant="outline"
                disabled={action.pending}
                onClick={() => {
                  action.run(letOut, onDone);
                }}
              >
                {t('access.inGym.leaveOwing')}
              </Button>
            )}
            <Button type="submit" disabled={action.pending}>
              {tab.data && owed !== '0' && canPay && amountMinor
                ? t('access.inGym.payAndExit', { amount: money(amountMinor, currency) })
                : t('access.inGym.exit')}
            </Button>
          </FormActions>
        </form>
      )}
    </Dialog>
  );
}

/** The tab endpoint always takes `payments`, even for one method. */
function paymentFieldsAsParts(fields: ReturnType<typeof paymentFields>) {
  if ('payment' in fields) return { payments: [fields.payment] };
  return fields;
}
