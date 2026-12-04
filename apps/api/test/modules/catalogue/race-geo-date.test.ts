import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestApp, makeApp } from '../../support/auth';
import { Client, closeCatalogue, raceBody, staffClient } from '../../support/catalogue';

// Task 14.2: the country and time zone pair, and the first edition created with a race.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t);
});
afterAll(async () => closeCatalogue(t));

const create = (over: Record<string, unknown>) => admin.post('/admin/catalogue/races', raceBody(over));

describe('country and time zone (pair rule, server side)', () => {
  it.each([
    ['accepts a zone of the country', { countryCode: 'NZ', timeZone: 'Pacific/Auckland' }, 201, undefined],
    ['accepts a zone of a country with a single zone', { countryCode: 'JP', timeZone: 'Asia/Tokyo' }, 201, undefined],
    ['refuses a zone of another country', { countryCode: 'AU', timeZone: 'Pacific/Auckland' }, 422, 'time_zone_country_mismatch'],
    ['refuses an unknown zone', { countryCode: 'AU', timeZone: 'Australia/Atlantis' }, 422, 'time_zone_unknown'],
    ['refuses a zone in the wrong case', { countryCode: 'AU', timeZone: 'australia/brisbane' }, 422, 'time_zone_unknown'],
    ['refuses UTC (not a place)', { countryCode: 'AU', timeZone: 'UTC' }, 422, 'time_zone_unknown'],
    ['refuses a country that is not in the list', { countryCode: 'ZZ', timeZone: 'Australia/Brisbane' }, 422, 'country_code_unknown'],
    ['refuses a country with no zone', { countryCode: 'BV', timeZone: 'Atlantic/Bouvet' }, 422, 'country_code_unknown'],
    ['refuses a lower case country code', { countryCode: 'au', timeZone: 'Australia/Brisbane' }, 422, 'validation_failed'],
    ['refuses an empty zone', { countryCode: 'AU', timeZone: '' }, 422, 'validation_failed'],
    ['refuses an empty country', { countryCode: '', timeZone: 'Australia/Brisbane' }, 422, 'validation_failed'],
  ])('create: %s', async (_name, over, status, code) => {
    const res = await create(over);
    expect(res.status).toBe(status);
    if (code) expect(res.body.code).toBe(code);
    else expect(res.body).toMatchObject(over);
  });

  it('update: checks a changed pair, and lets an unchanged legacy pair through', async () => {
    const race = (await create({})).body;
    const patch = (body: object) => admin.patch(`/admin/catalogue/races/${race.id}`, { version: race.version, ...body });
    expect((await patch({ timeZone: 'Pacific/Auckland' })).body.code).toBe('time_zone_country_mismatch');
    expect((await patch({ countryCode: 'NZ' })).body.code).toBe('time_zone_country_mismatch');
    expect((await patch({ countryCode: 'NZ', timeZone: 'Pacific/Auckland', city: 'Auckland' })).status).toBe(200);

    // A race saved before the rule existed: UTC in Australia. Other edits keep working; changing the pair is checked.
    const legacy = (await create({})).body;
    await t.prisma.race.update({ where: { id: legacy.id }, data: { timeZone: 'UTC' } });
    const fresh = (await admin.get(`/admin/catalogue/races/${legacy.id}`)).body;
    expect((await admin.patch(`/admin/catalogue/races/${legacy.id}`, { version: fresh.version, countryCode: 'AU', timeZone: 'UTC', summary: { 'en-AU': 'Still editable.' } })).status).toBe(200);
    expect((await admin.patch(`/admin/catalogue/races/${legacy.id}`, { version: fresh.version + 1, timeZone: 'Nowhere/Land' })).body.code).toBe('time_zone_unknown');
  });

  it('CSV import reports a bad pair on its own row, dry run included', async () => {
    const header = 'slug,name,countryCode,city,timeZone,raceType,typicalMonth,summary,websiteUrl';
    const row = (slug: string, cc: string, tz: string) => `${slug},Race ${slug},${cc},Town,${tz},road,,A race.,`;
    const slug = raceBody().slug as string;
    const csv = [header, row(slug, 'AU', 'Pacific/Auckland')].join('\n');
    const res = await admin.post('/admin/catalogue/races/import', { csv, dryRun: true });
    expect(JSON.stringify(res.body)).toContain('timeZone');
    expect((await t.prisma.race.count({ where: { slug } }))).toBe(0);
  });
});

