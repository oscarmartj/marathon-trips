import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_CHALLENGE_FACTS, MAX_ITINERARY_DAYS, MAX_KNOW_BEFORE_YOU_GO, RACE_ACCENT_KEYS } from '@mt/shared';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';
import { Client, P, anonymous, closeCatalogue, raceBody, staffClient } from '../../support/catalogue';

// Task 17.2: the race story (accent, challenge facts, "know before you go") and the edition itinerary.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => closeCatalogue(t));

const en = (s: string) => ({ 'en-AU': s });
const fact = (value: string, label: string) => ({ value: en(value), label: en(label) });
const day = (over: Record<string, unknown> = {}) => ({ dayNumber: 1, title: en('Arrive'), text: en('Check in and rest.'), raceDay: false, ...over });

/** A published race with a dated, announced edition (so the public page lists the edition). */
async function raceWithEdition() {
  const race = (await admin.post('/admin/catalogue/races', raceBody({ firstEdition: { startDate: '2027-10-30' } }))).body as { id: string; slug: string; version: number; editions?: Array<{ id: string }> };
  const detail = (await admin.get(`/admin/catalogue/races/${race.id}`)).body;
  const editionId = detail.editions[0].id as string;
  const published = (await admin.post(`/admin/catalogue/races/${race.id}/status`, { status: 'published', version: detail.version })).body;
  const ed = (await admin.get(`/admin/catalogue/editions/${editionId}`)).body;
  const announced = await admin.post(`/admin/catalogue/editions/${editionId}/status`, { status: 'announced', version: ed.version });
  expect(announced.status).toBe(200);
  return { id: race.id, slug: race.slug, version: published.version as number, editionId };
}
const story = (id: string, body: Record<string, unknown>, c: Client = admin) => c.put(`/admin/catalogue/races/${id}/story`, body);
const itinerary = (id: string, body: Record<string, unknown>, c: Client = admin) => c.put(`/admin/catalogue/editions/${id}/itinerary`, body);
const publicRace = async (slug: string) => (await anonymous(t).get(`/catalogue/races/${slug}`)).body;
const claimOn = (raceId: string, kind: string) => t.prisma.raceClaim.create({ data: { raceId, kind: kind as 'official_partner', enabled: true, enabledAt: new Date(), evidenceNote: 'Written agreement on file' } });

