import { notFound } from 'next/navigation';
import { AdminPage } from '@/components/admin-page';
import { ContentManager } from '@/components/admin/content/content-manager';
import { isAdminKind } from '@/lib/content-admin';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (!isAdminKind(kind)) notFound();
  const title = t('admin.content.kindTitle', { kind: t(`admin.content.kinds.${kind}`) });
  return (
    <AdminPage
      current="/admin/content"
      title={title}
      intro={t('admin.content.kindIntro')}
      crumbs={[{ label: t('admin.crumbs.content'), href: '/admin/content' }, { label: title }]}
    >
      <ContentManager kind={kind} />
    </AdminPage>
  );
}
