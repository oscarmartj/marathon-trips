import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 19.6 (plan docs/plans/19.6.md): the package editor with one main action. An extra with its price and a hotel are
// made without leaving the package page (and a failed second step is recovered without doubling anything); one price is
// changed and published from the sticky bar after a question that lists it; a draft is discarded.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (name: 'E2E_STAFF_1961' | 'E2E_STAFF_1962' | 'E2E_STAFF_1963'): Staff => JSON.parse(process.env[name] ?? '{}') as Staff;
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
  const edition = await call(page, 'post', `/admin/catalogue/races/${race.id}/editions`, { year: 2027, startDate: '2027-08-01', endDate: '2027-08-01', dateStatus: 'confirmed' });
  const pkg = await call(page, 'post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Weekend ${run}`), checkInDate: '2027-07-30', checkOutDate: '2027-08-02', balanceDueDate: '2027-06-01', maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } });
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
  await expect(extraForm.getByText(`“${cruise}” is now offered in this package with its price.`, { exact: false })).toBeVisible();
  await expect(page.getByLabel(`Offer ${cruise} in this package`)).toBeChecked();
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  await expect(grid.getByLabel(`${cruise}: price per person (AUD)`)).toHaveValue('89.50');
  // Never left the page.
  expect(page.url()).toBe(url);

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
  expect(draft.rates.extraRates).toEqual([expect.objectContaining({ extraId: offer[0]!.id, amountMinor: '8950' })]);
  await expect(page.getByRole('region', { name: 'Package actions' }).getByText('You have 1 unpublished price change.')).toBeVisible();
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The race page shows the extra's price in this package: not published yet.
  await page.goto(`/admin/races/${race.id}`);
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
  await expect(bar.getByText('Published. These prices are in force now.')).toBeVisible();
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
