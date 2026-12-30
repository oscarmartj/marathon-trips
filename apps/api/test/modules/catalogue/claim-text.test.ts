import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CLAIM_TEXT_FIELDS } from '../../../src/platform/claims';
import { type TestApp } from '../../support/auth';
import { closeCatalogue, packageBody, raceBody, slug } from '../../support/catalogue';
import { pricedWorld, type PricedWorld } from '../../support/pricing';
import { approvedImage, mediaApp, mediaClient, type MediaClient } from '../../support/race-media';

// Task 22.5: no public text may claim "official", "accredited" or "guaranteed entry" unless that claim is on.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestApp;
let admin: MediaClient;
let w: PricedWorld;

const cat = '/admin/catalogue';
const en = (s: string) => ({ 'en-AU': s });
/** A response body whose shape depends on the route; the assertions say what is expected of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;
type Res = { status: number; body: Body };
const ok = async (r: PromiseLike<Res>, what: string): Promise<Body> => {
  const res = await r;
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

const raceNow = () => ok(admin.get(`${cat}/races/${w.race.id}`), 'race');
const pkgNow = () => ok(admin.get(`${cat}/packages/${w.pkg.id}`), 'package');
const editionNow = () => ok(admin.get(`${cat}/editions/${w.edition.id}`), 'edition');
const claim = (kind: string, enabled: boolean, raceId = w.race.id) =>
  ok(admin.put(`${cat}/races/${raceId}/claims/${kind}`, { enabled, evidenceNote: enabled ? 'Signed agreement on file' : '' }), 'claim');
const confirmEntries = async (confirmed: boolean) => {
  const pools = await ok(admin.get(`${cat}/editions/${w.edition.id}/pools`), 'pools');
  const pool = (Array.isArray(pools) ? pools : pools.items).find((p: { id: string }) => p.id === w.entryPoolId);
  await ok(admin.patch(`${cat}/pools/${w.entryPoolId}`, { version: pool.version, confirmedBySupplier: confirmed, confirmationNote: confirmed ? 'Allocation letter' : null }), 'pool');
};

let hotelBody: Record<string, unknown>;
let imageId: string;
let customKey: string;
let videoN = 0;
const sent: Record<string, (text: string) => Promise<Res>> = {};
const patchRace = async (body: object) => admin.patch(`${cat}/races/${w.race.id}`, { version: (await raceNow()).version, ...body });
const patchPkg = async (body: object) => admin.patch(`${cat}/packages/${w.pkg.id}`, { version: (await pkgNow()).version, ...body });
const story = async (body: object) => admin.put(`${cat}/races/${w.race.id}/story`, { version: (await raceNow()).version, ...body });
const content = (kind: string, body: Record<string, unknown>) => admin.post(`/admin/content/${kind}`, body);
const page = (over: Record<string, unknown>) => content('pages', { slug: slug('page'), title: 'About us', body: 'Body.', ...over });
const guide = async (over: Record<string, unknown>) => {
  const race = await ok(admin.post(`${cat}/races`, raceBody()), 'guide race');
  for (const kind of guideClaims) await claim(kind, true, race.id);
  return content('guides', { raceId: race.id, course: 'Flat.', ...over });
};
let guideClaims: string[] = [];
const faq = (over: Record<string, unknown>) => content('faqs', { question: 'Question?', answer: 'Answer.', ...over });
const template = (over: Record<string, unknown>) => admin.post('/admin/templates/email', { key: 'crm.booking_approved', subject: 'Approved {{reference}}', body: 'Hello.', ...over });
const hotel = (over: Record<string, unknown>) => admin.post(`${cat}/hotels`, { ...hotelBody, ...over });
const collection = (over: Record<string, unknown>) => admin.post(`${cat}/collections`, { slug: slug('col'), name: en('Picks'), ...over });
const extraOfPkg = async (body: object) => {
  const extra = (await pkgNow()).extras[0];
  return admin.patch(`${cat}/packages/${w.pkg.id}/extras/${extra.id}`, { version: extra.version, ...body });
};
const slugged = (text: string) => slug(text.normalize('NFD').replace(/[^a-zA-Z ]/g, '').trim().toLowerCase().replace(/ +/g, '-'));

/** One writer per registered public text field: it sends `text` in that field through the admin API. */
Object.assign(sent, {
  'Race.slug': (s) => patchRace({ slug: slugged(s) }),
  'Race.name': (s) => patchRace({ name: en(s) }),
  'Race.city': (s) => patchRace({ city: s }),
  'Race.summary': (s) => patchRace({ summary: en(s) }),
  'Race.seo': (s) => patchRace({ seo: { title: s.slice(0, 70) } }),
  'Race.customFields': (s) => patchRace({ customFields: { [customKey]: s } }),
  'Race.challengeFacts': (s) => story({ challengeFacts: [{ value: en('42'), label: en(s.slice(0, 40)) }] }),
  'Race.knowBeforeYouGo': (s) => story({ knowBeforeYouGo: [en(s)] }),
  'RaceDistance.name': (s) => admin.patch(`${cat}/distances/${w.distanceId}`, { name: en(s) }),
  'RaceEdition.notes': async (s) => admin.patch(`${cat}/editions/${w.edition.id}`, { version: (await editionNow()).version, notes: en(s) }),
  'RaceEdition.itinerary': async (s) => admin.put(`${cat}/editions/${w.edition.id}/itinerary`, { version: (await editionNow()).version, days: [{ dayNumber: 1, title: en('Arrive'), text: en(s), raceDay: false }] }),
  'Package.slug': (s) => patchPkg({ slug: slugged(s) }),
  'Package.name': (s) => patchPkg({ name: en(s) }),
  'Package.includes': (s) => patchPkg({ includes: en(s) }),
  'Package.excludes': (s) => patchPkg({ excludes: en(s) }),
  'Package.seo': (s) => patchPkg({ seo: { description: s } }),
  'Package.customFields': (s) => patchPkg({ customFields: { [customKey]: s } }),
  'Hotel.name': (s) => hotel({ name: s }),
  'Hotel.address': (s) => hotel({ address: s }),
  'Hotel.city': (s) => hotel({ city: s }),
  'Hotel.description': (s) => hotel({ description: en(s) }),
  'RoomOption.name': (s) => admin.patch(`${cat}/packages/${w.pkg.id}/rooms/${w.roomId}`, { name: en(s) }),
  'RaceExtra.name': (s) => admin.post(`${cat}/races/${w.race.id}/extras`, { kind: 'excursion', name: en(s), pricingUnit: 'per_person' }),
  'RaceExtra.description': (s) => admin.post(`${cat}/races/${w.race.id}/extras`, { kind: 'excursion', name: en('City walk'), description: en(s), pricingUnit: 'per_person' }),
  'Extra.name': (s) => extraOfPkg({ name: en(s) }),
  'Extra.description': (s) => extraOfPkg({ description: en(s) }),
  'Extra.schedule': (s) => extraOfPkg({ schedule: { origin: s } }),
  'RaceMediaItem.videoTitle': (s) => admin.post(`${cat}/races/${w.race.id}/gallery/videos`, { url: `https://vimeo.com/${200000 + videoN++}`, title: en(s) }),
  'RaceMediaItem.caption': (s) => admin.post(`${cat}/races/${w.race.id}/gallery/videos`, { url: `https://vimeo.com/${200000 + videoN++}`, title: en('Course'), caption: en(s) }),
  'ImageAsset.altText': async (s) => admin.patch(`${cat}/races/${w.race.id}/media/images/${imageId}`, { version: (await t.prisma.imageAsset.findUniqueOrThrow({ where: { id: imageId } })).version, altText: s }),
  'ImageAsset.credit': async (s) => admin.patch(`${cat}/races/${w.race.id}/media/images/${imageId}`, { version: (await t.prisma.imageAsset.findUniqueOrThrow({ where: { id: imageId } })).version, credit: s }),
  'RaceCollection.slug': (s) => collection({ slug: slugged(s) }),
  'RaceCollection.name': (s) => collection({ name: en(s) }),
  'RaceCollection.description': (s) => collection({ description: en(s) }),
  'ContentPage.slug': (s) => page({ slug: slugged(s) }),
  'ContentPage.title': (s) => page({ title: s }),
  'ContentPage.intro': (s) => page({ intro: s }),
  'ContentPage.body': (s) => page({ body: s }),
  'ContentPage.seoTitle': (s) => page({ seoTitle: s.slice(0, 70) }),
  'ContentPage.seoDescription': (s) => page({ seoDescription: s }),
  'ContentGuide.course': (s) => guide({ course: s }),
  'ContentGuide.climate': (s) => guide({ climate: s }),
  'ContentGuide.entry': (s) => guide({ entry: s }),
  'ContentGuide.travelTips': (s) => guide({ travelTips: s }),
  'ContentGuide.seoTitle': (s) => guide({ seoTitle: s.slice(0, 70) }),
  'ContentGuide.seoDescription': (s) => guide({ seoDescription: s }),
  'ContentFaq.category': (s) => faq({ category: s.slice(0, 60) }),
  'ContentFaq.question': (s) => faq({ question: s }),
  'ContentFaq.answer': (s) => faq({ answer: s }),
  'ContentBanner.message': (s) => content('banners', { message: s }),
  'ContentBanner.linkLabel': (s) => content('banners', { message: 'News', linkLabel: s.slice(0, 60), linkHref: '/faq' }),
  'ContentMenuItem.label': (s) => content('menu', { location: 'header', label: s.slice(0, 60), href: '/faq' }),
  'MediaAsset.altText': (s) => content('media', { label: 'Photo', src: '/placeholder.png', altText: s }),
  'MediaAsset.credit': (s) => content('media', { label: 'Photo', src: '/placeholder.png', altText: 'A photo', credit: s }),
  'MessageTemplate.subject': (s) => template({ subject: s }),
  'MessageTemplate.body': (s) => template({ body: s }),
  'CancellationPolicy.description': (s) => admin.post('/admin/pricing/cancellation-policies', { name: 'Standard', description: en(s) }),
  'PaymentMethodConfig.instructions': async (s) => {
    const list = await ok(admin.get('/admin/payments/methods'), 'methods');
    const now = (Array.isArray(list) ? list : list.items).find((m: { method: string }) => m.method === 'manual_other');
    // One row for the whole database: start from plain words, because only a text that changes is checked.
    const plain = await ok(admin.put('/admin/payments/methods/manual_other', { version: now?.version ?? 0, enabled: false, countries: [], instructions: en('Pay at the desk.') }), 'method');
    return admin.put('/admin/payments/methods/manual_other', { version: plain.version, enabled: false, countries: [], instructions: en(s) });
  },
  'CustomFieldDefinition.label': (s) => admin.post('/admin/custom-fields', { entityType: 'Race', key: slug('f').replace(/-/g, '_').slice(0, 40), label: en(s.slice(0, 80)), type: 'text' }),
  'CustomFieldDefinition.options': (s) => admin.post('/admin/custom-fields', { entityType: 'Race', key: slug('o').replace(/-/g, '_').slice(0, 40), label: en('Choice'), type: 'select', options: [{ value: 'a', label: en(s.slice(0, 80)) }] }),
} satisfies Record<string, (text: string) => unknown>);

