import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

// Task 19.4 (plan docs/plans/19.4.md): the dead end of the admin audit (B-flows F3 and F5) closed from the panel. A booking
// cannot take a bank transfer and says so with a link; the link opens the bank transfer setup; the owner adds the account,
// enters the bank details, sees them masked, the connection test passes, the account is activated, and back on the booking
// the transfer is recorded once even when entered twice. Test data only: BSB 000-000, account 12345678, @example.test.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_194 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
const ACCOUNT_NUMBER = '12345678';
const PAYID = 'payments@example.test';

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** Machine-checkable WCAG 2.2 AA (task 8.3); the panel frame's missing header and footer landmarks are the frame's. */
async function audit(page: Page) {
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
}

/** Saving bank details always needs an authenticator check in the last five minutes: answer the prompt if it comes. */
async function confirmIfAsked(page: Page, s: Staff, done: ReturnType<Page['getByRole']>) {
  const prompt = page.getByRole('heading', { name: "Confirm it's you" });
  await expect(done.or(prompt).first()).toBeVisible();
  if (await prompt.isVisible()) {
    await page.getByLabel('Authenticator code').fill(code(s.secret));
    await page.getByRole('button', { name: 'Confirm' }).click();
  }
}

test.use({ actionTimeout: 15_000 });

