// Task 19.1: the names for the page header of a record page (the h1 and the breadcrumb). Read on the server with the
// staff cookie from the same detail endpoints the panels use, so the name is in the first HTML. Every read can fail
// (no permission, deleted record, API down): the caller then keeps the generic title. Nothing here changes data.
import { cache } from 'react';
import { cookies } from 'next/headers';
import { apiBase } from './api-proxy';
import { t } from './i18n-admin';
import type { Crumb } from '@/components/admin/kit/page-header';

type Json = Record<string, unknown>;

const getJson = cache(async (path: string): Promise<Json | null> => {
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return null;
    const res = await fetch(`${apiBase()}${path}`, { headers: { cookie, accept: 'application/json' }, cache: 'no-store' });
    return res.ok ? ((await res.json()) as Json) : null;
  } catch {
    return null;
  }
});

/** A string, or the en-AU text of a localised value, or null. */
export function plainText(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  if (v && typeof v === 'object') {
    const r = v as Record<string, unknown>;
    const first = typeof r['en-AU'] === 'string' ? r['en-AU'] : Object.values(r).find((x) => typeof x === 'string');
    return typeof first === 'string' && first.trim() !== '' ? first : null;
  }
  return null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export interface RecordHead {
  /** The record's own name, or null when it could not be read. */
  name: string | null;
  /** The raw status value (a race, edition or sale status), when the record has one. */
  status: string | null;
}

export async function raceHead(id: string): Promise<RecordHead & { raceId: string }> {
  const r = await getJson(`/admin/catalogue/races/${encodeURIComponent(id)}`);
  return { raceId: id, name: plainText(r?.name), status: str(r?.status) };
}

export async function editionHead(id: string): Promise<RecordHead & { raceId: string | null; raceName: string | null }> {
  const e = await getJson(`/admin/catalogue/editions/${encodeURIComponent(id)}`);
  const raceId = str(e?.raceId);
  const race = raceId ? await raceHead(raceId) : null;
  const year = typeof e?.year === 'number' ? String(e.year) : null;
  return { name: year, status: str(e?.status), raceId, raceName: race?.name ?? null };
}

export async function packageHead(id: string): Promise<RecordHead & { editionId: string | null; editionYear: string | null; raceId: string | null; raceName: string | null }> {
  const p = await getJson(`/admin/catalogue/packages/${encodeURIComponent(id)}`);
  const editionId = str(p?.editionId);
  const e = editionId ? await editionHead(editionId) : null;
  return { name: plainText(p?.name), status: str(p?.saleStatus), editionId, editionYear: e?.name ?? null, raceId: e?.raceId ?? null, raceName: e?.raceName ?? null };
}

const racesCrumb = (): Crumb => ({ label: t('admin.crumbs.races'), href: '/admin/races' });

/** Races › Race (link) up to the race, for the edition page. */
export function editionTrail(h: { raceId: string | null; raceName: string | null }): Crumb[] {
  const out: Crumb[] = [racesCrumb()];
  if (h.raceId) out.push({ label: h.raceName ?? t('admin.crumbs.race'), href: `/admin/races/${h.raceId}` });
  return out;
}

/** Races › Race › Edition (links) up to the edition, for the package page. */
export function packageTrail(h: { editionId: string | null; editionYear: string | null; raceId: string | null; raceName: string | null }): Crumb[] {
  const out = editionTrail(h);
  if (h.editionId) out.push({ label: h.editionYear ?? t('admin.catalogue.editions.detailTitle'), href: `/admin/editions/${h.editionId}` });
  return out;
}

async function field(path: string, pick: (j: Json) => string | null): Promise<string | null> {
  const j = await getJson(path);
  return j ? pick(j) : null;
}

export const bookingReference = (id: string) => field(`/admin/bookings/${encodeURIComponent(id)}`, (j) => str(j.reference));
export const quoteReference = (id: string) => field(`/admin/quotes/${encodeURIComponent(id)}`, (j) => str(j.reference));
export const complaintReference = (id: string) => field(`/admin/complaints/${encodeURIComponent(id)}`, (j) => str(j.reference));
export const supplierName = (id: string) => field(`/admin/suppliers/${encodeURIComponent(id)}`, (j) => str(j.name));
export const automationName = (id: string) => field(`/admin/automations/${encodeURIComponent(id)}`, (j) => str(j.name));
export const policyName = (id: string) => field(`/admin/pricing/cancellation-policies/${encodeURIComponent(id)}`, (j) => str(j.name));
export const customerName = (id: string) => field(`/admin/customers/${encodeURIComponent(id)}`, (j) => {
  const n = `${str(j.givenName) ?? ''} ${str(j.familyName) ?? ''}`.trim();
  return n === '' ? str(j.email) : n;
});
export const bookingStatus = (id: string) => field(`/admin/bookings/${encodeURIComponent(id)}`, (j) => str(j.status));
export const quoteStatus = (id: string) => field(`/admin/quotes/${encodeURIComponent(id)}`, (j) => str(j.status));
export const complaintStatus = (id: string) => field(`/admin/complaints/${encodeURIComponent(id)}`, (j) => str(j.status));
