'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { flushSync } from 'react-dom';
import type { EmbeddedComponent, EmbeddedPaymentView, PaymentMethod } from '@mt/shared';
import { Status } from '@/components/auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { contactLine } from '@/lib/contact';
import { embeddedPageErrorKey, viewState, waysFor } from '@/lib/embedded-page';
import { t, lp } from '@/lib/i18n';
import { carryOnBody, createStarter, providerPageBody, startOutcome, transferBody, transferMethods } from '@/lib/payment-start';
import type { StartBody } from '@/lib/payment-start';
import { useReloadOnReturn } from '@/lib/use-reload-on-return';

/** `state` is a key of WAYS (lib/embedded-page.ts). */
type Loaded<M> = { state: string; view?: EmbeddedPaymentView; mount?: M };

/**
 * The embedded payment page's own part (tasks 20.1 and 20.3; plan docs/plans/20.4-embedded-fallback.md, sections 3.2, 3.3 and
 * 3.8), the same for every component: it asks the API what to mount, shows the amount the API returns, says where things
 * stand in one live region, and always offers the other ways to pay, because a provider's form can fail without telling
 * us. Only one payment is ever open: the form is taken away before another way is asked for, and the API closes the
 * payment at the gateway before it opens the next. It never says a payment was received: the result page asks the API.
 */
export function EmbeddedPayment<M>({ reference, component, method, methods, parse, note, form }: {
  reference: string;
  component: EmbeddedComponent;
  /** The payment's method and the methods open now, from the plan the server read. */
  method: PaymentMethod;
  methods: readonly PaymentMethod[];
  /** What the component mounts with, checked, or null if it is not what it should be. */
  parse: (mount: NonNullable<EmbeddedPaymentView['mount']>) => M | null;
  note: string;
  /** The component itself; it calls `failed` when it could not be shown. */
  form: (mount: M, failed: () => void) => ReactNode;
}) {
  const [now, setNow] = useState<Loaded<M> | null>(null);
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const [send] = useState(() => createStarter({ send: (body, key) => api(`/booking-requests/${encodeURIComponent(reference)}/payments`, { method: 'POST', body, headers: { 'Idempotency-Key': key } }) }));
  const problem = useRef<HTMLDivElement>(null);
  useReloadOnReturn();

  useEffect(() => {
    let cancelled = false;
    api<EmbeddedPaymentView>(`/booking-requests/${encodeURIComponent(reference)}/payments/embedded`, { method: 'POST', body: { component } })
      .then((r) => {
        if (cancelled) return;
        if (r.status !== 200) return setNow({ state: embeddedPageErrorKey(r.status, r.body.code) });
        const view = r.body as EmbeddedPaymentView;
        const mount = view.mount ? parse(view.mount) : null;
        if (view.mount && !mount) return setNow({ state: 'generic' });
        setNow({ state: viewState(view, mount !== null), view, ...(mount ? { mount } : {}) });
      })
      .catch(() => {
        if (!cancelled) setNow({ state: 'network' });
      });
    return () => {
      cancelled = true;
    };
    // `parse` is a plain function of the component's module.
  }, [reference, component, parse]);

  const failed = useCallback(() => setNow((n) => (n?.state === 'mounted' ? { state: 'componentFailed', ...(n.view ? { view: n.view } : {}) } : n)), []);

  async function start(body: StartBody) {
    // A ref, not the state: two clicks in one frame are one request.
    if (going.current) return;
    going.current = true;
    // The form goes first, and is gone before the request leaves (flushSync), so nobody pays in it while its payment is
    // being closed.
    flushSync(() => {
      setBusy(true);
      setNow((n) => ({ state: 'leaving', ...(n?.view ? { view: n.view } : {}) }));
    });
    const stay = (key: string) => {
      flushSync(() => {
        setBusy(false);
        setNow((n) => ({ state: `start.${key}`, ...(n?.view ? { view: n.view } : {}) }));
      });
      // The button that was pressed went with the form: the message takes its focus (criterion C6).
      problem.current?.focus();
    };
    try {
      const { answer: r } = await send(body);
      const to = startOutcome(r.status, r.body, reference);
      // Full page loads: each payment page has a policy of its own, set with its document.
      if (to.kind === 'leave') return window.location.assign(to.url);
      if (to.kind === 'page') return window.location.assign(lp(to.path));
      if (to.kind === 'checkout') return window.location.assign(lp(`/checkout/${encodeURIComponent(reference)}`));
      if (to.kind === 'result') return window.location.assign(lp(`/payments/return?ref=${encodeURIComponent(reference)}`));
      stay(to.key);
    } catch {
      stay('network');
    } finally {
      going.current = false;
      setBusy(false);
    }
  }

  return (
    <EmbeddedPaymentPanel
      reference={reference} state={now?.state ?? 'loading'} view={now?.view} busy={busy} method={method} methods={methods} note={note}
      form={now?.state === 'mounted' && now.mount ? form(now.mount, failed) : null}
      problem={problem} start={(body) => void start(body)} retry={() => window.location.reload()}
    />
  );
}

