import { AdminPage } from '@/components/admin-page';
import { CancellationPolicyEditor } from '@/components/admin/pricing/cancellation-policies';
import { policyName } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await policyName(id ?? '');
  const title = name ?? t('admin.pricing.cancellation.editTitle');
  return (
    <AdminPage
      current="/admin/cancellation-policies"
      title={title}
      intro={t('admin.pricing.cancellation.intro')}
      crumbs={[{ label: t('admin.crumbs.cancellationPolicies'), href: '/admin/cancellation-policies' }, { label: title }]}
    >
      <CancellationPolicyEditor id={id ?? ''} />
    </AdminPage>
  );
}
