'use client';

import { DESK_PAYMENT_METHODS, type DeskPaymentMethod, type PaymentInput } from '@gatefit/shared';
import { useTranslations } from 'next-intl';

import { Field } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { compareMinor, fromTyped, PaymentMethodSelect, toTyped } from './billing-ui';

/** One part of a payment as typed at the desk: a method and an amount in major units. */
export interface PaymentRow {
  method: DeskPaymentMethod;
  typed: string;
}

/** The whole amount by one method: how every payment form starts. */
export function singleRow(
  totalMinor: string,
  currency: string,
  method: DeskPaymentMethod = 'cash',
): PaymentRow[] {
  return [{ method, typed: toTyped(totalMinor, currency) }];
}

/** All the parts together in minor units, or null when one of them is not an amount. */
export function splitSum(rows: readonly PaymentRow[], currency: string): string | null {
  let sum = 0n;
  for (const row of rows) {
    const minor = fromTyped(row.typed, currency);
    if (minor === null) return null;
    sum += BigInt(minor);
  }
  return sum.toString();
}

/**
 * The request fields for the money taken (docs/TZ.md F-4.1.1): one method as `payment`,
 * several as `payments`, nothing when every part is "0". Call after `splitSum` succeeded.
 */
export function paymentFields(
  rows: readonly PaymentRow[],
  currency: string,
): { payment: PaymentInput } | { payments: PaymentInput[] } | Record<string, never> {
  const parts = rows.flatMap((row) => {
    const amountMinor = fromTyped(row.typed, currency);
    return amountMinor && amountMinor !== '0' ? [{ method: row.method, amountMinor }] : [];
  });
  if (parts.length === 0) return {};
  const [only] = parts;
  return parts.length === 1 && only ? { payment: only } : { payments: parts };
}

/**
 * Method and amount fields of a payment, with a button to take part of it another way:
 * cash, the card terminal and a card transfer, each at most once.
 */
export function PaymentSplitFields({
  idPrefix,
  rows,
  onChange,
  currency,
  totalMinor,
  amountHint,
  lockSingleAmount = false,
}: {
  idPrefix: string;
  rows: PaymentRow[];
  onChange: (rows: PaymentRow[]) => void;
  currency: string;
  /** What is due now: a new part starts with what the others leave of it. */
  totalMinor: string;
  amountHint?: string;
  /** A walk-in pays the whole amount: with one method the amount cannot be changed. */
  lockSingleAmount?: boolean;
}) {
  const t = useTranslations('billing');
  const used = new Set(rows.map((row) => row.method));
  const free = DESK_PAYMENT_METHODS.filter((method) => !used.has(method));

  const update = (index: number, change: Partial<PaymentRow>) => {
    onChange(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  };

  const addPart = () => {
    const method = free[0];
    if (!method) return;
    const sum = splitSum(rows, currency);
    const left =
      sum !== null && compareMinor(sum, totalMinor) < 0
        ? (BigInt(totalMinor) - BigInt(sum)).toString()
        : null;
    onChange([...rows, { method, typed: left ? toTyped(left, currency) : '' }]);
  };

  return (
    <div className="flex flex-col gap-3">
      {rows.map((row, index) => {
        const suffix = index === 0 ? '' : `-${String(index + 1)}`;
        const methodId = `${idPrefix}-method${suffix}`;
        const amountId = `${idPrefix}-amount${suffix}`;
        return (
          <div key={index} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <Field
              id={methodId}
              label={index === 0 ? t('method') : t('split.methodN', { n: index + 1 })}
            >
              <PaymentMethodSelect
                id={methodId}
                value={row.method}
                onChange={(method) => {
                  // A method taken by another part swaps with it, so each stays unique.
                  const other = rows.findIndex(
                    (item, at) => at !== index && item.method === method,
                  );
                  onChange(
                    rows.map((item, at) =>
                      at === index
                        ? { ...item, method }
                        : at === other
                          ? { ...item, method: row.method }
                          : item,
                    ),
                  );
                }}
              />
            </Field>
            <Field
              id={amountId}
              label={index === 0 ? t('amount') : t('split.amountN', { n: index + 1 })}
              hint={index === 0 ? amountHint : undefined}
            >
              <Input
                id={amountId}
                inputMode="decimal"
                value={row.typed}
                disabled={lockSingleAmount && rows.length === 1}
                onChange={(event) => {
                  update(index, { typed: event.target.value });
                }}
              />
            </Field>
            {rows.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onChange(rows.filter((_, at) => at !== index));
                }}
              >
                {t('split.remove')}
              </Button>
            ) : (
              <span aria-hidden />
            )}
          </div>
        );
      })}
      {free.length > 0 && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={addPart}>
          {t('split.add')}
        </Button>
      )}
    </div>
  );
}