const FIELDS = Object.entries(CLAIM_TEXT_FIELDS).flatMap(([model, fields]) => (fields as readonly string[]).map((f) => `${model}.${f}`));
const RACE_MODELS = ['Race', 'RaceDistance', 'RaceEdition', 'RaceExtra', 'Extra', 'RaceMediaItem', 'ImageAsset', 'ContentGuide'];
const PACKAGE_MODELS = ['Package', 'RoomOption'];
const scopeOf = (field: string): 'race' | 'package' | 'none' => {
  const model = field.split('.')[0]!;
  if (field === 'Extra.schedule' || PACKAGE_MODELS.includes(model)) return 'package';
  return RACE_MODELS.includes(model) ? 'race' : 'none';
};
/** The existing codes of the story, gallery and collections stay; every other field answers claim_text. */
const codeOf = (field: string): string =>
  /^Race\.(challengeFacts|knowBeforeYouGo)$|^RaceEdition\.itinerary$/.test(field) ? 'story_claim_text'
    : /^(RaceMediaItem|ImageAsset)\./.test(field) ? 'media_claim_text'
      : /^RaceCollection\./.test(field) ? 'collection_claim_text' : 'claim_text';

/** Review round 1: a text the customer accepts is never refused. */
const NEVER_REFUSED = ['CancellationPolicy.description'];
/** The claim that would allow the word in that field, or none when no flag can (review round 1, point 4). */
const offered = (field: string, kind: string): string | undefined => (scopeOf(field) === 'package' || (scopeOf(field) === 'race' && kind !== 'guaranteed_entry') ? kind : undefined);

