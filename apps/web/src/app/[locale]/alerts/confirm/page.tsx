import type { Metadata } from 'next';
import { AlertConfirm } from '@/components/alerts/alert-confirm';
import { PageHeader } from '@/components/page-header';
import { t } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

// The link is private to one person: keep it out of search results.
export async function generateMetadata({ params }: { params?: Promise<{ locale?: string }> }): Promise<Metadata> {
  await localeFromParams(params);
  return { robots: { index: false, follow: false } };
}

export default async function Page({ params }: { params?: Promise<{ locale?: string }> } = {}) {
  await localeFromParams(params);
  return (
    <>
      <PageHeader title={t('alerts.confirm.title')} intro={t('alerts.confirm.intro')} />
      <div className="container stack">
        <AlertConfirm />
      </div>
    </>
  );
}
