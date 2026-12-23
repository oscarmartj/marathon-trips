'use client';

import Link from 'next/link';
import { CancellationPolicyTerms } from '@/components/cancellation/policy-terms';
import { useRef, useState } from 'react';
import type { CheckoutTermsView, ManualInstructionsView, PaymentMethod, PaymentPlanView } from '@mt/shared';
import { Status } from '@/components/auth/field';
import { api } from '@/lib/api-client';
import { formatMoney } from '@/lib/builder';
import { formatDate } from '@/lib/catalogue-format';
import { acceptTermsBody, checkoutErrorKey, formatInstant, safeEmbeddedPage, safeRedirect } from '@/lib/checkout';
import { contactLine } from '@/lib/contact';
import { t, lp } from '@/lib/i18n';
import { checkoutStartBody, createKeyring, offeredMethods, restartBody, startErrorKey } from '@/lib/payment-start';
import { useReloadOnReturn } from '@/lib/use-reload-on-return';
import { TransferInstructions } from './transfer-instructions';

/** The terms in paragraphs: blank lines separate them, as in the content manager. */
const paragraphs = (body: string): string[] => body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

/**
 * Checkout (task 3.5): the plan as the API holds it, the methods the API says are open for the customer's country, the
 * booking terms with their version, and one button. The page sends a method, never an amount; the provider's own page
 * takes the payment details.
 * Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, section 3.4): a payment that already waits can always be carried on, or
 * closed for another method; one on its way is only waited for; and a refusal says why.
 */
