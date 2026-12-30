import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type APIResponse, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Each spec file signs in with its own owner: the API refuses a TOTP code it has already accepted.
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_33 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');

async function signInStaff(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** A customer with a session made for this run (no mailbox is read; the address ends in example.test). */
async function signedInCustomer(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const page = await context.newPage();
  await page.goto(`/account/sign-in/verify#token=${token}`);
  await page.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(page).toHaveURL(/\/account$/);
  return { context, page };
}

// Task 10.4, instant booking against the payment simulator (plan docs/plans/10.4-instant-booking.md, A2, A4 and A8): an
// owner switches instant booking on for the package; a customer requests the trip, is offered to pay the deposit and
// confirm, pays at the simulator, and comes back to a booking the API says is confirmed. The panel shows it was approved
// automatically. Nothing real is charged: the only account is the simulator's.
test('instant_booking_confirms_on_the_simulator_payment', async ({ page, browser }) => {
  test.setTimeout(420_000);
  const run = Date.now().toString(36);
  const raceName = `Albany Run ${run}`;
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, owner());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get' | 'patch', path: string, data?: object): Promise<{ status: number; body: any }> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return { status: res.status(), body };
  };

  // The only payment account is the simulator's (test mode, development/test/ci only).
  execFileSync('pnpm', ['exec', 'tsx', 'src/cli.ts', 'payments:simulator-account', '--name', `E2E instant simulator ${run}`], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

  // The booking terms: the published "terms" page, with words only this run uses.
  const termsWords = `Cancellation clause ${run}.`;
  const pages = (await call('get', '/admin/content/pages?pageSize=100')).body.items as Array<{ id: string; slug: string; locale: string; status: string; version: number }>;
  let terms = pages.find((p) => p.slug === 'terms' && p.locale === 'en-AU');
  if (!terms) terms = (await call('post', '/admin/content/pages', { slug: 'terms', kind: 'legal', title: 'Terms of booking', intro: 'Read these before you pay.', body: `First clause.\n\n${termsWords}` })).body;
  else terms = (await call('patch', `/admin/content/pages/${terms.id}`, { body: `First clause.\n\n${termsWords}`, version: terms.version })).body;
  if (terms!.status !== 'published') await call('post', `/admin/content/pages/${terms!.id}/status`, { status: 'published', version: terms!.version });

  // The shop window: a published race with an open, priced package.
  const race = (await call('post', '/admin/catalogue/races', { slug: `albany-${run}`, name: text(raceName), countryCode: 'AU', city: 'Perth', timeZone: 'Australia/Perth', raceType: 'road', summary: text('A flat, fast marathon.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' },
  })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = (await call('post', '/admin/catalogue/hotels', { name: 'Harbour Hotel', address: '1 Main Street', city: 'Perth', countryCode: 'AU', starRating: 4 })).body;
  const linked = (await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  const full = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body;
  const roomId = full.hotels[0].rooms[0].id as string;
  const draft = (await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'E2E prices' })).body;
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '25000' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id, amountPerPersonMinor: '30000' }, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }],
    extraRates: [],
  });
  const lists = (await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).body;
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.body.version, replacesVersionId: lists.lastId ?? null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  const ed = (await call('get', `/admin/catalogue/editions/${edition.id}`)).body;
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: ed.version });
  const fresh = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: fresh.version });


  // The owner switches instant booking on (a fresh TOTP check: signed in just now).
  const instant = (await call('get', `/admin/catalogue/packages/${pkg.id}/instant-booking`)).body;
  expect(instant.enabled).toBe(false);
  await call('put', `/admin/catalogue/packages/${pkg.id}/instant-booking`, { enabled: true, version: instant.version, reason: 'E2E' });

  const shopper = await signedInCustomer(browser);
  const s = shopper.page;
  s.on('pageerror', (e) => pageErrors.push(e.message));
  await s.goto('/races');
  await s.getByLabel('Race or city').fill(raceName);
  await s.getByLabel('Race or city').press('Enter');
  await s.getByRole('link', { name: raceName }).first().click();
  await s.getByRole('link', { name: 'Build this package' }).first().click();
  await expect(s.getByRole('heading', { name: 'Your price' })).toBeVisible();
  await s.getByRole('link', { name: 'Request this trip' }).click();
  await s.getByLabel(/^Given name/).fill('Ada');
  await s.getByLabel(/^Family name/).fill('Runner');
  await s.getByRole('button', { name: 'Send booking request' }).click();
  // Still a request first, and the way to confirm it now.
  await expect(s.getByRole('heading', { level: 1, name: 'Request received: this is not a confirmed booking yet' })).toBeVisible();
  const reference = (await s.getByText(/^MT-[0-9A-Z]{6}$/).first().textContent())!.trim();
  await s.getByRole('link', { name: 'Pay deposit and confirm' }).click();
  await expect(s).toHaveURL(new RegExp(`/checkout/${reference}$`));
  await expect(s.getByText(/You can confirm this trip now/)).toBeVisible();
  await expect(s.getByRole('radio', { name: 'PayID or bank transfer' })).toHaveCount(0);
  await s.getByRole('checkbox', { name: /I have read and accept the booking terms/ }).check();
  await s.getByRole('button', { name: 'Pay now' }).click();
  await expect(s).toHaveURL(/\/api\/payments\/simulator\/checkout\//);
  await s.getByRole('button', { name: 'Pay (test)' }).click();
  await expect(s.getByRole('heading', { level: 1, name: 'Payment approved' })).toBeVisible();
  await s.getByRole('link', { name: 'Back to the site' }).click();

  // Only the API's answer says it is confirmed.
  await expect(s).toHaveURL(new RegExp(`/payments/return\\?ref=${reference}$`));
  await expect(s.getByRole('heading', { level: 2, name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
  await expect(s.getByText('Your booking is confirmed.')).toBeVisible({ timeout: 30_000 });
  const view = await (await shopper.context.request.get(`/api/booking-requests/${reference}`)).json();
  expect(view.status).toBe('confirmed');

  // The panel says it was approved automatically.
  await page.goto('/admin/bookings');
  await page.getByLabel('Search bookings').fill(reference);
  await page.locator('#main').getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: /^All$/ }).click();
  await page.getByRole('link', { name: reference }).click();
  await expect(page.getByText(/Approved automatically \(instant booking\)/)).toBeVisible();

  expect(pageErrors).toEqual([]);
  await shopper.context.close();
});
