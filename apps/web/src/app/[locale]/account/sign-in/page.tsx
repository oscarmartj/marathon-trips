import { PageHeader } from '@/components/page-header';
import { MagicLinkRequestForm } from '@/components/auth/magic-link-request-form';
import { t } from '@/lib/i18n';
import { localeFromParams } from '@/lib/locale-server';

export default async function Page({ params }: { params?: Promise<{ locale?: string }> } = {}) {
  await localeFromParams(params);
  return (
    <>
      <PageHeader title={t('auth.customer.signInTitle')} intro={t('auth.customer.signInIntro')} />
      <div className="container stack">
        <MagicLinkRequestForm />
      </div>
    </>
  );
}
