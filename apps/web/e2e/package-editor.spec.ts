import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

// Task 19.6 (plan docs/plans/19.6.md): the package editor with one main action. An extra with its price and a hotel are
// made without leaving the package page (and a failed second step is recovered without doubling anything); one price is
// changed and published from the sticky bar after a question that lists it; a draft is discarded.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (name: 'E2E_STAFF_1961' | 'E2E_STAFF_1962' | 'E2E_STAFF_1963' | 'E2E_STAFF_1964' | 'E2E_STAFF_1965' | 'E2E_STAFF_1966' | 'E2E_STAFF_1967' | 'E2E_STAFF_1968' | 'E2E_STAFF_1969'): Staff => JSON.parse(process.env[name] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
// The panel frame has no header or footer landmark on any admin page (see admin-gateway-wizard.spec.ts).
const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);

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
async function call(page: Page, method: 'get' | 'post' | 'put' | 'patch', path: string, data?: object): Promise<any> {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
}

/** A draft race in Noosa with a marathon and a draft package that takes runners with their entry and supporters. */
async function trip(page: Page, run: string) {
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `editor-${run}`, name: text(`Editor ${run} Marathon`), countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A river course.') });
  await call(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const edition = await call(page, 'post', `/admin/catalogue/races/${race.id}/editions`, { year: yearOf(daysFromToday(214)), startDate: daysFromToday(214), endDate: daysFromToday(214), dateStatus: 'confirmed' });
  const pkg = await call(page, 'post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Weekend ${run}`), checkInDate: daysFromToday(212), checkOutDate: daysFromToday(215), balanceDueDate: daysFromToday(153), maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } });
  await call(page, 'put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  return { race, edition, pkg };
}

/** The trip with an entry, a hotel and a twin room, and every price published (twin room for 2 at A$900). */
async function pricedTrip(page: Page, run: string) {
  const t = await trip(page, run);
  const entries = await call(page, 'post', `/admin/catalogue/editions/${t.edition.id}/pools`, { kind: 'entry', label: 'Marathon entries', capacity: 30 });
  const rooms = await call(page, 'post', `/admin/catalogue/editions/${t.edition.id}/pools`, { kind: 'room', label: 'Twin rooms', capacity: 8 });
  const race = await call(page, 'get', `/admin/catalogue/races/${t.race.id}`);
  const distanceId = race.distances[0].id as string;
  await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/entry-options`, { raceDistanceId: distanceId, entryPoolId: entries.id });
  const hotel = await call(page, 'post', '/admin/catalogue/hotels', { name: `0 ${run} River Lodge`, address: '1 River Street', city: 'Noosa', countryCode: 'AU', starRating: 4 });
  const linked = await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/hotels`, { hotelId: hotel.id });
  const withRoom = await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'twin', name: text('Twin room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: rooms.id });
  const roomId = withRoom.hotels[0].rooms[0].id as string;
  const draft = await call(page, 'post', `/admin/pricing/packages/${t.pkg.id}/price-versions`, { label: 'Launch prices' });
  const set = await call(page, 'put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [1, 2].map((occupancy) => ({ roomOptionId: roomId, occupancy, pricePerPersonMinor: occupancy === 1 ? '120000' : '90000', extraNightPerPersonMinor: '0' })),
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distanceId, amountPerPersonMinor: '45000' }, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '0' }],
    extraRates: [],
  });
  await call(page, 'post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: set.version, replacesVersionId: null });
  return { ...t, hotelName: `0 ${run} River Lodge`, roomId, launchId: draft.id as string };
}