/** A package's copy of an extra's name and description is written through the race's catalogue entry. */
const namedIn = (field: string): string => field.replace(/^Extra\.(name|description)$/, 'RaceExtra.$1');

const WORDS = [
  { word: 'official', claim: 'official_partner', text: 'Official picks' },
  { word: 'accredited', claim: 'accredited_agent', text: 'Accredited picks' },
  { word: 'guaranteed', claim: 'guaranteed_entry', text: 'Guaranteed picks' },
] as const;
const CLAIMS = WORDS.map((x) => x.claim);

beforeAll(async () => {
  ({ t } = await mediaApp());
  admin = await mediaClient(t, { owner: true });
  w = await pricedWorld(admin as never);
  customKey = slug('note').replace(/-/g, '_').slice(0, 40);
  for (const entityType of ['Race', 'Package']) await ok(admin.post('/admin/custom-fields', { entityType, key: customKey, label: en('Note'), type: 'text', visibleToCustomer: true }), 'field');
  hotelBody = { name: 'Riverside Stay', address: '1 River Road', city: 'Brisbane', countryCode: 'AU' };
  imageId = (await approvedImage(admin, w.race.id)).id;
});
afterAll(async () => closeCatalogue(t));

/** The filter spreads an error's details into the body. */
const told = (res: { body: { field?: string; word?: string } }) => ({ field: res.body.field, word: res.body.word });
const offeredBy = (res: { body: { claim?: string } }) => res.body.claim;