describe('first edition created with the race', () => {
  const editionsOf = (raceId: string) => t.prisma.raceEdition.findMany({ where: { raceId } });

  it('creates one provisional draft edition from the date, fills the usual month and audits it', async () => {
    const res = await create({ firstEdition: { startDate: '2027-07-04' }, typicalMonth: 3 });
    expect(res.status).toBe(201);
    expect(res.body.typicalMonth).toBe(7);
    const editions = await editionsOf(res.body.id);
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({ year: 2027, dateStatus: 'provisional', status: 'draft' });
    expect(editions[0]!.startDate!.toISOString()).toBe('2027-07-04T00:00:00.000Z');
    expect(editions[0]!.endDate!.toISOString()).toBe('2027-07-04T00:00:00.000Z');
    const audit = await t.prisma.auditLog.count({ where: { entityType: 'RaceEdition', entityId: editions[0]!.id, action: 'catalogue.edition.created' } });
    expect(audit).toBe(1);
  });

  it('keeps a multi-day range and a confirmed status', async () => {
    const res = await create({ firstEdition: { startDate: '2027-09-10', endDate: '2027-09-12', dateStatus: 'confirmed' } });
    const [e] = await editionsOf(res.body.id);
    expect(e).toMatchObject({ year: 2027, dateStatus: 'confirmed' });
    expect(e!.endDate!.toISOString()).toBe('2027-09-12T00:00:00.000Z');
  });

  it.each([
    ['31 Dec, zone far ahead of UTC', { countryCode: 'NZ', timeZone: 'Pacific/Auckland' }, '2027-12-31', 2027, 12],
    ['1 Jan, zone far behind UTC', { countryCode: 'US', timeZone: 'Pacific/Honolulu' }, '2028-01-01', 2028, 1],
    ['1 Jan, Kiritimati (UTC+14)', { countryCode: 'KI', timeZone: 'Pacific/Kiritimati' }, '2028-01-01', 2028, 1],
    ['29 Feb in a leap year', { countryCode: 'AU', timeZone: 'Australia/Perth' }, '2028-02-29', 2028, 2],
  ])('does not shift the calendar date: %s', async (_name, geo, date, year, month) => {
    const res = await create({ ...geo, firstEdition: { startDate: date } });
    expect(res.body.typicalMonth).toBe(month);
    const [e] = await editionsOf(res.body.id);
    expect(e!.year).toBe(year);
    expect(e!.startDate!.toISOString().slice(0, 10)).toBe(date);
    expect(e!.endDate!.toISOString().slice(0, 10)).toBe(date);
  });

  it.each([
    ['end before start', { startDate: '2027-07-04', endDate: '2027-07-03' }, 422, 'edition_dates_invalid'],
    ['not a calendar date', { startDate: '2027-02-30' }, 422, 'validation_failed'],
    ['no start date', { endDate: '2027-07-03' }, 422, 'validation_failed'],
    ['year before 2000', { startDate: '1999-12-31' }, 422, 'edition_year_out_of_range'],
    ['year after 2200', { startDate: '2201-01-01' }, 422, 'edition_year_out_of_range'],
    ['unknown field', { startDate: '2027-07-04', year: 2030 }, 422, 'validation_failed'],
  ])('refuses %s', async (_name, firstEdition, status, code) => {
    const slug = raceBody().slug as string;
    const res = await create({ slug, firstEdition });
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    expect(await t.prisma.race.count({ where: { slug } })).toBe(0); // the race and its edition are one transaction
  });

  it('a race without a date is still a valid draft, with the month it was given', async () => {
    const res = await create({ typicalMonth: 5 });
    expect(res.body.typicalMonth).toBe(5);
    expect(await editionsOf(res.body.id)).toHaveLength(0);
  });

  it('publishing needs an edition with a start date; a draft does not', async () => {
    const without = (await create({})).body;
    const refused = await admin.post(`/admin/catalogue/races/${without.id}/status`, { status: 'published', version: without.version });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('race_needs_date');
    const undated = (await create({})).body;
    await admin.post(`/admin/catalogue/races/${undated.id}/editions`, { year: 2027 });
    expect((await admin.post(`/admin/catalogue/races/${undated.id}/status`, { status: 'published', version: undated.version })).body.code).toBe('race_needs_date');
    const dated = (await create({ firstEdition: { startDate: '2027-07-04' } })).body;
    const ok = await admin.post(`/admin/catalogue/races/${dated.id}/status`, { status: 'published', version: dated.version });
    expect(ok.status).toBe(200);
    await t.prisma.race.update({ where: { id: dated.id }, data: { status: 'archived' } });
  });
});
