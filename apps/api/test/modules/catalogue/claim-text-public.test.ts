import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../../src/cli';
import { TemplatesService } from '../../../src/modules/templates';
import { claimsReport } from '../../../src/modules/catalogue/claims-report';
import { bookingStaff, cleanBookingEvents, customerClient, requestBody } from '../../support/bookings';
import { closeCatalogue, slug } from '../../support/catalogue';
import { STATE_HEADERS, makeApp, type TestApp } from '../../support/auth';
import { contentAdmin } from '../../support/content';
import { pricedWorld, type PricedWorld } from '../../support/pricing';

// Task 22.5: texts written while a claim was on (or before the check existed) are no longer served once it is off.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: Awaited<ReturnType<typeof bookingStaff>>;
let w: PricedWorld;

const cat = '/admin/catalogue';
const en = (s: string) => ({ 'en-AU': s });
const CLAIM_WORDS = /official|accredit|guarant|oficial|acredit|garant/i;
const KINDS = ['official_partner', 'accredited_agent', 'guaranteed_entry'] as const;

/** A response body whose shape depends on the route; the assertions say what is expected of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;
const ok = async (r: PromiseLike<{ status: number; body: Body }>, what: string): Promise<Body> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
/** Every string value of a public answer (keys such as `guaranteedEntry` are the API's own). */
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const claiming = (body: unknown) => strings(body).filter((s) => CLAIM_WORDS.test(s));

