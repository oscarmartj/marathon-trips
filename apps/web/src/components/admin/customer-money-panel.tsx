'use client';

import { t } from '@/lib/i18n-admin';
import { formatMoment } from '@/lib/business-time';
import { moneyOrDash } from '@/lib/reconciliation-panel';
import { formatMoney } from '@/lib/builder';
import { Section, useLoad } from './catalogue/kit';
import { useColumns } from './kit';

interface Money {
  heldMinor: string; overpaymentsMinor: string; customerDebtMinor: string; owedToSuppliersMinor: string | null; marginNotEarnedMinor: string | null; marginEarnedMinor: string; keepSeparateMinor: string; feesMinor: string;
  paidToSuppliersMinor: string; paidBeyondCustomerMoneyMinor: string; tripTravelled: boolean;
}
interface Row { packageId: string; trip: string; currency: string; bookings: number; costsNote: 'ok' | 'no_supplier_costs' | 'costs_in_other_currency'; feesImported: boolean; money: Money; otherCurrencyPaid: Array<{ currency: string; amountMinor: string }> }
interface Total { currency: string; heldMinor: string; keepSeparateMinor: string; marginEarnedMinor: string; customerDebtMinor: string; feesMinor: string; paidToSuppliersMinor: string; paidBeyondCustomerMoneyMinor: string }
interface Unlinked { currency: string; costMinor: string; paidMinor: string; unpaidMinor: string }
interface Report { asOf: string; today: string; rows: Row[]; totals: Total[]; unlinked: Unlinked[] }

const COLUMNS = ['trip', 'bookings', 'held', 'paid', 'ownMoney', 'owed', 'notEarned', 'over', 'debt', 'earned', 'keep', 'fees'] as const;

/** The customer money report (task 4.6): every figure is the API's; the page only formats them. */
export function CustomerMoneyPanel() {
  const { data } = useLoad<Report>('/admin/payments/reports/client-money');
  // Twelve columns cannot be read: four answer "how much am I holding, how much must stay put and what have I earned".
  const cols = useColumns(['trip', 'held', 'keep', 'earned'], COLUMNS);
  if (!data) return null;
  return (
    <Section id="customer-money" title={t('admin.customerMoney.title')}>
      <p>{t('admin.customerMoney.asOf', { when: formatMoment(data.asOf), today: data.today })}</p>
      {data.rows.length === 0 ? <p>{t('admin.customerMoney.none')}</p> : (
        <>
        {cols.toggle}
        <div className="table-wrap">
          <table>
            <caption>{t('admin.customerMoney.caption')}</caption>
            <thead>
              <tr>
                {COLUMNS.filter((k) => cols.visible(k)).map((k) => <th key={k} scope="col">{t(`admin.customerMoney.${k}`)}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={`${r.packageId}-${r.currency}`}>
                  <th scope="row">
                    {r.trip}
                    {r.costsNote !== 'ok' ? <><br /><small>{t(`admin.customerMoney.notes.${r.costsNote}`)}</small></> : null}
                    {!r.feesImported ? <><br /><small>{t('admin.customerMoney.feesNotImported')}</small></> : null}
                    {r.otherCurrencyPaid.length > 0 ? <><br /><small>{t('admin.customerMoney.otherCurrencyPaid', { list: r.otherCurrencyPaid.map((o) => formatMoney(o.amountMinor, o.currency)).join(', ') })}</small></> : null}
                  </th>
                  {cols.visible('bookings') ? <td>{r.bookings}</td> : null}
                  {cols.visible('held') ? <td>{formatMoney(r.money.heldMinor, r.currency)}</td> : null}
                  {cols.visible('paid') ? <td>{formatMoney(r.money.paidToSuppliersMinor, r.currency)}</td> : null}
                  {cols.visible('ownMoney') ? <td>{formatMoney(r.money.paidBeyondCustomerMoneyMinor, r.currency)}</td> : null}
                  {cols.visible('owed') ? <td>{moneyOrDash(r.money.owedToSuppliersMinor, r.currency)}</td> : null}
                  {cols.visible('notEarned') ? <td>{moneyOrDash(r.money.marginNotEarnedMinor, r.currency)}</td> : null}
                  {cols.visible('over') ? <td>{formatMoney(r.money.overpaymentsMinor, r.currency)}</td> : null}
                  {cols.visible('debt') ? <td>{formatMoney(r.money.customerDebtMinor, r.currency)}</td> : null}
                  {cols.visible('earned') ? <td>{formatMoney(r.money.marginEarnedMinor, r.currency)}</td> : null}
                  {cols.visible('keep') ? <td><strong>{formatMoney(r.money.keepSeparateMinor, r.currency)}</strong></td> : null}
                  {cols.visible('fees') ? <td>{formatMoney(r.money.feesMinor, r.currency)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {data.totals.length > 0 ? (
        <>
          <h3>{t('admin.customerMoney.totalsHeading')}</h3>
          <ul>
            {data.totals.map((x) => (
              <li key={x.currency}>{t('admin.customerMoney.totalRow', { currency: x.currency, held: formatMoney(x.heldMinor, x.currency), keep: formatMoney(x.keepSeparateMinor, x.currency), earned: formatMoney(x.marginEarnedMinor, x.currency), debt: formatMoney(x.customerDebtMinor, x.currency), fees: formatMoney(x.feesMinor, x.currency), paid: formatMoney(x.paidToSuppliersMinor, x.currency), own: formatMoney(x.paidBeyondCustomerMoneyMinor, x.currency) })}</li>
            ))}
          </ul>
        </>
      ) : null}
      {data.unlinked.length > 0 ? (
        <>
          <h3>{t('admin.customerMoney.unlinkedHeading')}</h3>
          <ul>
            {data.unlinked.map((u) => <li key={u.currency}>{t('admin.customerMoney.unlinkedRow', { currency: u.currency, cost: formatMoney(u.costMinor, u.currency), paid: formatMoney(u.paidMinor, u.currency), unpaid: formatMoney(u.unpaidMinor, u.currency) })}</li>)}
          </ul>
        </>
      ) : null}
      <p>{t('admin.customerMoney.footer')}</p>
    </Section>
  );
}
