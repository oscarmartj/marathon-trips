'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { formatInstant } from '@/lib/panel-time';
import { REFRESH_PATH } from '@/lib/site-locales-refresh-path';
import { Field, Status } from '../auth/field';
import { errorMessage, useStepUp } from './step-up';

export interface SiteLocalesView {
  locales: string[];
  registered: Array<{ tag: string; enabled: boolean; alwaysOn: boolean }>;
  version: number;
  changedAt: string | null;
  changedBy: { email: string } | null;
  canManage: boolean;
}

/** A language's name in the panel, from the translation layer (never from the API). */
export const languageName = (tag: string): string => t(`admin.siteLocales.names.${tag}`);

/** The list to send when one language is switched: the default never leaves it, and the API puts it in order. */
export function nextLocales(current: readonly string[], tag: string, on: boolean): string[] {
  return on ? [...current.filter((l) => l !== tag), tag] : current.filter((l) => l !== tag);
}

/** Asks this web server to show the change at once (task 12.1). False when it could not, so the panel says "up to a minute". */
export async function purgeSite(): Promise<boolean> {
  try {
    const res = await fetch(REFRESH_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'X-MT-CSRF': '1', Accept: 'application/json' } });
    return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/**
 * Task 12.1: switch the public site's languages. The API decides who may (content.locale.manage, step-up); this page only
 * shows the state, asks for a reason and, on step_up_required, for an authenticator code.
 */
export function SiteLocalesPanel({ pinned }: { pinned: string | null }) {
  const [view, setView] = useState<SiteLocalesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { run, prompt } = useStepUp();

  async function load() {
    const r = await api<SiteLocalesView>('/admin/site-locales');
    if (r.status === 200) setView(r.body as unknown as SiteLocalesView);
    else setError(errorMessage(r));
  }
  useEffect(() => {
    void load();
  }, []);

  async function change(e: FormEvent<HTMLFormElement>, tag: string, on: boolean) {
    e.preventDefault();
    if (!view) return;
    const reason = String(new FormData(e.currentTarget).get(`reason-${tag}`) ?? '').trim();
    setDone(null);
    if (reason.length < 3) {
      setError(t('admin.siteLocales.reasonRequired'));
      return;
    }
    setError(null);
    setBusy(true);
    const locales = nextLocales(view.locales, tag, on);
    const r = await run(() => api('/admin/site-locales', { method: 'PUT', body: { locales, version: view.version, reason } }));
    if (r.status === 200) {
      setDone((await purgeSite()) ? t('admin.siteLocales.live') : t('admin.siteLocales.delayed'));
      await load();
    } else {
      setError(errorMessage(r));
    }
    setBusy(false);
  }

  if (!view) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;
  return (
    <div className="stack">
      <section className="notice stack" role="note" aria-labelledby="site-locales-warning">
        <h2 id="site-locales-warning">{t('admin.siteLocales.warningTitle')}</h2>
        <p>{t('admin.siteLocales.warning')}</p>
      </section>
      {pinned ? <p className="form-error" role="note">{t('admin.siteLocales.pinned', { value: pinned })}</p> : null}
      <Status message={error} />
      <Status message={done} tone="info" />
      {prompt}
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{t('admin.siteLocales.language')}</th>
            <th scope="col">{t('admin.siteLocales.state')}</th>
          </tr>
        </thead>
        <tbody>
          {view.registered.map((l) => (
            <tr key={l.tag}>
              <td>
                {languageName(l.tag)} <span lang="en">({l.tag})</span>
              </td>
              <td>{l.alwaysOn ? t('admin.siteLocales.alwaysServed') : l.enabled ? t('admin.siteLocales.served') : t('admin.siteLocales.notServed')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>{view.changedBy && view.changedAt ? t('admin.siteLocales.lastChanged', { email: view.changedBy.email, date: formatInstant(view.changedAt) }) : t('admin.siteLocales.neverChanged')}</p>
      {view.canManage ? <p>{t('admin.siteLocales.stepUpNote')}</p> : <p role="note">{t('admin.siteLocales.cannotManage')}</p>}
      {view.registered
        .filter((l) => !l.alwaysOn)
        .map((l) => (
          <form method="post" key={l.tag} className="card stack form" onSubmit={(e) => void change(e, l.tag, !l.enabled)}>
            <Field label={t('admin.siteLocales.reason')} id={`reason-${l.tag}`} maxLength={500} required minLength={3} disabled={!view.canManage || busy} />
            <div className="actions">
              <button className="btn" type="submit" disabled={!view.canManage || busy}>
                {t(l.enabled ? 'admin.siteLocales.switchOff' : 'admin.siteLocales.switchOn', { name: languageName(l.tag) })}
              </button>
            </div>
          </form>
        ))}
    </div>
  );
}
