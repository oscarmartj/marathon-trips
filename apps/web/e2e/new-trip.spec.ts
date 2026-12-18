import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 19.9: the "New trip" assistant. From zero to a race page the public can see, counting clicks and fields the way
// docs/research/admin-audit/B-flows.md counted F1 (36 clicks, 28 fields, 5 screens); resuming half-way without making
// anything twice; and "Go live" stopping at a refused step and carrying on from there when tried again.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (slot: number): Staff => JSON.parse(process.env[`E2E_STAFF_${slot}`] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const text = (s: string) => ({ 'en-AU': s });
/** The audit's F1, measured on the running app before the redesign. */
const AUDIT_F1 = { clicks: 36, fields: 28, screens: 5 };
// The audit counted distinct admin screens without the dashboard it started from.

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}
const writeHeaders = (page: Page) => ({ 'X-MT-CSRF': '1', Origin: new URL(page.url()).origin });
async function must(r: Promise<Awaited<ReturnType<APIRequestContext['post']>>>, what: string) {
  const res = await r;
  expect(res.status(), `${what}: ${await res.text()}`).toBeLessThan(300);
  return res.json();
}

// The panel's pages have no site header or footer landmark (as in go-live.spec.ts).
const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
const stepHeading = (page: Page) => page.locator('#new-trip-step-title');
const dialog = (page: Page) => page.locator('dialog[data-mutation="trip-go-live"]');

/** Counts what the owner does, as the audit did: a click is any press of a link, button, tab, checkbox or select. */
function counter(page: Page) {
  const n = { clicks: 0, fields: 0, screens: new Set<string>() };
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) {
      const path = new URL(f.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id');
      if (path.startsWith('/admin') && path !== '/admin') n.screens.add(path);
    }
  });
  return {
    n,
    click: async (l: Locator) => { n.clicks += 1; await l.click(); },
    fill: async (l: Locator, v: string) => { n.fields += 1; await l.fill(v); },
  };
}

