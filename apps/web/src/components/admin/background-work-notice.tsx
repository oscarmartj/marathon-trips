import { t } from '@/lib/i18n-admin';

/** Task 24.4: shown on every panel page while the API runs with JOBS_WORKERS=off. It comes with the page, so no live region. */
export function BackgroundWorkNotice() {
  return (
    <section className="notice live-site" aria-labelledby="background-work-title">
      <h2 id="background-work-title">{t('admin.backgroundWork.title')}</h2>
      <p>{t('admin.backgroundWork.body')}</p>
    </section>
  );
}
