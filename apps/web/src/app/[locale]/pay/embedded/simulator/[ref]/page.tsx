import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { PaymentPlanView } from '@mt/shared';
import { business } from '@mt/shared/brand';
import { PageHeader } from '@/components/page-header';
import { EmbeddedSimulatorPayment } from '@/components/pay/embedded-simulator';
import { apiBase } from '@/lib/api-proxy';
import { isBookingReference } from '@/lib/checkout';
import { embeddedPageDecision } from '@/lib/embedded-page';
import type { EmbeddedPageDecision } from '@/lib/embedded-page';
import { t, lp } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

type Props = { params: Promise<{ ref: string; locale?: string }> };

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('embeddedPage.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}
// A payment page with its own nonce-based policy that frames the simulator (task 20.1): rendered on every request.
export const dynamic = 'force-dynamic';

/**
 * Only a GET of the customer's own payment plan, with their session: never a POST from the server (no CSRF to work
 * around, and a prefetch can create nothing at the gateway). The browser asks for what to mount (plan 20.1, section 4).
 */
async function decide(reference: string): Promise<EmbeddedPageDecision> {
  // As the checkout page: an address that cannot be a booking, or no answer, asks to sign in (nothing is said about it).
  if (!isBookingReference(reference)) return 'signedOut';
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return 'signedOut';
    const res = await fetch(`${apiBase()}/booking-requests/${reference}/payment-plan`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store' });
    return embeddedPageDecision('simulator', { status: res.status, ...(res.ok ? { plan: (await res.json()) as PaymentPlanView } : {}) });
  } catch {
    return 'signedOut';
  }
}

/** Task 20.1: paying inside the site with the payment simulator (development, test and ci only). */
export default async function Page({ params }: Props) {
  await localeFromParams(params);
  const { ref } = await params;
  const decision = await decide(ref);
  // Another component's attempt, a hosted one, someone else's booking, an unknown one: a real 404.
  if (decision === 'notFound') notFound();
  const contact = [business.contactEmail, business.contactPhone].filter(Boolean).join(' · ');
  return (
    <>
      <PageHeader title={t('embeddedPage.title')} intro={t('embeddedPage.intro')} />
      <div className="container stack section">
        <noscript><p className="notice">{t('embeddedPage.noscript', { contact })}</p></noscript>
        {decision === 'show' ? <EmbeddedSimulatorPayment reference={ref} /> : null}
        {decision === 'signedOut' ? (
          <>
            <p>{t('embeddedPage.signedOutBody')}</p>
            <p><a href={lp('/account/sign-in')}>{t('embeddedPage.signIn')}</a></p>
          </>
        ) : null}
        {decision === 'notOpen' ? (
          <>
            <p className="notice" role="status">{t('embeddedPage.errors.notOpen')}</p>
            <p><a className="btn" href={lp(`/payments/return?ref=${encodeURIComponent(ref)}`)}>{t('embeddedPage.checkResult')}</a></p>
          </>
        ) : null}
        {/* A plain link back (not a prefetching <Link>): the checkout page has its own policy, loaded with the document. */}
        <p><a href={lp(`/checkout/${encodeURIComponent(ref)}`)}>{t('embeddedPage.backToCheckout')}</a></p>
      </div>
    </>
  );
}
