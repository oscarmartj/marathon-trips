import { AdminPage } from '@/components/admin-page';
import { QuoteDetail } from '@/components/admin/crm/quotes';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { quoteReference, quoteStatus } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await quoteReference(id ?? '');
  const status = await quoteStatus(id ?? '');
  const title = name ?? t('admin.crm.quote.title');
  return (
    <AdminPage
      current="/admin/quotes"
      title={title}
      intro={t('admin.crm.quote.intro')}
      crumbs={[{ label: t('admin.crumbs.quotes'), href: '/admin/quotes' }, { label: title }]}
      status={status ? <StatusBadge {...entityStatus('quote', status)} /> : undefined}
    >
      <QuoteDetail id={id ?? ''} />
    </AdminPage>
  );
}
