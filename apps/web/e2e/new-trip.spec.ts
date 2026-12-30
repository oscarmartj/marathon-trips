import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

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
// The assistant's own controls are found by id or test id, not by wording that the panel's glossary may change.
const step = (page: Page) => page.getByTestId('new-trip-step');
const stepHeading = (page: Page) => page.locator('#new-trip-step-title');
const next = (page: Page) => page.getByTestId('new-trip-continue');
const dialog = (page: Page) => page.locator('dialog[data-mutation="trip-go-live"]');
const confirmGoLive = (page: Page) => dialog(page).locator('.actions button').first();
const checklist = (page: Page) => page.locator('section[aria-labelledby="go-live-title"]');
const entryPlaces = (page: Page, distanceId?: string) => page.locator(distanceId ? `#new-trip-entry-${distanceId}-places` : 'input[id^="new-trip-entry-"][id$="-places"]');
const newHotel = async (page: Page, name: string, address: string, fill: (l: Locator, v: string) => Promise<void>, click: (l: Locator) => Promise<void>) => {
  await fill(page.locator('#new-hotel-here-name'), name);
  await fill(page.locator('#new-hotel-here-address'), address);
  await click(page.locator('form[aria-labelledby="new-hotel-here-title"] button[type="submit"]'));
  await expect(page.locator('#new-trip-room-places')).toBeVisible();
};
const plainFill = async (l: Locator, v: string) => { await l.fill(v); };
const plainClick = async (l: Locator) => { await l.click(); };
/** Stock pools of an edition with this label, as the API lists them. */
async function poolsLabelled(page: Page, editionId: string, label: string) {
  const pools = (await (await page.request.get(`/api/admin/catalogue/editions/${editionId}/pools`)).json()) as Array<{ label: string }>;
  return pools.filter((p) => p.label === label).length;
}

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

  // From the dashboard, as the audit started: open the menu group that holds "New trip", then the entry.
  const menu = page.locator('.admin__nav');
  await click(menu.locator('details.admin-menu__group:has(a[href="/admin/new-trip"]) > summary'));
  await click(menu.locator('a[href="/admin/new-trip"]'));
  await expect(step(page)).toHaveAttribute('data-step', 'race');
  await expect(page.locator('nav li[aria-current="step"]')).toHaveCount(1);

  // A step with nothing filled in (counted, as the audit counted its newcomer's mistakes): one summary of what to fix,
  // focused, each line a link to its field.
  await click(next(page));
  const summary = page.locator('.error-summary');
  await expect(summary).toBeFocused();
  await expect(summary).toHaveAttribute('role', 'alert');
  await expect(summary.locator('a[href="#new-trip-name"]')).toHaveCount(1);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // Step 1: name, city (the time zone follows), date, summary. Country, race type, distance and its length are defaults.
  const raceName = `Townsville Trip ${run} Marathon`;
  await fill(page.locator('#new-trip-name'), raceName);
  await expect(page.locator('#new-trip-geo-country')).toHaveValue('AU');
  await expect(page.locator('#new-trip-race-type')).toHaveValue('road');
  await fill(page.locator('#new-trip-geo-city'), 'Townsville');
  await expect(page.locator('#new-trip-geo-zone')).toHaveValue('Australia/Brisbane');
  await fill(page.locator('#new-trip-date'), daysFromToday(214));
  await fill(page.locator('#new-trip-summary'), 'A flat course along The Strand.');
  await click(next(page));

  // Step 2: every default kept. Focus moves to the step's heading.
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await expect(stepHeading(page)).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/new-trip\?edition=[0-9a-f-]{36}&step=2$/);
  await expect(page.locator('#new-trip-package-name')).toHaveValue('Race weekend, 3 nights');
  await expect(page.locator('#new-trip-check-in')).toHaveValue(daysFromToday(212));
  await expect(page.locator('#new-trip-check-out')).toHaveValue(daysFromToday(215));
  await expect(page.locator('#new-trip-balance')).toHaveValue(daysFromToday(152));
  await expect(page.locator('#new-trip-type-runner_with_entry')).toBeChecked();
  await expect(page.locator('#new-trip-type-supporter')).toBeChecked();
  await click(next(page));

  // Step 3: entry places, a hotel made in place, a double room (name and occupancy from the type) with its places.
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  await expect(page).toHaveURL(/\/admin\/new-trip\?package=[0-9a-f-]{36}&step=3$/);
  const packageId = new URL(page.url()).searchParams.get('package')!;
  await fill(entryPlaces(page), '40');
  const hotelName = `Strand ${run} Hotel`;
  await newHotel(page, hotelName, '1 The Strand', fill, click);
  await expect(page.locator('#new-trip-room-name')).toHaveValue('Double room');
  await fill(page.locator('#new-trip-room-places'), '15');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  await click(next(page));

  // Step 4: one extra with its price, in one row.
  await expect(step(page)).toHaveAttribute('data-step', 'extras');
  await fill(page.locator('#new-extra-name'), 'Recovery massage');
  await fill(page.locator('#new-extra-price'), '89.50');
  await click(page.locator('form[aria-labelledby="new-extra-title"] button[type="submit"]'));
  await expect(step(page).locator('li', { hasText: 'Recovery massage' })).toContainText('A$89.50');
  await click(next(page));

  // Step 5: the grid (room for 1 and for 2, the entry), the deposit. Task 19.fix-9: only the real prices are typed; the
  // supporter's box already shows its free price, with its words, and "Save and continue" saves it as shown.
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  await expect(page.locator('[id="grid-part_supporter_-"]')).toHaveValue('0.00');
  await expect(step(page).getByText('Free for supporters unless you change it.')).toBeVisible();
  await fill(page.locator('input[id^="grid-room_"][id$="_1_price"]'), '1200');
  await fill(page.locator('input[id^="grid-room_"][id$="_2_price"]'), '850');
  await fill(page.locator('input[id^="grid-part_runner_with_entry_"]'), '180');
  await fill(page.locator('#new-trip-deposit-amount'), '500');
  await click(next(page));

  // Step 6: the 19.5 list, then "Go live" with its question listing every step and every price.
  await expect(step(page)).toHaveAttribute('data-step', 'golive');
  await expect(checklist(page)).toBeVisible();
  const slug = `townsville-trip-${run}-marathon`;
  expect((await request.get(`/races/${slug}`)).status()).toBe(404);
  await click(page.getByTestId('go-live'));
  const plan = dialog(page).getByTestId('go-live-plan');
  await expect(plan.locator('li[data-step]')).toHaveCount(4);
  const prices = plan.locator('li[data-step="prices"]');
  await expect(prices.locator('.change-list li')).toHaveCount(5);
  for (const amount of ['A$1,200.00', 'A$850.00', 'A$180.00', 'A$0.00', 'A$89.50']) await expect(prices).toContainText(amount);
  await expect(prices).toContainText(hotelName);
  await expect(prices).toContainText('Recovery massage');
  await expect(plan.locator('li[data-step="race"]')).toBeVisible();
  await click(confirmGoLive(page));
  await expect(page.getByTestId('go-live-live')).toBeVisible({ timeout: 30_000 });
  const report = page.getByTestId('go-live-report');
  for (const s of ['prices', 'race', 'edition', 'package', 'refresh']) await expect(report.locator(`[data-step="${s}"]`)).toHaveAttribute('data-state', 'done');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The public race page shows the trip, without waiting for the cache.
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.edition.race.slug).toBe(slug);
  await expect.poll(async () => (await request.get(`/races/${slug}`)).status(), { timeout: 15_000 }).toBe(200);
  await expect.poll(async () => (await (await request.get(`/races/${slug}`)).text()).includes('Race weekend, 3 nights'), { timeout: 15_000 }).toBe(true);

  // Task 19.fix-9: what the box showed is what was published: the supporter at 0, in cents.
  const versions = await (await page.request.get(`/api/admin/pricing/packages/${packageId}/price-versions`)).json();
  const published = await (await page.request.get(`/api/admin/pricing/price-versions/${versions.currentId}`)).json();
  expect(published.rates.participationRates).toContainEqual(expect.objectContaining({ participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '0' }));

  // The count, against the audit's F1: fewer than half the clicks.
  console.log(`new trip: ${n.clicks} clicks, ${n.fields} fields, ${n.screens.size} screens [${[...n.screens].join(', ')}] (audit F1: ${AUDIT_F1.clicks}, ${AUDIT_F1.fields}, ${AUDIT_F1.screens})`);
  expect(n.clicks).toBeLessThan(AUDIT_F1.clicks / 2);
  expect(n.fields).toBeLessThan(AUDIT_F1.fields);
  expect(n.screens.size).toBeLessThan(AUDIT_F1.screens);
  // Task 19.fix-9: no extra click or field for the supporter's price (19.9 measured 12 clicks and 15 fields with it typed).
  expect(n.clicks).toBeLessThanOrEqual(12);
  expect(n.fields).toBeLessThanOrEqual(14);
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
  await page.locator('#new-trip-date').fill(daysFromToday(165));
  await page.locator('#new-trip-distance-kind').selectOption('half');
  await page.locator('#new-trip-summary').fill('Along the Esplanade.');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  await entryPlaces(page).fill('30');
  const hotelName = `Esplanade ${run} Hotel`;
  await newHotel(page, hotelName, '2 The Esplanade', plainFill, plainClick);
  await page.locator('#new-trip-room-places').fill('10');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'extras');
  await page.goto('/admin/races');

  // The package page's "What's left" list takes the owner back in, at the first step not done (prices).
  await page.goto(`/admin/packages/${packageId}`);
  await checklist(page).locator(`a[href="/admin/new-trip?package=${packageId}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/admin/new-trip\\?package=${packageId}&step=5$`));
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  // Back through the earlier steps: they show what is saved and save nothing new.
  await page.locator(`nav a[href="/admin/new-trip?package=${packageId}&step=3"]`).click();
  await expect(step(page)).toContainText(hotelName);
  // In the folded "another room" form, a list of places picked alone (no type, no places) adds no room.
  const roomPoolId = (await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json()).hotels[0].rooms[0].roomPool.id as string;
  await page.locator('details:has(#new-trip-room-type) > summary').first().click();
  await page.locator('details:has(select#new-trip-room) > summary').last().click();
  await page.locator('select#new-trip-room').selectOption(roomPoolId);
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'extras');
  await page.locator(`nav a[href="/admin/new-trip?package=${packageId}&step=2"]`).click();
  await expect(page.locator('#new-trip-package-name')).toHaveValue('Race weekend, 3 nights');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');

  // Starting again with the same race name: the race is shown, never taken over, and continuing with it makes nothing new.
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(raceName.toLowerCase());
  await page.locator('#new-trip-geo-city').fill('Cairns');
  await page.locator('#new-trip-date').fill(daysFromToday(165));
  await page.locator('#new-trip-summary').fill('Again.');
  await next(page).click();
  const exists = page.getByTestId('new-trip-race-exists');
  await expect(exists).toContainText(raceName);
  await exists.getByRole('button').click();
  await expect(page.locator('#new-trip-edition')).toBeVisible();
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  // The trip's default name is taken in this edition: shown, and only used when chosen (as it is, nothing written over it).
  await next(page).click();
  const taken = page.getByTestId('new-trip-package-exists');
  await expect(taken).toContainText('Race weekend, 3 nights');
  await taken.getByRole('button').click();
  await expect(page).toHaveURL(new RegExp(`package=${packageId}`));
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');

  // In the API: one race of that name, one edition, one package, one entry option, one hotel of that name, one room, and
  // one stock pool for the entries and one for the rooms.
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
  const pools = (await (await page.request.get(`/api/admin/catalogue/editions/${race.editions[0].id}/pools`)).json()) as Array<{ id: string; kind: string }>;
  expect(pools.filter((p) => p.kind === 'entry')).toHaveLength(1);
  expect(pools.filter((p) => p.kind === 'room')).toHaveLength(1);
  expect(pools.map((p) => p.id).sort()).toEqual([pkg.entryOptions[0].entryPool.id, pkg.hotels[0].rooms[0].roomPool.id].sort());
  const hotels = (await (await page.request.get('/api/admin/catalogue/hotels')).json()) as Array<{ name: string }>;
  expect(hotels.filter((h) => h.name === hotelName)).toHaveLength(1);
});

