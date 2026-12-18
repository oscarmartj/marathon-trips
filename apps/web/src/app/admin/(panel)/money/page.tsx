import { AdminPage } from '@/components/admin-page';
import { CustomerMoneyPanel } from '@/components/admin/customer-money-panel';
import { AccountantExportPanel } from '@/components/admin/finance/accountant-export-panel';
import { CashForecastPanel } from '@/components/admin/finance/cash-forecast-panel';
import { TripResultPanel } from '@/components/admin/finance/trip-result-panel';
import { MONEY_OVERVIEW_PARTS, canSeeMoneyPart } from '@/lib/money-overview';
import { t } from '@/lib/i18n-admin';
import { getStaffSession } from '@/lib/server-session';

/**
 * Task 19.8: money in one place. Money held for customers and the profit and cash forecast are sections of one page, each
 * only for a session that may read it (the API checks again on every call). The two reports also keep their own pages.
 */
export default async function Page() {
  const session = await getStaffSession();
  const can = (part: keyof typeof MONEY_OVERVIEW_PARTS): boolean => {
    return canSeeMoneyPart(part, session);
  };
  return (
    <AdminPage current="/admin/money" title={t('admin.money.title')} intro={t('admin.money.intro')}>
      <nav aria-label={t('admin.money.jumpLabel')}>
        <ul className="inline-links">
          {can('customerMoney') ? <li><a href="#customer-money">{t('admin.customerMoney.title')}</a></li> : null}
          {can('tripResults') ? <li><a href="#trip-results">{t('admin.money.profitSection')}</a></li> : null}
          {can('customerMoney') ? <li><a href="/admin/customer-money">{t('admin.money.ownPage', { name: t('admin.customerMoney.title') })}</a></li> : null}
          {can('tripResults') ? <li><a href="/admin/trip-results">{t('admin.money.ownPage', { name: t('admin.nav.tripResults') })}</a></li> : null}
        </ul>
      </nav>
      {can('customerMoney') ? <CustomerMoneyPanel /> : null}
      {can('tripResults') ? <TripResultPanel /> : null}
      {can('forecast') ? <CashForecastPanel /> : null}
      {can('export') ? <AccountantExportPanel /> : null}
      {!can('customerMoney') && !can('tripResults') && !can('forecast') && !can('export') ? <p className="notice" role="note">{t('admin.money.nothing')}</p> : null}
    </AdminPage>
  );
}
