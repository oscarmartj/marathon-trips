'use client';

import { useEffect, useRef } from 'react';
import type { PaymentMethod } from '@mt/shared';
import { loadScriptOnce } from '@/lib/card-page';
import { mountStripeCheckout, safeStripeMount, titleFrames, withinDeadline } from '@/lib/embedded-page';
import type { StripeFactory } from '@/lib/embedded-page';
import { t } from '@/lib/i18n';
import { EmbeddedPayment } from './embedded-payment';

type Mount = { clientSecret: string; publishableKey: string };

/**
 * Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 5): Stripe's embedded Checkout on our page. It loads Stripe.js
 * from js.stripe.com (never bundled or self-hosted) and mounts the form; card details stay inside Stripe's frames. The
 * session's client secret stays in memory and goes only to Stripe.js. After a payment Stripe takes the customer to the
 * return page, which asks the API. Task 20.4: a script that is blocked, fails or takes too long is a form that failed;
 * Stripe documents no event for a form that is ready or broken, so the other ways to pay are always on the page.
 */
// Types only from @mt/shared: a value import would bring the validation library into the page, whose start-up probe of
// `new Function` the page's policy refuses (the e2e of task 20.3 watches for that). The script URL comes from the page.
export function EmbeddedStripePayment({ reference, scriptUrl, method = 'card', methods = [] }: { reference: string; scriptUrl: string; method?: PaymentMethod; methods?: readonly PaymentMethod[] }) {
  return (
    <EmbeddedPayment reference={reference} component="stripe" method={method} methods={methods} parse={safeStripeMount} note={t('embeddedPage.stripeNote')} form={(mount, failed) => <StripeForm mount={mount} scriptUrl={scriptUrl} failed={failed} />} />
  );
}

function StripeForm({ mount, scriptUrl, failed }: { mount: Mount; scriptUrl: string; failed: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    let cancelled = false;
    let unmount: (() => void) | undefined;
    // Stripe makes the frames: one it leaves without a title gets ours.
    const untitle = titleFrames(el, t('embeddedPage.frameTitle'));
    withinDeadline(mountStripeCheckout({
      load: () => loadScriptOnce(scriptUrl),
      stripe: () => (window as unknown as { Stripe?: StripeFactory }).Stripe,
      container: el,
    }, mount)).then((done) => {
      if (cancelled) done();
      else unmount = done;
    }).catch(() => {
      // The script was blocked or did not load in time, or the key does not fit the session.
      if (!cancelled) failed();
    });
    return () => {
      cancelled = true;
      untitle();
      unmount?.();
    };
  }, [mount, scriptUrl, failed]);
  return <div ref={container} className="embedded-payment" aria-label={t('embeddedPage.frameTitle')} role="group" />;
}
