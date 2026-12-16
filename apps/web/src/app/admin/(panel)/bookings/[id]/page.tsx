import { AdminPage } from '@/components/admin-page';
import { BookingDetail } from '@/components/admin/crm/inbox';
import { StatusBadge, entityStatus } from '@/components/admin/kit';
import { bookingReference, bookingStatus } from '@/lib/admin-records-panel';
import { t } from '@/lib/i18n-admin';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = await bookingReference(id ?? '');
  const status = await bookingStatus(id ?? '');
  const title = name ?? t('admin.crm.booking.title');
  return (
    <AdminPage
      current="/admin/bookings"
      title={title}
      intro={t('admin.crm.booking.intro')}
      crumbs={[{ label: t('admin.crumbs.bookings'), href: '/admin/bookings' }, { label: title }]}
      status={status ? <StatusBadge {...entityStatus('booking', status)} /> : undefined}
    >
      <BookingDetail id={id ?? ''} />
    </AdminPage>
  );
}
