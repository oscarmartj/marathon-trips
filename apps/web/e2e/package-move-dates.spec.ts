import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday, longDate, trip } from '../../api/test/support/trip';

// Task 22.1 (plan docs/plans/22.1-move-package-dates.md): staff change the dates of a package that a customer has booked.
// The package page says how many bookings stop it and offers to move them together; the booking then has the new dates.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_2210 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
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

// The new check-in as a page writes it, with the month short or in full.
const movedTo = new RegExp(longDate(daysFromToday(184)).replace(/ ([A-Z][a-z]{2})[a-z]* /, ' $1[a-z]* '));

test('dates_of_a_booked_package_are_refused_with_the_count_and_moved_together', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, owner());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'get' | 'post' | 'put' | 'patch', path: string, data?: object): Promise<any> => {
    const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };

  // ---- A package on sale for supporters, in a double room ----
  const race = await call('post', '/admin/catalogue/races', { slug: `moved-${run}`, name: text(`Moved ${run} Marathon`), countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Beaches.') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const pool = await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind: 'room', label: 'Doubles', capacity: 10 });
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '20000' } });
  const hotel = await call('post', '/admin/catalogue/hotels', { name: `Beach Hotel ${run}`, address: '1 Main Street', city: 'Noosa', countryCode: 'AU', starRating: 4 });
  const linked = await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: pool.id });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['supporter'] });
  const roomId = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).hotels[0].rooms[0].id as string;
  const draft = await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'E2E prices' });
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version, extraRates: [], participationRates: [{ participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }],
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '0' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '0' }],
  });
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.version, replacesVersionId: null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: (await call('get', `/admin/catalogue/editions/${edition.id}`)).version });
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: (await call('get', `/admin/catalogue/packages/${pkg.id}`)).version });

  // ---- A customer asks for it ----
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const customer = await context.newPage();
  await customer.goto(`/account/sign-in/verify#token=${token}`);
  await customer.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(customer).toHaveURL(/\/account$/);
  const asked = await customer.request.post('/api/booking-requests', {
    headers: { ...WRITE, 'Idempotency-Key': randomUUID() },
    data: { packageId: pkg.id, rooms: [{ roomOptionId: roomId, travellers: [{ participationType: 'supporter' }, { participationType: 'supporter' }] }], contact: { givenName: 'Ada', familyName: 'Runner', phone: '+61 400 000 000', countryOfResidence: 'AU' } },
  });
  expect(asked.status()).toBe(201);
  const reference = (await asked.json()).reference as string;

  // ---- Staff change the dates: refused, with the count, and nothing saved ----
  await page.goto(`/admin/packages/${pkg.id}`);
  const checkIn = page.locator('#package-checkInDate');
  await checkIn.fill(daysFromToday(191));
  await page.locator('#package-checkOutDate').fill(daysFromToday(194));
  await page.locator('#package-balanceDueDate').fill(daysFromToday(130));
  const form = page.locator('form', { has: checkIn });
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toContainText('Nothing was saved, because this package has 1 booking sold with the current dates.');
  expect((await call('get', `/admin/catalogue/packages/${pkg.id}`)).checkInDate).toBe(trip.start);

  // ---- The panel takes the focus, says what will happen and asks why ----
  const panel = page.getByRole('region', { name: 'Move this package and 1 booking' });
  await expect(panel.getByRole('heading', { level: 3 })).toBeFocused();
  await expect(panel).toContainText(`${longDate(trip.start)} → ${longDate(daysFromToday(191))}`);
  await expect(panel).toContainText('Customers are not emailed.');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  await panel.getByLabel('Why the dates change').fill('The organiser moved the race');
  await panel.getByRole('button', { name: 'Move the package and 1 booking' }).click();
  // ---- The customer booked those days: nothing moves until staff tick that booking (task 22.8) ----
  await expect(panel.getByRole('alert')).toContainText('Nothing was moved yet.');
  const worse = panel.getByRole('group', { name: 'These customers will be worse off' });
  await expect(worse).toContainText(`The stay is not on all the nights they booked: ${longDate(daysFromToday(191))} to ${longDate(daysFromToday(194))}, not ${longDate(trip.start)} to ${longDate(trip.end)}.`);
  expect((await call('get', `/admin/catalogue/packages/${pkg.id}`)).checkInDate).toBe(trip.start);
  await worse.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Move the package and 1 booking' }).click();
  await expect(page.getByText('Dates moved for the package and 1 booking. Tell the customers: there is a task with the list.')).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(checkIn).toHaveValue(daysFromToday(191));

  // ---- Bringing it forward: every reason is listed, with a box that starts empty ----
  await checkIn.fill(daysFromToday(184));
  await page.locator('#package-checkOutDate').fill(daysFromToday(187));
  await form.getByRole('button', { name: 'Save' }).click();
  await panel.getByLabel('Why the dates change').fill('The organiser moved it again');
  await panel.getByRole('button', { name: 'Move the package and 1 booking' }).click();
  await expect(panel.getByRole('alert')).toContainText('Nothing was moved yet.');
  await expect(worse).toContainText(reference);
  await expect(worse).toContainText(`The cancellation penalty goes up sooner. The trip leaves on ${longDate(daysFromToday(184))}, not ${longDate(daysFromToday(191))}.`);
  await expect(worse.getByRole('checkbox')).not.toBeChecked();
  expect((await call('get', `/admin/catalogue/packages/${pkg.id}`)).checkInDate).toBe(daysFromToday(191));
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  await worse.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Move the package and 1 booking' }).click();
  await expect(panel).toBeHidden();
  await expect(checkIn).toHaveValue(daysFromToday(184));

  // ---- The race day changes on its own, and says so ----
  await page.goto(`/admin/editions/${edition.id}`);
  await page.locator('#edition-startDate').fill(daysFromToday(186));
  await page.locator('#edition-endDate').fill(daysFromToday(186));
  await page.locator('form', { has: page.locator('#edition-startDate') }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('The race day changed, but 1 booking for this edition did not move.')).toBeVisible();

  // ---- The booking has the new dates, for staff and for the customer ----
  const booking = (await call('get', `/admin/bookings?status=requested&packageId=${pkg.id}`)).items.find((b: { reference: string }) => b.reference === reference) as { id: string };
  await page.goto(`/admin/bookings/${booking.id}`);
  await expect(page.locator('section[aria-labelledby="booking-summary-title"]')).toContainText(movedTo);
  await customer.goto(`/account/bookings/${reference}`);
  await expect(customer.getByText(movedTo).first()).toBeVisible();
  await expect(customer.getByText('trip dates').first()).toBeVisible();
  await context.close();
  expect(pageErrors).toEqual([]);
});
