import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (slot: string): Staff => JSON.parse(process.env[slot] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });

async function signInStaff(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** A package with one hotel linked (so it has an "Add room" form) and one free hotel (so "Link hotel" has a choice). */
async function world(page: Page, run: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (path: string, data: object): Promise<any> => {
    const res: APIResponse = await page.request.post(`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  const race = await call('/admin/catalogue/races', { slug: `reads-${run}`, name: text(`Reads Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Warm.') });
  const edition = await call(`/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  await call(`/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const pkg = await call(`/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4 });
  const linked = await call('/admin/catalogue/hotels', { name: `Linked Lodge ${run}`, address: '1 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 4 });
  const free = await call('/admin/catalogue/hotels', { name: `Free Inn ${run}`, address: '2 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 3 });
  await call(`/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: linked.id });
  return { pkg, edition, linked, free };
}

/**
 * The four forms of the package page that wait for a read (task 19.fix-5, review of #168): each one is there and usable
 * when the race or the stock read is refused or fails, with a message that says so, and no "Loading…" stays behind.
 */
async function formsWork(page: Page, w: Awaited<ReturnType<typeof world>>, run: string, expectStockMessage: boolean) {
  await page.goto(`/admin/packages/${w.pkg.id}`);
  await expect(page.getByText(/^The race could not be read/)).toBeVisible();
  if (expectStockMessage) await expect(page.getByText(/^The list of places could not be read .*You can still add new places\.$/)).toBeVisible();

  // Entry option: the form is there; without the stock list, "Add new places" (Places available) is still offered.
  const entry = page.locator('form', { has: page.getByRole('button', { name: 'Add entry option', exact: true }) });
  await expect(entry).toBeVisible();
  if (expectStockMessage) await expect(entry.getByLabel(/^Places available/)).toBeVisible();

  // Add room: the form is there and a room can be added with new stock.
  await page.getByText(`Add a room to Linked Lodge ${run}`).click();
  const room = page.locator('form', { has: page.getByRole('button', { name: 'Add room', exact: true }) });
  await room.getByLabel(/^Room name/).fill('Double room');
  await room.getByLabel(/^Places available/).fill('6');
  await room.getByRole('button', { name: 'Add room', exact: true }).click();
  await expect(page.getByText(/^Double room \(/)).toBeVisible();

  // Link hotel: without the race, every free hotel is offered, as before.
  const link = page.locator('form', { has: page.getByRole('button', { name: 'Add hotel', exact: true }) });
  await expect(link.getByRole('option', { name: `Free Inn ${run} (Cairns)` })).toHaveCount(1);

  // Duplicate: the package's own edition is the target.
  const bar = page.getByRole('region', { name: 'Package actions' });
  await bar.getByText('More', { exact: true }).click();
  await bar.getByRole('button', { name: 'Duplicate package' }).click();
  const dup = page.locator('section[aria-labelledby="package-duplicate-title"]');
  await expect(dup.getByLabel('Copy into edition')).toHaveValue(w.edition.id);

  // Nothing is left saying "Loading…" where these forms are.
  for (const where of ['#package-step-entries', '#package-step-hotels', '#package-duplicate']) {
    await expect(page.locator(`section[aria-labelledby="${where.slice(1)}-title"]`).getByRole('status').filter({ hasText: 'Loading' }), where).toHaveCount(0);
  }
}

test('package_forms_work_when_the_race_and_stock_reads_fail', async ({ page }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, staff('E2E_STAFF_1974'));
  const w = await world(page, run);
  const fail = (re: RegExp) => page.route(re, async (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"internal_error","message":"x"}' }) : route.continue()));
  await fail(/\/api\/admin\/catalogue\/races\/[0-9a-f-]{36}$/);
  await fail(/\/api\/admin\/catalogue\/editions\/[0-9a-f-]{36}\/pools$/);
  await formsWork(page, w, run, true);
  expect(pageErrors).toEqual([]);
});

test('package_forms_work_for_a_session_that_may_not_read_races', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const run = `${Date.now().toString(36)}n`;
  // The owner makes the world; the user without catalogue.race.read opens the page.
  const ownerContext = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const ownerPage = await ownerContext.newPage();
  await signInStaff(ownerPage, staff('E2E_STAFF_1976'));
  const w = await world(ownerPage, run);
  await ownerContext.close();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, staff('E2E_STAFF_1975'));
  expect((await page.request.get(`/api/admin/catalogue/races/${w.pkg.edition.raceId}`)).status()).toBe(403);
  await formsWork(page, w, run, false);
  expect(pageErrors).toEqual([]);
});
