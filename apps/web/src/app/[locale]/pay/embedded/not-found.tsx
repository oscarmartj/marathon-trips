import { PageHeader } from '@/components/page-header';
import { EmbeddedNotFoundLinks } from '@/components/pay/embedded-not-found';
import { t } from '@/lib/i18n';

/**
 * Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, section 3.1): still a real 404, for a payment of another gateway, someone
 * else's booking or none at all. It says nothing about which; a tab left behind by a payment that moved to another gateway
 * needs a way on, so it links to checkout, which shows a booking only to its owner.
 */
export default function NotFound() {
  return (
    <>
      <PageHeader title={t('embeddedPage.notHereTitle')} intro={t('embeddedPage.notHereIntro')} />
      <div className="container stack section"><EmbeddedNotFoundLinks /></div>
    </>
  );
}