export function CheckoutForm({ plan: initialPlan, initialTerms }: { plan: PaymentPlanView; initialTerms: CheckoutTermsView }) {
  const [plan, setPlan] = useState(initialPlan);
  const methods = offeredMethods(plan);
  const [terms, setTerms] = useState(initialTerms);
  const [method, setMethod] = useState<PaymentMethod | ''>(plan.liveAttempt && methods.includes(plan.liveAttempt.method) ? plan.liveAttempt.method : methods.includes('card') ? 'card' : (methods[0] ?? ''));
  const [accepted, setAccepted] = useState(initialTerms.acceptedAt !== null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The bank transfer details the API holds for this booking, from the plan or from the request just made.
  const [manual, setManual] = useState<ManualInstructionsView | null>(plan.manualIntent);
  // One key per exact request: a retry of the same choice is the same payment, another choice is a new one.
  const [keys] = useState(() => createKeyring());
  // Whether the refusal can be settled by closing the payment that waits (the API's reason `waiting`).
  const [canRestart, setCanRestart] = useState(false);
  const going = useRef(false);
  useReloadOnReturn();

  const fail = (key: string) => setError(t(`checkout.errors.${key}`, { contact: contactLine() }));

  /** The plan as it is now: what waits, what is due and which methods are open. A failed read keeps the one shown. */
  async function reloadPlan(): Promise<void> {
    const r = await api<PaymentPlanView>(`/booking-requests/${encodeURIComponent(plan.reference)}/payment-plan`).catch(() => null);
    if (r?.status !== 200 || !Array.isArray(r.body.items)) return;
    const next = r.body as PaymentPlanView;
    setPlan(next);
    // A method no longer offered is not left chosen where nobody can see it.
    const offered = offeredMethods(next);
    setMethod((m) => (m !== '' && offered.includes(m) ? m : (offered[0] ?? '')));
  }

  async function reloadTerms(): Promise<void> {
    const r = await api<CheckoutTermsView>(`/booking-requests/${encodeURIComponent(plan.reference)}/checkout-terms`);
    if (r.status === 200 && typeof r.body.digest === 'string') {
      setTerms(r.body as CheckoutTermsView);
      setAccepted(r.body.acceptedAt != null);
    }
  }

  async function pay(restart = false) {
    // A ref, not the state: two clicks in one frame are one request.
    if (going.current) return;
    setError(null);
    setCanRestart(false);
    if (!method) return fail('chooseMethod');
    if (!accepted) return fail('acceptFirst');
    going.current = true;
    setBusy(true);
    try {
      if (terms.acceptedAt === null) {
        const a = await api<{ acceptedAt: string }>(`/booking-requests/${encodeURIComponent(plan.reference)}/terms-acceptance`, { method: 'POST', body: acceptTermsBody(terms) });
        if (a.status !== 200) {
          if (a.body.code === 'terms_changed' || a.body.code === 'cancellation_policy_changed') await reloadTerms().then(() => setAccepted(false));
          fail(checkoutErrorKey(a.status, a.body.code));
          return;
        }
        setTerms({ ...terms, acceptedAt: a.body.acceptedAt });
      }
      const body = restart ? restartBody(method) : checkoutStartBody(method, plan.liveAttempt);
      const r = await api<{ status: string; reason?: string; nextAction?: { type: string; url: string }; manual?: ManualInstructionsView }>(`/booking-requests/${encodeURIComponent(plan.reference)}/payments`, {
        method: 'POST', body, headers: { 'Idempotency-Key': keys.keyFor(body) },
      });
      if (r.status === 201) {
        // A transfer has no page to go to: show where to send the money and stay here.
        if (r.body.manual) {
          setManual(r.body.manual);
          // That request is over: the next payment from this page, the balance say, is a new one on a fresh plan.
          keys.reset();
          await reloadPlan();
          return;
        }
        // Task 20.1: inside the site, on our page for the gateway's component. A full page load, never a client-side
        // navigation: that page's Content-Security-Policy is its own (it may frame the gateway), set per document.
        if (r.body.nextAction?.type === 'embedded') {
          const page = safeEmbeddedPage(r.body.nextAction.url, plan.reference);
          if (page) {
            window.location.assign(lp(page));
            return;
          }
          fail('badRedirect');
          return;
        }
        const target = r.body.nextAction?.type === 'redirect' ? safeRedirect(r.body.nextAction.url) : null;
        if (target) {
          window.location.assign(target);
          return;
        }
        // No page to go to (the payment is already settled or closed): the return page says where it stands.
        if (!r.body.nextAction) {
          keys.reset();
          window.location.assign(lp(`/payments/return?ref=${encodeURIComponent(plan.reference)}`));
          return;
        }
        fail('badRedirect');
        return;
      }
      // Money came in meanwhile: never "try again" here, the return page says so and leads back to what is left to pay.
      if (r.body.code === 'payment_already_recorded') {
        keys.reset();
        window.location.assign(lp(`/payments/return?ref=${encodeURIComponent(plan.reference)}`));
        return;
      }
      if (r.body.code === 'terms_not_accepted') await reloadTerms().then(() => setAccepted(false));
      if (r.body.code === 'payment_attempt_in_progress' || r.body.code === 'no_payment_method_available') await reloadPlan();
      const key = startErrorKey(r.status, r.body);
      setCanRestart(key === 'waiting');
      fail(key);
    } catch {
      fail('network');
    } finally {
      going.current = false;
      setBusy(false);
    }
  }

  const live = plan.liveAttempt;
  const onItsWay = live?.status === 'pending';
  const waiting = !live ? null : onItsWay ? 'pending' : live.resumable === false ? 'stuck' : live.hostedComponent ? 'hosted' : 'open';
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void pay();
      }}
    >
      <section className="stack" aria-labelledby="plan-heading">
        <h2 id="plan-heading">{t('checkout.planHeading')}</h2>
        <dl>
          <div>
            <dt>{t('checkout.reference')}</dt>
            <dd>{plan.reference}</dd>
          </div>
          {plan.items.map((i) => (
            <div key={i.sequence}>
              <dt>{t(`checkout.item.${i.kind}`)}</dt>
              <dd>
                {t('checkout.itemLine', { amount: formatMoney(i.amountMinor, plan.currency), date: formatDate(i.dueDate) })}
                {' · '}
                {i.paidMinor !== '0' ? t('checkout.itemPaid', { amount: formatMoney(i.paidMinor, plan.currency) }) : t('checkout.itemUnpaid')}
              </dd>
            </div>
          ))}
        </dl>
        {plan.nextPayable ? <p><strong>{t('checkout.payNow', { amount: formatMoney(plan.nextPayable.amountMinor, plan.currency) })}</strong></p> : null}
        {waiting ? <p className="notice" role="status">{t(`checkout.attempt.${waiting}`)}{waiting === 'open' || waiting === 'hosted' ? ` ${t('checkout.attempt.switch')}` : ''}</p> : null}
        {/* Money may be on its way: nothing here starts another payment (the API would refuse it too). */}
        {onItsWay ? <p><a className="btn" href={lp(`/payments/return?ref=${encodeURIComponent(plan.reference)}`)}>{t('embeddedPage.checkResult')}</a></p> : null}
        {plan.depositDueBy ? <p>{t('checkout.payNowUntil', { when: formatInstant(plan.depositDueBy) })}</p> : null}
      </section>

      {manual ? <TransferInstructions instructions={manual} /> : null}

      {onItsWay ? null : (
      <>
      <fieldset className="stack">
        <legend>{t('checkout.methodsHeading')}</legend>
        <p>{t('checkout.methodsNote')}</p>
        {methods.map((m) => (
          <label key={m} className="choice">
            <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} />
            <span>{t(`checkout.methods.${m}`)}{live?.resumable === true && live.method === m ? ` ${t('checkout.attempt.this')}` : ''}</span>
          </label>
        ))}
        <p>{t('checkout.detailsNote')}</p>
      </fieldset>

      <section className="stack" aria-labelledby="terms-heading">
        <h2 id="terms-heading">{t('checkout.termsHeading')}</h2>
        <p>{t('checkout.termsVersion', { version: terms.version })}</p>
        {/* Focusable so a keyboard can scroll the text. */}
        <div className="terms-text" tabIndex={0} role="region" aria-label={t('checkout.termsText')}>
          <h3>{terms.title}</h3>
          {terms.intro ? <p>{terms.intro}</p> : null}
          {paragraphs(terms.body).map((p, i) => <p key={i}>{p}</p>)}
        </div>
        <p><Link href={lp('/legal/terms')} target="_blank" rel="noopener">{t('checkout.termsFull')}</Link></p>
        {/* Task 6.4: the booking's own cancellation policy is part of what is accepted. */}
        <CancellationPolicyTerms policy={terms.cancellationPolicy ?? null} headingLevel={3} />
        <label className="choice">
          <input type="checkbox" name="terms" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} aria-describedby={error ? 'checkout-status' : undefined} />
          <span>{t('checkout.termsAccept', { version: terms.version })}</span>
        </label>
        {terms.acceptedAt ? <p>{t('checkout.termsAccepted', { when: formatInstant(terms.acceptedAt) })}</p> : null}
      </section>

      <div id="checkout-status">
        <Status message={error} />
        {canRestart && !busy ? <p><button className="btn btn--plain" type="button" onClick={() => void pay(true)}>{t('checkout.closeAndRestart')}</button></p> : null}
        {busy ? <p className="notice" role="status">{t('checkout.paying')}</p> : null}
      </div>
      <p>
        <button className="btn" type="submit" disabled={busy} aria-disabled={busy}>
          {t('checkout.pay')}
        </button>
      </p>
      </>
      )}
    </form>
  );
}
