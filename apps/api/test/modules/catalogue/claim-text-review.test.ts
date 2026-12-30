import { LEGAL_PAGE_SLUGS } from '@mt/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaimsSweepService } from '../../../src/modules/catalogue';
import { CrmEmails } from '../../../src/modules/crm/emails';
import { STATE_HEADERS, makeApp, type TestApp } from '../../support/auth';
import { bookingStaff, cleanBookingEvents, customerClient, requestBody } from '../../support/bookings';
import { assignPolicy } from '../../support/cancellations';
import { closeCatalogue, packageBody, slug } from '../../support/catalogue';
import { contentAdmin } from '../../support/content';
import { pricedWorld, type PricedWorld } from '../../support/pricing';

// Task 22.5, review round 1.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof bookingStaff>>;

const cat = '/admin/catalogue';
const en = (s: string) => ({ 'en-AU': s });
const GUARANTEES = 'Nothing in this policy limits your consumer guarantees under the Australian Consumer Law';
/** A response body whose shape depends on the route; the assertions say what is expected of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;
const ok = async (r: PromiseLike<{ status: number; body: Body }>, what: string): Promise<Body> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const claim = (w: PricedWorld, kind: string, enabled: boolean) =>
  ok(admin.put(`${cat}/races/${w.race.id}/claims/${kind}`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
const confirmEntries = async (w: PricedWorld, confirmed: boolean) => {
  const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.entryPoolId } });
  await ok(admin.patch(`${cat}/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: confirmed, confirmationNote: confirmed ? 'Allocation letter' : null }), 'pool');
};
const pkgNow = (w: PricedWorld) => ok(admin.get(`${cat}/packages/${w.pkg.id}`), 'package');
const rename = async (w: PricedWorld, name: string) => ok(admin.patch(`${cat}/packages/${w.pkg.id}`, { version: (await pkgNow(w)).version, name: en(name) }), 'rename');
const raceTasks = (w: PricedWorld) => t.prisma.task.findMany({ where: { entityType: 'Race', entityId: w.race.id, deletedAt: null } });

beforeAll(async () => {
  t = await makeApp();
  admin = await bookingStaff(t);
});
afterAll(async () => {
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

describe('texts a customer accepts are never refused, changed or left out', () => {
  it('accepts, activates and shows a cancellation policy exactly as written', async () => {
    const w = await pricedWorld(admin);
    const description = { 'en-AU': `${GUARANTEES}. Entry is not guaranteed by any official or accredited body.`, 'es-ES': 'Sin entrada garantizada.' };
    const draft = await ok(admin.post('/admin/pricing/cancellation-policies', { name: `Policy ${slug('p')}`, description }), 'policy');
    const reworded = await ok(admin.patch(`/admin/pricing/cancellation-policies/${draft.id}`, { version: draft.version, description: { ...description, 'en-AU': `${description['en-AU']} Ask us.` } }), 'reword');
    const tiers = await ok(admin.put(`/admin/pricing/cancellation-policies/${draft.id}/tiers`, { version: reworded.version, tiers: [{ minDaysBeforeDeparture: 0, penaltyMode: 'percent', penaltyBps: 10000, penaltyMinor: null, currency: null }] }), 'tiers');
    await ok(admin.post(`/admin/pricing/cancellation-policies/${draft.id}/activate`, { version: tiers.version }), 'activate');
    await assignPolicy(admin, w.pkg.id, draft.id);
    const stored = await t.prisma.cancellationPolicy.findUniqueOrThrow({ where: { id: draft.id }, select: { description: true } });
    const shown = await ok(t.http().get(`/pricing/packages/${w.pkg.id}/cancellation-policy`), 'shown');
    expect(JSON.stringify(shown.policy.description)).toBe(JSON.stringify(stored.description));
  });

  it.each(LEGAL_PAGE_SLUGS)('accepts a page at the legal address %s whatever it says and serves it as written', async (address) => {
    const content = await contentAdmin(t);
    const locale = 'de-DE'; // Not a language of the site: nothing else uses these rows.
    const body = `${GUARANTEES}.\n\nWe are not an official or accredited seller and no entry is guaranteed.`;
    await t.prisma.contentPage.deleteMany({ where: { slug: address, locale } });
    const page = await ok(content.post('/admin/content/pages', { slug: address, locale, kind: 'legal', title: 'Terms', body }), 'page');
    await ok(content.post(`/admin/content/pages/${page.id}/status`, { status: 'published', version: page.version }), 'publish');
    expect((await ok(t.http().get(`/content/pages/${address}?locale=${locale}`), 'served')).body).toBe(body);
    await t.prisma.contentPage.delete({ where: { id: page.id } });
  });

  it.each([slug('terms'), 'about'])('gives a page marked legal at %s the normal rule', async (address) => {
    const content = await contentAdmin(t);
    const locale = 'de-DE';
    await t.prisma.contentPage.deleteMany({ where: { slug: address, locale } });
    const body = 'We are the official operator with guaranteed entry.';
    const res = await content.post('/admin/content/pages', { slug: address, locale, kind: 'legal', title: 'About', body });
    expect([res.status, res.body.code, res.body.field]).toEqual([422, 'claim_text', 'ContentPage.body']);
  });

  it('checks every text of a legal page that moves to an ordinary address', async () => {
    const content = await contentAdmin(t);
    const locale = 'de-DE';
    await t.prisma.contentPage.deleteMany({ where: { slug: 'complaints', locale } });
    const page = await ok(content.post('/admin/content/pages', { slug: 'complaints', locale, kind: 'legal', title: 'Complaints', body: 'We are not an official seller.' }), 'page');
    const res = await content.patch(`/admin/content/pages/${page.id}`, { slug: slug('moved'), version: page.version });
    expect([res.status, res.body.code, res.body.field]).toEqual([422, 'claim_text', 'ContentPage.body']);
    await t.prisma.contentPage.delete({ where: { id: page.id } });
  });
});

describe('a booking keeps the name it was bought under', () => {
  it('after the edition is completed and after the claim is switched off', async () => {
    const w = await pricedWorld(admin);
    await claim(w, 'guaranteed_entry', true);
    await confirmEntries(w, true);
    await rename(w, 'Guaranteed entry weekend');
    const customer = await customerClient(t);
    const { reference } = await ok(customer.request(requestBody(w)), 'request');
    const booking = await t.prisma.booking.findUniqueOrThrow({ where: { reference }, select: { id: true } });
    const names = async () => {
      const view = await ok(customer.get(reference).set(STATE_HEADERS), 'view');
      const list = await ok(t.http().get('/account/bookings').set('Cookie', customer.cookie), 'list');
      const mail = await t.app.get(CrmEmails).renderBooking('requested', { tx: t.prisma, email: { relatedEntityId: booking.id, locale: 'en-AU' } } as never);
      return [view.package.name['en-AU'], list.items[0].package.name['en-AU'], mail.text.includes('Guaranteed entry weekend')];
    };
    const bought = ['Guaranteed entry weekend', 'Guaranteed entry weekend', true];
    await t.prisma.raceEdition.update({ where: { id: w.edition.id }, data: { status: 'completed' } });
    expect(await names()).toEqual(bought);
    await claim(w, 'guaranteed_entry', false);
    expect(await names()).toEqual(bought);
  });
});

describe('staff are told when "guaranteed" stops holding', () => {
  let w: PricedWorld;
  beforeAll(async () => {
    w = await pricedWorld(admin);
    await claim(w, 'guaranteed_entry', true);
    await confirmEntries(w, true);
    await rename(w, 'Guaranteed entry weekend');
  });

  it('opens a task when the entry stock is no longer confirmed, and updates its list on the next event', async () => {
    expect(await raceTasks(w)).toHaveLength(0);
    await confirmEntries(w, false);
    let tasks = await raceTasks(w);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.description).toContain('Package.name');
    expect(tasks[0]!.description).not.toContain('Package.includes');

    await confirmEntries(w, true);
    await ok(admin.patch(`${cat}/packages/${w.pkg.id}`, { version: (await pkgNow(w)).version, includes: en('Guaranteed bib collection') }), 'includes');
    await confirmEntries(w, false);
    tasks = await raceTasks(w);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.description).toContain('Package.includes');
  });

  it('opens it too when an entry with unconfirmed stock is added', async () => {
    await confirmEntries(w, true);
    // A package without prices yet, so that another entry can be added to it.
    const draft = await ok(admin.post(`${cat}/editions/${w.edition.id}/packages`, packageBody()), 'package');
    await ok(admin.post(`${cat}/packages/${draft.id}/entry-options`, { raceDistanceId: w.distanceId, entryPoolId: w.entryPoolId }), 'confirmed entry');
    const current = await ok(admin.get(`${cat}/packages/${draft.id}`), 'draft');
    await ok(admin.patch(`${cat}/packages/${draft.id}`, { version: current.version, name: en('Guaranteed entry trip') }), 'rename');
    await t.prisma.task.deleteMany({ where: { entityType: 'Race', entityId: w.race.id } });
    await ok(admin.post(`${cat}/races/${w.race.id}/distances`, { kind: 'half', name: en('Half'), distanceMetres: 21097 }), 'distance');
    const distanceId = (await t.prisma.raceDistance.findFirstOrThrow({ where: { raceId: w.race.id, kind: 'half' } })).id;
    const pool = await ok(admin.post(`${cat}/editions/${w.edition.id}/pools`, { kind: 'entry', label: slug('pool'), capacity: 10 }), 'pool');
    await ok(admin.post(`${cat}/packages/${draft.id}/entry-options`, { raceDistanceId: distanceId, entryPoolId: pool.id }), 'unconfirmed entry');
    const tasks = await raceTasks(w);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.description).toContain(draft.id);
  });
});

// Review round 2: the page stays up, without the paragraphs that make the claim.
describe('a general page published before the check', () => {
  const ref = 'catalogue:claim_texts_after_deploy';
  const sweepNow = async () => {
    const sweep = t.app.get(ClaimsSweepService);
    await sweep.openTaskForStoredTexts();
    await sweep.openTaskForStoredTexts();
    return t.prisma.task.findMany({ where: { sourceRef: ref } });
  };
  // Other files leave claiming rows behind; the task lists a limited number.
  const onlyOurs = () => t.prisma.contentPage.deleteMany({ where: { locale: 'de-DE' } });

  it('stays up without the claiming paragraph, and one staff task lists what was left out', async () => {
    const content = await contentAdmin(t);
    const address = slug('about');
    const locale = 'de-DE';
    await onlyOurs();
    const page = await ok(content.post('/admin/content/pages', { slug: address, locale, title: 'About us', body: 'Body.' }), 'page');
    await ok(content.post(`/admin/content/pages/${page.id}/status`, { status: 'published', version: page.version }), 'publish');
    const body = 'We run race trips.\n\nWe are the official operator.\n\nSee you at the start.';
    await t.prisma.contentPage.update({ where: { id: page.id }, data: { body, title: 'Your official trip', seoDescription: 'Guaranteed entry' } });

    const served = await ok(t.http().get(`/content/pages/${address}?locale=${locale}`), 'served');
    expect(served.body).toBe('We run race trips.\n\nSee you at the start.');
    expect([served.title, served.seoDescription]).toEqual(['Information', '']);
    const list = await ok(t.http().get(`/content/pages?locale=${locale}`), 'list');
    expect(list.items).toEqual([expect.objectContaining({ slug: address, title: 'Information' })]);
    expect((await t.prisma.contentPage.findUniqueOrThrow({ where: { id: page.id } })).body).toBe(body);

    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
    const tasks = await sweepNow();
    expect(tasks).toHaveLength(1);
    const text = tasks[0]!.description!;
    expect(text).toContain(page.id);
    expect(text).toContain(`/${address}`);
    expect(text).toContain('paragraph 2: "We are the official operator."');
    expect(text).not.toContain('See you at the start');
    expect(text).toMatch(/pages stay up without the paragraphs listed/i);
    expect(text).toMatch(/FAQ entries, banners and menu items are hidden/i);
    await onlyOurs();
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
  });

  it('with every paragraph left out, says it is being updated, and the task puts that page first', async () => {
    const content = await contentAdmin(t);
    const locale = 'de-DE';
    await onlyOurs();
    const make = async (address: string) => {
      const page = await ok(content.post('/admin/content/pages', { slug: address, locale, title: 'About us', body: 'Body.' }), 'page');
      await ok(content.post(`/admin/content/pages/${page.id}/status`, { status: 'published', version: page.version }), 'publish');
      return page;
    };
    // The one that keeps a paragraph sorts first by address and is made first.
    const partly = await make(slug('a-partly'));
    await t.prisma.contentPage.update({ where: { id: partly.id }, data: { body: 'We run race trips.\n\nWe are the official operator.' } });
    const emptied = await make(slug('b-emptied'));
    await t.prisma.contentPage.update({ where: { id: emptied.id }, data: { body: 'We are the official operator.' } });

    const served = await ok(t.http().get(`/content/pages/${emptied.slug}?locale=${locale}`), 'served');
    expect([served.body, served.beingUpdated]).toEqual(['', true]);
    expect((await ok(t.http().get(`/content/pages/${partly.slug}?locale=${locale}`), 'partly')).beingUpdated).toBe(false);

    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
    const text = (await sweepNow())[0]!.description!;
    expect(text).toContain(`Nothing is left to show on /${emptied.slug}`);
    expect(text).toContain('This page is being updated.');
    expect(text.indexOf(emptied.id)).toBeGreaterThan(-1);
    expect(text.indexOf(emptied.id)).toBeLessThan(text.indexOf(partly.id));
    await onlyOurs();
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
  });

  it('says which document templates are replaced by the built-in wording, and what that loses', async () => {
    await onlyOurs();
    // A row from before the check: wording with the word can no longer be saved.
    await t.prisma.messageTemplate.deleteMany({ where: { channel: 'document', key: 'voucher', locale: 'de-DE' } });
    const template = await t.prisma.messageTemplate.create({ data: { channel: 'document', key: 'voucher', locale: 'de-DE', revision: 1, status: 'active', subject: 'Voucher', body: 'Your official voucher.' } });
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
    const text = (await sweepNow())[0]!.description!;
    expect(text).toContain('Document template voucher (de-DE) is not used because of a claim word');
    expect(text).toMatch(/anything staff had added to it is missing/);
    await t.prisma.messageTemplate.delete({ where: { id: template.id } });
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
  });

  it('a later start does not repeat the texts of a race that already has its task', async () => {
    const w = await pricedWorld(admin);
    await claim(w, 'guaranteed_entry', true);
    await confirmEntries(w, true);
    await rename(w, 'Guaranteed entry weekend');
    await claim(w, 'guaranteed_entry', false);
    expect(await raceTasks(w)).toHaveLength(1);
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
    const tasks = await sweepNow();
    for (const task of tasks) expect(task.description).not.toContain(w.pkg.id);
    await t.prisma.task.deleteMany({ where: { sourceRef: ref } });
  });
});