test('entries_and_a_room_refused_once_are_saved_on_retry_without_stray_stock', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1994));
  const W = writeHeaders(page);
  // A race that exists already, with two distances and its edition.
  const race = await must(page.request.post('/api/admin/catalogue/races', {
    headers: W, data: { slug: `two-${run}-run`, name: text(`Two Distances ${run} Run`), countryCode: 'AU', city: 'Hervey Bay', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Two.'), firstEdition: { startDate: daysFromToday(256) } },
  }), 'race');
  const full = await must(page.request.post(`/api/admin/catalogue/races/${race.id}/distances`, { headers: W, data: { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') } }), 'marathon');
  const half = await must(page.request.post(`/api/admin/catalogue/races/${race.id}/distances`, { headers: W, data: { kind: 'half', distanceMetres: 21097, name: text('Half marathon') } }), 'half');
  const editionId = (await (await page.request.get(`/api/admin/catalogue/races/${race.id}`)).json()).editions[0].id as string;

  // The race exists with its distances and an edition: step 1 asks only which edition to sell (one, preselected).
  await page.goto(`/admin/new-trip?race=${race.id}`);
  await expect(step(page)).toHaveAttribute('data-step', 'race');
  await expect(page.locator('#new-trip-edition')).toHaveValue(editionId);
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  await entryPlaces(page, full.id).fill('50');
  await entryPlaces(page, half.id).fill('70');
  const hotelName = `Bay ${run} Hotel`;
  await newHotel(page, hotelName, '4 Esplanade', plainFill, plainClick);
  await page.locator('#new-trip-room-type').selectOption('quad');
  await page.locator('#new-trip-room-places').fill('6');

  // A room for 5 people is caught before anything is sent.
  await page.locator('details:has(#new-trip-room-maxOccupancy) > summary').click();
  await page.locator('#new-trip-room-maxOccupancy').fill('5');
  await next(page).click();
  await expect(page.locator('.error-summary a[href="#new-trip-room-minOccupancy"]')).toHaveCount(1);
  await page.locator('#new-trip-room-maxOccupancy').fill('4');

  // The API refuses the half marathon's entry once, then the room once (as a failed network or server would).
  let entryRefused = false;
  await page.route(`**/api/admin/catalogue/packages/${packageId}/entry-options`, async (route) => {
    const body = route.request().postDataJSON() as { raceDistanceId?: string } | null;
    if (route.request().method() === 'POST' && body?.raceDistanceId === half.id && !entryRefused) {
      entryRefused = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    }
    return route.continue();
  });
  let roomRefused = false;
  await page.route(`**/api/admin/catalogue/packages/${packageId}/hotels/*/rooms`, async (route) => {
    if (route.request().method() === 'POST' && !roomRefused) {
      roomRefused = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    }
    return route.continue();
  });
  await next(page).click();
  await expect.poll(() => entryRefused).toBe(true);
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  await next(page).click();
  await expect.poll(() => roomRefused).toBe(true);
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'extras');

  // One stock per distance and one for the quad rooms, each used; two entry options; one room.
  const pools = (await (await page.request.get(`/api/admin/catalogue/editions/${editionId}/pools`)).json()) as Array<{ id: string; kind: string; label: string }>;
  expect(pools.filter((p) => p.kind === 'entry')).toHaveLength(2);
  expect(pools.filter((p) => p.kind === 'room')).toHaveLength(1);
  for (const p of pools) expect(await poolsLabelled(page, editionId, p.label)).toBe(1);
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.entryOptions).toHaveLength(2);
  expect(pkg.hotels[0].rooms).toHaveLength(1);
  expect(pkg.hotels[0].rooms[0].maxOccupancy).toBe(4);
  const used = new Set([...pkg.entryOptions.map((o: { entryPool: { id: string } }) => o.entryPool.id), pkg.hotels[0].rooms[0].roomPool.id]);
  expect(pools.every((p) => used.has(p.id))).toBe(true);
});

/** A trip with everything it needs except going live: prices typed into a draft, race, edition and package drafts. */
async function seedReadyTrip(page: Page, run: string) {
  const api = page.request;
  const W = writeHeaders(page);
  const slug = `retry-${run}-marathon`;
  const race = await must(api.post('/api/admin/catalogue/races', {
    headers: W, data: { slug, name: text(`Retry ${run} Marathon`), countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Retry.'), firstEdition: { startDate: daysFromToday(312) } },
  }), 'race');
  const editionId = (await (await api.get(`/api/admin/catalogue/races/${race.id}`)).json()).editions[0].id as string;
  const distance = await must(api.post(`/api/admin/catalogue/races/${race.id}/distances`, { headers: W, data: { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') } }), 'distance');
  const pool = async (kind: string) => (await must(api.post(`/api/admin/catalogue/editions/${editionId}/pools`, { headers: W, data: { kind, label: `${kind} ${run}`, capacity: 20 } }), `${kind} pool`)).id as string;
  const [entryPoolId, roomPoolId] = [await pool('entry'), await pool('room')];
  const pkg = await must(api.post(`/api/admin/catalogue/editions/${editionId}/packages`, {
    headers: W, data: { slug: `retry-${run}-weekend`, name: text(`Retry ${run} weekend`), checkInDate: daysFromToday(310), checkOutDate: daysFromToday(313), balanceDueDate: daysFromToday(250), maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } },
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
  await expect(step(page)).toHaveAttribute('data-step', 'golive');
  await page.getByTestId('go-live').click();
  const plan = dialog(page).getByTestId('go-live-plan');
  await expect(plan.locator('li[data-step]')).toHaveCount(4);
  await expect(plan.locator('li[data-step="prices"] .change-list li')).toHaveCount(3);

  // Someone else changes the edition while the question is open: announcing it is refused (409), nothing after is tried.
  const edition = await (await page.request.get(`/api/admin/catalogue/editions/${trip.editionId}`)).json();
  await must(page.request.patch(`/api/admin/catalogue/editions/${trip.editionId}`, { headers: writeHeaders(page), data: { notes: text('Changed in another tab.'), version: edition.version } }), 'edition edit');
  await confirmGoLive(page).click();
  const report = page.getByTestId('go-live-report');
  await expect(report.locator('[data-step="edition"]')).toHaveAttribute('data-state', 'failed');
  // The API's own message for the refusal is shown with the step.
  await expect(report.locator('[data-step="edition"]')).toContainText('Someone else changed this');
  await expect(report.locator('[data-step="prices"]')).toHaveAttribute('data-state', 'done');
  await expect(report.locator('[data-step="race"]')).toHaveAttribute('data-state', 'done');
  await expect(report.locator('[data-step="package"]')).toHaveAttribute('data-state', 'notTried');
  await expect(page.getByTestId('go-live-live')).toHaveCount(0);
  const pkgAfter = await (await page.request.get(`/api/admin/catalogue/packages/${trip.packageId}`)).json();
  expect(pkgAfter.saleStatus).toBe('draft');
  // The race page is public now, but the trip is not on it: the edition is still hidden.
  expect((await (await request.get(`/races/${trip.slug}`)).text()).includes(`Retry ${run} weekend`)).toBe(false);

  // Again: only what is left is listed and done. The prices and the race are not done twice.
  // Pressed straight away: the button waits until the page has read what the run changed, so the question is current.
  await page.getByTestId('go-live').click();
  const again = dialog(page).getByTestId('go-live-plan');
  await expect(again.locator('li[data-step]')).toHaveCount(2);
  await expect(again.locator('li[data-step="prices"]')).toHaveCount(0);
  await expect(again.locator('li[data-step="race"]')).toHaveCount(0);
  await confirmGoLive(page).click();
  await expect(page.getByTestId('go-live-live')).toBeVisible({ timeout: 30_000 });
  const versions = await (await page.request.get(`/api/admin/pricing/packages/${trip.packageId}/price-versions`)).json();
  expect((versions.items as Array<{ status: string }>).filter((v) => v.status === 'published')).toHaveLength(1);
  const race = await (await page.request.get(`/api/admin/catalogue/races/${trip.raceId}`)).json();
  expect(race.status).toBe('published');
  await expect.poll(async () => (await (await request.get(`/races/${trip.slug}`)).text()).includes(`Retry ${run} weekend`), { timeout: 15_000 }).toBe(true);
});

test('who_can_book_refused_once_keeps_the_ticks_and_the_message_and_is_sent_on_retry', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1995));
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(`Gold Coast Ticks ${run} Run`);
  await page.locator('#new-trip-geo-city').fill('Gold Coast');
  await page.locator('#new-trip-date').fill(daysFromToday(186));
  await page.locator('#new-trip-summary').fill('Ticks.');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');

  // The owner sells to runners who bring their own entry too, and not to supporters.
  await page.locator('#new-trip-type-runner_own_entry').check();
  await page.locator('#new-trip-type-supporter').uncheck();
  let refused = false;
  await page.route('**/api/admin/catalogue/packages/*/participation', async (route) => {
    if (route.request().method() === 'PUT' && !refused) {
      refused = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    }
    return route.continue();
  });
  // The new package cannot be read back at first either.
  let readFails = true;
  await page.route(/\/api\/admin\/catalogue\/packages\/[0-9a-f-]{36}$/, async (route) => {
    if (route.request().method() === 'GET' && readFails) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    return route.continue();
  });
  await next(page).click();
  await expect.poll(() => refused).toBe(true);
  const readFailed = page.getByTestId('new-trip-package-read-failed');
  await expect(readFailed).toBeVisible();
  await expect(next(page)).toBeDisabled();
  await expect(page.locator('#new-trip-type-runner_own_entry')).toBeChecked();
  readFails = false;
  await readFailed.getByRole('button').click();
  await expect(readFailed).toHaveCount(0);
  // Still on the stay, with the message and the ticks as the owner left them, once the new package has been read.
  await expect(page).toHaveURL(/package=[0-9a-f-]{36}/);
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await expect(step(page).locator('p.form-error[role="alert"]')).toHaveCount(1);
  await expect(next(page)).toBeEnabled();
  await expect(page.locator('#new-trip-type-runner_with_entry')).toBeChecked();
  await expect(page.locator('#new-trip-type-runner_own_entry')).toBeChecked();
  await expect(page.locator('#new-trip-type-supporter')).not.toBeChecked();

  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  const enabled = (pkg.participationOptions as Array<{ type: string; enabled: boolean }>).filter((o) => o.enabled).map((o) => o.type).sort();
  expect(enabled).toEqual(['runner_own_entry', 'runner_with_entry']);
  const edition = await (await page.request.get(`/api/admin/catalogue/editions/${pkg.editionId}`)).json();
  expect(edition.packages).toHaveLength(1);
});

test('stock_made_by_a_refused_room_is_offered_when_the_room_type_changes_and_never_left_silently', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1996));
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(`Noosa Stock ${run} Run`);
  await page.locator('#new-trip-geo-city').fill('Noosa');
  await page.locator('#new-trip-date').fill(daysFromToday(312));
  await page.locator('#new-trip-summary').fill('Stock.');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  const editionId = (await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json()).editionId as string;
  await entryPlaces(page).fill('30');
  await newHotel(page, `Hastings ${run} Hotel`, '5 Hastings Street', plainFill, plainClick);
  await page.locator('#new-trip-room-type').selectOption('quad');
  await page.locator('#new-trip-room-places').fill('6');

  // The room is refused once: its stock has been made.
  let refused = false;
  await page.route(`**/api/admin/catalogue/packages/${packageId}/hotels/*/rooms`, async (route) => {
    if (route.request().method() === 'POST' && !refused) {
      refused = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    }
    return route.continue();
  });
  await next(page).click();
  await expect.poll(() => refused).toBe(true);
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const roomPools = async () => ((await (await page.request.get(`/api/admin/catalogue/editions/${editionId}/pools`)).json()) as Array<{ id: string; kind: string }>).filter((p) => p.kind === 'room');
  const quad = (await roomPools())[0]!;
  expect(await roomPools()).toHaveLength(1);
  await expect(page.getByTestId('new-trip-stock-left')).toHaveCount(0);

  // The owner changes the room to a triple: the quad stock would no longer be used, so it is offered, and the step waits.
  await page.locator('#new-trip-room-type').selectOption('triple');
  await page.locator('#new-trip-room-places').fill('8');
  const left = page.getByTestId('new-trip-stock-left');
  await expect(left).toHaveCount(1);
  await next(page).click();
  await expect(page.locator(`.error-summary a[href="#new-trip-stock-${quad.id}"]`)).toHaveCount(1);
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  expect(await roomPools()).toHaveLength(1);

  // Back to the stay and on again: this page no longer remembers the failed attempt, but the safety net still names
  // the stock nothing uses (it does not stop the step now).
  await step(page).locator('.wizard__actions .btn--plain').click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  await expect(left.locator(`li[data-pool="${quad.id}"]`)).toHaveCount(1);

  // Removed after its question, through the stock endpoint (which refuses stock in use).
  await left.locator(`li[data-pool="${quad.id}"] button`).last().click();
  await page.locator('dialog[open] .actions button').first().click();
  await expect(left).toHaveCount(0);
  expect((await roomPools()).map((p) => p.id)).not.toContain(quad.id);
  await page.locator('#new-trip-room-type').selectOption('triple');
  await page.locator('#new-trip-room-places').fill('8');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'extras');
  const pools = await roomPools();
  expect(pools).toHaveLength(1);
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.hotels[0].rooms).toHaveLength(1);
  expect(pkg.hotels[0].rooms[0].roomType).toBe('triple');
  expect(pkg.hotels[0].rooms[0].roomPool.id).toBe(pools[0]!.id);
});