/** The package page once its reads have arrived (forms remount when the stock list loads). */
async function openPackage(page: Page, id: string) {
  await page.goto(`/admin/packages/${id}`);
  await expect(page.getByRole('navigation', { name: 'Setup steps' }).getByText(/Done|To do/).first()).toBeVisible();
  await expect(page.getByRole('table', { name: 'Prices per person (AUD)' }).or(page.getByText('Add a room, an entry or an extra first: their prices go here.'))).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test('an_extra_with_its_price_and_a_hotel_are_made_without_leaving_the_package_page', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, staff('E2E_STAFF_1961'));
  const run = Date.now().toString(36);
  const { race, pkg } = await trip(page, run);
  const hotelName = `0 ${run} Noosa Lodge`;
  const cruise = `Sunset cruise ${run}`;
  // Already in the race and the city: an extra sold per booking to runners only, and a hotel.
  await call(page, 'post', `/admin/catalogue/races/${race.id}/extras`, { kind: 'transfer', name: text('Airport transfer'), pricingUnit: 'per_booking', availableTo: 'runners' });
  const innName = `0 ${run} Old Inn`;
  await call(page, 'post', '/admin/catalogue/hotels', { name: innName, address: '5 Old Road', city: 'Noosa', countryCode: 'AU', starRating: 3 });
  await openPackage(page, pkg.id);
  const url = page.url();

  // "New hotel in Noosa": the race's city and country. The first try fails at the second step (added to the package):
  // the page says the hotel was made, and "Try again" adds that same hotel.
  const hotelForm = page.getByRole('form', { name: 'New hotel in Noosa' });
  await hotelForm.getByLabel('Hotel name').fill(hotelName);
  await hotelForm.getByLabel('Address').fill('1 Beach Road');
  let failLink = true;
  await page.route(`**/api/admin/catalogue/packages/${pkg.id}/hotels`, async (route) => {
    if (route.request().method() === 'POST' && failLink) {
      failLink = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error', message: 'Something went wrong' }) });
    } else await route.fallback();
  });
  await hotelForm.getByRole('button', { name: 'Create and add hotel' }).click();
  await expect(hotelForm.getByText(`“${hotelName}” was created, but not added to this package:`, { exact: false })).toBeVisible();
  await hotelForm.getByRole('button', { name: 'Try again' }).click();
  await expect(hotelForm.getByText(`“${hotelName}” was created and added to this package.`, { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: new RegExp(hotelName) })).toBeVisible();
  const hotels = (await call(page, 'get', '/admin/catalogue/hotels')) as Array<{ name: string; city: string; countryCode: string }>;
  expect(hotels.filter((h) => h.name === hotelName)).toEqual([expect.objectContaining({ city: 'Noosa', countryCode: 'AU' })]);

  // Review 19.6, round 1: a hotel of that name already in Noosa is shown, never called new; adding it keeps its details.
  await hotelForm.getByLabel('Hotel name').fill(innName.toUpperCase());
  await hotelForm.getByLabel('Address').fill('99 Typed Street');
  await hotelForm.getByLabel(/Star rating/).selectOption({ label: '2 stars' });
  await hotelForm.getByRole('button', { name: 'Create and add hotel' }).click();
  await expect(hotelForm.getByText(`A hotel called “${innName}” already exists in Noosa, at 5 Old Road.`)).toBeVisible();
  await hotelForm.getByRole('button', { name: `Add the existing “${innName}”` }).click();
  await expect(hotelForm.getByText(`The existing hotel “${innName.toUpperCase()}” was added to this package; its details were not changed.`, { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: new RegExp(innName) })).toBeVisible();
  const inns = ((await call(page, 'get', '/admin/catalogue/hotels')) as Array<{ name: string; address: string; starRating: number | null }>).filter((h) => h.name.toLowerCase() === innName.toLowerCase());
  expect(inns).toEqual([expect.objectContaining({ name: innName, address: '5 Old Road', starRating: 3 })]);

  // A room with its places, then "New extra" with its price in one row. The first try fails when offering it in the
  // package; "Try again" carries on and never makes a second extra.
  await page.getByText(`Add a room to ${hotelName}`).click();
  const roomForm = page.locator('form', { has: page.getByRole('button', { name: 'Add room', exact: true }) });
  await roomForm.getByLabel('Room name').fill('Twin room');
  await roomForm.getByLabel('Room type').selectOption({ label: 'Twin' });
  await roomForm.getByLabel('Places available').fill('8');
  await roomForm.getByRole('button', { name: 'Add room', exact: true }).click();
  await expect(page.getByText(new RegExp(`Twin room \\(Twin\\), 1 to 2 people, from Twin rooms - ${hotelName}`))).toBeVisible();

  const extraForm = page.getByRole('form', { name: 'New extra' });
  await extraForm.getByLabel('Name').fill(cruise);
  await extraForm.getByLabel('Price per person (AUD)').fill('89.50');
  let failOffer = true;
  await page.route(`**/api/admin/catalogue/packages/${pkg.id}/extras`, async (route) => {
    if (route.request().method() === 'POST' && failOffer) {
      failOffer = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal_error', message: 'Something went wrong' }) });
    } else await route.fallback();
  });
  await extraForm.getByRole('button', { name: 'Add extra' }).click();
  await expect(extraForm.getByText(`“${cruise}” was added to this race's extras, but not to this package:`, { exact: false })).toBeVisible();
  await extraForm.getByRole('button', { name: 'Try again' }).click();
  await expect(extraForm.getByText(`“${cruise}” was created in this race's extras and is now offered in this package with its price.`, { exact: false })).toBeVisible();
  await expect(page.getByLabel(`Offer ${cruise} in this package`)).toBeChecked();
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  await expect(grid.getByLabel(`${cruise}: price per person (AUD)`)).toHaveValue('89.50');
  // Never left the page.
  expect(page.url()).toBe(url);

  // Review 19.6, round 1: an extra of a name the race already has is never taken silently. The row says how that one is
  // sold (per booking, runners only) and labels the price for its terms; only "Add the existing" offers it here.
  await extraForm.getByLabel('Name').fill('AIRPORT transfer');
  await extraForm.getByLabel('Price per person (AUD)').fill('45');
  await extraForm.getByRole('button', { name: 'Add extra' }).click();
  await expect(extraForm.getByText('This race already has an extra called “Airport transfer”: Transfer, charged per booking, for runners only.')).toBeVisible();
  expect((await call(page, 'get', `/admin/catalogue/races/${race.id}/extras`)).length).toBe(2);
  const perBooking = extraForm.getByLabel('Price per booking (AUD)');
  await expect(perBooking).toHaveValue('45');
  await extraForm.getByRole('button', { name: 'Add the existing “Airport transfer”' }).click();
  await expect(extraForm.getByText('The existing “AIRPORT transfer” is now offered in this package, on its own terms, with its price.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Offer Airport transfer in this package')).toBeChecked();
  await expect(grid.getByLabel('Airport transfer: price per booking (AUD)')).toHaveValue('45.00');
  const transfers = ((await call(page, 'get', `/admin/catalogue/races/${race.id}/extras`)) as Array<{ name: { 'en-AU': string }; pricingUnit: string; availableTo: string }>).filter((e) => e.name['en-AU'] === 'Airport transfer');
  expect(transfers).toEqual([expect.objectContaining({ pricingUnit: 'per_booking', availableTo: 'runners' })]);
  // Typing it again now says this package already offers it, with no button to add it twice.
  await extraForm.getByLabel('Name').fill('Airport transfer');
  await extraForm.getByLabel('Price per person (AUD)').fill('50');
  await extraForm.getByRole('button', { name: 'Add extra' }).click();
  await expect(extraForm.getByText('This package already offers “Airport transfer”. Change its price under Prices.')).toBeVisible();
  await expect(extraForm.getByRole('button', { name: /^Add the existing/ })).toHaveCount(0);
  await extraForm.getByLabel('Name').fill('');

  // The data: one extra in the race, offered once, its price in the draft in cents, the draft named by its date.
  const catalogue = (await call(page, 'get', `/admin/catalogue/races/${race.id}/extras`)) as Array<{ id: string; name: { 'en-AU': string }; pricingUnit: string }>;
  expect(catalogue.filter((e) => e.name['en-AU'] === cruise)).toEqual([expect.objectContaining({ pricingUnit: 'per_person' })]);
  const fresh = await call(page, 'get', `/admin/catalogue/packages/${pkg.id}`);
  const offer = (fresh.extras as Array<{ id: string; raceExtraId: string }>).filter((x) => x.raceExtraId === catalogue.find((e) => e.name['en-AU'] === cruise)!.id);
  expect(offer).toHaveLength(1);
  const versions = await call(page, 'get', `/admin/pricing/packages/${pkg.id}/price-versions`);
  expect(versions.items).toHaveLength(1);
  expect(versions.items[0].label).toMatch(/^Changes of \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  const draft = await call(page, 'get', `/admin/pricing/price-versions/${versions.items[0].id}`);
  const transferOffer = (fresh.extras as Array<{ id: string; name: { 'en-AU': string } }>).find((x) => x.name['en-AU'] === 'Airport transfer')!;
  expect(draft.rates.extraRates).toEqual(expect.arrayContaining([expect.objectContaining({ extraId: offer[0]!.id, amountMinor: '8950' }), expect.objectContaining({ extraId: transferOffer.id, amountMinor: '4500' })]));
  expect(draft.rates.extraRates).toHaveLength(2);
  await expect(page.getByRole('region', { name: 'Package actions' }).getByText('You have 2 unpublished price changes.')).toBeVisible();
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The race page shows the extra's price in this package: not published yet.
  await page.goto(`/admin/races/${race.id}?tab=editions`);
  const row = page.getByRole('table', { name: 'Extras and experiences of this race' }).getByRole('row', { name: new RegExp(cruise) });
  await expect(row).toContainText('no price yet (A$89.50 not published yet)');

  // The hotels list is a table to read, each row with its "Edit".
  await page.goto('/admin/hotels');
  const hotelRow = page.getByRole('table', { name: 'Hotels' }).getByRole('row', { name: new RegExp(hotelName) });
  await expect(hotelRow).toContainText('Noosa');
  await expect(hotelRow.getByLabel('Address')).toBeHidden();
  await hotelRow.getByText(`Edit ${hotelName}`).click();
  await expect(hotelRow.getByLabel('Address')).toHaveValue('1 Beach Road');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('one_price_changed_and_published_from_the_bar', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, staff('E2E_STAFF_1962'));
  const run = `${Date.now().toString(36)}p`;
  const t = await pricedTrip(page, run);
  await openPackage(page, t.pkg.id);
  const bar = page.getByRole('region', { name: 'Package actions' });
  // Nothing to publish: the main action is "Open for booking".
  await expect(bar.getByText('Ready to open: everything needed is in place.')).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Open for booking' })).not.toHaveAttribute('aria-disabled', 'true');
  await expect(bar.getByRole('button', { name: 'Publish changes' })).toHaveCount(0);

  // One field typed, then the bar's main action. The question lists the one price, was and now.
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  const twin2 = grid.getByLabel(`${t.hotelName}: Twin room, 2 people: price per person (AUD)`);
  await expect(twin2).toHaveValue('900.00');
  await twin2.fill('850');
  await expect(bar.getByText('You have price changes that are not saved yet.')).toBeVisible();
  const purged = page.waitForResponse((r) => r.url().endsWith('/admin/pricing/refresh') && r.request().method() === 'POST');
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const review = page.getByRole('dialog', { name: 'Publish 1 price change?' });
  await expect(review.getByRole('listitem')).toHaveCount(1);
  await expect(review.getByRole('listitem')).toHaveText(`${t.hotelName}: Twin room, 2 people: A$900.00 → A$850.00`);
  await expect(review.getByText('Bookings already made keep the prices they were made with.', { exact: false })).toBeVisible();
  await review.getByRole('button', { name: 'Publish now' }).click();
  await expect(bar.getByText('Published. These prices are now current.')).toBeVisible();
  expect((await purged).status()).toBe(200);
  await expect(bar.getByText('Ready to open: everything needed is in place.')).toBeVisible();

  // The API: a new version in force, named by its date, made from the prices in force with only that price changed.
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  expect(list.currentId).not.toBe(t.launchId);
  const current = await call(page, 'get', `/admin/pricing/price-versions/${list.currentId}`);
  expect(current.label).toMatch(/^Changes of \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  expect(current.rates.roomRates.map((r: { occupancy: number; pricePerPersonMinor: string }) => [r.occupancy, r.pricePerPersonMinor]).sort()).toEqual([[1, '120000'], [2, '85000']]);
  expect(current.rates.participationRates).toHaveLength(2);

  // WCAG 2.4.11: a price brought up under the bar by the keyboard is scrolled clear of it.
  const twin1 = grid.getByLabel(`${t.hotelName}: Twin room, 1 person: price per person (AUD)`);
  await twin2.evaluate((el) => {
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, top - window.innerHeight + el.getBoundingClientRect().height / 2);
  });
  // Focus the price before it without scrolling, then Tab: the browser brings the next price into view by itself.
  await twin1.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
  await page.keyboard.press('Tab');
  await expect(twin2).toBeFocused();
  const covered = await twin2.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const bar = document.querySelector('.sticky-bar')!.getBoundingClientRect();
    return { coveredByOther: top !== el && !el.contains(top as Node), bottom: r.bottom, barTop: bar.top };
  });
  expect(covered.coveredByOther).toBe(false);
  expect(covered.bottom).toBeLessThanOrEqual(covered.barTop);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
});