const WAITS: Readonly<Record<string, string>> = {
  loading: 'embeddedPage.loading', leaving: 'embeddedPage.leaving', pending: 'embeddedPage.pending', stuck: 'embeddedPage.stuck', settled: 'embeddedPage.notWaiting', ended: 'embeddedPage.ended',
};

/** What the page shows in each state (a key of WAYS, `loading` or `leaving`): rendered on its own in the tests. */
export function EmbeddedPaymentPanel({ reference, state, view, busy, method, methods, note, form, problem, start, retry }: {
  reference: string; state: string; view?: EmbeddedPaymentView; busy: boolean; method: PaymentMethod; methods: readonly PaymentMethod[]; note: string; form: ReactNode; problem?: Ref<HTMLDivElement>;
  start: (body: StartBody) => void; retry: () => void;
}) {
  const contact = contactLine();
  const ways = state === 'loading' || state === 'leaving' ? [] : waysFor(state);
  const has = (w: (typeof ways)[number]) => ways.includes(w);
  const booking = lp(`/account/bookings/${encodeURIComponent(reference)}`);
  const transfers = has('transfer') ? transferMethods(methods) : [];
  // The provider's page needs an account that takes a new payment; one already there is only carried on.
  const provider = has('provider') && (state === 'notEmbedded' || methods.includes(method));
  const error = state.startsWith('start.') ? t(`checkout.errors.${state.slice(6)}`, { contact }) : WAITS[state] || state === 'mounted' ? null : t(`embeddedPage.errors.${state}`, { contact });

  return (
    <div className="stack">
      {/* One region from the first render, so each change of state is read out (WCAG 4.1.3). */}
      <div role="status" aria-live="polite">{WAITS[state] ? <p className="notice">{t(WAITS[state], { contact })}</p> : null}</div>
      {/* Focusable by the page only: a failed way to pay leaves the focus here. */}
      <div ref={problem} tabIndex={-1} className="focus-landing"><Status message={error} /></div>
      {view && state !== 'pending' && state !== 'settled' && state !== 'ended' ? <p><strong>{t('embeddedPage.amount', { amount: formatMoney(view.amountMinor, view.currency) })}</strong></p> : null}
      {form ? (
        <>
          <p>{note}</p>
          {form}
          <p>{t('embeddedPage.afterNote')}</p>
        </>
      ) : null}
      {has('retry') ? <p><button className="btn" type="button" disabled={busy} onClick={retry}>{t('embeddedPage.ways.retry')}</button></p> : null}
      {has('result') ? <p><a className="btn" href={lp(`/payments/return?ref=${encodeURIComponent(reference)}`)}>{t('embeddedPage.checkResult')}</a></p> : null}
      {provider || transfers.length > 0 || has('checkout') ? (
        <section className="stack" aria-labelledby="other-ways-heading">
          <h2 id="other-ways-heading">{t(state === 'ended' || state === 'notOpen' ? 'embeddedPage.ways.againHeading' : 'embeddedPage.ways.heading')}</h2>
          {state !== 'notEmbedded' && (provider || transfers.length > 0) ? <p>{t(state === 'mounted' ? 'embeddedPage.ways.intro' : 'embeddedPage.ways.oneAtATime')}</p> : null}
          <ul className="payment-ways">
            {provider ? <li><button className="btn btn--plain" type="button" disabled={busy} onClick={() => start(state === 'notEmbedded' ? carryOnBody(method) : providerPageBody(method))}>{t('embeddedPage.ways.provider')}</button></li> : null}
            {transfers.map((m) => (
              <li key={m}><button className="btn btn--plain" type="button" disabled={busy} onClick={() => start(transferBody(m))}>{t('embeddedPage.ways.transfer', { method: t(`checkout.methods.${m}`) })}</button></li>
            ))}
            {has('checkout') ? <li><a className="link-block" href={lp(`/checkout/${encodeURIComponent(reference)}`)}>{t(state === 'ended' || state === 'notOpen' ? 'embeddedPage.ways.again' : 'embeddedPage.ways.checkout')}</a></li> : null}
          </ul>
        </section>
      ) : null}
      {has('booking') ? <p><a className="link-block" href={booking}>{t('embeddedPage.viewBooking')}</a></p> : null}
      {has('signIn') ? <p><a className="link-block" href={lp('/account/sign-in')}>{t('embeddedPage.signIn')}</a></p> : null}
      {has('contact') ? <p>{t('embeddedPage.ways.contact', { contact })}</p> : null}
    </div>
  );
}
