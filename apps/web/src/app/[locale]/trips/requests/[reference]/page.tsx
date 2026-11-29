import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import type { PaymentPlanView } from '@mt/shared';
import { PageHeader } from '@/components/page-header';
import { RequestConfirmation, type RequestView } from '@/components/booking/request-confirmation';
import { apiBase } from '@/lib/api-proxy';
import { t, lp } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

type Props = { params: Promise<{ reference: string; locale?: string }> };

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('bookingRequest.confirmation.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

/**
 * The customer's own request, read with their session; anything else is a 404. Task 10.4: for a request, its payment
 * plan says whether paying the deposit now confirms it (the API decides; nothing is worked out here).
 */
async function load(reference: string): Promise<{ view: RequestView; instant: boolean } | null> {
  if (!/^MT-[0-9A-HJKMNP-TV-Z]{6}$/.test(reference ?? '')) return null;
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return null;
    const get = (path: string) => fetch(`${apiBase()}/booking-requests/${reference}${path}`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store' });
    const res = await get('');
    if (!res.ok) return null;
    const view = (await res.json()) as RequestView;
    if (view.status !== 'requested') return { view, instant: false };
    const plan = await get('/payment-plan');
    const instant = plan.ok ? ((await plan.json()) as PaymentPlanView).instant === true : false;
    return { view, instant };
  } catch {
    return null;
  }
}

export default async function Page({ params }: Props) {
  await localeFromParams(params);
  const loaded = await load((await params).reference);
  if (loaded) return <RequestConfirmation view={loaded.view} instant={loaded.instant} />;
  // Unknown, someone else's, or signed out: the same page, which says nothing about whether the reference exists.
  return (
    <>
      <PageHeader title={t('bookingRequest.confirmation.notFoundTitle')} />
      <div className="container stack section">
        <p>{t('bookingRequest.confirmation.notFoundBody')}</p>
        <p>
          <Link href={lp('/account/sign-in')}>{t('bookingRequest.signIn')}</Link>
        </p>
      </div>
    </>
  );
}