describe('race story: saving and showing it', () => {
  it('has empty defaults and shows nothing before staff write it', async () => {
    const r = await raceWithEdition();
    const pub = await publicRace(r.slug);
    expect(pub).toMatchObject({ accent: null, challengeFacts: [], knowBeforeYouGo: [] });
    expect(pub.editions[0].itinerary).toEqual([]);
  });

  it('saves accent, facts and list, bumps the version, audits before and after, and shows them publicly', async () => {
    const r = await raceWithEdition();
    const res = await story(r.id, {
      version: r.version, reason: 'Story', accent: 'sky',
      challengeFacts: [fact('42.2 km', 'Marathon, Saturday'), { value: { 'en-AU': 'Ice + gravel', 'es-ES': 'Hielo + grava' }, label: en('Spikes on the ice') }],
      knowBeforeYouGo: [en('Shoe spikes are not included.'), en('Bring layers.')],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ accent: 'sky', version: r.version + 1 });
    expect(res.body.challengeFacts).toHaveLength(2);
    const audit = await t.prisma.auditLog.findMany({ where: { entityType: 'Race', entityId: r.id, action: 'catalogue.race.story_updated' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.changes).toMatchObject({ accent: { before: null, after: 'sky' } });
    expect(Object.keys(audit[0]!.changes as object).sort()).toEqual(['_reason', 'accent', 'challengeFacts', 'knowBeforeYouGo']);
    const pub = await publicRace(r.slug);
    expect(pub.accent).toBe('sky');
    expect(pub.challengeFacts[1]).toEqual({ value: { 'en-AU': 'Ice + gravel', 'es-ES': 'Hielo + grava' }, label: en('Spikes on the ice') });
    expect(pub.knowBeforeYouGo).toEqual([en('Shoe spikes are not included.'), en('Bring layers.')]);
    // The admin read returns the same columns.
    expect((await admin.get(`/admin/catalogue/races/${r.id}`)).body).toMatchObject({ accent: 'sky', knowBeforeYouGo: [en('Shoe spikes are not included.'), en('Bring layers.')] });
  });

  it('changes only what is sent; null clears the accent and [] clears a list', async () => {
    const r = await raceWithEdition();
    const a = (await story(r.id, { version: r.version, accent: 'amber', knowBeforeYouGo: [en('One')] })).body;
    const b = (await story(r.id, { version: a.version, challengeFacts: [fact('5 days', 'Trip')] })).body;
    expect(b).toMatchObject({ accent: 'amber', knowBeforeYouGo: [en('One')] });
    const c = (await story(r.id, { version: b.version, accent: null, knowBeforeYouGo: [] })).body;
    expect(c).toMatchObject({ accent: null, knowBeforeYouGo: [], challengeFacts: [fact('5 days', 'Trip')] });
  });

  it('accepts every accent in the brand list and the maximum of each list', async () => {
    const r = await raceWithEdition();
    let version = r.version;
    for (const key of RACE_ACCENT_KEYS) {
      const res = await story(r.id, { version, accent: key });
      expect([res.status, res.body.accent]).toEqual([200, key]);
      version = res.body.version;
    }
    const full = await story(r.id, {
      version,
      challengeFacts: Array.from({ length: MAX_CHALLENGE_FACTS }, (_, i) => fact(`V${i}`, `Label ${i}`)),
      knowBeforeYouGo: Array.from({ length: MAX_KNOW_BEFORE_YOU_GO }, (_, i) => en(`Item ${i}`)),
    });
    expect(full.status).toBe(200);
  });

  it('a draft or demo race, and a draft edition, never reach the public API', async () => {
    const draft = (await admin.post('/admin/catalogue/races', raceBody())).body;
    expect((await story(draft.id, { version: draft.version, accent: 'lime' })).status).toBe(200);
    expect((await anonymous(t).get(`/catalogue/races/${draft.slug}`)).status).toBe(404);
    const r = await raceWithEdition();
    const second = (await admin.post(`/admin/catalogue/races/${r.id}/editions`, { year: 2028, startDate: '2028-10-28' })).body;
    expect((await itinerary(second.id, { version: second.version, days: [day()] })).status).toBe(200);
    const pub = await publicRace(r.slug);
    expect(pub.editions.map((e: { year: number }) => e.year)).toEqual([2027]);
  });
});

describe('race story: refusals', () => {
  it.each([
    ['five facts', (v: number) => ({ version: v, challengeFacts: Array.from({ length: MAX_CHALLENGE_FACTS + 1 }, (_, i) => fact(`V${i}`, 'L')) })],
    ['thirteen list items', (v: number) => ({ version: v, knowBeforeYouGo: Array.from({ length: MAX_KNOW_BEFORE_YOU_GO + 1 }, (_, i) => en(`Item ${i}`)) })],
    ['a fact value over 24 characters', (v: number) => ({ version: v, challengeFacts: [fact('x'.repeat(25), 'L')] })],
    ['a fact label over 60 characters', (v: number) => ({ version: v, challengeFacts: [fact('42 km', 'x'.repeat(61))] })],
    ['a list item over 300 characters', (v: number) => ({ version: v, knowBeforeYouGo: [en('x'.repeat(301))] })],
    ['an empty fact value', (v: number) => ({ version: v, challengeFacts: [fact('', 'L')] })],
    ['a fact without en-AU', (v: number) => ({ version: v, challengeFacts: [{ value: { 'es-ES': '42 km' }, label: en('L') }] })],
    ['an accent outside the list', (v: number) => ({ version: v, accent: 'hotpink' })],
    ['a hex colour as accent', (v: number) => ({ version: v, accent: '#ff0000' })],
    ['an unknown field', (v: number) => ({ version: v, accent: 'lime', colour: 'red' })],
    ['nothing to change', (v: number) => ({ version: v })],
  ])('422 for %s, and nothing is written', async (_name, body) => {
    const r = await raceWithEdition();
    const res = await story(r.id, body(r.version));
    expect(res.status).toBe(422);
    const row = await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } });
    expect([row.version, row.accent, row.challengeFacts, row.knowBeforeYouGo]).toEqual([r.version, null, [], []]);
    expect(await t.prisma.auditLog.count({ where: { entityId: r.id, action: 'catalogue.race.story_updated' } })).toBe(0);
  });

  it.each([
    ['official in a fact value', { challengeFacts: [fact('Official', 'L')] }],
    ['accredited in a fact label', { challengeFacts: [fact('5 days', 'Accredited agent trip')] }],
    ['guaranteed in the list', { knowBeforeYouGo: [en('Entry is guaranteed.')] }],
    ['a Spanish claim in an es-ES value', { knowBeforeYouGo: [{ 'en-AU': 'Plan ahead.', 'es-ES': 'Plaza garantizada' }] }],
    ['a decomposed Spanish claim', { knowBeforeYouGo: [{ 'en-AU': 'Plan ahead.', 'es-ES': 'Entrada garantía'.normalize('NFD') }] }],
  ])('422 story_claim_text for %s', async (_name, body) => {
    const r = await raceWithEdition();
    const res = await story(r.id, { version: r.version, ...body });
    expect([res.status, res.body.code]).toEqual([422, 'story_claim_text']);
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } })).version).toBe(r.version);
  });

  it('allows "official" or "accredited" only while that claim is switched on, and never "guaranteed"', async () => {
    const r = await raceWithEdition();
    await claimOn(r.id, 'official_partner');
    const ok = await story(r.id, { version: r.version, knowBeforeYouGo: [en('Official race t-shirt is collected at the expo.')] });
    expect(ok.status).toBe(200);
    expect((await story(r.id, { version: ok.body.version, knowBeforeYouGo: [en('Accredited agent desk opens at nine.')] })).body.code).toBe('story_claim_text');
    await claimOn(r.id, 'guaranteed_entry');
    expect((await story(r.id, { version: ok.body.version, knowBeforeYouGo: [en('Guaranteed entry for all.')] })).body.code).toBe('story_claim_text');
  });

  it('409 version_conflict on a stale version, 404 for an unknown or deleted race', async () => {
    const r = await raceWithEdition();
    const first = await story(r.id, { version: r.version, accent: 'lime' });
    expect(first.status).toBe(200);
    const stale = await story(r.id, { version: r.version, accent: 'sky' });
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } })).accent).toBe('lime');
    expect((await story('00000000-0000-4000-8000-000000000000', { version: 0, accent: 'lime' })).status).toBe(404);
    const draft = (await admin.post('/admin/catalogue/races', raceBody())).body;
    expect((await admin.delete(`/admin/catalogue/races/${draft.id}`)).status).toBe(204);
    expect((await story(draft.id, { version: draft.version + 1, accent: 'lime' })).status).toBe(404);
  });

  it('two writes with the same version: one wins, the other gets 409', async () => {
    const r = await raceWithEdition();
    const [a, b] = await Promise.all([story(r.id, { version: r.version, accent: 'lime' }), story(r.id, { version: r.version, accent: 'coral' })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('needs catalogue.race.manage; reading needs catalogue.race.read; anonymous is refused', async () => {
    const r = await raceWithEdition();
    const reader = await staffClient(t, [P.raceRead]);
    const packageOnly = await staffClient(t, [P.packageRead, P.packageManage]);
    for (const c of [reader, packageOnly]) {
      const res = await story(r.id, { version: r.version, accent: 'lime' }, c);
      expect(res.status).toBe(403);
      expect((await itinerary(r.editionId, { version: 0, days: [] }, c)).status).toBe(403);
    }
    expect((await reader.get(`/admin/catalogue/races/${r.id}`)).body.accent).toBeNull();
    expect((await t.http().put(`/admin/catalogue/races/${r.id}/story`).set(STATE_HEADERS).send({ version: r.version, accent: 'lime' })).status).toBe(401);
    expect((await t.prisma.race.findUniqueOrThrow({ where: { id: r.id } })).accent).toBeNull();
  });
});

describe('itinerary', () => {
  it('saves days sorted by date, marks race days, audits it and shows it for a visible edition', async () => {
    const r = await raceWithEdition();
    const ed = (await admin.get(`/admin/catalogue/editions/${r.editionId}`)).body;
    const res = await itinerary(r.editionId, {
      version: ed.version, reason: 'Days',
      days: [
        day({ dayNumber: null, date: '2027-10-31', title: en('Half marathon'), raceDay: true }),
        day({ dayNumber: null, date: '2027-10-29', title: en('Walk the ice'), text: {} }),
        day({ dayNumber: null, date: '2027-10-30', title: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' }, raceDay: true }),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(ed.version + 1);
    expect(res.body.itinerary.map((d: { date: string }) => d.date)).toEqual(['2027-10-29', '2027-10-30', '2027-10-31']);
    expect(await t.prisma.auditLog.count({ where: { entityType: 'RaceEdition', entityId: r.editionId, action: 'catalogue.edition.itinerary_updated' } })).toBe(1);
    const pub = (await publicRace(r.slug)).editions[0].itinerary;
    expect(pub).toEqual([
      { dayNumber: null, date: '2027-10-29', title: en('Walk the ice'), text: {}, raceDay: false },
      { dayNumber: null, date: '2027-10-30', title: { 'en-AU': 'Marathon', 'es-ES': 'Maratón' }, text: en('Check in and rest.'), raceDay: true },
      { dayNumber: null, date: '2027-10-31', title: en('Half marathon'), text: en('Check in and rest.'), raceDay: true },
    ]);
  });

  it('sorts day numbers, and an empty list clears the itinerary', async () => {
    const r = await raceWithEdition();
    const ed = (await admin.get(`/admin/catalogue/editions/${r.editionId}`)).body;
    const res = await itinerary(r.editionId, { version: ed.version, days: [day({ dayNumber: 10, title: en('Ten') }), day({ dayNumber: 2, title: en('Two') })] });
    expect(res.body.itinerary.map((d: { dayNumber: number }) => d.dayNumber)).toEqual([2, 10]);
    const cleared = await itinerary(r.editionId, { version: res.body.version, days: [] });
    expect(cleared.body.itinerary).toEqual([]);
  });

  it.each([
    ['more than 21 days', () => Array.from({ length: MAX_ITINERARY_DAYS + 1 }, (_, i) => day({ dayNumber: i + 1 })), 422, undefined],
    ['a title over 80 characters', () => [day({ title: en('x'.repeat(81)) })], 422, undefined],
    ['a text over 400 characters', () => [day({ text: en('x'.repeat(401)) })], 422, undefined],
    ['a day with neither number nor date', () => [day({ dayNumber: null })], 422, undefined],
    ['a day with both number and date', () => [day({ date: '2027-10-30' })], 422, undefined],
    ['a day number of 0', () => [day({ dayNumber: 0 })], 422, undefined],
    ['an impossible date', () => [day({ dayNumber: null, date: '2027-02-31' })], 422, undefined],
    ['a title without en-AU', () => [day({ title: { 'es-ES': 'Llegada' } })], 422, undefined],
    ['numbers and dates mixed', () => [day({ dayNumber: 1 }), day({ dayNumber: null, date: '2027-10-30' })], 422, 'itinerary_mixed_days'],
    ['the same number twice', () => [day({ dayNumber: 3 }), day({ dayNumber: 3, title: en('Again') })], 422, 'itinerary_duplicate_day'],
    ['the same date twice', () => [day({ dayNumber: null, date: '2027-10-30' }), day({ dayNumber: null, date: '2027-10-30' })], 422, 'itinerary_duplicate_day'],
    ['an official claim in a title', () => [day({ title: en('Official welcome dinner') })], 422, 'story_claim_text'],
    ['a guarantee in a day text', () => [day({ text: en('Your place is guaranteed.') })], 422, 'story_claim_text'],
    ['a Spanish claim in a day text', () => [day({ text: { 'en-AU': 'Dinner.', 'es-ES': 'Cena oficial' } })], 422, 'story_claim_text'],
  ])('refuses %s and keeps the old itinerary', async (_name, days, status, code) => {
    const r = await raceWithEdition();
    const ed = (await admin.get(`/admin/catalogue/editions/${r.editionId}`)).body;
    const res = await itinerary(r.editionId, { version: ed.version, days: days() });
    expect(res.status).toBe(status);
    if (code) expect(res.body.code).toBe(code);
    const row = await t.prisma.raceEdition.findUniqueOrThrow({ where: { id: r.editionId } });
    expect([row.version, row.itinerary]).toEqual([ed.version, []]);
  });

  it('409 on a stale version, 404 for an unknown edition', async () => {
    const r = await raceWithEdition();
    const ed = (await admin.get(`/admin/catalogue/editions/${r.editionId}`)).body;
    expect((await itinerary(r.editionId, { version: ed.version, days: [day()] })).status).toBe(200);
    const stale = await itinerary(r.editionId, { version: ed.version, days: [day({ title: en('Other') })] });
    expect([stale.status, stale.body.code]).toEqual([409, 'version_conflict']);
    expect((await itinerary('00000000-0000-4000-8000-000000000000', { version: 0, days: [] })).status).toBe(404);
  });
});

describe('read side: a claim switched off later', () => {
  it('drops a language, then an item, whose text makes a claim the race no longer has', async () => {
    const r = await raceWithEdition();
    const claim = await claimOn(r.id, 'official_partner');
    const saved = await story(r.id, {
      version: r.version,
      challengeFacts: [fact('Official', 'Start line'), fact('42.2 km', 'Marathon')],
      knowBeforeYouGo: [{ 'en-AU': 'Collect your bib.', 'es-ES': 'Recoge tu dorsal oficial.' }, en('Official pasta party at six.')],
    });
    expect(saved.status).toBe(200);
    const ed = (await admin.get(`/admin/catalogue/editions/${r.editionId}`)).body;
    expect((await itinerary(r.editionId, { version: ed.version, days: [day({ title: en('Official briefing') }), day({ dayNumber: 2, title: en('Run') })] })).status).toBe(200);
    expect((await publicRace(r.slug)).challengeFacts).toHaveLength(2);
    await t.prisma.raceClaim.update({ where: { id: claim.id }, data: { enabled: false } });
    const pub = await publicRace(r.slug);
    expect(pub.challengeFacts).toEqual([fact('42.2 km', 'Marathon')]);
    expect(pub.knowBeforeYouGo).toEqual([en('Collect your bib.')]);
    expect(pub.editions[0].itinerary.map((d: { title: unknown }) => d.title)).toEqual([en('Run')]);
  });

  it('ignores a stored accent that left the brand list and malformed stored JSON', async () => {
    const r = await raceWithEdition();
    await t.prisma.race.update({ where: { id: r.id }, data: { accent: 'neon', challengeFacts: [{ value: 'x' }, 'bad', { value: en('1'), label: en('ok') }], knowBeforeYouGo: [1, null, en('Fine')] } });
    await t.prisma.raceEdition.update({ where: { id: r.editionId }, data: { itinerary: [{ title: en('No day') }, 5, { date: '2027-10-30', title: en('Good') }] } });
    const pub = await publicRace(r.slug);
    expect(pub.accent).toBeNull();
    expect(pub.challengeFacts).toEqual([fact('1', 'ok')]);
    expect(pub.knowBeforeYouGo).toEqual([en('Fine')]);
    expect(pub.editions[0].itinerary).toEqual([{ dayNumber: null, date: '2027-10-30', title: en('Good'), text: {}, raceDay: false }]);
  });
});

describe('database limits', () => {
  it('refuses a malformed accent, a non-array and too many items even when written directly', async () => {
    const r = await raceWithEdition();
    await expect(t.prisma.race.update({ where: { id: r.id }, data: { accent: 'Not A Key' } })).rejects.toThrow();
    await expect(t.prisma.race.update({ where: { id: r.id }, data: { challengeFacts: {} } })).rejects.toThrow();
    await expect(t.prisma.race.update({ where: { id: r.id }, data: { challengeFacts: Array.from({ length: 5 }, () => ({})) } })).rejects.toThrow();
    await expect(t.prisma.raceEdition.update({ where: { id: r.editionId }, data: { itinerary: Array.from({ length: 22 }, () => ({})) } })).rejects.toThrow();
  });
});
