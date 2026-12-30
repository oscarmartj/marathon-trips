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
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_2010 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
// An amount no other spec uses: this spec's account takes card payments of exactly this deposit and nothing else, so no
// other spec, in any order, is ever routed to it (its default rules are removed).
const DEPOSIT_MINOR = '51237';

async function signInStaff(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function signedInCustomer(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const page = await context.newPage();
  await page.goto(`/account/sign-in/verify#token=${token}`);
  await page.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(page).toHaveURL(/\/account$/);
  return { context, page };
}

// Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, criterion C7): paying inside the site with the payment
// simulator. The customer books, chooses card, accepts the terms and is taken, with a full page load, to our own embedded
// payment page; the simulator's frame loads under that page's policy, the customer pays in it, the whole window goes to
// the return page and only the API says the payment was received. A second customer passes the extra check (3-D
// Secure-like). Nothing real is charged; no card field exists anywhere.
test('embedded_checkout_with_the_simulator', async ({ page, browser }) => {
  test.setTimeout(420_000);
  const run = Date.now().toString(36);
  const raceName = `Rottnest Run ${run}`;
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, owner());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get' | 'patch', path: string, data?: object): Promise<{ status: number; body: any }> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return { status: res.status(), body };
  };

  // This spec's own simulator account: the switch on, its own rule for exactly this deposit (made here, not inherited).
  const made = execFileSync('pnpm', ['exec', 'tsx', 'src/cli.ts', 'payments:simulator-account', '--name', `E2E embedded simulator ${run}`], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });
  const accountId = /Simulator account ([0-9a-f-]{36}) created/.exec(made)![1]!;
  const rules = (await call('get', '/admin/payments/routing-rules')).body.items as Array<{ id: string; providerAccountId: string; version: number }>;
  for (const r of rules.filter((x) => x.providerAccountId === accountId)) await call('post', `/admin/payments/routing-rules/${r.id}/delete`, { version: r.version, confirmCoverageLoss: true });
  await call('post', '/admin/payments/routing-rules', { providerAccountId: accountId, method: 'card', countries: null, currency: 'AUD', minAmountMinor: DEPOSIT_MINOR, maxAmountMinor: DEPOSIT_MINOR, priority: 1, enabled: true });
  const account = ((await call('get', '/admin/payments/provider-accounts')).body.items as Array<{ id: string; version: number }>).find((a) => a.id === accountId)!;
  await call('put', `/admin/payments/provider-accounts/${accountId}/embedded-checkout`, { enabled: true, version: account.version });

  // The booking terms, published.
  const pages = (await call('get', '/admin/content/pages?pageSize=100')).body.items as Array<{ id: string; slug: string; locale: string; status: string; version: number }>;
  let terms = pages.find((p) => p.slug === 'terms' && p.locale === 'en-AU');
  if (!terms) terms = (await call('post', '/admin/content/pages', { slug: 'terms', kind: 'legal', title: 'Terms of booking', intro: 'Read these before you pay.', body: 'First clause.' })).body;
  if (terms!.status !== 'published') await call('post', `/admin/content/pages/${terms!.id}/status`, { status: 'published', version: terms!.version });

  // A published race with an open, priced package whose deposit is DEPOSIT_MINOR per person.
  const race = (await call('post', '/admin/catalogue/races', { slug: `rottnest-${run}`, name: text(raceName), countryCode: 'AU', city: 'Perth', timeZone: 'Australia/Perth', raceType: 'road', summary: text('A flat, fast marathon.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: DEPOSIT_MINOR },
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

  async function approvedRequest(shopper: Page): Promise<string> {
    shopper.on('pageerror', (e) => pageErrors.push(e.message));
    shopper.on('console', (m) => {
      if (/Content Security Policy|Refused to (frame|load|execute)/i.test(m.text())) cspViolations.push(m.text());
    });
    await shopper.goto('/races');
    await shopper.getByLabel('Race or city').fill(raceName);
    await shopper.getByLabel('Race or city').press('Enter');
    await shopper.getByRole('link', { name: raceName }).first().click();
    await shopper.getByRole('link', { name: 'Build this package' }).first().click();
    await expect(shopper.getByRole('heading', { name: 'Your price' })).toBeVisible();
    await shopper.getByRole('link', { name: 'Request this trip' }).click();
    await shopper.getByLabel(/^Given name/).fill('Ada');
    await shopper.getByLabel(/^Family name/).fill('Runner');
    await shopper.getByRole('button', { name: 'Send booking request' }).click();
    await expect(shopper.getByRole('heading', { level: 1, name: 'Request received: this is not a confirmed booking yet' })).toBeVisible();
    const reference = (await shopper.getByText(/^MT-[0-9A-Z]{6}$/).first().textContent())!.trim();
    await page.goto('/admin/bookings');
    await page.getByLabel('Search bookings').fill(reference);
    await page.locator('#main').getByRole('button', { name: 'Search' }).click();
    await page.getByRole('button', { name: /^All$/ }).click();
    await page.getByRole('link', { name: reference }).click();
    await page.getByRole('button', { name: 'Approve request' }).click();
    await page.getByRole('dialog', { name: /^Approve request / }).getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText('Request approved. The customer has been emailed.')).toBeVisible();
    return reference;
  }

  /** Checkout to our embedded page: a full document load, with its own policy, and the simulator's frame inside it. */
  async function toEmbeddedPage(shopper: Page, reference: string) {
    await shopper.goto(`/checkout/${reference}`);
    await expect(shopper.getByRole('radio', { name: 'Credit or debit card' })).toBeChecked();
    await shopper.getByRole('checkbox', { name: /I have read and accept the booking terms/ }).check();
    const navigation = shopper.waitForEvent('framenavigated', (f) => f === shopper.mainFrame() && /\/pay\/embedded\/simulator\//.test(f.url()));
    const document = shopper.waitForResponse((r) => r.request().resourceType() === 'document' && /\/pay\/embedded\/simulator\/MT-/.test(r.url()));
    await shopper.getByRole('button', { name: 'Pay now' }).click();
    await navigation;
    // A full load of the page's own document, with its own policy: it frames our origin only.
    const res = await document;
    expect(res.status()).toBe(200);
    const csp = (await res.allHeaders())['content-security-policy'] ?? '';
    expect(csp).toContain("frame-src 'self'");
    await expect(shopper).toHaveURL(new RegExp(`/pay/embedded/simulator/${reference}$`));
    await expect(shopper.getByRole('heading', { level: 1, name: 'Pay by card' })).toBeVisible();
    await expect(shopper.getByText(/^Amount to pay: \$512\.37$/)).toBeVisible();
    // No card field on our page; the frame has none either.
    await expect(shopper.locator('input[type="text"], input[type="number"], input[type="tel"]')).toHaveCount(0);
    const frame = shopper.frameLocator('iframe[title="Card payment"]');
    // The frame loaded (blocked by a policy, it would be empty).
    await expect(frame.getByRole('heading', { level: 1, name: 'Test card payment' })).toBeVisible();
    await expect(frame.locator('input:not([type="hidden"])')).toHaveCount(0);
    return frame;
  }

  // ---- Customer one: pays in the frame, back on the return page, the API says received ----
  const one = await signedInCustomer(browser);
  const ref1 = await approvedRequest(one.page);
  const frame1 = await toEmbeddedPage(one.page, ref1);
  await frame1.getByRole('button', { name: 'Pay (test)' }).click();
  await expect(frame1.getByRole('heading', { level: 1, name: 'Payment approved' })).toBeVisible();
  await frame1.getByRole('link', { name: 'Continue' }).click();
  await expect(one.page).toHaveURL(new RegExp(`/payments/return\\?ref=${ref1}$`));
  await expect(one.page.getByRole('heading', { level: 2, name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
  const plan = await (await one.context.request.get(`/api/booking-requests/${ref1}/payment-plan`)).json();
  expect(plan.items[0].paidMinor).toBe(plan.items[0].amountMinor);
  expect(plan.liveAttempt).toBeNull();
  // The page of a finished payment: nothing to mount, never "paid" on it.
  await one.page.goto(`/pay/embedded/simulator/${ref1}`);
  await expect(one.page.getByText('This payment is no longer open. Check your booking to see where it stands.')).toBeVisible();
  await expect(one.page.locator('iframe')).toHaveCount(0);

  // ---- Customer two: the extra check (3-D Secure-like), passed ----
  const two = await signedInCustomer(browser);
  const ref2 = await approvedRequest(two.page);
  const frame2 = await toEmbeddedPage(two.page, ref2);
  await frame2.getByRole('button', { name: 'Pay with an extra check (test)' }).click();
  await expect(frame2.getByRole('heading', { level: 1, name: 'Extra check (test)' })).toBeVisible();
  await frame2.getByRole('button', { name: 'Pass the check (test)' }).click();
  await expect(frame2.getByRole('heading', { level: 1, name: 'Payment approved' })).toBeVisible();
  await frame2.getByRole('link', { name: 'Continue' }).click();
  await expect(two.page.getByRole('heading', { level: 2, name: 'Payment received' })).toBeVisible({ timeout: 30_000 });

  // Another customer's embedded page is a 404.
  const res = await one.page.goto(`/pay/embedded/simulator/${ref2}`);
  expect(res?.status()).toBe(404);

  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
  await Promise.all([one.context.close(), two.context.close()]);
});
