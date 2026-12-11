import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { pillClass } from '@/components/ui/button';
import { SwaggerView } from '@/components/api-docs/swagger-view';
import { PUBLIC_DOC_URL, loadApiDocsStatus } from '@/lib/api-docs';
import { localeFromParams } from '@/lib/locale-server';
import { pageMetadata } from '@/lib/seo';
import { t } from '@/lib/i18n';

// Task 18.1: the public API documentation. The flag is read at most once a minute; the document itself follows the flag on
// every request (the API answers 404 while it is off), so a page kept from before shows the "not available" notice.
export const revalidate = 60;

type Props = { params?: Promise<{ locale?: string }> };

export async function generateMetadata({ params }: Props = {}): Promise<Metadata> {
  const locale = await localeFromParams(params);
  return pageMetadata({ title: t('apiDocs.title'), description: t('apiDocs.intro'), path: '/docs/api', locale });
}

export default async function Page({ params }: Props = {}) {
  await localeFromParams(params);
  // Only an explicit "off" from the API hides the page (review 6). If the API cannot be read (down, or during the build),
  // the page is rendered and the document request decides what the visitor sees.
  if ((await loadApiDocsStatus()) === false) notFound();
  return (
    <>
      <PageHeader title={t('apiDocs.title')} intro={t('apiDocs.intro')} />
      <div className="container stack">
        <p>{t('apiDocs.howTo')}</p>
        <p>
          <a className={pillClass('outline-dark')} href={PUBLIC_DOC_URL}>
            {t('apiDocs.jsonLink')}
          </a>
        </p>
        <h2 id="api-operations">{t('apiDocs.operationsHeading')}</h2>
        <SwaggerView
          url={PUBLIC_DOC_URL}
          variant="public"
          labelledBy="api-operations"
          text={{
            loading: t('apiDocs.loading'),
            problems: { off: t('apiDocs.problems.off'), signIn: t('apiDocs.problems.signIn'), forbidden: t('apiDocs.problems.forbidden'), unavailable: t('apiDocs.problems.unavailable') },
          }}
        />
      </div>
    </>
  );
}
