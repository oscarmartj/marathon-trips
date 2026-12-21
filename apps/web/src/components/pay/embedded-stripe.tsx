'use client';

import { useEffect, useRef, useState } from 'react';
import type { EmbeddedPaymentView } from '@mt/shared';
import { Status } from '@/components/auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { loadScriptOnce } from '@/lib/card-page';
import { embeddedPageErrorKey, mountStripeCheckout, safeStripeMount } from '@/lib/embedded-page';
import type { StripeFactory } from '@/lib/embedded-page';
import { t, lp } from '@/lib/i18n';

type Mount = { clientSecret: string; publishableKey: string };
type Loaded = { kind: 'loading' } | { kind: 'error'; key: string } | { kind: 'ok'; view: EmbeddedPaymentView; mount: Mount | null };

/**
 * Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 5): Stripe's embedded Checkout on our page. It asks the
 * API for what to mount, loads Stripe.js from js.stripe.com (never bundled or self-hosted) and mounts the form; card
 * details stay inside Stripe's frames. The session's client secret stays in memory and goes only to Stripe.js. After a
 * payment Stripe takes the customer to the return page, which asks the API: this page never says a payment was received.
 */
// Types only from @mt/shared: a value import would bring the validation library into the page, whose start-up probe of
// `new Function` the page's policy refuses (the e2e of task 20.3 watches for that). The script URL comes from the page.
export function EmbeddedStripePayment({ reference, scriptUrl }: { reference: string; scriptUrl: string }) {
  const [state, setState] = useState<Loaded>({ kind: 'loading' });
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<EmbeddedPaymentView>(`/booking-requests/${encodeURIComponent(reference)}/payments/embedded`, { method: 'POST', body: { component: 'stripe' } })
      .then((r) => {
        if (cancelled) return;
        if (r.status !== 200) return setState({ kind: 'error', key: embeddedPageErrorKey(r.status, r.body.code) });
        const view = r.body as EmbeddedPaymentView;
        const mount = view.mount ? safeStripeMount(view.mount) : null;
        if (view.mount && !mount) return setState({ kind: 'error', key: 'generic' });
        setState({ kind: 'ok', view, mount });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'error', key: 'network' });
      });
    return () => {
      cancelled = true;
    };
  }, [reference]);

  const mount = state.kind === 'ok' ? state.mount : null;
  useEffect(() => {
    if (!mount || !container.current) return;
    let cancelled = false;
    let unmount: (() => void) | undefined;
    mountStripeCheckout({
      load: () => loadScriptOnce(scriptUrl),
      stripe: () => (window as unknown as { Stripe?: StripeFactory }).Stripe,
      container: container.current,
    }, mount).then((done) => {
      if (cancelled) done();
      else unmount = done;
    }).catch(() => {
      // The script was blocked or did not load, or the key does not fit the session: say so; the way back stays.
      if (!cancelled) setState({ kind: 'error', key: 'componentFailed' });
    });
    return () => {
      cancelled = true;
      unmount?.();
    };
  }, [mount, scriptUrl]);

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
  if (!state.mount) {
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
      <p>{t('embeddedPage.stripeNote')}</p>
      <div ref={container} className="embedded-payment" aria-label={t('embeddedPage.frameTitle')} role="group" />
      <p>{t('embeddedPage.afterNote')}</p>
    </div>
  );
}