test('a_trip_goes_from_nothing_to_a_public_race_page_in_fewer_than_half_the_audit_clicks', async ({ page, request }) => {
  test.setTimeout(300_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1991));
  const { n, click, fill } = counter(page);
  n.screens.clear();

  // From the dashboard, as the audit started: open the "Trips" group of the menu, then its "New trip" entry.
  const menu = page.getByRole('navigation', { name: 'Admin navigation' });
  await click(menu.getByText('Trips', { exact: true }));
  await click(menu.getByRole('link', { name: 'New trip' }));
  await expect(stepHeading(page)).toHaveText('Step 1 of 6: Race');
  await expect(page.getByRole('navigation', { name: 'Steps of a new trip' }).locator('[aria-current="step"]')).toHaveText('1. Race');

  // A step with nothing filled in (counted, as the audit counted its newcomer's mistakes): one summary of what to fix,
  // focused, each line a link to its field.
  await click(page.getByRole('button', { name: 'Save and continue' }));
  const summary = page.getByRole('alert').filter({ hasText: 'things to fix' });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('link', { name: 'Enter the race name.' })).toHaveAttribute('href', '#new-trip-name');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // Step 1: name, city (the time zone follows), date, summary. Country, distance and its length are defaults.
  const raceName = `Townsville Trip ${run} Marathon`;
  await fill(page.locator('#new-trip-name'), raceName);
  await expect(page.locator('#new-trip-geo-country')).toHaveValue('AU');
  await fill(page.locator('#new-trip-geo-city'), 'Townsville');
  await expect(page.locator('#new-trip-geo-zone')).toHaveValue('Australia/Brisbane');
  await fill(page.locator('#new-trip-date'), '2027-08-01');
  await fill(page.locator('#new-trip-summary'), 'A flat course along The Strand.');
  await click(page.getByRole('button', { name: 'Save and continue' }));

  // Step 2: every default kept. Focus moves to the step's heading.
  await expect(stepHeading(page)).toHaveText('Step 2 of 6: Stay');
  await expect(stepHeading(page)).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/new-trip\?edition=[0-9a-f-]{36}&step=2$/);
  await expect(page.locator('#new-trip-package-name')).toHaveValue('Race weekend, 3 nights');
  await expect(page.locator('#new-trip-check-in')).toHaveValue('2027-07-30');
  await expect(page.locator('#new-trip-check-out')).toHaveValue('2027-08-02');
  await expect(page.locator('#new-trip-balance')).toHaveValue('2027-05-31');
  await expect(page.locator('#new-trip-type-runner_with_entry')).toBeChecked();
  await expect(page.locator('#new-trip-type-supporter')).toBeChecked();
  await click(page.getByRole('button', { name: 'Save and continue' }));

  // Step 3: entry places, a hotel made in place, a double room (name and occupancy from the type) with its places.
  await expect(stepHeading(page)).toHaveText('Step 3 of 6: Entries and rooms');
  await expect(page).toHaveURL(/\/admin\/new-trip\?package=[0-9a-f-]{36}&step=3$/);
  const packageId = new URL(page.url()).searchParams.get('package')!;
  await fill(page.getByRole('group', { name: 'Marathon entries' }).getByLabel('Places available'), '40');
  const hotelName = `Strand ${run} Hotel`;
  await fill(page.getByLabel('Hotel name'), hotelName);
  await fill(page.getByLabel('Address', { exact: true }), '1 The Strand');
  await click(page.getByRole('button', { name: 'Create and add hotel' }));
  await expect(page.getByRole('group', { name: `A room at ${hotelName}` })).toBeVisible();
  await expect(page.locator('#new-trip-room-name')).toHaveValue('Double room');
  await fill(page.locator('#new-trip-room-places'), '15');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  await click(page.getByRole('button', { name: 'Save and continue' }));

  // Step 4: one extra with its price, in one row.
  await expect(stepHeading(page)).toHaveText('Step 4 of 6: Extras');
  await fill(page.locator('#new-extra-name'), 'Recovery massage');
  await fill(page.locator('#new-extra-price'), '89.50');
  await click(page.getByRole('button', { name: 'Add extra' }));
  await expect(page.getByText('Recovery massage: A$89.50')).toBeVisible();
  await click(page.getByRole('button', { name: 'Save and continue' }));

  // Step 5: the grid (room for 1 and for 2, the entry), the supporter's suggested 0 kept, the deposit.
  await expect(stepHeading(page)).toHaveText('Step 5 of 6: Prices and deposit');
  await fill(page.getByLabel(`${hotelName}: Double room, 1 person: price per person (AUD)`), '1200');
  await fill(page.getByLabel(`${hotelName}: Double room, 2 people: price per person (AUD)`), '850');
  await fill(page.getByLabel('Race entry: Marathon: price per runner (AUD)'), '180');
  await click(page.getByRole('button', { name: 'Keep A$0.00 for Supporter (not racing)' }));
  await fill(page.locator('#new-trip-deposit-amount'), '500');
  await click(page.getByRole('button', { name: 'Save and continue' }));

  // Step 6: the 19.5 list, then "Go live" with its question listing every step and every price.
  await expect(stepHeading(page)).toHaveText('Step 6 of 6: Review and go live');
  await expect(page.getByRole('region', { name: "What's left before this trip is on sale" })).toBeVisible();
  const slug = `townsville-trip-${run}-marathon`;
  expect((await request.get(`/races/${slug}`)).status()).toBe(404);
  await click(page.getByRole('button', { name: 'Go live', exact: true }));
  const plan = dialog(page).getByTestId('go-live-plan');
  await expect(plan.locator('li[data-step]')).toHaveCount(4);
  await expect(plan.locator('li[data-step="prices"]')).toContainText('Publish 5 price changes');
  await expect(plan.locator('li[data-step="prices"]')).toContainText(`${hotelName}: Double room, 2 people`);
  await expect(plan.locator('li[data-step="prices"]')).toContainText('A$850.00');
  await expect(plan.locator('li[data-step="prices"]')).toContainText('Recovery massage');
  await expect(plan.locator('li[data-step="race"]')).toBeVisible();
  await click(dialog(page).getByRole('button', { name: 'Go live now' }));
  await expect(page.getByText('Your trip is on the website.')).toBeVisible({ timeout: 30_000 });
  const report = page.getByTestId('go-live-report');
  for (const s of ['prices', 'race', 'edition', 'package', 'refresh']) await expect(report.locator(`[data-step="${s}"]`)).toHaveAttribute('data-state', 'done');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The public race page shows the trip, without waiting for the cache.
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.edition.race.slug).toBe(slug);
  await expect.poll(async () => (await request.get(`/races/${slug}`)).status(), { timeout: 15_000 }).toBe(200);
  await expect.poll(async () => (await (await request.get(`/races/${slug}`)).text()).includes('Race weekend, 3 nights'), { timeout: 15_000 }).toBe(true);

  // The count, against the audit's F1: fewer than half the clicks.
  console.log(`new trip: ${n.clicks} clicks, ${n.fields} fields, ${n.screens.size} screens [${[...n.screens].join(', ')}] (audit F1: ${AUDIT_F1.clicks}, ${AUDIT_F1.fields}, ${AUDIT_F1.screens})`);
  expect(n.clicks).toBeLessThan(AUDIT_F1.clicks / 2);
  expect(n.fields).toBeLessThan(AUDIT_F1.fields);
  expect(n.screens.size).toBeLessThan(AUDIT_F1.screens);
});

