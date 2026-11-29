'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { useStepUp } from '../step-up';
import { Section, catalogueError, useLoad } from './kit';

interface InstantBookingView {
  enabled: boolean;
  changedAt: string | null;
  autoConfirmOnDeposit: boolean;
  depositConfigured: boolean;
  version: number;
}

const when = (iso: string): string => new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Australia/Brisbane' }).format(new Date(iso));

/**
 * Task 10.4 (plan docs/plans/10.4-instant-booking.md, section 10): instant booking of one package. Everyone who can see
 * the package sees whether it is on; only an owner gets the switch, which asks for a fresh TOTP code. The API checks
 * both again. The warning says when no payment method can confirm a booking on its own, which is the case in
 * production until a gateway is verified.
 */
export function InstantBookingSection({ packageId, onChanged }: { packageId: string; onChanged: () => void }) {
  const url = `/admin/catalogue/packages/${packageId}/instant-booking`;
  const { data, error, reload } = useLoad<InstantBookingView>(url);
  const { data: session } = useLoad<{ isOwner: boolean }>('/auth/staff/session');
  const { data: methods } = useLoad<{ methods: Array<{ method: string; country: string }> }>('/admin/payments/instant-confirmation');
  const stepUp = useStepUp();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggle(enabled: boolean) {
    if (!data) return;
    setBusy(true);
    setMessage(null);
    const r = await stepUp.run(() => api(url, { method: 'PUT', body: { enabled, version: data.version } }));
    setBusy(false);
    if (r.status === 200) {
      setMessage(t('admin.catalogue.common.saved'));
      void reload();
      onChanged();
    } else setMessage(catalogueError(r));
  }

  return (
    <Section id="package-instant-booking" title={t('admin.catalogue.packages.instant.title')}>
      <p>{t('admin.catalogue.packages.instant.help')}</p>
      {error ? <Status message={error} /> : null}
      {data ? (
        <>
          <p>{data.enabled ? t('admin.catalogue.packages.instant.on') : t('admin.catalogue.packages.instant.off')}</p>
          {data.changedAt ? <p>{t('admin.catalogue.packages.instant.changedAt', { date: when(data.changedAt) })}</p> : null}
          {methods && methods.methods.length === 0 ? <p className="notice" role="note">{t('admin.catalogue.packages.instant.noMethod')}</p> : null}
          {!data.autoConfirmOnDeposit ? <p>{t('admin.catalogue.packages.instant.needsAutoConfirm')}</p> : null}
          {session?.isOwner ? (
            <>
              {stepUp.prompt}
              <p>
                <button className="btn" type="button" disabled={busy} onClick={() => void toggle(!data.enabled)}>
                  {data.enabled ? t('admin.catalogue.packages.instant.turnOff') : t('admin.catalogue.packages.instant.turnOn')}
                </button>
              </p>
            </>
          ) : (
            <p>{t('admin.catalogue.packages.instant.ownerOnly')}</p>
          )}
          {message ? <Status message={message} /> : null}
        </>
      ) : null}
    </Section>
  );
}