test('stock_made_by_a_refused_room_can_be_used_for_the_room_after_the_type_changes', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1997));
  await page.goto('/admin/new-trip');
  await page.locator('#new-trip-name').fill(`Hobart Use ${run} Run`);
  await page.locator('#new-trip-geo-city').fill('Hobart');
  await page.locator('#new-trip-date').fill(daysFromToday(382));
  await page.locator('#new-trip-summary').fill('Use.');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'stay');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'rooms');
  const packageId = new URL(page.url()).searchParams.get('package')!;
  const editionId = (await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json()).editionId as string;
  await entryPlaces(page).fill('20');
  await newHotel(page, `Salamanca ${run} Hotel`, '6 Salamanca Place', plainFill, plainClick);
  await page.locator('#new-trip-room-type').selectOption('quad');
  await page.locator('#new-trip-room-places').fill('6');
  let refused = false;
  await page.route(`**/api/admin/catalogue/packages/${packageId}/hotels/*/rooms`, async (route) => {
    if (route.request().method() === 'POST' && !refused) {
      refused = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error' }) });
    }
    return route.continue();
  });
  await next(page).click();
  await expect.poll(() => refused).toBe(true);
  const roomPools = async () => ((await (await page.request.get(`/api/admin/catalogue/editions/${editionId}/pools`)).json()) as Array<{ id: string; kind: string }>).filter((p) => p.kind === 'room');
  const quad = (await roomPools())[0]!;

  // A twin after all, sold from the quad stock already made: "Use … for this room".
  await page.locator('#new-trip-room-type').selectOption('twin');
  const left = page.getByTestId('new-trip-stock-left');
  await left.locator(`li[data-pool="${quad.id}"]`).getByTestId('new-trip-stock-use').click();
  await expect(left).toHaveCount(0);
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'extras');
  expect((await roomPools()).map((p) => p.id)).toEqual([quad.id]);
  const pkg = await (await page.request.get(`/api/admin/catalogue/packages/${packageId}`)).json();
  expect(pkg.hotels[0].rooms).toHaveLength(1);
  expect(pkg.hotels[0].rooms[0].roomType).toBe('twin');
  expect(pkg.hotels[0].rooms[0].roomPool.id).toBe(quad.id);
});