test('a_draft_of_price_changes_is_discarded_after_a_question', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, staff('E2E_STAFF_1963'));
  const run = `${Date.now().toString(36)}d`;
  const t = await pricedTrip(page, run);
  await openPackage(page, t.pkg.id);
  const bar = page.getByRole('region', { name: 'Package actions' });
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  const entry = grid.getByLabel('Race entry: Marathon: price per runner (AUD)');
  await entry.fill('500');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(bar.getByText('You have 1 unpublished price change.')).toBeVisible();
  await expect(grid.getByText('Customers see A$450.00 now')).toBeVisible();
  const draftId = (await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`)).items.find((v: { status: string }) => v.status === 'draft').id as string;

  // Cancel keeps it; Confirm removes it, and what customers see does not change.
  await bar.getByRole('button', { name: 'Discard' }).click();
  const question = page.getByRole('dialog', { name: 'Discard the unpublished price changes?' });
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(bar.getByText('You have 1 unpublished price change.')).toBeVisible();
  await bar.getByRole('button', { name: 'Discard' }).click();
  await question.getByRole('button', { name: 'Confirm' }).click();
  await expect(bar.getByText('Changes discarded. The prices customers see are unchanged.')).toBeVisible();
  await expect(bar.getByText('Ready to open: everything needed is in place.')).toBeVisible();
  await expect(entry).toHaveValue('450.00');
  expect((await call(page, 'get', `/admin/pricing/price-versions/${draftId}`)).status).not.toBe('draft');
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  expect(list.currentId).toBe(t.launchId);
  expect((list.items as Array<{ status: string }>).filter((v) => v.status === 'draft')).toEqual([]);

  // Typing alone is discarded too, with the same question and no request.
  await entry.fill('475');
  await expect(bar.getByText('You have price changes that are not saved yet.')).toBeVisible();
  await bar.getByRole('button', { name: 'Discard' }).click();
  await question.getByRole('button', { name: 'Confirm' }).click();
  await expect(entry).toHaveValue('450.00');
  const after = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  expect(after.items).toHaveLength(list.items.length);
  expect(after.currentId).toBe(t.launchId);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
});

test('publishing_from_the_bar_asks_for_the_authenticator_code_and_needs_the_price_permission', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const apiDir = join(__dirname, '..', '..', 'api');
  // An owner sets up a priced trip and opens the package.
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await signIn(ownerPage, staff('E2E_STAFF_1965'));
  const run = `${Date.now().toString(36)}s`;
  const t = await pricedTrip(ownerPage, run);
  const fresh = await call(ownerPage, 'get', `/admin/catalogue/packages/${t.pkg.id}`);
  await call(ownerPage, 'post', `/admin/catalogue/packages/${t.pkg.id}/sale-status`, { status: 'open', version: fresh.version });
  await ownerContext.close();

  // Someone who may only read prices: the open package shows its state, no "Publish changes", no inputs.
  const readerContext = await browser.newContext();
  const reader = await readerContext.newPage();
  await signIn(reader, staff('E2E_STAFF_1966'));
  await openPackage(reader, t.pkg.id);
  const readerBar = reader.getByRole('region', { name: 'Package actions' });
  await expect(readerBar.getByText('On sale.', { exact: true })).toBeVisible();
  await expect(readerBar.getByRole('button', { name: 'Publish changes' })).toHaveCount(0);
  await expect(readerBar.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  await expect(reader.getByRole('table', { name: 'Prices per person (AUD)' }).getByRole('textbox')).toHaveCount(0);
  expect((await auditPage(reader)).filter((f) => !frame(f))).toEqual([]);
  await readerContext.close();

  // A colleague (not an owner) who may publish prices, signed in more than five minutes ago: the code is asked.
  const publisher = staff('E2E_STAFF_1964');
  await signIn(page, publisher);
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stale-step-up.ts', publisher.email], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });
  await openPackage(page, t.pkg.id);
  const bar = page.getByRole('region', { name: 'Package actions' });
  await expect(bar.getByText('On sale. Prices are up to date.')).toBeVisible();
  await page.getByLabel(`${t.hotelName}: Twin room, 1 person: price per person (AUD)`).fill('1150');
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const review = page.getByRole('dialog', { name: 'Publish 1 price change?' });
  await expect(review.getByRole('listitem')).toHaveText(`${t.hotelName}: Twin room, 1 person: A$1,200.00 → A$1,150.00`);
  await review.getByRole('button', { name: 'Publish now' }).click();
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  // Nothing is published before the code.
  expect((await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`)).currentId).toBe(t.launchId);
  await page.getByLabel('Authenticator code').fill(code(publisher.secret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(bar.getByText('Published. These prices are now current.')).toBeVisible();
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  expect(list.currentId).not.toBe(t.launchId);
  const current = await call(page, 'get', `/admin/pricing/price-versions/${list.currentId}`);
  expect(current.rates.roomRates.find((r: { occupancy: number }) => r.occupancy === 1).pricePerPersonMinor).toBe('115000');
});