test('the owner sets up bank transfers from the booking and records a transfer once', async ({ page, browser }) => {
  test.setTimeout(300_000);
  const run = Date.now().toString(36);
  const raceName = `Bank Run ${run}`;
  await signIn(page, owner());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get' | 'patch', path: string, data?: object): Promise<any> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };

  // A race on sale with one priced package (as checkout.spec.ts builds it, through the panel's API).
  const race = await call('post', '/admin/catalogue/races', { slug: `bank-run-${run}`, name: text(raceName), countryCode: 'AU', city: 'Perth', timeZone: 'Australia/Perth', raceType: 'road', summary: text('A flat, fast marathon.') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const distance = await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' },
  });
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = await call('post', '/admin/catalogue/hotels', { name: 'Harbour Hotel', address: '1 Main Street', city: 'Perth', countryCode: 'AU', starRating: 4 });
  const linked = await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  const roomId = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).hotels[0].rooms[0].id as string;
  const draft = await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'E2E prices' });
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '25000' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id, amountPerPersonMinor: '30000' }, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }],
    extraRates: [],
  });
  const lists = await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`);
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.version, replacesVersionId: lists.lastId ?? null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  const ed = await call('get', `/admin/catalogue/editions/${edition.id}`);
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: ed.version });
  const fresh = await call('get', `/admin/catalogue/packages/${pkg.id}`);
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: fresh.version });

  // A customer requests the trip (through the API, with her own session); the owner approves it on the booking page.
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  const customer = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const shopper = await customer.newPage();
  await shopper.goto(`/account/sign-in/verify#token=${token}`);
  await shopper.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(shopper).toHaveURL(/\/account$/);
  const requested = await shopper.request.post('/api/booking-requests', {
    headers: { ...STATE, 'Idempotency-Key': randomUUID() },
    data: { packageId: pkg.id, rooms: [{ roomOptionId: roomId, travellers: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id }] }], contact: { givenName: 'Ada', familyName: 'Runner', phone: '+61 400 000 000', countryOfResidence: 'AU' } },
  });
  expect(requested.status()).toBe(201);
  const reference = ((await requested.json()) as { reference: string }).reference;
  await customer.close();

  await page.goto('/admin/bookings');
  await page.getByLabel('Search bookings').fill(reference);
  await page.locator('#main').getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: /^All$/ }).click();
  await page.getByRole('link', { name: reference }).click();
  await page.getByRole('button', { name: 'Approve request' }).click();
  await page.getByRole('dialog', { name: /^Approve request / }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Request approved. The customer has been emailed.')).toBeVisible();
  const bookingUrl = page.url();

  // The dead end of the audit: no bank transfer account yet. A rerun on the same database already has one; there the
  // API's answer is replayed so the link is still checked (CI always starts from an empty database).
  const manual = ((await call('get', '/admin/payments/provider-accounts')).items as Array<{ adapterKey: string }>).filter((a) => a.adapterKey === 'manual');
  if (manual.length > 0) await page.route('**/api/admin/payments/bookings/*/inbound-payments', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'no_manual_account', message: 'x' }) }));
  const statementId = `E2E-${run.toUpperCase()}`;
  const recordTransfer = async () => {
    await page.getByLabel('Amount received (AUD)').fill('500.00');
    await page.getByLabel('Bank statement transaction ID').fill(statementId);
    await page.getByRole('button', { name: 'Record transfer' }).click();
  };
  await recordTransfer();
  await expect(page.getByRole('alert').filter({ hasText: 'No account is set up to receive bank transfers yet.' })).toBeVisible();
  if (manual.length > 0) await page.unroute('**/api/admin/payments/bookings/*/inbound-payments');
  await page.getByRole('link', { name: 'Set up bank transfers' }).click();
  await expect(page).toHaveURL(/\/admin\/gateways\/connect\/manual$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Bank details' })).toBeVisible();
  await expect(page.getByTestId('bank-saved')).toContainText('Not set');
  await audit(page);

  // From here on an account exists: whatever happens, it is paused again at the end (see `finally`).
  let accountId: string | null = null;
  try {
    // The account first: it cannot pass its test without bank details.
    await page.getByLabel('Account name').fill(`E2E bank transfer ${run}`);
    // Task 20.2: a bank transfer is not a "test account" at a provider, and has no notification address to copy.
    await page.getByRole('button', { name: 'Add bank transfer account' }).click();
    await confirmIfAsked(page, owner(), page.getByRole('status').filter({ hasText: 'Bank transfer account added.' }));
    await expect(page.getByRole('status').filter({ hasText: 'Bank transfer account added. Connection test: No bank transfer method is switched on with valid details.' })).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/gateways\/connect\/manual\?account=[0-9a-f-]{36}$/);
    await expect(page.getByTestId('webhook-url')).toHaveCount(0);
    await expect(page.getByText('register it with the provider')).toHaveCount(0);
    accountId = new URL(page.url()).searchParams.get('account');
    const wizardUrl = page.url();

    // Task 20.2 (criterion 9): "Can customers pay?" on the gateways page names the missing bank details, with a link back.
    await page.goto('/admin/gateways');
    const pay = page.locator('section[aria-labelledby="pay-readiness-title"]');
    const missing = pay.locator('[data-code="bank_details_missing"]');
    await expect(missing).toHaveText('Save your bank details: bank transfers cannot be offered without them.');
    await expect(missing.getByRole('link')).toHaveAttribute('href', '/admin/gateways/connect/manual');
    await audit(page);
    await page.goto(wizardUrl);
    await expect(page.getByRole('heading', { level: 2, name: 'Bank details' })).toBeVisible();

    // A wrong BSB is refused by the API on its field, and nothing is kept in the form.
    const bank = page.getByTestId('bank-details');
    await bank.getByLabel('Account holder name').fill('Tabiso Run Test');
    await bank.getByLabel('BSB').fill('12-345');
    await bank.getByLabel('Account number').fill(ACCOUNT_NUMBER);
    await page.getByRole('button', { name: 'Save bank details' }).click();
    const errors = page.getByTestId('bank-errors');
    await confirmIfAsked(page, owner(), errors);
    await expect(errors).toContainText('Enter the BSB as six digits, such as 123-456.');
    await expect(errors).toBeFocused();
    await expect(errors.getByRole('link')).toHaveAttribute('href', '#bank-bsb');
    await expect(bank.getByLabel('BSB')).toHaveAttribute('aria-invalid', 'true');
    await expect(bank.getByLabel('Account number')).toHaveValue('');
    await audit(page);

    // The real (test) details: saved, shown masked, the connection test runs again and passes.
    await bank.getByLabel('Account holder name').fill('Tabiso Run Test');
    await bank.getByLabel('BSB').fill('000-000');
    await bank.getByLabel('Account number').fill(ACCOUNT_NUMBER);
    await bank.getByLabel('PayID type').selectOption('email');
    await bank.getByLabel('PayID', { exact: true }).fill(PAYID);
    await page.getByRole('button', { name: 'Save bank details' }).click();
    const saved = page.getByTestId('bank-messages').getByRole('status');
    await confirmIfAsked(page, owner(), saved);
    await expect(saved).toHaveText('Bank details saved. Connection test: Passed.');
    const shown = page.getByTestId('bank-saved');
    await expect(shown).toContainText('Tabiso Run Test');
    await expect(shown).toContainText('•••-000');
    await expect(shown).toContainText('•••••678');
    await expect(shown).toContainText('p•••@example.test');
    await expect(shown.locator('div').filter({ hasText: 'Offered to customers' }).locator('dd')).toHaveText('Yes');
    for (const v of [ACCOUNT_NUMBER, PAYID]) expect(await page.content()).not.toContain(v);
    expect(page.url()).not.toContain(ACCOUNT_NUMBER);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toContain(ACCOUNT_NUMBER);
    await expect(page.locator('[data-step="connection_tested"]')).toContainText('Done');
    await audit(page);

    await page.getByRole('button', { name: 'Activate in test mode' }).click();
    await confirmIfAsked(page, owner(), page.getByRole('status').filter({ hasText: 'Account active in test mode.' }));
    await expect(page.getByRole('status').filter({ hasText: 'Account active in test mode.' })).toBeVisible();

    // Back on the booking: the transfer is recorded, and recording it again changes nothing.
    await page.goto(bookingUrl);
    await recordTransfer();
    await expect(page.getByRole('status').filter({ hasText: 'Transfer recorded.' })).toBeVisible();
    const transfers = page.locator('section[aria-labelledby="booking-transfers-title"] li').filter({ hasText: `statement ID ${statementId}` });
    await expect(transfers).toHaveCount(1);
    await expect(transfers).toContainText('500.00, recorded');
    await recordTransfer();
    await expect(page.getByRole('status').filter({ hasText: 'This transfer was already recorded. Nothing changed.' })).toBeVisible();
    await expect(transfers).toHaveCount(1);
    await expect(page.getByTestId('set-up-bank-transfers')).toHaveCount(0);
  } finally {
    // Leave no bank transfer offered to the other suites (checkout.spec.ts expects none): the account is paused again,
    // confirming the coverage loss. Runs even when a step above failed.
    if (accountId) {
      const paused = await page.evaluate(async (account) => {
        const go = (path: string, init: RequestInit = {}) => fetch(`/api${path}`, { credentials: 'same-origin', ...init, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-MT-CSRF': '1' } });
        const { version, status } = (await (await go(`/admin/payments/provider-accounts/${account}/setup`)).json()) as { version: number; status: string };
        if (status !== 'active') return { status: 200, code: 'not_active' };
        const r = await go(`/admin/payments/provider-accounts/${account}/status`, { method: 'POST', body: JSON.stringify({ version, status: 'paused', confirmCoverageLoss: true }) });
        return { status: r.status, code: ((await r.json()) as { code?: string }).code };
      }, accountId);
      expect(paused.status, paused.code).toBe(200);
    }
  }
});
