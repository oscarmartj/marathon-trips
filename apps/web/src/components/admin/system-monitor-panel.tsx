'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { Status } from '../auth/field';
import { SectionCard } from './kit';
import { errorMessage } from './step-up';

/** The part of GET /admin/system/status shown here. */
interface Monitor {
  status: 'ok' | 'attention';
  reasons: string[];
  alertEmail: { enabled: boolean; recipients: number };
}

const SETTING = 'monitorAlertEmail';

/** Task 24.6: turns the daily email to the owners on or off. The API decides who may, and checks the version. */
export async function setAlertEmail(enabled: boolean): Promise<ApiResult> {
  const list = await api<Array<{ key: string; version: number }>>('/admin/settings');
  if (list.status !== 200) return list as unknown as ApiResult;
  const version = list.body.find((s) => s.key === SETTING)?.version ?? 0;
  return api(`/admin/settings/${SETTING}`, { method: 'PUT', body: { value: enabled, version } });
}

/** The reason codes are the ones the deployment guide explains, shown as they are. */
export function SystemMonitorView({ status, canManage, busy, onToggle }: { status: Monitor; canManage: boolean; busy: boolean; onToggle: () => void }) {
  return (
    <div className="stack">
      {status.reasons.length === 0 ? (
        <p>{t('admin.systemMonitor.fine')}</p>
      ) : (
        <>
          <p>{t('admin.systemMonitor.attention')}</p>
          <ul>
            {status.reasons.map((r) => (
              <li key={r}>
                <code>{r}</code>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>{status.alertEmail.enabled ? t('admin.systemMonitor.emailOn') : t('admin.systemMonitor.emailOff')}</p>
      {canManage ? (
        <p>
          <button className="btn" type="button" disabled={busy} onClick={onToggle}>
            {status.alertEmail.enabled ? t('admin.systemMonitor.turnOff') : t('admin.systemMonitor.turnOn')}
          </button>
        </p>
      ) : null}
    </div>
  );
}

export function SystemMonitorPanel({ canManage }: { canManage: boolean }) {
  const [status, setStatus] = useState<Monitor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api<Monitor>('/admin/system/status');
    if (r.status === 200) setStatus(r.body);
    else setError(errorMessage(r));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function toggle() {
    if (!status) return;
    setBusy(true);
    setError(null);
    const r = await setAlertEmail(!status.alertEmail.enabled);
    if (r.status !== 200) setError(errorMessage(r));
    await load();
    setBusy(false);
  }

  return (
    <SectionCard id="settings-system-monitor" title={t('admin.systemMonitor.title')} help={t('admin.systemMonitor.help')}>
      <Status message={error} />
      {status ? (
        <SystemMonitorView status={status} canManage={canManage} busy={busy} onToggle={() => void toggle()} />
      ) : error ? null : (
        <p role="status">{t('admin.common.loading')}</p>
      )}
    </SectionCard>
  );
}
