import { LEGAL_PAGE_SLUGS } from '@mt/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type TestApp, makeApp } from '../../support/auth';
import { closeCatalogue, slug } from '../../support/catalogue';
import { contentAdmin, must, pageBody, published, publishedRace } from '../../support/content';

// Task 22.5 with 22.3: claim words on the legal addresses and in changes waiting to be published.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof contentAdmin>>;
const A = '/admin/content';
const CLAIMING = 'We are the official operator with guaranteed entry.';
const LOCALE = 'de-DE'; // Not a language of the site: nothing else uses these rows.

beforeAll(async () => {
  t = await makeApp();
  admin = await contentAdmin(t);
});
afterAll(async () => {
  await closeCatalogue(t);
});

const refusal = (res: { status: number; body: { code?: string; field?: string } }) => [res.status, res.body.code, res.body.field];

describe('a page of the general kind cannot sit on a legal address', () => {
  it.each(LEGAL_PAGE_SLUGS)('is refused at %s, when made and when moved there', async (address) => {
    await t.prisma.contentPage.deleteMany({ where: { slug: address, locale: LOCALE } });
    const made = await admin.post(`${A}/pages`, pageBody({ slug: address, locale: LOCALE, kind: 'general', body: CLAIMING }));
    expect([made.status, made.body.code]).toEqual([422, 'page_slug_legal']);
    const other = must(await admin.post(`${A}/pages`, pageBody({ locale: LOCALE })), 'page').body;
    const moved = await admin.patch(`${A}/pages/${other.id}`, { slug: address, body: CLAIMING, version: other.version });
    expect([moved.status, moved.body.code]).toEqual([422, 'page_slug_legal']);
    expect(await t.prisma.contentPage.count({ where: { slug: address, locale: LOCALE } })).toBe(0);
    await t.prisma.contentPage.delete({ where: { id: other.id } });
  });
});

describe('a change waiting to be published', () => {
  const official = async (raceId: string, enabled: boolean) =>
    must(await admin.put(`/admin/catalogue/races/${raceId}/claims/official_partner`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
  const current = async (kind: string, id: string) => must(await admin.get(`${A}/${kind}/${id}`), 'read').body;
  const publishChange = async (kind: string, id: string) => {
    const row = await current(kind, id);
    return admin.post(`${A}/${kind}/${id}/pending/publish`, { version: row.version, change: { id: row.pendingChange.id, digest: row.pendingChange.digest } });
  };

  it('is refused when it is stored', async () => {
    const page = await published(admin, 'pages', pageBody({ locale: LOCALE, slug: slug('about') }));
    const res = await admin.put(`${A}/pages/${page.id}/pending`, { changes: { body: CLAIMING }, version: page.version });
    expect(refusal(res)).toEqual([422, 'claim_text', 'ContentPage.body']);
    expect((await current('pages', page.id)).pendingChange).toBeNull();
  });

  it('is refused when it is published, by the flags of that moment', async () => {
    const race = await publishedRace(admin);
    await official(race.id, true);
    const guide = await published(admin, 'guides', { raceId: race.id, course: 'Flat.' });
    must(await admin.put(`${A}/guides/${guide.id}/pending`, { changes: { course: 'The official course.' }, version: guide.version }), 'save');
    await official(race.id, false);
    expect(refusal(await publishChange('guides', guide.id))).toEqual([422, 'claim_text', 'ContentGuide.course']);
    expect((await current('guides', guide.id)).course).toBe('Flat.');
  });

  it('is checked as the whole row it would leave, not only what it changes', async () => {
    const race = await publishedRace(admin);
    await official(race.id, true);
    const guide = await published(admin, 'guides', { raceId: race.id, course: 'The official course.' });
    must(await admin.put(`${A}/guides/${guide.id}/pending`, { changes: { climate: 'Mild.' }, version: guide.version }), 'save');
    await official(race.id, false);
    expect(refusal(await publishChange('guides', guide.id))).toEqual([422, 'claim_text', 'ContentGuide.course']);
    expect((await current('guides', guide.id)).climate).toBe('');
  });
});
