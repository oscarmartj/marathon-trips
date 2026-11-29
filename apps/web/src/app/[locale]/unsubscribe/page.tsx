import type { Metadata } from 'next';
import { PageHeader } from '@/components/page-header';
import { MailUnsubscribe } from '@/components/privacy/mail-unsubscribe';
import { t } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { title: t('mailUnsubscribe.title'), robots: { index: false, follow: false } };
}

export default async function Page({ params }: { params?: Promise<{ locale?: string }> } = {}) {
  await localeFromParams(params);
  return (
    <>
      <PageHeader title={t('mailUnsubscribe.title')} />
      <div className="container stack section">
        <MailUnsubscribe />
      </div>
    </>
  );
}
