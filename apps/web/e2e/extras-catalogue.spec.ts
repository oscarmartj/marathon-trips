import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

// Task 16.1b: a race's extras are set up once in the race page and each package offers them by ticking. Prices stay in the package's price version.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
// A sign-in code works once, so each test has its own owner.
const owner = (n: 'E2E_STAFF_70' | 'E2E_STAFF_71'): Staff => JSON.parse(process.env[n] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const axe = async (page: Page) => expect((await auditPage(page)).filter((f) => f.rule !== '1.3.1 landmarks' && !f.detail.startsWith('<a>'))).toEqual([]);

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (page: Page, method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
};

/** A race (not yet published) with an edition and two draft packages, each with an entry, a hotel room and a deposit. */
async function world(page: Page) {
  const run = Date.now().toString(36);
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `extras-${run}`, name: text(`Extras Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.') });
  const edition = await call(page, 'post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const marathon = await call(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const pool = async (kind: string, label: string) => (await call(page, 'post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label, capacity: 20 })).id as string;
  const entries = await pool('entry', 'Marathon entries');
  const rooms = await pool('room', 'Rooms');
  const hotel = await call(page, 'post', '/admin/catalogue/hotels', { name: `Extras Hotel ${run}`, address: '1 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 4 });
  const packages: Array<{ id: string; slug: string }> = [];
  for (const n of [1, 2]) {
    const pkg = await call(page, 'post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${n}-${run}`, name: text(`Weekend ${n}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } });
    await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: marathon.id, entryPoolId: entries });
    const linked = await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
    await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: rooms });
    await call(page, 'put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
    packages.push({ id: pkg.id, slug: pkg.slug });
  }
  return { run, race, edition, packages };
}

/** Prices everything the package has (A$100 each, extras included), publishes the prices and opens the package for booking. */
async function priceAndOpen(page: Page, packageId: string, w: Awaited<ReturnType<typeof world>>) {
  const draft = await call(page, 'post', `/admin/pricing/packages/${packageId}/price-versions`, { label: 'E2E prices' });
  const amount = '10000';
  const rates = { roomRates: [] as object[], participationRates: [] as object[], extraRates: [] as object[] };
  for (const m of draft.missing as Array<Record<string, unknown>>) {
    if (m.kind === 'room') rates.roomRates.push({ roomOptionId: m.roomOptionId, occupancy: m.occupancy, pricePerPersonMinor: amount, extraNightPerPersonMinor: amount });
    if (m.kind === 'participation') rates.participationRates.push({ participationType: m.participationType, raceDistanceId: m.raceDistanceId, amountPerPersonMinor: amount });
    if (m.kind === 'extra') rates.extraRates.push({ extraId: m.extraId, amountMinor: amount });
  }
  const set = await call(page, 'put', `/admin/pricing/price-versions/${draft.id}/rates`, { version: draft.version, ...rates });
  await call(page, 'post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: set.version, replacesVersionId: null });
  const pkg = await call(page, 'get', `/admin/catalogue/packages/${packageId}`);
  await call(page, 'post', `/admin/catalogue/packages/${packageId}/sale-status`, { status: 'open', version: pkg.version });
  void w;
}

async function publishRace(page: Page, w: Awaited<ReturnType<typeof world>>) {
  const race = await call(page, 'get', `/admin/catalogue/races/${w.race.id}`);
  await call(page, 'post', `/admin/catalogue/races/${w.race.id}/status`, { status: 'published', version: race.version });
  const ed = await call(page, 'get', `/admin/catalogue/editions/${w.edition.id}`);
  await call(page, 'post', `/admin/catalogue/editions/${w.edition.id}/status`, { status: 'announced', version: ed.version });
}

test('two_extras_created_on_the_race_offered_in_two_packages_and_seen_in_the_builder', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, owner('E2E_STAFF_70'));
  const w = await world(page);

  // The race: create an excursion and an experience (the new kind) in "Extras and experiences".
  await page.goto(`/admin/races/${w.race.id}?tab=editions`);
  const section = page.getByRole('region', { name: 'Extras and experiences', exact: true });
  await expect(section.getByText('This race has no extras yet.')).toBeVisible();
  const form = section.locator('form', { has: page.getByRole('button', { name: 'Add to catalogue', exact: true }) });
  const add = async (name: string, kind: string, unit: string) => {
    await form.getByLabel(/^Name/).fill(name);
    await form.getByLabel('Kind').selectOption({ label: kind });
    await form.getByLabel('Charged').selectOption({ label: unit });
    await form.getByLabel('Description').fill(`${name}, with a guide.`);
    await form.getByRole('button', { name: 'Add to catalogue', exact: true }).click();
    await expect(section.getByRole('rowheader', { name })).toBeVisible();
  };
  await add('City tour', 'Excursion', 'per person');
  await add('Sunrise clinic', 'Experience', 'per booking');
  const table = section.getByRole('table', { name: 'Extras and experiences of this race' });
  await expect(table.getByRole('row', { name: /Sunrise clinic/ })).toContainText('Experience');
  await expect(table.getByRole('row', { name: /City tour/ })).toContainText('No package');
  await axe(page);

  // Each package offers both by ticking them.
  for (const pkg of w.packages) {
    await page.goto(`/admin/packages/${pkg.id}`);
    const extras = page.getByRole('region', { name: 'Step 4: Extras', exact: true });
    for (const name of ['City tour', 'Sunrise clinic']) {
      const box = extras.getByLabel(`Offer ${name} in this package`);
      await box.click();
      await expect(box).toBeChecked();
      await expect(extras.getByText(`Settings for ${name} in this package`)).toBeVisible();
    }
    // A per-offer setting stays on the offer.
    await extras.getByText('Settings for Sunrise clinic in this package').click();
    const settings = extras.locator('form', { has: page.getByLabel('Most per booking') }).last();
    await settings.getByLabel('Most per booking').fill('3');
    await settings.getByRole('button', { name: 'Save changes' }).click();
    await axe(page);
  }
  // The race page now says where each one is offered.
  await page.goto(`/admin/races/${w.race.id}?tab=editions`);
  await expect(table.getByRole('row', { name: /City tour/ }).getByRole('link')).toHaveCount(2);

  // The "create a new extra" link goes to the race, in a new tab, so this page keeps its place.
  await page.goto(`/admin/packages/${w.packages[0]!.id}`);
  const link = page.getByRole('link', { name: /Create a new extra in the race/ });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('href', `/admin/races/${w.race.id}#race-extras-title`);

  // Price, publish and open; then the public builder lists both extras, in both packages.
  await publishRace(page, w);
  for (const pkg of w.packages) await priceAndOpen(page, pkg.id, w);
  for (const pkg of w.packages) {
    const pub = await call(page, 'get', `/catalogue/races/${w.race.slug}/editions/${trip.year}/packages/${pkg.slug}`);
    expect((pub.extras as Array<{ name: { 'en-AU': string } }>).map((x) => x.name['en-AU']).sort()).toEqual(['City tour', 'Sunrise clinic']);
    await page.goto(`/races/${w.race.slug}/build?edition=${trip.year}&package=${pkg.slug}`);
    await expect(page.getByText('City tour').first()).toBeVisible();
    await expect(page.getByText('Sunrise clinic').first()).toBeVisible();
  }

  // Archiving an extra that packages offer breaks nothing: the packages keep offering it and say it is archived.
  await page.goto(`/admin/races/${w.race.id}?tab=editions`);
  await table.getByRole('row', { name: /City tour/ }).getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(table.getByRole('row', { name: /City tour/ })).toContainText('Archived');
  await page.goto(`/admin/packages/${w.packages[0]!.id}`);
  await expect(page.getByText('archived in the race').first()).toBeVisible();
  await expect(page.getByLabel('Offer City tour in this package')).toBeChecked();
  await page.goto(`/races/${w.race.slug}/build?edition=${trip.year}&package=${w.packages[0]!.slug}`);
  await expect(page.getByText('City tour').first()).toBeVisible();
});

test('a_priced_extra_cannot_change_how_it_is_charged_and_the_panel_says_why', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, owner('E2E_STAFF_71'));
  const w = await world(page);
  const entry = await call(page, 'post', `/admin/catalogue/races/${w.race.id}/extras`, { kind: 'excursion', name: text('Winery visit'), pricingUnit: 'per_person' });
  await call(page, 'post', `/admin/catalogue/packages/${w.packages[0]!.id}/extras`, { raceExtraId: entry.id });
  await publishRace(page, w);
  await priceAndOpen(page, w.packages[0]!.id, w);

  await page.goto(`/admin/races/${w.race.id}?tab=editions`);
  const section = page.getByRole('region', { name: 'Extras and experiences', exact: true });
  const row = section.getByRole('table').getByRole('row', { name: /Winery visit/ });
  await row.getByText('Edit Winery visit').click();
  await row.getByLabel('Charged').selectOption({ label: 'per booking' });
  await row.getByRole('button', { name: 'Save changes' }).click();
  await expect(row.getByRole('alert')).toContainText('published prices');
  // Nothing changed.
  const after = await call(page, 'get', `/admin/catalogue/races/${w.race.id}/extras`);
  expect(after[0]).toMatchObject({ pricingUnit: 'per_person' });
  // A name change is cosmetic and is allowed.
  await row.getByLabel('Charged').selectOption({ label: 'per person' });
  await row.getByLabel(/^Name/).fill('Winery visit and lunch');
  await row.getByRole('button', { name: 'Save changes' }).click();
  await expect(section.getByRole('rowheader', { name: 'Winery visit and lunch' })).toBeVisible();
  await axe(page);
});
