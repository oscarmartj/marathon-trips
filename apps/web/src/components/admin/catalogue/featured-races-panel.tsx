'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api-client';
import { enAU } from '@/lib/catalogue-panel';
import { FEATURED_REFRESH_PATH } from '@/lib/featured-refresh-path';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { Section, catalogueError, useLoad } from './kit';

export interface FeaturedRow {
  id: string;
  slug: string;
  name: unknown;
  version: number;
  featuredRank: number;
}
export interface FeaturedView {
  items: FeaturedRow[];
  max: number;
}

/** Asks this web server to show the change on the home page at once. False when it could not: the page then updates within a minute. */
export async function purgeHome(): Promise<boolean> {
  try {
    const res = await fetch(FEATURED_REFRESH_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'X-MT-CSRF': '1', Accept: 'application/json' } });
    return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/** The ids with one moved up (-1) or down (+1). Moving past either end changes nothing. */
export function moveId(ids: readonly string[], id: string, delta: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}

const nameOf = (r: { name: unknown; slug: string }) => enAU(r.name) || r.slug;

/** The ordered list with move buttons. Plain buttons, no dragging: every action works from the keyboard. */
export function FeaturedList({ items, busy, onMove, onRemove }: { items: FeaturedRow[]; busy: boolean; onMove: (id: string, delta: -1 | 1) => void; onRemove: (row: FeaturedRow) => void }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <caption>{t('admin.catalogue.featured.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.catalogue.featured.position')}</th>
            <th scope="col">{t('admin.catalogue.featured.race')}</th>
            <th scope="col">{t('admin.catalogue.common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r, i) => (
            <tr key={r.id}>
              <td>{i + 1}</td>
              <th scope="row">{nameOf(r)}</th>
              <td>
                <span className="actions">
                  <button type="button" className="btn" data-move={`${r.id}:up`} disabled={busy || i === 0} aria-label={t('admin.catalogue.featured.moveUpLabel', { race: nameOf(r) })} onClick={() => onMove(r.id, -1)}>
                    {t('admin.catalogue.featured.moveUp')}
                  </button>
                  <button type="button" className="btn" data-move={`${r.id}:down`} disabled={busy || i === items.length - 1} aria-label={t('admin.catalogue.featured.moveDownLabel', { race: nameOf(r) })} onClick={() => onMove(r.id, 1)}>
                    {t('admin.catalogue.featured.moveDown')}
                  </button>
                  <button type="button" className="link-button" disabled={busy} aria-label={t('admin.catalogue.featured.removeLabel', { race: nameOf(r) })} onClick={() => onRemove(r)}>
                    {t('admin.catalogue.featured.remove')}
                  </button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What to tell the user once a change is saved: whether the home page already shows it. */
export const savedMessage = (purged: boolean): string => t(purged ? 'admin.catalogue.featured.savedLive' : 'admin.catalogue.featured.savedLater');

/** Task 15.1: the races on the home page, in order. Moving one saves at once; the API refuses a list that is out of date. */
export function FeaturedRacesPanel() {
  const { data, error, reload } = useLoad<FeaturedView>('/admin/catalogue/featured-races');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const focusAfter = useRef<string | null>(null);

  // Keep the keyboard where it was: after a move, focus the same button again (or its twin when it is now disabled).
  useEffect(() => {
    const key = focusAfter.current;
    if (!key || !data) return;
    focusAfter.current = null;
    const [id, dir] = key.split(':');
    const own = document.querySelector<HTMLButtonElement>(`[data-move="${id}:${dir}"]`);
    const twin = document.querySelector<HTMLButtonElement>(`[data-move="${id}:${dir === 'up' ? 'down' : 'up'}"]`);
    (own && !own.disabled ? own : twin)?.focus();
  }, [data]);

  async function finish(r: { status: number; body: { code?: string } }, done: string, focus?: string) {
    if (r.status >= 200 && r.status < 300) {
      setProblem(null);
      focusAfter.current = focus ?? null;
      const purged = await purgeHome();
      setAnnounce(`${done} ${savedMessage(purged)}`);
    } else {
      setProblem(catalogueError(r));
      setAnnounce('');
    }
    await reload();
    setBusy(false);
  }

  async function move(id: string, delta: -1 | 1) {
    if (!data || busy) return;
    const ids = data.items.map((r) => r.id);
    const next = moveId(ids, id, delta);
    const row = data.items.find((r) => r.id === id)!;
    setBusy(true);
    const r = await api('/admin/catalogue/featured-races/order', { method: 'PUT', body: { raceIds: next } });
    await finish(r, t('admin.catalogue.featured.moved', { race: nameOf(row), position: next.indexOf(id) + 1, count: next.length }), `${id}:${delta < 0 ? 'up' : 'down'}`);
  }

  async function remove(row: FeaturedRow) {
    setBusy(true);
    const r = await api(`/admin/catalogue/races/${row.id}/featured`, { method: 'PUT', body: { featured: false, version: row.version } });
    await finish(r, t('admin.catalogue.featured.removed', { race: nameOf(row) }));
  }

  return (
    <Section id="featured-races" title={t('admin.catalogue.featured.title')}>
      <p>{t('admin.catalogue.featured.help', { max: data?.max ?? 6 })}</p>
      <Status message={error ?? problem} />
      <p role="status" aria-live="polite">{announce}</p>
      {data ? (
        data.items.length === 0 ? (
          <p>{t('admin.catalogue.featured.empty')}</p>
        ) : (
          <FeaturedList items={data.items} busy={busy} onMove={(id, d) => void move(id, d)} onRemove={(r) => void remove(r)} />
        )
      ) : (
        <p role="status">{t('admin.common.loading')}</p>
      )}
    </Section>
  );
}

/** The race page's toggle: feature this race (last on the list) or take it off. Only a published race that is not demo data can be featured. */
export function FeaturedToggle({ race, onChange }: { race: { id: string; status: string; isDemo: boolean; version: number; featuredRank?: number | null }; onChange: () => void }) {
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [busy, setBusy] = useState(false);
  const featured = race.featuredRank != null;
  const reason = race.isDemo ? t('admin.catalogue.featured.demo') : race.status !== 'published' ? t('admin.catalogue.featured.notPublished') : null;

  async function toggle() {
    setBusy(true);
    const r = await api(`/admin/catalogue/races/${race.id}/featured`, { method: 'PUT', body: { featured: !featured, version: race.version } });
    if (r.status >= 200 && r.status < 300) {
      const purged = await purgeHome();
      setMessage({ text: `${t(featured ? 'admin.catalogue.featured.removedShort' : 'admin.catalogue.featured.addedShort')} ${savedMessage(purged)}`, tone: 'info' });
      onChange();
    } else setMessage({ text: catalogueError(r), tone: 'error' });
    setBusy(false);
  }

  return (
    <Section id="race-featured" title={t('admin.catalogue.featured.sectionTitle')}>
      <p>{featured ? t('admin.catalogue.featured.nowAt', { position: race.featuredRank! }) : t('admin.catalogue.featured.notFeatured')}</p>
      {reason && !featured ? <p id="featured-reason">{reason}</p> : null}
      <div className="actions">
        <button type="button" className="btn" disabled={busy || (!featured && reason !== null)} aria-describedby={reason && !featured ? 'featured-reason' : undefined} aria-pressed={featured} onClick={() => void toggle()}>
          {t(featured ? 'admin.catalogue.featured.unfeature' : 'admin.catalogue.featured.feature')}
        </button>
      </div>
      <Status message={message?.text ?? null} tone={message?.tone ?? 'error'} />
    </Section>
  );
}