test('a_trip_left_half_way_is_resumed_without_making_anything_twice', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1992));
  const raceName = `Cairns Resume ${run} Half`;

  // Steps 1 to 3, then away to another page.
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(raceName);
  await page.locator('#new-trip-geo-city').fill('Cairns');
  await page.locator('#new-trip-date').fill('2027-06-13');
  await page.locator('#new-trip-distance-kind').selectOption('half');
  await page.locator('#new-trip-summary').fill('Along the Esplanade.');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(stepHeading(page)).toHaveText('Step 2 of 6: Stay');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(stepHeading(page)).toHaveText('Step 3 of 6: Entries and rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  await page.getByRole('group', { name: 'Half marathon entries' }).getByLabel('Places available').fill('30');
  await page.getByLabel('Hotel name').fill(`Esplanade ${run} Hotel`);
  await page.getByLabel('Address', { exact: true }).fill('2 The Esplanade');
  await page.getByRole('button', { name: 'Create and add hotel' }).click();
  await page.locator('#new-trip-room-places').fill('10');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(stepHeading(page)).toHaveText('Step 4 of 6: Extras');
  await page.goto('/admin/races');

  // The package page's "What's left" list takes the owner back in, at the first step not done (prices).
  await page.goto(`/admin/packages/${packageId}`);
  await page.getByRole('link', { name: 'Carry on in the New trip assistant' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/new-trip\\?package=${packageId}&step=5$`));
  await expect(stepHeading(page)).toHaveText('Step 5 of 6: Prices and deposit');
  // Back through the earlier steps: they show what is saved and save nothing new.
  await page.getByRole('link', { name: '3. Entries and rooms' }).click();
  await expect(page.getByText('Half marathon: uses Half marathon entries')).toBeVisible();
  await page.getByRole('link', { name: '2. Stay' }).click();
  await expect(page.locator('#new-trip-package-name')).toHaveValue('Race weekend, 3 nights');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(stepHeading(page)).toHaveText('Step 3 of 6: Entries and rooms');

  // Starting again with the same race name: the race is shown, never taken over, and continuing with it makes nothing new.
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(raceName.toLowerCase());
  await page.locator('#new-trip-geo-city').fill('Cairns');
  await page.locator('#new-trip-date').fill('2027-06-13');
  await page.locator('#new-trip-summary').fill('Again.');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByText(`A race called ${raceName} is already set up`)).toBeVisible();
  await page.getByRole('button', { name: `Continue with ${raceName}` }).click();
  await expect(page.locator('#new-trip-edition')).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(stepHeading(page)).toHaveText('Step 2 of 6: Stay');
  // The trip's default name is taken in this edition: shown, and only used when chosen.
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByText('This year already has a trip called Race weekend, 3 nights')).toBeVisible();
  await page.getByRole('button', { name: 'Continue with Race weekend, 3 nights' }).click();
  await expect(page).toHaveURL(new RegExp(`package=${packageId}`));

  // In the API: one race of that name, one edition, one package, one entry option, one hotel of that name, one room.
  const races = await (await page.request.get(`/api/admin/catalogue/races?q=${encodeURIComponent(`Resume ${run}`)}`)).json();
  expect(races.items).toHaveLength(1);
  const race = await (await page.request.get(`/api/admin/catalogue/races/${races.items[0].id}`)).json();
  expect(race.editions).toHaveLength(1);
  expect(race.distances).toHaveLength(1);
  const edition = await (await page.request.get(`/api/admin/catalogue/editions/${race.editions[0].id}`)).json();
  expect(edition.packages).toHaveLength(1);
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.entryOptions).toHaveLength(1);
  expect(pkg.hotels).toHaveLength(1);
  expect(pkg.hotels[0].rooms).toHaveLength(1);
  const hotels = (await (await page.request.get('/api/admin/catalogue/hotels')).json()) as Array<{ name: string }>;
  expect(hotels.filter((h) => h.name === `Esplanade ${run} Hotel`)).toHaveLength(1);
});

/** A trip with everything it needs except going live: prices typed into a draft, race, edition and package drafts. */
async function seedReadyTrip(page: Page, run: string) {
  const api = page.request;
  const W = writeHeaders(page);
  const slug = `retry-${run}-marathon`;
  const race = await must(api.post('/api/admin/catalogue/races', {
    headers: W, data: { slug, name: text(`Retry ${run} Marathon`), countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Retry.'), firstEdition: { startDate: '2027-11-07' } },
  }), 'race');
  const editionId = (await (await api.get(`/api/admin/catalogue/races/${race.id}`)).json()).editions[0].id as string;
  const distance = await must(api.post(`/api/admin/catalogue/races/${race.id}/distances`, { headers: W, data: { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') } }), 'distance');
  const pool = async (kind: string) => (await must(api.post(`/api/admin/catalogue/editions/${editionId}/pools`, { headers: W, data: { kind, label: `${kind} ${run}`, capacity: 20 } }), `${kind} pool`)).id as string;
  const [entryPoolId, roomPoolId] = [await pool('entry'), await pool('room')];
  const pkg = await must(api.post(`/api/admin/catalogue/editions/${editionId}/packages`, {
    headers: W, data: { slug: `retry-${run}-weekend`, name: text(`Retry ${run} weekend`), checkInDate: '2027-11-05', checkOutDate: '2027-11-08', balanceDueDate: '2027-09-06', maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } },
  }), 'package');
  await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/entry-options`, { headers: W, data: { raceDistanceId: distance.id, entryPoolId } }), 'entry option');
  const hotel = await must(api.post('/api/admin/catalogue/hotels', { headers: W, data: { name: `Retry ${run} Hotel`, address: '3 Hastings Street', city: 'Noosa', countryCode: 'AU', starRating: 4 } }), 'hotel');
  const linked = await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/hotels`, { headers: W, data: { hotelId: hotel.id } }), 'link hotel');
  await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { headers: W, data: { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId } }), 'room');
  const participation = await api.put(`/api/admin/catalogue/packages/${pkg.id}/participation`, { headers: W, data: { types: ['runner_with_entry'] } });
  expect(participation.status()).toBe(200);
  const draft = await must(api.post(`/api/admin/pricing/packages/${pkg.id}/price-versions`, { headers: W, data: { label: `Prices ${run}` } }), 'draft');
  const rooms: object[] = [];
  const parts: object[] = [];
  for (const m of draft.missing as Array<Record<string, unknown>>) {
    if (m.kind === 'room') rooms.push({ roomOptionId: m.roomOptionId, occupancy: m.occupancy, pricePerPersonMinor: '90000', extraNightPerPersonMinor: '0' });
    if (m.kind === 'participation') parts.push({ participationType: m.participationType, raceDistanceId: m.raceDistanceId, amountPerPersonMinor: '30000' });
  }
  const rates = await api.put(`/api/admin/pricing/price-versions/${draft.id}/rates`, { headers: W, data: { version: draft.version, roomRates: rooms, participationRates: parts, extraRates: [] } });
  expect(rates.status(), await rates.text()).toBe(200);
  return { slug, raceId: race.id as string, editionId, packageId: pkg.id as string };
}

test('go_live_stops_at_a_refused_step_and_a_retry_carries_on_without_repeating_anything', async ({ page, request }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1993));
  const trip = await seedReadyTrip(page, run);

  await page.goto(`/admin/new-trip?package=${trip.packageId}&step=6`);
  await expect(stepHeading(page)).toHaveText('Step 6 of 6: Review and go live');
  await page.getByRole('button', { name: 'Go live', exact: true }).click();
  const plan = dialog(page).getByTestId('go-live-plan');
  await expect(plan.locator('li[data-step]')).toHaveCount(4);
  await expect(plan.locator('li[data-step="prices"]')).toContainText('Publish 3 price changes');

  // Someone else changes the edition while the question is open: announcing it is refused (409), nothing after is tried.
  const edition = await (await page.request.get(`/api/admin/catalogue/editions/${trip.editionId}`)).json();
  await must(page.request.patch(`/api/admin/catalogue/editions/${trip.editionId}`, { headers: writeHeaders(page), data: { notes: text('Changed in another tab.'), version: edition.version } }), 'edition edit');
  await dialog(page).getByRole('button', { name: 'Go live now' }).click();
  const report = page.getByTestId('go-live-report');
  await expect(report.locator('[data-step="edition"]')).toHaveAttribute('data-state', 'failed');
  await expect(report.locator('[data-step="edition"]')).toContainText('Show the edition: refused. Someone else changed this. Reload and try again.');
  await expect(report.locator('[data-step="prices"]')).toHaveAttribute('data-state', 'done');
  await expect(report.locator('[data-step="race"]')).toHaveAttribute('data-state', 'done');
  await expect(report.locator('[data-step="package"]')).toHaveAttribute('data-state', 'notTried');
  await expect(page.getByText('Your trip is on the website.')).toHaveCount(0);
  const pkgAfter = await (await page.request.get(`/api/admin/catalogue/packages/${trip.packageId}`)).json();
  expect(pkgAfter.saleStatus).toBe('draft');
  // The race page is public now, but the trip is not on it: the edition is still hidden.
  expect((await (await request.get(`/races/${trip.slug}`)).text()).includes(`Retry ${run} weekend`)).toBe(false);

  // Again: only what is left is listed and done. The prices and the race are not done twice.
  await page.getByRole('button', { name: 'Go live', exact: true }).click();
  const again = dialog(page).getByTestId('go-live-plan');
  await expect(again.locator('li[data-step]')).toHaveCount(2);
  await expect(again.locator('li[data-step="prices"]')).toHaveCount(0);
  await expect(again.locator('li[data-step="race"]')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Go live now' }).click();
  await expect(page.getByText('Your trip is on the website.')).toBeVisible({ timeout: 30_000 });
  const versions = await (await page.request.get(`/api/admin/pricing/packages/${trip.packageId}/price-versions`)).json();
  expect((versions.items as Array<{ status: string }>).filter((v) => v.status === 'published')).toHaveLength(1);
  const race = await (await page.request.get(`/api/admin/catalogue/races/${trip.raceId}`)).json();
  expect(race.status).toBe('published');
  await expect.poll(async () => (await (await request.get(`/races/${trip.slug}`)).text()).includes(`Retry ${run} weekend`), { timeout: 15_000 }).toBe(true);
});
