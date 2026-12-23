import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FocusHeading } from '@/components/focus-heading';
import { PageHeader } from '@/components/page-header';
import { EmbeddedSimulatorPayment } from '@/components/pay/embedded-simulator';
import { contactLine } from '@/lib/contact';
import { decideEmbeddedPage } from '@/lib/embedded-page-server';
import { t, lp } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

type Props = { params: Promise<{ ref: string; locale?: string }> };

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('embeddedPage.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}
// A payment page with its own nonce-based policy that frames the simulator (task 20.1): rendered on every request.
export const dynamic = 'force-dynamic';

/** Task 20.1: paying inside the site with the payment simulator (development, test and ci only). */
export default async function Page({ params }: Props) {
  await localeFromParams(params);
  const { ref } = await params;
  // Only a GET of the plan, never a POST from the server (lib/embedded-page-server.ts, shared with Stripe's page).
  const { decision, method, methods } = await decideEmbeddedPage(ref, 'simulator');
  // Another component's attempt, a hosted one, someone else's booking, an unknown one: a real 404.
  if (decision === 'notFound') notFound();
  return (
    <>
      <PageHeader title={t('embeddedPage.title')} intro={t('embeddedPage.intro')} headingId="payment-title" />
      <FocusHeading id="payment-title" />
      <div className="container stack section">
        <noscript><p className="notice">{t('embeddedPage.noscript', { contact: contactLine() })}</p></noscript>
        {decision === 'show' ? <EmbeddedSimulatorPayment reference={ref} method={method} methods={methods} /> : null}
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
        {/* A plain link back (not a prefetching <Link>): the checkout page has its own policy, loaded with the document. */}
        <p><a className="link-block" href={lp(`/checkout/${encodeURIComponent(ref)}`)}>{t('embeddedPage.backToCheckout')}</a></p>
      </div>
    </>
  );
}
