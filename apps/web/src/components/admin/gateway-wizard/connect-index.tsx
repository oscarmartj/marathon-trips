'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { statusText } from '@/lib/gateways-panel';
import type { AccountView } from '@/lib/gateways-panel';
import { notCreatableText, wizardHref } from '@/lib/gateway-wizard-panel';
import type { SetupGuideItem } from '@/lib/gateway-wizard-panel';
import { Status } from '../../auth/field';
import { errorMessage } from '../step-up';

/** Production: no test accounts are added there (the API's own reason). */
function isProduction(guides: SetupGuideItem[]): boolean {
  return guides.some((g) => g.creatableReason === 'account_mode_not_for_environment');
}

function nameOf(guides: SetupGuideItem[], key: string): string {
  return guides.find((g) => g.adapterKey === key)?.displayName ?? key;
}

/** The gateways and accounts, each with a link to its setup. Reads only; the API checks `payments.providerAccount.read`. */
export function ConnectIndexView({ guides, accounts }: { guides: SetupGuideItem[]; accounts: AccountView[] }) {
  const production = isProduction(guides);
  return (
    <div className="stack">
      {production ? <p className="notice" role="note">{t('admin.gatewaySetup.production')}</p> : null}
      <section className="stack" aria-labelledby="connect-gateways-title">
        <h2 id="connect-gateways-title">{t('admin.gatewaySetup.index.gatewaysTitle')}</h2>
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.gatewaySetup.index.gatewaysCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.gatewaySetup.index.gateway')}</th>
                <th scope="col">{t('admin.gatewaySetup.index.status')}</th>
                <th scope="col">{t('admin.gatewaySetup.index.here')}</th>
                <th scope="col">{t('admin.gatewaySetup.index.start')}</th>
              </tr>
            </thead>
            <tbody>
              {guides.map((g) => (
                <tr key={g.adapterKey} data-adapter={g.adapterKey}>
                  <th scope="row">{g.displayName}</th>
                  <td>{t(`admin.gateways.adapterStatus.${['verified', 'experimental', 'planned'].includes(g.status) ? g.status : 'unknown'}`)}</td>
                  <td>{g.creatable ? t('admin.gateways.catalogue.creatable') : notCreatableText(g.creatableReason)}</td>
                  <td><a className="link-block" href={wizardHref(g.adapterKey)}>{t('admin.gatewaySetup.index.startLink', { gateway: g.displayName })}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="stack" aria-labelledby="connect-accounts-title">
        <h2 id="connect-accounts-title">{t('admin.gatewaySetup.index.accountsTitle')}</h2>
        {accounts.length === 0 ? <p>{t('admin.gatewaySetup.index.none')}</p> : (
          <div className="table-wrap">
            <table className="table">
              <caption>{t('admin.gatewaySetup.index.accountsCaption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('admin.gatewaySetup.index.account')}</th>
                  <th scope="col">{t('admin.gatewaySetup.index.gateway')}</th>
                  <th scope="col">{t('admin.gatewaySetup.index.status')}</th>
                  <th scope="col">{t('admin.gatewaySetup.index.open')}</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <th scope="row">{a.displayName}</th>
                    <td>{nameOf(guides, a.adapterKey)}</td>
                    <td>{statusText(a.status)}</td>
                    <td><a className="link-block" href={wizardHref(a.adapterKey, a.id)}>{t('admin.gatewaySetup.index.openLink', { account: a.displayName })}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function ConnectIndex() {
  const [data, setData] = useState<{ guides: SetupGuideItem[]; accounts: AccountView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const [g, a] = await Promise.all([api('/admin/payments/setup-guides'), api('/admin/payments/provider-accounts')]);
      if (g.status !== 200) return setError(errorMessage(g));
      setData({ guides: (g.body as { items?: SetupGuideItem[] }).items ?? [], accounts: a.status === 200 ? ((a.body as { items?: AccountView[] }).items ?? []) : [] });
    })();
  }, []);
  if (!data) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;
  return <ConnectIndexView guides={data.guides} accounts={data.accounts} />;
}
