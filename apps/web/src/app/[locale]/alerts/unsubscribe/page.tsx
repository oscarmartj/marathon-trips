import type { Metadata } from 'next';
import { AlertUnsubscribe } from '@/components/alerts/alert-unsubscribe';
import { PageHeader } from '@/components/page-header';
import { t } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { robots: { index: false, follow: false } };
}

export default async function Page({ params }: { params?: Promise<{ locale?: string }> } = {}) {
  await localeFromParams(params);
  return (
    <>
      <PageHeader title={t('alerts.unsubscribe.title')} />
      <div className="container stack">
        <AlertUnsubscribe />
      </div>
    </>
  );
}
