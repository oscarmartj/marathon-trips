import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { PaymentReturn } from '@/components/checkout/payment-return';
import { isBookingReference } from '@/lib/checkout';
import { contactLine } from '@/lib/contact';
import { t, lp } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

type Props = { params?: Promise<{ locale?: string }>; searchParams: Promise<{ ref?: string | string[] }> };

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('paymentReturn.title'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

/** Where the payment provider sends the customer back to. `?ref=` only names the booking; the API says what happened. */
export default async function Page({ params, searchParams }: Props) {
  await localeFromParams(params);
  const ref = (await searchParams).ref;
  if (!isBookingReference(ref)) {
    return (
      <>
        <PageHeader title={t('paymentReturn.invalidTitle')} />
        <div className="container stack section">
          <p>{t('paymentReturn.invalidBody')}</p>
          <p>{t('paymentReturn.invalidPaid')}</p>
          {/* The account works signed in or out; the sign-in page would ask a signed-in customer to start again. */}
          <p><Link href={lp('/account')}>{t('payLink.toAccount')}</Link></p>
          <p>{t('paymentReturn.contact', { contact: contactLine() })}</p>
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader title={t('paymentReturn.title')} />
      <div className="container stack section">
        <noscript><p className="notice">{t('paymentReturn.noscript')}</p></noscript>
        <PaymentReturn reference={ref} />
      </div>
    </>
  );
}
