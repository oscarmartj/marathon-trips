import type { Metadata } from 'next';
import { AccountSecurity } from '@/components/account/account-security';
import { PageHeader } from '@/components/page-header';
import { t } from '@/lib/i18n';

export const metadata: Metadata = { title: t('account.security.title'), robots: { index: false, follow: false } };

/** Task 10.3: two-step verification and where the customer is signed in. Read in the browser with the session (like privacy). */
export default function Page() {
  return (
    <>
      <PageHeader title={t('account.security.title')} intro={t('account.security.intro')} />
      <div className="container stack section">
        <AccountSecurity />
      </div>
    </>
  );
}
