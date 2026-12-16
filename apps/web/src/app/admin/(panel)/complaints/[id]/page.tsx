import { AdminPage } from '@/components/admin-page';
import { ComplaintDetail } from '@/components/admin/complaints/complaint-detail';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { complaintReference, complaintStatus } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await complaintReference(id ?? '');
  const status = await complaintStatus(id ?? '');
  const title = name ?? t('admin.complaints.detailTitle');
  return (
    <AdminPage
      current="/admin/complaints"
      title={title}
      intro={t('admin.complaints.detailIntro')}
      crumbs={[{ label: t('admin.crumbs.complaints'), href: '/admin/complaints' }, { label: title }]}
      status={status ? <StatusBadge {...entityStatus('complaint', status)} /> : undefined}
    >
      <ComplaintDetail id={id ?? ''} />
    </AdminPage>
  );
}