// ---- Task 19.fix-9: missing prices named, with a way back to each; a refused amount shown on its row ----

const WRITE_HEADERS = (page: Page) => ({ 'X-MT-CSRF': '1', Origin: new URL(page.url()).origin });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(page: Page, method: 'get' | 'post' | 'put', path: string, data?: object): Promise<any> {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE_HEADERS(page), data });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBeLessThan(300);
  return res.json();
}

/** A draft race, edition and package (runners with their entry and supporters, deposit set), with an entry and a twin room. */
async function tripByApi(page: Page, run: string, nights: boolean) {
  const race = await api(page, 'post', '/admin/catalogue/races', { slug: `priced-${run}`, name: text(`Priced ${run} Marathon`), countryCode: 'AU', city: 'Mackay', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A harbour course.') });
  await api(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const edition = await api(page, 'post', `/admin/catalogue/races/${race.id}/editions`, { year: yearOf(daysFromToday(249)), startDate: daysFromToday(249), endDate: daysFromToday(249), dateStatus: 'confirmed' });
  const pkg = await api(page, 'post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Weekend ${run}`), checkInDate: daysFromToday(247), checkOutDate: daysFromToday(250), balanceDueDate: daysFromToday(183), maxTravellers: 4, maxExtraNightsAfter: nights ? 2 : 0, deposit: { mode: 'per_person', amountMinor: '50000' } });
  await api(page, 'put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  const entries = await api(page, 'post', `/admin/catalogue/editions/${edition.id}/pools`, { kind: 'entry', label: 'Marathon entries', capacity: 30 });
  const rooms = await api(page, 'post', `/admin/catalogue/editions/${edition.id}/pools`, { kind: 'room', label: 'Twin rooms', capacity: 8 });
  const read = await api(page, 'get', `/admin/catalogue/races/${race.id}`);
  await api(page, 'post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: read.distances[0].id, entryPoolId: entries.id });
  const hotelName = `Harbour ${run} Hotel`;
  const hotel = await api(page, 'post', '/admin/catalogue/hotels', { name: hotelName, address: '1 Harbour Road', city: 'Mackay', countryCode: 'AU', starRating: 4 });
  const linked = await api(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
  const withRoom = await api(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'twin', name: text('Twin room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: rooms.id });
  return { packageId: pkg.id as string, roomId: withRoom.hotels[0].rooms[0].id as string, hotelName };
}
const cellInput = (page: Page, id: string) => page.locator(`[id="${id}"]`);

test('missing_prices_are_named_and_each_button_takes_you_back_to_its_input', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1998));
  const trip = await tripByApi(page, run, true);
  await page.goto(`/admin/new-trip?package=${trip.packageId}&step=5`);
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  const room1 = `grid-room_${trip.roomId}_1_price`;
  const room2 = `grid-room_${trip.roomId}_2_price`;
  const night1 = `grid-room_${trip.roomId}_1_night`;
  const night2 = `grid-room_${trip.roomId}_2_night`;
  const room2Label = `${trip.hotelName}: Twin room, 2 people`;
  const night1Label = `${trip.hotelName}: Twin room, 1 person, extra night`;
  // The room for 1 and the entry are priced; the room for 2 and the extra night for 1 are left out.
  await expect(cellInput(page, room1)).toBeVisible();
  await cellInput(page, room1).fill('1200');
  await page.locator('input[id^="grid-part_runner_with_entry_"]').fill('180');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'golive');

  // The go-live list names both, in the grid's order; its button goes back to step 5 with focus on the first.
  const prices = checklist(page).locator('[data-line="prices"]');
  await expect(prices).toContainText(`2 prices are still missing: ${room2Label}; ${night1Label}.`);
  await prices.getByRole('button', { name: `Fill in ${room2Label}` }).click();
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  await expect(cellInput(page, room2)).toBeVisible();
  await expect(cellInput(page, room2)).toBeFocused();
  await cellInput(page, room2).fill('950');
  await cellInput(page, night2).fill('60');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'golive');

  // "Go live": the night is named (an extra night at 0 is missing), "Go live now" cannot run, and "Fill in" goes to the
  // night's own input, not the room's.
  await page.getByTestId('go-live').click();
  const blocked = dialog(page).getByTestId('go-live-blocked');
  await expect(blocked).toContainText('1 price is still missing. Still to price:');
  await expect(blocked.getByRole('listitem')).toHaveText([night1Label]);
  await expect(confirmGoLive(page)).toBeDisabled();
  await dialog(page).getByTestId('go-live-fill-in').click();
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  await expect(cellInput(page, night1)).toBeVisible();
  await expect(cellInput(page, night1)).toBeFocused();
  await cellInput(page, night1).fill('70');
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'golive');
  await page.getByTestId('go-live').click();
  await expect(dialog(page).getByTestId('go-live-plan')).toBeVisible();
  await expect(dialog(page).getByTestId('go-live-plan').locator('li[data-step="prices"]')).toContainText('A$0.00');
  await confirmGoLive(page).click();
  await expect(page.getByTestId('go-live-live')).toBeVisible({ timeout: 30_000 });
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
});

test('an_amount_the_price_list_refuses_is_shown_on_its_row_and_the_step_stays', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, staff(1999));
  const trip = await tripByApi(page, run, false);
  await page.goto(`/admin/new-trip?package=${trip.packageId}&step=5`);
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  await cellInput(page, `grid-room_${trip.roomId}_1_price`).fill('1200');
  await cellInput(page, `grid-room_${trip.roomId}_2_price`).fill('900');
  const entry = page.locator('input[id^="grid-part_runner_with_entry_"]');

  // An amount the page itself refuses: said on its row, nothing saved, still on step 5.
  await entry.fill('12.345');
  await next(page).click();
  const entryId = (await entry.getAttribute('id'))!;
  await expect(page.locator(`[id="${entryId}-error"]`)).toHaveText('Use at most two decimal places.');
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  await entry.fill('180');

  // The price list refuses the supporter's amount once (422 naming its field, found in the body that was sent).
  let refused = 0;
  await page.route('**/api/admin/pricing/price-versions/*/rates', async (route) => {
    if (route.request().method() !== 'PUT' || refused > 0) return route.fallback();
    refused += 1;
    const body = route.request().postDataJSON() as { participationRates: Array<{ participationType: string }> };
    const index = body.participationRates.findIndex((r) => r.participationType === 'supporter');
    expect(index).toBeGreaterThanOrEqual(0);
    return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'validation_failed', message: 'Some fields are not valid', fields: [`participationRates.${index}.amountPerPersonMinor`] }) });
  });
  await next(page).click();
  await expect(page.locator('[id="grid-part_supporter_--error"]')).toHaveText('The price list refused this amount. Check it and save again.');
  await expect(page.locator('[id="grid-part_supporter_-"]')).toHaveAttribute('aria-invalid', 'true');
  await expect(step(page)).toHaveAttribute('data-step', 'prices');
  expect(refused).toBe(1);
  const list = await api(page, 'get', `/admin/pricing/packages/${trip.packageId}/price-versions`);
  for (const v of list.items as Array<{ id: string }>) {
    const d = await api(page, 'get', `/admin/pricing/price-versions/${v.id}`);
    expect(d.rates.participationRates).toEqual([]);
  }

  // Tried again (the price list takes it now): saved as shown, and the assistant goes on.
  await next(page).click();
  await expect(step(page)).toHaveAttribute('data-step', 'golive');
  const after = await api(page, 'get', `/admin/pricing/packages/${trip.packageId}/price-versions`);
  const draft = await api(page, 'get', `/admin/pricing/price-versions/${(after.items as Array<{ id: string }>)[0]!.id}`);
  expect(draft.rates.participationRates).toContainEqual(expect.objectContaining({ participationType: 'supporter', amountPerPersonMinor: '0' }));
});
