import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { STRIPE_JS_URL } from '@mt/shared';
import { FocusHeading } from '@/components/focus-heading';
import { PageHeader } from '@/components/page-header';
import { EmbeddedStripePayment } from '@/components/pay/embedded-stripe';
import { contactLine } from '@/lib/contact';
import { decideEmbeddedPage } from '@/lib/embedded-page-server';
import { t, lp } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

type Props = { params: Promise<{ ref: string; locale?: string }> };

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('embeddedPage.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}
// A payment page with its own nonce-based policy that allows Stripe's origins only (task 20.3): rendered on every request.
export const dynamic = 'force-dynamic';

/**
 * Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 5): paying inside the site with Stripe's embedded Checkout.
 * Stripe's component has no button to go back (Stripe refuses a cancel_url with embedded_page): the page's own link does.
 */
export default async function Page({ params }: Props) {
  await localeFromParams(params);
  const { ref } = await params;
  // Only a GET of the plan, never a POST from the server (lib/embedded-page-server.ts, shared with the simulator's page).
  const { decision, method, methods } = await decideEmbeddedPage(ref, 'stripe');
  // Another component's attempt, a hosted one, someone else's booking, an unknown one: a real 404.
  if (decision === 'notFound') notFound();
  return (
    <>
      <PageHeader title={t('embeddedPage.title')} intro={t('embeddedPage.intro')} headingId="payment-title" />
      <FocusHeading id="payment-title" />
      <div className="container stack section">
        <noscript><p className="notice">{t('embeddedPage.noscript', { contact: contactLine() })}</p></noscript>
        {/* Stripe's form has no way back of its own, so ours comes first. A plain link (not a prefetching <Link>): the
            checkout page has its own policy, loaded with the document. */}
        <p><a className="link-block" href={lp(`/checkout/${encodeURIComponent(ref)}`)}>{t('embeddedPage.backToCheckout')}</a></p>
        {decision === 'show' ? <EmbeddedStripePayment reference={ref} scriptUrl={STRIPE_JS_URL} method={method} methods={methods} /> : null}
        {decision === 'signedOut' ? (
          <>
            <p>{t('embeddedPage.signedOutBody')}</p>
            <p><a className="link-block" href={lp('/account/sign-in')}>{t('embeddedPage.signIn')}</a></p>
          </>
        ) : null}
        {/* Task 20.4: moved to the provider's page, by the fallback or from another tab. Checkout carries on with it there. */}
        {decision === 'elsewhere' ? (
          <>
            <p className="notice" role="status">{t('embeddedPage.elsewhere')}</p>
            <p><a className="btn" href={lp(`/checkout/${encodeURIComponent(ref)}`)}>{t('embeddedPage.carryOn')}</a></p>
          </>
        ) : null}
        {decision === 'notOpen' ? (
          <>
            <p className="notice" role="status">{t('embeddedPage.errors.notOpen')}</p>
            <p><a className="btn" href={lp(`/payments/return?ref=${encodeURIComponent(ref)}`)}>{t('embeddedPage.checkResult')}</a></p>
          </>
        ) : null}
      </div>
    </>
  );
}
