'use client';

import { useState } from 'react';
import { Status } from '../auth/field';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import Link from 'next/link';
import type { FailedWebhookEventView } from '@mt/shared';
import { accountsOf, differenceLabel, differenceRecord, entityLabel, processedMessage, runStatusLabel, sideText, unreadText } from '@/lib/reconciliation-panel';
import type { DifferenceRow, RunRecords, RunRow, UnreadRow } from '@/lib/reconciliation-panel';
import { formatMoment } from './crm/crm-kit';
import { Section, useLoad } from './catalogue/kit';
import { ConfirmButton } from './kit';
import { errorMessage, useStepUp } from './step-up';

type Message = { text: string; tone: 'error' | 'info' } | null;

/** The daily reconciliations (task 4.6): the latest runs, their differences on demand, and "run now" with step-up. */
export function ReconciliationPanel({ canOpenBookings = false }: { canOpenBookings?: boolean } = {}) {
  const { data, reload } = useLoad<{ runs: RunRow[] }>('/admin/payments/reconciliation/runs');
  const [open, setOpen] = useState<Record<string, { differences: DifferenceRow[]; records: RunRecords; unread: UnreadRow[] } | undefined>>({});
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const stepUp = useStepUp();
  if (!data) return null;

  async function toggle(id: string) {
    if (open[id]) return setOpen((o) => ({ ...o, [id]: undefined }));
    const r = await api<{ differences: DifferenceRow[]; records?: RunRecords; unreadItems?: UnreadRow[] }>(`/admin/payments/reconciliation/runs/${id}`);
    if (r.status === 200) {
      const body = r.body as unknown as { differences: DifferenceRow[]; records?: RunRecords; unreadItems?: UnreadRow[] };
      setOpen((o) => ({ ...o, [id]: { differences: body.differences, records: body.records ?? {}, unread: body.unreadItems ?? [] } }));
    }
  }

  async function runNow(accountId: string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await stepUp.run(() => api(`/admin/payments/reconciliation/accounts/${accountId}/run`, { method: 'POST' }));
      const code = (r.body as { code?: string } | null)?.code;
      if (r.status === 200) setMessage({ text: t('admin.reconciliation.ran', { status: runStatusLabel((r.body as unknown as RunRow).status) }), tone: 'info' });
      else if (r.status === 409) setMessage({ text: t('admin.reconciliation.running'), tone: 'error' });
      else if (r.status === 429) setMessage({ text: t('admin.reconciliation.tooMany'), tone: 'error' });
      else if (r.status === 403 && code === 'step_up_required') setMessage({ text: t('admin.reconciliation.stepUpCancelled'), tone: 'error' });
      else if (r.status >= 500) setMessage({ text: errorMessage(r), tone: 'error' });
      else setMessage({ text: t('admin.reconciliation.forbidden'), tone: 'error' });
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="reconciliation" title={t('admin.reconciliation.runsHeading')}>
      {accountsOf(data.runs).map((a) => (
        <p key={a.id}><button className="btn" type="button" disabled={busy} onClick={() => void runNow(a.id)}>{t('admin.reconciliation.runNow', { account: a.name })}</button></p>
      ))}
      {data.runs.length === 0 ? <p>{t('admin.reconciliation.none')}</p> : (
        <ul>
          {data.runs.map((r) => (
            <li key={r.id}>
              {t('admin.reconciliation.row', { account: r.accountName, date: r.forDate, attempt: String(r.attempt), status: runStatusLabel(r.status), count: String(r.differenceCount), checked: String(r.checkedObjects) })}
              {r.differenceCount > 0 || (r.unreadCount ?? 0) > 0 ? <> <button className="link-button" type="button" aria-expanded={!!open[r.id]} onClick={() => void toggle(r.id)}>{t(open[r.id] ? 'admin.reconciliation.hide' : 'admin.reconciliation.details')}</button></> : null}
              {(r.unreadCount ?? 0) > 0 ? <p>{t('admin.reconciliation.unread', { count: String(r.unreadCount) })}</p> : null}
              {open[r.id]?.unread.length ? <ul>{open[r.id]!.unread.map((u) => <li key={`${u.kind}-${u.ref}`}>{unreadText(u)}</li>)}</ul> : null}
              {open[r.id] ? (
                open[r.id]!.differences.length === 0 ? <p>{t('admin.reconciliation.noDifferences')}</p> : (
                  <ul>
                    {open[r.id]!.differences.map((d, i) => {
                      const record = differenceRecord(d, open[r.id]!.records, canOpenBookings);
                      const ours = sideText(d.ours);
                      const gateway = sideText(d.gateway);
                      return (
                        <li key={`${d.code}-${d.entityId}-${i}`}>
                          {t('admin.reconciliation.difference', { code: differenceLabel(d.code), entity: entityLabel(d.entityType) })}
                          {record ? <> · {record.kind === 'booking' ? (record.href ? <Link href={record.href}>{t('admin.reconciliation.booking', { reference: record.reference })}</Link> : t('admin.reconciliation.booking', { reference: record.reference })) : t('admin.reconciliation.gatewayRef', { reference: record.reference })}</> : null}
                          {ours ? <> · {t('admin.reconciliation.ours', { value: ours })}</> : null}
                          {gateway ? <> · {t('admin.reconciliation.gateway', { value: gateway })}</> : null}
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {stepUp.prompt}
      <Status message={message?.text ?? null} tone={message?.tone ?? 'error'} />
    </Section>
  );
}

/** Task 22.2: gateway events that could not be processed, each with "Process again" (the job's own processing, step-up). */
export function FailedEventsPanel({ canOpenBookings = false }: { canOpenBookings?: boolean } = {}) {
  const { data, reload } = useLoad<{ events: FailedWebhookEventView[] }>('/admin/payments/webhook-events/failed');
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const stepUp = useStepUp();
  if (!data) return null;

  async function act(id: string, action: 'process' | 'dismiss') {
    if (busy) return;
    setBusy(true);
    try {
      const r = await stepUp.run(() => (action === 'process' ? api(`/admin/payments/webhook-events/${id}/process`, { method: 'POST' }) : api(`/admin/payments/webhook-events/${id}/dismiss`, { method: 'POST' })));
      setMessage(processedMessage(r.status, r.body as Parameters<typeof processedMessage>[1]));
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="gateway-events" title={t('admin.reconciliation.events.heading')}>
      <p>{t('admin.reconciliation.events.intro')}</p>
      {data.events.length === 0 ? <p>{t('admin.reconciliation.events.none')}</p> : (
        <ul>
          {data.events.map((e) => (
            <li key={e.id}>
              {t('admin.reconciliation.events.row', { account: e.accountName, type: e.type, when: formatMoment(e.receivedAt), attempts: String(e.attempts), last: formatMoment(e.lastTriedAt), code: e.errorCode ?? '-' })}
              {e.bookingReference ? <> · {canOpenBookings && e.bookingId ? <Link href={`/admin/bookings/${e.bookingId}`}>{t('admin.reconciliation.booking', { reference: e.bookingReference })}</Link> : t('admin.reconciliation.booking', { reference: e.bookingReference })}</> : null}
              {' '}
              <button className="link-button" type="button" disabled={busy} aria-label={t('admin.reconciliation.events.processLabel', { type: e.type, when: formatMoment(e.receivedAt) })} onClick={() => void act(e.id, 'process')}>{t('admin.reconciliation.events.process')}</button>
              {e.dismissible ? <> <ConfirmButton className="link-button" text={t('admin.reconciliation.events.dismiss')} body={t('admin.reconciliation.events.dismissConfirm', { type: e.type, when: formatMoment(e.receivedAt) })} disabled={busy} onConfirm={() => act(e.id, 'dismiss')} /></> : null}
            </li>
          ))}
        </ul>
      )}
      {stepUp.prompt}
      <Status message={message?.text ?? null} tone={message?.tone ?? 'error'} />
    </Section>
  );
}