// Task 19.fix-9: the supporter's free price, switched on after prices were published, is named by the bar until it is
// saved, and listed before publishing; a price that is missing is named in the publish question, in the grid and in the
// edition page's go-live list, and each takes you to its input.
test('a_shown_supporter_price_is_named_and_missing_prices_take_you_to_their_input', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, staff('E2E_STAFF_1967'));
  const run = `${Date.now().toString(36)}s`;
  const t = await pricedTrip(page, run);
  // Runners only at first, with prices published without a supporter price (the package is still a draft).
  await call(page, 'put', `/admin/catalogue/packages/${t.pkg.id}/participation`, { types: ['runner_with_entry'] });
  const draft = await call(page, 'post', `/admin/pricing/packages/${t.pkg.id}/price-versions`, { label: 'Runners only', copyCurrent: true });
  const runners = await call(page, 'get', `/admin/pricing/price-versions/${draft.id}`);
  const set = await call(page, 'put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: runners.version,
    roomRates: (runners.rates.roomRates as Array<{ roomOptionId: string; occupancy: number; pricePerPersonMinor: string; extraNightPerPersonMinor: string }>).map((r) => ({ roomOptionId: r.roomOptionId, occupancy: r.occupancy, pricePerPersonMinor: r.pricePerPersonMinor, extraNightPerPersonMinor: r.extraNightPerPersonMinor })),
    participationRates: (runners.rates.participationRates as Array<{ participationType: string; raceDistanceId: string | null; amountPerPersonMinor: string }>)
      .filter((r) => r.participationType !== 'supporter').map((r) => ({ participationType: r.participationType, raceDistanceId: r.raceDistanceId, amountPerPersonMinor: r.amountPerPersonMinor })),
    extraRates: [],
  });
  await call(page, 'post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: set.version, replacesVersionId: t.launchId });
  await openPackage(page, t.pkg.id);
  const bar = page.getByRole('region', { name: 'Package actions' });
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  await expect(bar.getByText('Ready to open: everything needed is in place.')).toBeVisible();

  // Supporters switched on with the page open, after prices exist (review 19.fix-9 of the code, round 2, decision A): the
  // box is empty, the price is named as missing, and a real button fills in the free price; nothing is saved by itself.
  const kinds = page.locator('form', { has: page.getByLabel('Runner, travel only (has own entry)', { exact: true }) });
  await kinds.getByLabel('Supporter (not racing)', { exact: true }).check();
  await kinds.getByRole('button', { name: 'Save changes' }).click();
  const supporter = grid.getByLabel('Supporter (not racing): price per person (AUD)');
  await expect(supporter).toBeVisible();
  await expect(supporter).toHaveValue('');
  await expect(grid.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  await expect(grid.getByTestId('price-grid-missing').getByRole('listitem')).toHaveText(['Supporter (not racing)']);
  await expect(bar.getByText(/shown but not saved yet/)).toHaveCount(0);
  await expect(bar.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  const before = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  expect((before.items as Array<{ status: string }>).filter((v) => v.status === 'draft')).toHaveLength(0);
  // By keyboard: the button fills the box and goes away, and focus lands on the box (review 19.fix-9 of the code, round 3).
  await grid.getByRole('button', { name: 'Use A$0.00 (free for supporters)' }).focus();
  await page.keyboard.press('Enter');
  await expect(supporter).toHaveValue('0.00');
  await expect(supporter).toBeFocused();
  await expect(grid.getByRole('button', { name: 'Use A$0.00 (free for supporters)' })).toHaveCount(0);
  await expect(bar.getByText('You have price changes that are not saved yet.')).toBeVisible();
  // "Publish changes" saves it as shown, then lists it before anything is published.
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const review = page.getByRole('dialog', { name: 'Publish 1 price change?' });
  await expect(review.getByRole('listitem')).toHaveText('Supporter (not racing): no price → A$0.00');
  await review.getByRole('button', { name: 'Publish now' }).click();
  await expect(bar.getByText('Published. These prices are now current.')).toBeVisible();
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  const current = await call(page, 'get', `/admin/pricing/price-versions/${list.currentId}`);
  expect(current.rates.participationRates).toContainEqual(expect.objectContaining({ participationType: 'supporter', amountPerPersonMinor: '0' }));
  await expect(grid.getByText('Free for supporters unless you change it.')).toHaveCount(0);

  // A room price emptied and saved: the grid names it; the publish question names it and "Fill in" goes to its input.
  const twinLabel = `${t.hotelName}: Twin room, 2 people`;
  const twin2 = grid.getByLabel(`${twinLabel}: price per person (AUD)`);
  await twin2.fill('');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  const summary = grid.getByTestId('price-grid-missing');
  await expect(summary).toContainText('1 price is still missing. Still to price:');
  await expect(summary.getByRole('listitem')).toHaveText([twinLabel]);
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const blocked = page.getByRole('dialog', { name: 'Publish 1 price change?' });
  await expect(blocked.getByText('1 price is still missing. Fill it in before publishing.', { exact: false })).toBeVisible();
  await expect(blocked.getByRole('button', { name: 'Publish now' })).toBeDisabled();
  await blocked.getByRole('button', { name: `Fill in ${twinLabel}` }).click();
  await expect(blocked).toBeHidden();
  await expect(twin2).toBeVisible();
  await expect(twin2).toBeFocused();
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The edition page's go-live list names it too, and its link opens the package page with focus on that input.
  await page.goto(`/admin/editions/${t.edition.id}`);
  const line = page.locator(`[data-line="prices"]`).first();
  await expect(line).toContainText(`1 price is still missing: ${twinLabel}.`);
  await line.getByRole('link', { name: `Fill in ${twinLabel}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/packages/${t.pkg.id}#grid-room_`));
  const again = page.getByRole('form', { name: 'Prices per person (AUD)' }).getByLabel(`${twinLabel}: price per person (AUD)`);
  await expect(again).toBeVisible();
  await expect(again).toBeFocused();
  // "#grid-missing" (no name known) also lands on the first missing price, on a fresh load of the page, even when the
  // session (which decides whether the grid has inputs) answers after the prices (review 19.fix-9 of the code, minor 2).
  await page.goto('/admin');
  let delayed = 0;
  await page.route('**/api/auth/staff/session', async (route) => {
    delayed += 1;
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await page.goto(`/admin/packages/${t.pkg.id}#grid-missing`);
  const third = page.getByRole('form', { name: 'Prices per person (AUD)' }).getByLabel(`${twinLabel}: price per person (AUD)`);
  await expect(third).toBeVisible();
  await expect(third).toBeFocused();
  expect(delayed).toBeGreaterThan(0);
  await page.unroute('**/api/auth/staff/session');
  expect(pageErrors).toEqual([]);
});

// Review 19.fix-9 of the code, grave 1: a supporter price the owner deletes stays deleted. The box stays empty after the
// save and the reload, no free price is offered back, nothing more is sent, and publishing stays blocked until it is priced.
test('a_supporter_price_emptied_and_saved_stays_empty_and_nothing_is_sent', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, staff('E2E_STAFF_1968'));
  const run = `${Date.now().toString(36)}e`;
  const t = await pricedTrip(page, run);
  // Supporters pay A$300 in the prices customers see now.
  const draft = await call(page, 'post', `/admin/pricing/packages/${t.pkg.id}/price-versions`, { label: 'Supporters pay', copyCurrent: true });
  const read = await call(page, 'get', `/admin/pricing/price-versions/${draft.id}`);
  const set = await call(page, 'put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: read.version,
    roomRates: (read.rates.roomRates as Array<{ roomOptionId: string; occupancy: number; pricePerPersonMinor: string; extraNightPerPersonMinor: string }>).map((r) => ({ roomOptionId: r.roomOptionId, occupancy: r.occupancy, pricePerPersonMinor: r.pricePerPersonMinor, extraNightPerPersonMinor: r.extraNightPerPersonMinor })),
    participationRates: (read.rates.participationRates as Array<{ participationType: string; raceDistanceId: string | null; amountPerPersonMinor: string }>)
      .map((r) => ({ participationType: r.participationType, raceDistanceId: r.raceDistanceId, amountPerPersonMinor: r.participationType === 'supporter' ? '30000' : r.amountPerPersonMinor })),
    extraRates: [],
  });
  await call(page, 'post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: set.version, replacesVersionId: t.launchId });
  await openPackage(page, t.pkg.id);
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  const bar = page.getByRole('region', { name: 'Package actions' });
  const supporter = grid.getByLabel('Supporter (not racing): price per person (AUD)');
  await expect(supporter).toHaveValue('300.00');

  // Emptied and saved: the draft has no supporter price, and the box stays empty, with no free price offered.
  const puts: unknown[] = [];
  page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('/rates')) puts.push(r.postDataJSON()); });
  await supporter.fill('');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(supporter).toHaveValue('');
  await expect(grid.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  await expect(bar.getByText(/shown but not saved yet/)).toHaveCount(0);
  await expect(grid.getByRole('button', { name: 'Save prices' })).toBeDisabled();
  expect(puts).toHaveLength(1);
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  const fresh = (list.items as Array<{ id: string; status: string }>).find((v) => v.status === 'draft')!;
  const saved = await call(page, 'get', `/admin/pricing/price-versions/${fresh.id}`);
  expect((saved.rates.participationRates as Array<{ participationType: string }>).map((r) => r.participationType)).toEqual(['runner_with_entry']);
  // Still missing, by name; publishing is blocked until it is priced.
  await expect(grid.getByTestId('price-grid-missing').getByRole('listitem')).toHaveText(['Supporter (not racing)']);
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const review = page.getByRole('dialog', { name: 'Publish 1 price change?' });
  await expect(review.getByText('1 price is still missing. Fill it in before publishing.', { exact: false })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Publish now' })).toBeDisabled();
  await review.getByRole('button', { name: 'Cancel' }).click();
  expect(puts).toHaveLength(1);

  // A fresh load of the page: still empty, still not offered as free.
  await page.reload();
  await expect(page.getByRole('form', { name: 'Prices per person (AUD)' }).getByLabel('Supporter (not racing): price per person (AUD)')).toHaveValue('');
  await expect(page.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  expect(puts).toHaveLength(1);
  expect(pageErrors).toEqual([]);
});

// Review 19.fix-9 of the code, round 2: with nothing in force, a supporter price entered and then deleted is never offered
// back as free, on a later load either. The page remembers nothing: the draft's other prices decide.
test('a_supporter_price_deleted_with_nothing_in_force_stays_empty_after_a_reload', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, staff('E2E_STAFF_1969'));
  const run = `${Date.now().toString(36)}d`;
  const t = await trip(page, run);
  const entries = await call(page, 'post', `/admin/catalogue/editions/${t.edition.id}/pools`, { kind: 'entry', label: 'Marathon entries', capacity: 30 });
  const rooms = await call(page, 'post', `/admin/catalogue/editions/${t.edition.id}/pools`, { kind: 'room', label: 'Twin rooms', capacity: 8 });
  const race = await call(page, 'get', `/admin/catalogue/races/${t.race.id}`);
  await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/entry-options`, { raceDistanceId: race.distances[0].id, entryPoolId: entries.id });
  const hotelName = `0 ${run} Quay Hotel`;
  const hotel = await call(page, 'post', '/admin/catalogue/hotels', { name: hotelName, address: '2 Quay Street', city: 'Noosa', countryCode: 'AU', starRating: 4 });
  const linked = await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/hotels`, { hotelId: hotel.id });
  await call(page, 'post', `/admin/catalogue/packages/${t.pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'twin', name: text('Twin room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: rooms.id });
  await openPackage(page, t.pkg.id);
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  const supporter = grid.getByLabel('Supporter (not racing): price per person (AUD)');
  // The first entry: the free price is shown, with its words.
  await expect(supporter).toHaveValue('0.00');
  await expect(grid.getByText('Free for supporters unless you change it.')).toBeVisible();
  // The owner prices the entry and the supporter (A$300) and saves; then deletes the supporter price and saves.
  await grid.getByLabel('Race entry: Marathon: price per runner (AUD)').fill('450');
  await supporter.fill('300');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(supporter).toHaveValue('300.00');
  await supporter.fill('');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(supporter).toHaveValue('');

  // A fresh load: still empty, not offered as free; the real button is there instead.
  await page.reload();
  const again = page.getByRole('form', { name: 'Prices per person (AUD)' });
  const box = again.getByLabel('Supporter (not racing): price per person (AUD)');
  await expect(box).toBeVisible();
  await expect(box).toHaveValue('');
  await expect(again.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  await expect(again.getByRole('button', { name: 'Use A$0.00 (free for supporters)' })).toBeVisible();
  await expect(again.getByTestId('price-grid-missing').getByRole('listitem')).toContainText(['Supporter (not racing)']);

  // Another price saved: the request carries no supporter price, and the box stays empty.
  const put = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/rates'));
  await again.getByLabel(`${hotelName}: Twin room, 1 person: price per person (AUD)`).fill('1200');
  await again.getByRole('button', { name: 'Save prices' }).click();
  const body = (await put).postDataJSON() as { participationRates: Array<{ participationType: string }> };
  expect(body.participationRates.map((r) => r.participationType)).toEqual(['runner_with_entry']);
  await expect(again.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(box).toHaveValue('');
  const list = await call(page, 'get', `/admin/pricing/packages/${t.pkg.id}/price-versions`);
  const draft = await call(page, 'get', `/admin/pricing/price-versions/${list.items[0].id}`);
  expect((draft.rates.participationRates as Array<{ participationType: string }>).map((r) => r.participationType)).toEqual(['runner_with_entry']);
  expect(pageErrors).toEqual([]);
});
