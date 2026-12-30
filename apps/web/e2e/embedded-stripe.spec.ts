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
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_2030 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
// This spec never pays: its attempt is made by scripts/e2e-stripe-attempt.ts on an account no route reaches.
const DEPOSIT_MINOR = '41203';
// The shape Stripe sends (task 20.4; invented value): percent-encoded base64, a few hundred characters.
const SECRET_TAIL = encodeURIComponent(`fidkdWxOYHwn${'++//Kzav'.repeat(30)}Pw==`);
const SECRET = `cs_test_e2e${'a'.repeat(20)}_secret_${SECRET_TAIL}`;
// As it came, decoded or encoded once more: an address could carry any of the three.
const SECRET_FORMS = [SECRET_TAIL, decodeURIComponent(SECRET_TAIL), encodeURIComponent(SECRET_TAIL)];
const PK = `pk_test_e2e${'c'.repeat(24)}`;
// A stand-in for Stripe.js, served at its real address by page.route: it records what it was given and frames a page
// of Stripe's origin (also served by page.route). Nothing reaches Stripe.
const STUB_STRIPE_JS = `window.Stripe = function (pk) {
  return { createEmbeddedCheckoutPage: async function (opts) {
    const secret = await opts.fetchClientSecret();
    window.__stripeSeen = { pk: pk, secret: secret, keys: Object.keys(opts) };
    return { mount: function (el) { const f = document.createElement('iframe'); f.title = 'Stripe test form'; f.src = 'https://js.stripe.com/e2e-frame.html'; el.appendChild(f); }, destroy: function () { window.__order.push('form destroyed'); } };
  } };
};`;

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

// Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 16, point 8): Stripe's embedded payment page under the real
// policy of the proxy. The API never reaches Stripe here: the attempt comes from scripts/e2e-stripe-attempt.ts (an account
// no route reaches, credentials that cannot decrypt), and the browser's read of the mount and Stripe.js itself are
// replaced with page.route. It checks that Stripe.js loads and frames under the page's own policy with no violation, that
// the client secret reaches Stripe.js only (no URL any request asks for carries it), that a foreign origin is refused,
// and that the page carries its <noscript>. A real Stripe form is checked in staging with Oscar's keys.
test('stripe_embedded_page_under_its_policy', async ({ page, browser }) => {
  test.setTimeout(420_000);
  const run = Date.now().toString(36);
  const raceName = `Kangaroo Island Run ${run}`;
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

  // The booking terms, published.
  const pages = (await call('get', '/admin/content/pages?pageSize=100')).body.items as Array<{ id: string; slug: string; locale: string; status: string; version: number }>;
  let terms = pages.find((p) => p.slug === 'terms' && p.locale === 'en-AU');
  if (!terms) terms = (await call('post', '/admin/content/pages', { slug: 'terms', kind: 'legal', title: 'Terms of booking', intro: 'Read these before you pay.', body: 'First clause.' })).body;
  if (terms!.status !== 'published') await call('post', `/admin/content/pages/${terms!.id}/status`, { status: 'published', version: terms!.version });

  // A published race with an open, priced package whose deposit is DEPOSIT_MINOR per person.
  const race = (await call('post', '/admin/catalogue/races', { slug: `kangaroo-${run}`, name: text(raceName), countryCode: 'AU', city: 'Kingscote', timeZone: 'Australia/Adelaide', raceType: 'road', summary: text('A flat, fast marathon.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: DEPOSIT_MINOR },
  })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = (await call('post', '/admin/catalogue/hotels', { name: 'Harbour Hotel', address: '1 Main Street', city: 'Kingscote', countryCode: 'AU', starRating: 4 })).body;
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

  const shopper = await signedInCustomer(browser);
  const ref = await approvedRequest(shopper.page);
  JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stripe-attempt.ts', '--reference', ref], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' }));

  const p = shopper.page;
  const asked: string[] = [];
  p.on('request', (r) => asked.push(r.url()));
  await p.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    // What happens first when the customer leaves the form: it is destroyed, then the request goes (code review, point 6).
    const order: string[] = ((window as unknown as { __order: string[] }).__order = []);
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (/\/payments$/.test(String(input))) order.push('start sent');
      return send(input, init);
    };
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await p.route('https://js.stripe.com/endive/stripe.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: STUB_STRIPE_JS }));
  await p.route('https://js.stripe.com/e2e-frame.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stripe test form</title><h1>Stripe test form</h1>' }));
  await p.route(`**/api/booking-requests/${ref}/payments/embedded`, (r) => r.fulfill({
    status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
    body: JSON.stringify({ status: 'requires_action', amountMinor: DEPOSIT_MINOR, currency: 'AUD', component: 'stripe', mount: { component: 'stripe', clientSecret: SECRET, publishableKey: PK } }),
  }));

  const res = await p.goto(`/pay/embedded/stripe/${ref}`);
  expect(res?.status()).toBe(200);
  const csp = (await res!.allHeaders())['content-security-policy'] ?? '';
  expect(csp).toContain('script-src');
  expect(csp).toContain('https://js.stripe.com');
  expect(csp).toContain('frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com');
  expect(csp).toContain("connect-src 'self' https://api.stripe.com https://checkout.stripe.com");
  expect(await res!.text()).toContain('<noscript>');
  await expect(p.getByRole('heading', { level: 1, name: 'Pay by card' })).toBeVisible();
  await expect(p.getByText(/^Amount to pay: \$412\.03$/)).toBeVisible();
  // Stripe.js (the stand-in) loaded under the page's policy and framed Stripe's origin.
  await expect(p.frameLocator('iframe[title="Stripe test form"]').getByRole('heading', { name: 'Stripe test form' })).toBeVisible();
  expect(await p.evaluate(() => (window as unknown as { __stripeSeen: unknown }).__stripeSeen)).toEqual({ pk: PK, secret: SECRET, keys: ['fetchClientSecret'] });
  // Byte for byte: nothing on the way decoded it or encoded it again.
  expect(await p.evaluate(() => (window as unknown as { __stripeSeen: { secret: string } }).__stripeSeen.secret)).toBe(SECRET);
  expect(SECRET).toMatch(/%2B.*%2F.*%3D%3D$/);
  // No card field of ours; a way back that is a plain link.
  await expect(p.locator('input[type="text"], input[type="number"], input[type="tel"]')).toHaveCount(0);
  await expect(p.getByRole('link', { name: 'Back to checkout' })).toHaveAttribute('href', `/checkout/${ref}`);
  // No violation so far; and the policy is live: an origin outside it is refused.
  expect(await p.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  await p.evaluate(() => fetch('https://link.com/e2e').catch(() => undefined));
  await expect.poll(() => p.evaluate(() => (window as unknown as { __csp: string[] }).__csp.join(' '))).toContain('connect-src');
  // The client secret is in no address the page asked for, ours or anyone's.
  expect(asked.filter((u) => SECRET_FORMS.some((f) => u.includes(f)) || u.includes(PK))).toEqual([]);
  expect(asked.some((u) => u === 'https://js.stripe.com/endive/stripe.js')).toBe(true);

  // ---- Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 3.2, 3.3 and 3.8) ----
  // The other ways to pay are there while the form works: Stripe tells nobody when it does not.
  await expect(p.getByRole('heading', { level: 2, name: 'Other ways to pay' })).toBeVisible();
  await expect(p.getByRole('link', { name: 'Choose another way to pay' })).toHaveAttribute('href', `/checkout/${ref}`);

  // A frame Stripe leaves without a title gets one. (The last route added answers first: Stripe is never asked.)
  await p.route('https://js.stripe.com/endive/stripe.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: STUB_STRIPE_JS.replace("f.title = 'Stripe test form'; ", '') }));
  await p.goto(`/pay/embedded/stripe/${ref}`);
  await expect(p.frameLocator('iframe[title="Card payment"]').getByRole('heading', { name: 'Stripe test form' })).toBeVisible();

  const starts: Array<{ body: unknown; key: string | undefined }> = [];
  await p.route(`**/api/booking-requests/${ref}/payments`, async (r) => {
    starts.push({ body: r.request().postDataJSON(), key: r.request().headers()['idempotency-key'] });
    await r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'provider_unavailable', message: 'x' }) });
  });

  // Stripe.js blocked: the page says so and offers the provider's page. The request is answered here (nothing reaches
  // Stripe): what it asks for, once for two clicks, is what the plan says, and its key is a fresh one.
  await p.route('https://js.stripe.com/endive/stripe.js', (r) => r.abort());
  // The method is open for this booking whatever accounts other specs left: the page reads it from the API's plan.
  const made = execFileSync('pnpm', ['exec', 'tsx', 'src/cli.ts', 'payments:simulator-account', '--name', `E2E Stripe fallback ${run}`], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });
  const simulatorId = /Simulator account ([0-9a-f-]{36}) created/.exec(made)![1]!;
  const rules = (await call('get', '/admin/payments/routing-rules')).body.items as Array<{ id: string; providerAccountId: string; version: number }>;
  for (const r of rules.filter((x) => x.providerAccountId === simulatorId)) await call('post', `/admin/payments/routing-rules/${r.id}/delete`, { version: r.version, confirmCoverageLoss: true });
  await call('post', '/admin/payments/routing-rules', { providerAccountId: simulatorId, method: 'card', countries: null, currency: 'AUD', minAmountMinor: DEPOSIT_MINOR, maxAmountMinor: DEPOSIT_MINOR, priority: 1, enabled: true });
  // First with the form working: leaving it destroys it before anything is asked, and a refusal takes the focus.
  await p.route('https://js.stripe.com/endive/stripe.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: STUB_STRIPE_JS }));
  await p.goto(`/pay/embedded/stripe/${ref}`);
  await expect(p.frameLocator('iframe[title="Stripe test form"]').getByRole('heading', { name: 'Stripe test form' })).toBeVisible();
  await p.getByRole('button', { name: "Pay on the payment provider's page" }).click();
  await expect(p.getByRole('alert').filter({ hasText: 'The payment service is not answering.' })).toBeVisible();
  expect(await p.evaluate(() => (window as unknown as { __order: string[] }).__order)).toEqual(['form destroyed', 'start sent']);
  // The focus is on the message itself, not left on the page's body with the button that went.
  expect(await p.evaluate(() => (document.activeElement === document.body ? 'body' : (document.activeElement?.textContent ?? '').trim()))).toBe('The payment service is not answering. Try again in a moment.');
  expect(starts).toHaveLength(1);
  starts.length = 0;
  await p.route('https://js.stripe.com/endive/stripe.js', (r) => r.abort());
  await p.goto(`/pay/embedded/stripe/${ref}`);
  await expect(p.getByRole('alert').filter({ hasText: 'The payment form could not load.' })).toBeVisible();
  const providerPage = p.getByRole('button', { name: "Pay on the payment provider's page" });
  await providerPage.dblclick();
  await expect(p.getByRole('alert').filter({ hasText: 'The payment service is not answering.' })).toBeVisible();
  expect(starts.length).toBeGreaterThanOrEqual(1);
  for (const s of starts) expect(s).toEqual({ body: { method: 'card', presentation: 'redirect', replaceLiveAttempt: true }, key: starts[0]!.key });
  expect(starts[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  // Checkout after the same 503 (code review, point 1): it reads the plan again and offers the provider's page itself.
  starts.length = 0;
  await p.goto(`/checkout/${ref}`);
  const terms20 = p.getByRole('checkbox', { name: /I have read and accept the booking terms/ });
  if (!(await terms20.isChecked())) await terms20.check();
  await p.getByRole('radio', { name: 'Credit or debit card' }).check();
  await p.getByRole('button', { name: 'Pay now' }).click();
  await expect(p.getByRole('alert').filter({ hasText: 'The payment service is not answering.' })).toBeVisible();
  await p.getByRole('button', { name: "Pay on the payment provider's page" }).click();
  await expect.poll(() => starts.length).toBe(2);
  expect(starts.map((s) => s.body)).toEqual([{ method: 'card', presentation: 'embedded' }, { method: 'card', presentation: 'redirect', replaceLiveAttempt: true }]);
  expect(starts[1]!.key).not.toBe(starts[0]!.key);
  await expect.poll(() => p.evaluate(() => document.activeElement?.id)).toBe('checkout-status');
  await p.goto(`/pay/embedded/stripe/${ref}`);

  // Still a way on, with the form gone; and the real API, asked by nobody, still holds the first payment.
  await expect(providerPage).toBeEnabled();
  await expect(p.locator('iframe')).toHaveCount(0);
  expect((await (await shopper.context.request.get(`/api/booking-requests/${ref}/payment-plan`)).json()).liveAttempt.embeddedComponent).toBe('stripe');

  // The only refusal is the one asked for above.
  expect(cspViolations.filter((m) => !m.includes('link.com'))).toEqual([]);
  expect(pageErrors).toEqual([]);
  await shopper.context.close();
});