describe('claim words are refused on write', () => {
  it('has a writer for every registered public text field', () => {
    expect(Object.keys(sent).sort()).toEqual([...FIELDS].sort());
  });

  it.each(FIELDS.flatMap((field) => WORDS.map((x) => [field, x.word, x.text] as const)))('claims off: %s refuses "%s"', async (field, word, text) => {
    guideClaims = [];
    const res = await sent[field]!(text);
    if (NEVER_REFUSED.includes(field)) return expect(res.status).toBeLessThan(300);
    expect({ status: res.status, code: res.body.code, details: told(res) }).toEqual({ status: 422, code: codeOf(field), details: { field: namedIn(field), word } });
    expect(offeredBy(res)).toBe(offered(field, CLAIMS[WORDS.findIndex((x) => x.word === word)]!));
  });

  it.each(FIELDS)('every claim on and entries confirmed: %s accepts what its scope allows', async (field) => {
    for (const c of CLAIMS) await claim(c, true);
    await confirmEntries(true);
    guideClaims = ['official_partner', 'accredited_agent'];
    for (const x of WORDS) {
      const scope = scopeOf(field);
      const allowed = NEVER_REFUSED.includes(field) || scope === 'package' || (scope === 'race' && x.claim !== 'guaranteed_entry');
      const res = await sent[field]!(x.text);
      if (allowed) expect({ field, word: x.word, status: res.status, code: res.body.code }).toMatchObject({ status: expect.toSatisfy((s: number) => s < 300) });
      else expect({ status: res.status, details: told(res) }).toEqual({ status: 422, details: { field: namedIn(field), word: x.word } });
    }
    // Back to plain words, so that the flags can go off again without leaving texts that rely on them.
    expect((await sent[field]!('Riverside picks')).status).toBeLessThan(300);
    for (const c of CLAIMS) await claim(c, false);
  });

  it('a package says "guaranteed" only while its entries are confirmed', async () => {
    await claim('guaranteed_entry', true);
    await confirmEntries(false);
    expect(told(await patchPkg({ name: en('Guaranteed entry weekend') }))).toEqual({ field: 'Package.name', word: 'guaranteed' });
    await confirmEntries(true);
    expect((await patchPkg({ name: en('Guaranteed entry weekend') })).status).toBe(200);
    await patchPkg({ name: en('Race weekend') });
    await claim('guaranteed_entry', false);
    await confirmEntries(false);
  });

  it('a new package cannot claim guaranteed entry: it has no confirmed entries yet', async () => {
    await claim('guaranteed_entry', true);
    const res = await admin.post(`${cat}/editions/${w.edition.id}/packages`, packageBody({ name: en('Entrada garantizada') }));
    expect(res.body).toMatchObject({ code: 'claim_text', field: 'Package.name', word: 'garantizado' });
    await claim('guaranteed_entry', false);
  });
});
