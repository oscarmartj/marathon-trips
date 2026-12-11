import { AdminPage } from '@/components/admin-page';
import { SwaggerView } from '@/components/api-docs/swagger-view';
import { FULL_DOC_URL } from '@/lib/api-docs';
import { t } from '@/lib/i18n-admin';

// Task 18.1: the full API document for staff. The API decides who may read it (a staff session with the system monitor
// permission); this page only shows what the API answers.
export default function Page() {
  return (
    <AdminPage current="/admin/api-docs" title={t('admin.apiDocs.title')} intro={t('admin.apiDocs.intro')} placeholder={false}>
      <p>{t('admin.apiDocs.publicNote')}</p>
      <p>
        <a href={FULL_DOC_URL}>{t('admin.apiDocs.jsonLink')}</a>
      </p>
      <h2 id="api-operations">{t('admin.apiDocs.operationsHeading')}</h2>
      <SwaggerView
        url={FULL_DOC_URL}
        variant="full"
        labelledBy="api-operations"
        text={{
          loading: t('admin.apiDocs.loading'),
          problems: { off: t('admin.apiDocs.problems.off'), signIn: t('admin.apiDocs.problems.signIn'), forbidden: t('admin.apiDocs.problems.forbidden'), unavailable: t('admin.apiDocs.problems.unavailable') },
        }}
      />
    </AdminPage>
  );
}
