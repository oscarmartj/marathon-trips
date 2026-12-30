import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type APIResponse, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditKeyboard, auditPage, auditReflow } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Each spec file signs in with its own owner: the API refuses a TOTP code it has already accepted.
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_2040 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
// Amounts no other spec uses: this spec's account takes card payments of exactly this deposit, and later of exactly the
// balance that goes with it, so no other spec, in any order, is ever routed to it (its default rules are removed).
const DEPOSIT_MINOR = '61241';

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

// Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, criteria C1, C3, C4, C6 and C7), with the payment simulator: a declined
// card and a new start, a reload in the middle of the extra check, the balance paid from the customer's account on the same
// page, a form that cannot load and its fallback, coming back without paying and carrying on (never back to the form that
// failed), a second tab, and a payment that ran out of time. Nothing real is charged; no card field exists anywhere. It
// starts 8 payments, within the limits of ten an hour per customer and thirty per address that the whole run shares.
test('embedded_fallback_returns_and_balance', async ({ page, browser }) => {
  test.setTimeout(480_000);
  const run = Date.now().toString(36);
  const raceName = `Tarkine Trail Run ${run}`;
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
  const made = execFileSync('pnpm', ['exec', 'tsx', 'src/cli.ts', 'payments:simulator-account', '--name', `E2E fallback simulator ${run}`], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });
  const accountId = /Simulator account ([0-9a-f-]{36}) created/.exec(made)![1]!;
  const rules = (await call('get', '/admin/payments/routing-rules')).body.items as Array<{ id: string; providerAccountId: string; version: number }>;
  for (const r of rules.filter((x) => x.providerAccountId === accountId)) await call('post', `/admin/payments/routing-rules/${r.id}/delete`, { version: r.version, confirmCoverageLoss: true });
  const takeExactly = (amount: string) => call('post', '/admin/payments/routing-rules', { providerAccountId: accountId, method: 'card', countries: null, currency: 'AUD', minAmountMinor: amount, maxAmountMinor: amount, priority: 1, enabled: true });
  await takeExactly(DEPOSIT_MINOR);
  const account = ((await call('get', '/admin/payments/provider-accounts')).body.items as Array<{ id: string; version: number }>).find((a) => a.id === accountId)!;
  await call('put', `/admin/payments/provider-accounts/${accountId}/embedded-checkout`, { enabled: true, version: account.version });

  // The booking terms, published.
  const pages = (await call('get', '/admin/content/pages?pageSize=100')).body.items as Array<{ id: string; slug: string; locale: string; status: string; version: number }>;
  let terms = pages.find((p) => p.slug === 'terms' && p.locale === 'en-AU');
  if (!terms) terms = (await call('post', '/admin/content/pages', { slug: 'terms', kind: 'legal', title: 'Terms of booking', intro: 'Read these before you pay.', body: 'First clause.' })).body;
  if (terms!.status !== 'published') await call('post', `/admin/content/pages/${terms!.id}/status`, { status: 'published', version: terms!.version });

  // A published race with an open, priced package whose deposit is DEPOSIT_MINOR per person.
  const race = (await call('post', '/admin/catalogue/races', { slug: `tarkine-${run}`, name: text(raceName), countryCode: 'AU', city: 'Smithton', timeZone: 'Australia/Hobart', raceType: 'road', summary: text('A flat, fast marathon.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: DEPOSIT_MINOR },
  })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = (await call('post', '/admin/catalogue/hotels', { name: 'Harbour Hotel', address: '1 Main Street', city: 'Smithton', countryCode: 'AU', starRating: 4 })).body;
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

  const EMBEDDED = (reference: string) => new RegExp(`/pay/embedded/simulator/${reference}$`);
  const frameOf = (p: Page) => p.frameLocator('iframe[title="Card payment"]');
  const planOf = async (c: BrowserContext, reference: string) => (await c.request.get(`/api/booking-requests/${reference}/payment-plan`)).json();
  const outcome = (p: Page, name: string) => expect(p.getByRole('heading', { level: 2, name })).toBeVisible({ timeout: 30_000 });
  /** From checkout, with card chosen and the terms accepted, to where the API sends the customer. */
  async function payNow(p: Page) {
    await expect(p.getByRole('radio', { name: 'Credit or debit card' })).toBeChecked();
    const terms = p.getByRole('checkbox', { name: /I have read and accept the booking terms/ });
    if (!(await terms.isChecked())) await terms.check();
    await p.getByRole('button', { name: 'Pay now' }).click();
  }

  // ---- One: declined, a new start, a reload in the middle of the extra check, then the balance from the account ----
  const one = await signedInCustomer(browser);
  const ref1 = await approvedRequest(one.page);
  await one.page.goto(`/checkout/${ref1}`);
  await payNow(one.page);
  await expect(one.page).toHaveURL(EMBEDDED(ref1));
  // The title takes the focus when the page loads, and one region says where things stand.
  await expect(one.page.getByRole('heading', { level: 1, name: 'Pay by card' })).toBeFocused();
  await frameOf(one.page).getByRole('button', { name: 'Decline (test)' }).click();
  await frameOf(one.page).getByRole('link', { name: 'Continue' }).click();
  await outcome(one.page, 'Your payment did not go through');
  await one.page.getByRole('link', { name: 'Back to checkout' }).click();
  await payNow(one.page);
  await expect(one.page).toHaveURL(EMBEDDED(ref1));
  await frameOf(one.page).getByRole('button', { name: 'Pay with an extra check (test)' }).click();
  await expect(frameOf(one.page).getByRole('heading', { level: 1, name: 'Extra check (test)' })).toBeVisible();
  await one.page.reload();
  await expect(frameOf(one.page).getByRole('heading', { level: 1, name: 'Extra check (test)' })).toBeVisible();
  await frameOf(one.page).getByRole('button', { name: 'Pass the check (test)' }).click();
  await frameOf(one.page).getByRole('link', { name: 'Continue' }).click();
  await outcome(one.page, 'Payment received');
  // One payment was declined and one taken: the reload opened no other.
  const afterDeposit = await planOf(one.context, ref1);
  expect(afterDeposit.items[0].paidMinor).toBe(DEPOSIT_MINOR);
  const balance = afterDeposit.nextPayable.amountMinor as string;
  await takeExactly(balance);

  await one.page.goto(`/account/bookings/${ref1}`);
  await one.page.getByRole('link', { name: /^Pay \$[0-9,]+\.[0-9]{2} now$/ }).click();
  await payNow(one.page);
  await expect(one.page).toHaveURL(EMBEDDED(ref1));
  await expect(one.page.getByText(/^Amount to pay: \$/)).toBeVisible();
  await frameOf(one.page).getByRole('button', { name: 'Pay (test)' }).click();
  await frameOf(one.page).getByRole('link', { name: 'Continue' }).click();
  await outcome(one.page, 'Payment received');
  const paid = await planOf(one.context, ref1);
  expect([paid.outstandingMinor, paid.liveAttempt]).toEqual(['0', null]);

  // ---- Two: the form cannot load; the provider's page instead; back without paying; carried on there ----
  const two = await signedInCustomer(browser);
  const ref2 = await approvedRequest(two.page);
  await two.page.route('**/api/payments/simulator/embedded/**', (r) => r.abort());
  await two.page.goto(`/checkout/${ref2}`);
  await payNow(two.page);
  await expect(two.page).toHaveURL(EMBEDDED(ref2));
  await expect(two.page.getByRole('alert').filter({ hasText: 'The payment form could not load.' })).toBeVisible();
  await expect(two.page.locator('iframe')).toHaveCount(0);
  await expect(two.page.getByRole('button', { name: 'Try loading the form again' })).toBeVisible();
  expect(await auditPage(two.page)).toEqual([]);
  // The title has the focus, so the first Tab is already in the page's own content, past the header.
  await two.page.keyboard.press('Tab');
  expect(await two.page.evaluate(() => !!document.querySelector('main')?.contains(document.activeElement))).toBe(true);
  // The shared audit starts from the top of the document: put the keyboard there first.
  await two.page.evaluate(() => {
    const top = document.createElement('span');
    top.tabIndex = -1;
    document.body.prepend(top);
    top.focus();
    top.remove();
  });
  expect(await auditKeyboard(two.page)).toEqual([]);
  expect(await auditReflow(two.page)).toEqual([]);
  // A second tab on the same page, before the payment moves.
  const tab = await two.context.newPage();
  await tab.goto(`/pay/embedded/simulator/${ref2}`);
  await expect(frameOf(tab).getByRole('heading', { level: 1, name: 'Test card payment' })).toBeVisible();

  await two.page.getByRole('button', { name: "Pay on the payment provider's page" }).focus();
  await two.page.keyboard.press('Enter');
  await expect(two.page).toHaveURL(/\/api\/payments\/simulator\/checkout\//);
  const hosted = two.page.url();
  // The form left in the other tab can no longer be paid; reloaded, its page says where the payment went.
  await frameOf(tab).getByRole('button', { name: 'Pay (test)' }).click();
  await expect(frameOf(tab).getByRole('heading', { level: 1, name: 'This payment is already finished' })).toBeVisible();
  await tab.goto(`/pay/embedded/simulator/${ref2}`);
  await expect(tab.getByText("This payment continues on the payment provider's page.")).toBeVisible();
  await expect(tab.getByRole('link', { name: 'Carry on from checkout' })).toHaveAttribute('href', `/checkout/${ref2}`);
  await tab.close();

  await two.page.getByRole('link', { name: 'Back to the site' }).click();
  await expect(two.page.getByRole('heading', { level: 2, name: 'Your payment is not finished' })).toBeVisible({ timeout: 45_000 });
  await two.page.getByRole('link', { name: 'Carry on from checkout' }).click();
  await expect(two.page.getByText("A payment is already waiting for you on the payment provider's page.", { exact: false })).toBeVisible();
  await payNow(two.page);
  // The same payment on the same page: not cancelled, not sent back to the form that failed.
  await expect(two.page).toHaveURL(hosted);
  await two.page.getByRole('button', { name: 'Pay (test)' }).click();
  await two.page.getByRole('link', { name: 'Back to the site' }).click();
  await outcome(two.page, 'Payment received');
  expect((await planOf(two.context, ref2)).items[0].paidMinor).toBe(DEPOSIT_MINOR);

  // ---- Three: two tabs on one payment, which runs out of time in one of them ----
  const three = await signedInCustomer(browser);
  const ref3 = await approvedRequest(three.page);
  await three.page.goto(`/checkout/${ref3}`);
  await payNow(three.page);
  await expect(three.page).toHaveURL(EMBEDDED(ref3));
  // Brought back frozen by the browser's back button: both pages load themselves again.
  for (const at of [`/checkout/${ref3}`, `/pay/embedded/simulator/${ref3}`]) {
    await three.page.goto(at);
    // A mark of this document: it is gone once the page has been loaded again. (Asked until the page is listening.)
    await three.page.evaluate(() => void ((window as unknown as { __frozen?: boolean }).__frozen = true));
    await expect.poll(() => three.page.evaluate(() => {
      const frozen = (window as unknown as { __frozen?: boolean }).__frozen === true;
      if (frozen) window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      return frozen;
    }).catch(() => true), { timeout: 20_000 }).toBe(false);
    await three.page.waitForLoadState();
  }
  const other = await three.context.newPage();
  await other.goto(`/pay/embedded/simulator/${ref3}`);
  await expect(frameOf(other).getByRole('heading', { level: 1, name: 'Test card payment' })).toBeVisible();
  await frameOf(three.page).getByRole('button', { name: 'Let it expire (test)' }).click();
  await expect(frameOf(three.page).getByRole('heading', { level: 1, name: 'This payment session expired' })).toBeVisible();
  await other.reload();
  await expect(other.getByText(/This payment (is no longer open|has ended)/)).toBeVisible();
  await expect(other.locator('iframe')).toHaveCount(0);
  await other.getByRole('link', { name: /Go to checkout|Back to checkout/ }).first().click();
  await payNow(other);
  await expect(other).toHaveURL(EMBEDDED(ref3));
  await frameOf(other).getByRole('button', { name: 'Pay (test)' }).click();
  await frameOf(other).getByRole('link', { name: 'Continue' }).click();
  await outcome(other, 'Payment received');

  // The blocked frame of customer two is not a policy violation: nothing else was refused.
  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
  await Promise.all([one.context.close(), two.context.close(), three.context.close()]);
});
