import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui';
import { t } from '@/lib/i18n';

export default function NotFound() {
  return (
    <>
      <PageHeader title={t('pages.notFoundTitle')} intro={t('pages.notFoundIntro')} />
      <div className="container">
        <div className="state-actions">
          <Button href="/" variant="dark">{t('nav.home')}</Button>
          <Button href="/races" variant="outline-dark">{t('nav.findRace')}</Button>
        </div>
      </div>
    </>
  );
}
