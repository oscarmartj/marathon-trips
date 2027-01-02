'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaymentRefreshView } from '@mt/shared';
import { Status } from '@/components/auth/field';
import { api } from '@/lib/api-client';
import { REFRESH_EVERY_MS, REFRESH_MAX_TRIES, canCarryOn, outcomeOf, refreshErrorOf } from '@/lib/checkout';
import type { RefreshError } from '@/lib/checkout';
import { t, lp } from '@/lib/i18n';

type Answer = { view: PaymentRefreshView } | { error: RefreshError };

/**
 * Where the customer lands after the provider's page (task 3.5). The address only names the booking; what is said about
 * the payment comes from the API, which reads the provider when the payment is still open. A payment is never reported
 * as received on the strength of the address or of this page being opened.
 */
export function PaymentReturn({ reference }: { reference: string }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [tries, setTries] = useState(0);
  const [checking, setChecking] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const r = await api<PaymentRefreshView>(`/booking-requests/${encodeURIComponent(reference)}/payments/refresh`, { method: 'POST', body: {} });
      if (r.status === 200) setAnswer({ view: r.body as PaymentRefreshView });
      else setAnswer({ error: refreshErrorOf(r.status, r.body.code) });
    } catch {
      setAnswer({ error: 'network' });
    } finally {
      setChecking(false);
      setTries((n) => n + 1);
    }
  }, [reference]);

  useEffect(() => {
    void check();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [check]);

  const outcome = answer && 'view' in answer ? outcomeOf(answer.view) : null;
  // Keep asking, a few times, while the provider has not given its final answer.
  useEffect(() => {
    if (outcome === 'processing' && tries < REFRESH_MAX_TRIES && !checking) timer.current = setTimeout(() => void check(), REFRESH_EVERY_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [outcome, tries, checking, check]);

  const booking = lp(`/account/bookings/${encodeURIComponent(reference)}`);
  if (!answer) return <p className="notice" role="status">{t('paymentReturn.checking')}</p>;
  if ('error' in answer) {
    return (
      <div className="stack">
        <Status message={t(answer.error === 'signedOut' ? 'paymentReturn.signedOut' : answer.error === 'unconfirmed' ? 'paymentReturn.unconfirmed' : answer.error === 'delayed' ? 'paymentReturn.delayed' : answer.error === 'unavailable' ? 'paymentReturn.unavailable' : 'paymentReturn.network')} />
        {answer.error === 'unavailable' || answer.error === 'unconfirmed' || answer.error === 'network' ? <p><button className="btn" type="button" disabled={checking} onClick={() => void check()}>{t('paymentReturn.checkAgain')}</button></p> : null}
        <p><Link href={answer.error === 'signedOut' ? lp('/account/sign-in') : booking}>{t(answer.error === 'signedOut' ? 'paymentReturn.signIn' : 'paymentReturn.viewBooking')}</Link></p>
      </div>
    );
  }
  return <PaymentReturnPanel reference={reference} view={answer.view} tries={tries} checking={checking} check={() => { setTries(0); void check(); }} />;
}

/** What the page says of an answer of the API. It has no state of its own, so it is tested without a browser. */
export function PaymentReturnPanel({ reference, view, tries, checking, check }: { reference: string; view: PaymentRefreshView; tries: number; checking: boolean; check: () => void }) {
  const outcome = outcomeOf(view);
  const booking = lp(`/account/bookings/${encodeURIComponent(reference)}`);
  // Task 20.4: they came back without paying (the provider's own "back"): it is not "being processed", it is not finished.
  const unfinished = canCarryOn(view, tries);
  const key = unfinished ? 'notFinished' : outcome;
  return (
    <div className="stack" aria-live="polite">
      <h2>{t(`paymentReturn.${key}Heading`)}</h2>
      <p className={outcome === 'paid' || outcome === 'beingChecked' ? 'notice' : undefined} role="status">{t(`paymentReturn.${key}`)}</p>
      {/* Task 10.4: money in for a request that was not confirmed on its own (it waits for review); never "confirmed" here. */}
      {outcome === 'paid' && view.bookingStatus === 'requested' ? <p>{t('paymentReturn.paidUnderReview')}</p> : null}
      <dl>
        <div>
          <dt>{t('paymentReturn.bookingStatus')}</dt>
          <dd>{t(`bookingRequest.status.${view.bookingStatus}`)}</dd>
        </div>
      </dl>
      {unfinished ? <p><Link className="btn" href={lp(`/checkout/${encodeURIComponent(reference)}`)}>{t('paymentReturn.carryOn')}</Link></p> : null}
      {outcome === 'processing' && tries >= REFRESH_MAX_TRIES ? <p><button className={unfinished ? 'btn btn--plain' : 'btn'} type="button" disabled={checking} onClick={check}>{t('paymentReturn.checkAgain')}</button></p> : null}
      {outcome === 'failed' || outcome === 'none' ? <p><Link className="btn" href={lp(`/checkout/${encodeURIComponent(reference)}`)}>{t('paymentReturn.tryAgain')}</Link></p> : null}
      <p><Link href={booking}>{t('paymentReturn.viewBooking')}</Link></p>
    </div>
  );
}