const claim = (kind: string, enabled: boolean) =>
  ok(admin.put(`${cat}/races/${w.race.id}/claims/${kind}`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
const raceNow = () => ok(admin.get(`${cat}/races/${w.race.id}`), 'race');
const pkgNow = () => ok(admin.get(`${cat}/packages/${w.pkg.id}`), 'package');

const pages = async () => {
  const race = await raceNow();
  const pkg = await pkgNow();
  const anon = (path: string) => ok(t.http().get(path), path);
  return {
    list: (await anon(`/catalogue/races?q=${encodeURIComponent(race.name['en-AU'])}`)).items.filter((r: { slug: string }) => r.slug === race.slug),
    race: await anon(`/catalogue/races/${race.slug}`),
    package: await anon(`/catalogue/races/${race.slug}/editions/${w.edition.year}/packages/${pkg.slug}`),
  };
};

beforeAll(async () => {
  t = await makeApp();
  admin = await bookingStaff(t);
  w = await pricedWorld(admin);
  for (const kind of KINDS) await claim(kind, true);
  const pool = await t.prisma.inventoryPool.findUniqueOrThrow({ where: { id: w.entryPoolId } });
  await ok(admin.patch(`${cat}/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: true, confirmationNote: 'Allocation letter' }), 'pool');
  await ok(admin.patch(`${cat}/races/${w.race.id}`, { version: (await raceNow()).version, name: en(slug('Riverside')), summary: en('Official partner of the race') }), 'summary');
  await ok(admin.put(`${cat}/races/${w.race.id}/story`, { version: (await raceNow()).version, knowBeforeYouGo: [en('Visit the accredited agent desk'), en('Bring water')] }), 'story');
  await ok(admin.patch(`${cat}/packages/${w.pkg.id}`, { version: (await pkgNow()).version, name: en('Guaranteed entry weekend'), includes: en('Official welcome dinner'), excludes: en('Airport transfer') }), 'package');
});
afterAll(async () => {
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});

describe('turning a claim off', () => {
  let reference: string;
  let customer: Awaited<ReturnType<typeof customerClient>>;

  it('shows the texts while the claims are on', async () => {
    const seen = claiming(await pages());
    for (const text of ['Official partner of the race', 'Visit the accredited agent desk', 'Guaranteed entry weekend', 'Official welcome dinner']) expect(seen).toContain(text);
    customer = await customerClient(t);
    const sent = await ok(customer.request(requestBody(w)), 'request');
    reference = sent.reference;
    expect(sent.package.name['en-AU']).toBe('Guaranteed entry weekend');
  });

  it('serves none of them once the claims are off, and leaves the race published', async () => {
    for (const kind of KINDS) await claim(kind, false);
    const seen = await pages();
    expect(claiming(seen)).toEqual([]);
    expect(seen.list).toHaveLength(1);
    expect(strings(seen)).toEqual(expect.arrayContaining(['Bring water', 'Airport transfer', 'Travel package']));
    expect((await raceNow()).status).toBe('published');
    // Nothing was edited: staff still see what they wrote.
    expect((await raceNow()).summary['en-AU']).toBe('Official partner of the race');
  });

  // Review round 1: the rule protects what is advertised; it does not rename what a customer has bought.
  it('keeps showing the customer the name they asked for', async () => {
    const view = await ok(customer.get(reference).set(STATE_HEADERS), 'view');
    expect(view.package.name['en-AU']).toBe('Guaranteed entry weekend');
  });

  it('opens a staff task for each claim, listing the texts', async () => {
    const race = await raceNow();
    const tasks = await t.prisma.task.findMany({ where: { entityType: 'Race', entityId: w.race.id }, orderBy: { createdAt: 'asc' } });
    expect(tasks.map((x) => x.title)).toEqual(KINDS.map(() => `Claim no longer holds: correct the texts of race ${race.slug}`));
    const last = tasks.at(-1)!.description;
    for (const field of ['Race.summary', 'Race.knowBeforeYouGo', 'Package.name', 'Package.includes']) expect(last).toContain(field);
  });

  it('lists them in the read-only claims:report command', async () => {
    const before = await raceNow();
    const lines: string[] = [];
    expect(await runCli(['claims:report'], (l) => lines.push(l))).toBe(0);
    expect(lines).toContain(`Race ${w.race.id} Race.summary "official"`);
    expect(lines).toContain(`Package ${w.pkg.id} Package.name "guaranteed"`);
    expect(await raceNow()).toEqual(before);
  });

  it('refuses to publish the race again while a text still claims', async () => {
    const race = await raceNow();
    await ok(admin.post(`${cat}/races/${w.race.id}/status`, { status: 'draft', version: race.version }), 'unpublish');
    const res = await admin.post(`${cat}/races/${w.race.id}/status`, { status: 'published', version: (await raceNow()).version });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'claim_text', field: 'Race.summary', word: 'official' });
  });
});

describe('texts that no flag can allow', () => {
  it('names the column of a claim word in the CSV check run, before anything is written', async () => {
    const csv = `slug,name,countryCode,city,timeZone,raceType,summary\n${slug('csv')},Official Run,AU,Brisbane,Australia/Brisbane,road,A run\n`;
    const res = await ok(admin.post(`${cat}/races/import`, { csv, dryRun: true }), 'import');
    expect(res.errors).toEqual([expect.objectContaining({ row: 1, column: 'name', code: 'claim_text' })]);
  });

  it('withholds an older published question that claims', async () => {
    const question = `Question ${slug('faq')}?`;
    const faq = await ok((await contentAdmin(t)).post('/admin/content/faqs', { question, answer: 'Answer.' }), 'faq');
    await t.prisma.contentFaq.update({ where: { id: faq.id }, data: { status: 'published' } });
    expect(strings(await ok(t.http().get('/content/faqs'), 'faqs'))).toContain(question);
    await t.prisma.contentFaq.update({ where: { id: faq.id }, data: { answer: 'We are the official operator.' } });
    expect(strings(await ok(t.http().get('/content/faqs'), 'faqs'))).not.toContain(question);
    await t.prisma.contentFaq.delete({ where: { id: faq.id } });
  });

  it('sends an active email template as written, and lists it in the report (review round 2)', async () => {
    const templates = t.app.get(TemplatesService);
    const row = await t.prisma.messageTemplate.create({ data: { channel: 'email', key: 'crm.booking_declined', locale: 'fr-FR', subject: 'About your request', body: 'Hello.', status: 'active', revision: 9000 } });
    const values = { givenName: 'Ada', reference: 'MT-1', trip: 'Trip', total: 'A$1', link: 'http://localhost/x' };
    try {
      await t.prisma.messageTemplate.update({ where: { id: row.id }, data: { body: 'Your official travel partner.' } });
      const out = await templates.renderEmail(t.prisma, 'crm.booking_declined', 'fr-FR', values);
      expect(out).toMatchObject({ subject: 'About your request', text: 'Your official travel partner.', revision: 9000 });
      const listed = (await claimsReport(t.prisma)).filter((r) => r.id === row.id);
      expect(listed.map((r) => r.field)).toEqual(['MessageTemplate.body']);
    } finally {
      await t.prisma.messageTemplate.delete({ where: { id: row.id } });
    }
  });
});
