'use client';

import { useEffect, useState } from 'react';
import type { EmbeddedPaymentView } from '@mt/shared';
import { Status } from '@/components/auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { embeddedPageErrorKey, safeSimulatorFrame } from '@/lib/embedded-page';
import { t, lp } from '@/lib/i18n';

type Loaded = { kind: 'loading' } | { kind: 'error'; key: string } | { kind: 'ok'; view: EmbeddedPaymentView; frame: string | null };

/**
 * Task 20.1: the payment simulator's component, mounted on our page (development, test and ci only). It asks the API for
 * what to mount and shows the amount the API returns. The frame is ours, has no script and holds no card field; when the
 * customer finishes there, the frame's own link takes the whole window to the return page, which asks the API.
 */
export function EmbeddedSimulatorPayment({ reference }: { reference: string }) {
  const [state, setState] = useState<Loaded>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api<EmbeddedPaymentView>(`/booking-requests/${encodeURIComponent(reference)}/payments/embedded`, { method: 'POST', body: { component: 'simulator' } })
      .then((r) => {
        if (cancelled) return;
        if (r.status !== 200) return setState({ kind: 'error', key: embeddedPageErrorKey(r.status, r.body.code) });
        const view = r.body as EmbeddedPaymentView;
        const frame = view.mount?.component === 'simulator' ? safeSimulatorFrame(view.mount.frameUrl) : null;
        if (view.mount && !frame) return setState({ kind: 'error', key: 'generic' });
        setState({ kind: 'ok', view, frame });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'error', key: 'network' });
      });
    return () => {
      cancelled = true;
    };
  }, [reference]);

  const booking = lp(`/account/bookings/${encodeURIComponent(reference)}`);
  const result = lp(`/payments/return?ref=${encodeURIComponent(reference)}`);
  if (state.kind === 'loading') return <p className="notice" role="status">{t('embeddedPage.loading')}</p>;
  if (state.kind === 'error') {
    return (
      <div className="stack">
        <Status message={t(`embeddedPage.errors.${state.key}`)} />
        <p><a href={state.key === 'signedOut' ? lp('/account/sign-in') : booking}>{t(state.key === 'signedOut' ? 'embeddedPage.signIn' : 'embeddedPage.viewBooking')}</a></p>
      </div>
    );
  }
  const v = state.view;
  if (!state.frame) {
    // Not waiting for the customer (being processed, or no longer payable here): never "paid" on this page.
    return (
      <div className="stack">
        <p className="notice" role="status">{t(v.status === 'pending' ? 'embeddedPage.pending' : 'embeddedPage.notWaiting')}</p>
        <p><a className="btn" href={result}>{t('embeddedPage.checkResult')}</a></p>
      </div>
    );
  }
  return (
    <div className="stack">
      <p><strong>{t('embeddedPage.amount', { amount: formatMoney(v.amountMinor, v.currency) })}</strong></p>
      <p>{t('embeddedPage.simulatorNote')}</p>
      <iframe
        className="embedded-payment"
        title={t('embeddedPage.frameTitle')}
        src={state.frame}
        sandbox="allow-forms allow-same-origin allow-top-navigation-by-user-activation"
        referrerPolicy="no-referrer"
        width="100%"
        height="420"
      />
      <p>{t('embeddedPage.afterNote')}</p>
    </div>
  );
}
