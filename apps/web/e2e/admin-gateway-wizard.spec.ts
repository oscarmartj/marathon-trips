import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 13.1b: the gateway setup assistant. With the payment simulator: add a test account, see its webhook address once,
// see the signed-event step wait, block on a bad signature and pass on a good one, test the connection, activate, and read
// why it cannot take real money, with no control that could switch it. And a failure: a live-looking Stripe key is
// refused on its field, with the warning, and the value is neither shown nor kept.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (slot = 36): Staff => JSON.parse(process.env[`E2E_STAFF_${slot}`] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const apiDir = join(__dirname, '..', '..', 'api');

/** Sends one simulator webhook event to the account behind `address` (apps/api/scripts/e2e-simulator-event.ts). */
const sendEvent = (address: string, bad = false): number =>
  (JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-simulator-event.ts', address, ...(bad ? ['--bad-signature'] : [])], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { status: number }).status;

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

const step = (page: Page, id: string) => page.locator(`[data-step="${id}"]`);

/** The owner's second factor is made ten minutes old, so the next credential action asks for a fresh code. */
const staleStepUp = (email: string) =>
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stale-step-up.ts', email], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

/** Machine-checkable WCAG 2.2 AA (task 8.3). The panel frame has no header or footer landmark on any admin page; that is
 * the frame's, not the assistant's, so only those two findings are set aside. */
async function audit(page: Page) {
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
}

test('admin_sets_up_a_simulator_account_with_the_assistant', async ({ page }) => {
  await signIn(page, owner());
  await page.goto('/admin/gateways');
  await page.getByRole('link', { name: 'Set up a gateway step by step' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Set up a payment gateway' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Gateways installed in the code' })).toBeVisible();
  await audit(page);
  await page.getByRole('link', { name: 'Set up Payment simulator (test only)' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Gateway setup' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What you still need to do at the provider' })).toBeVisible();

  const name = `E2E wizard ${Date.now().toString(36)}`;
  await page.getByLabel('Account name').fill(name);
  await page.getByRole('button', { name: 'Add test account' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Test account added. Connection test: Passed.' })).toBeVisible();
  const url = page.getByTestId('webhook-url');
  await expect(url).toContainText(/\/payments\/webhooks\/[A-Za-z0-9_-]{43}/);
  const address = ((await url.textContent()) ?? '').trim();
  await expect(page).toHaveURL(/\/admin\/gateways\/connect\/simulator\?account=[0-9a-f-]{36}$/);

  // The stepper: an ordered list, state in words, one current step.
  // Task 20.2: two steps after activation, "Offered to customers" and "Test payment received" (8 before).
  await expect(page.locator('ol[data-testid="setup-steps"] > li')).toHaveCount(10);
  await expect(page.locator('[aria-current="step"]')).toHaveCount(1);
  await expect(step(page, 'credentials_saved')).toContainText('Not needed');
  await expect(step(page, 'connection_tested')).toContainText('Done');
  await expect(step(page, 'signed_event_received')).toContainText('Waiting');
  await expect(step(page, 'live_eligible')).toContainText('Blocked');
  await expect(step(page, 'live')).toContainText('Blocked');
  // Task 20.2: born paused and, made in the panel, with no payment rule: nothing is offered, and nothing to pay with yet.
  await expect(step(page, 'offered_to_customers')).toContainText('Activate the account first.');
  await expect(step(page, 'test_payment_succeeded')).toContainText('Offer the account to customers first.');

  // Shown once: gone after a reload, never fetched again.
  await page.reload();
  await expect(page.getByTestId('webhook-url')).toHaveCount(0);
  await expect(page.getByText(address)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Where this account stands' })).toBeVisible();

  // A delivery signed with the wrong secret never counts and blocks the step; a good one passes it.
  expect(sendEvent(address, true)).toBe(400);
  await page.reload();
  await expect(step(page, 'signed_event_received')).toContainText('Blocked');
  await expect(step(page, 'signed_event_received')).toContainText('bad signature');
  expect(sendEvent(address)).toBe(200);
  await page.reload();
  await expect(step(page, 'signed_event_received')).toContainText('Done');

  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Connection test: Passed.' })).toBeVisible();
  // A refused activation shows its real reason, not "someone else changed this" (the API's answer, replayed here).
  await page.route('**/api/admin/payments/provider-accounts/*/status', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'connection_test_required', message: 'Run a connection test' }) }));
  await page.getByRole('button', { name: 'Activate in test mode' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Run a connection test that passes with the current details first.' })).toBeVisible();
  await expect(page.getByText('Someone else changed this account')).toHaveCount(0);
  await page.unroute('**/api/admin/payments/provider-accounts/*/status');
  await page.getByRole('button', { name: 'Activate in test mode' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Account active in test mode.' })).toBeVisible();
  await expect(step(page, 'active_test_mode')).toContainText('Done');

  // Task 20.2 (criteria 5 and 6): activated, it is still not offered to customers until the explicit, recorded "Offer"
  // step; then the test payment is explained (the panel makes no booking), and waits for a real one.
  const offer = page.getByTestId('offer-section');
  await expect(offer).toHaveAttribute('data-point', 'offer');
  await expect(step(page, 'offered_to_customers')).toContainText('Not offered yet');
  await expect(page.getByTestId('test-payment-section')).toHaveCount(0);
  await offer.getByRole('button', { name: 'Offer Card, Apple Pay and Google Pay to customers' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Customers are now offered Card, Apple Pay and Google Pay through this account, in test mode.' })).toBeVisible();
  await expect(step(page, 'offered_to_customers')).toContainText('Done');
  await expect(offer).toHaveAttribute('data-point', 'offered');
  await expect(step(page, 'test_payment_succeeded')).toContainText('Waiting');
  const testPayment = page.getByTestId('test-payment-section');
  await expect(testPayment).toContainText('The panel does not make bookings or customers for you');
  await expect(testPayment).toContainText('only a real test payment does');
  await audit(page);

  // Why not real money: the reasons and nothing to press.
  const live = page.getByTestId('live-blockers');
  await expect(live.getByRole('heading', { name: "Why this account can't take real payments yet" })).toBeVisible();
  await expect(live).toContainText('Real-money mode is not built yet');
  await expect(live).toContainText('This gateway is for testing only.');
  await expect(page.getByRole('main').getByRole('button', { name: /live|real money|production/i })).toHaveCount(0);
  await expect(page.getByRole('main').getByLabel(/mode/i)).toHaveCount(0);

  // The methods table says what we cannot see.
  await expect(page.getByRole('table', { name: 'Payment methods of this gateway and their state' })).toBeVisible();

  await audit(page);
  // Keyboard: from the account picker, Tab reaches the assistant's buttons, and each stop shows a focus outline.
  await page.locator('#setup-account').focus();
  const reached = new Set<string>();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? { tag: el.tagName, name: (el.textContent ?? '').trim(), outline: getComputedStyle(el).outlineStyle } : null;
    });
    if (!f || f.tag === 'BODY') break;
    expect(f.outline, `${f.tag} "${f.name}" shows its focus`).not.toBe('none');
    if (f.tag === 'BUTTON') reached.add(f.name);
  }
  expect([...reached]).toEqual(expect.arrayContaining(['Make a new notification address', 'Test connection']));

  // Lost the address: a new one needs a fresh authenticator code. Cancelled, nothing changes and the page says why.
  staleStepUp(owner().email);
  await page.getByRole('button', { name: 'Make a new notification address' }).click();
  // Asked first (task 19.1): the old address stops working at once. The authenticator code is still asked after.
  await page.getByRole('dialog', { name: 'Make a new notification address?' }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'It was not confirmed, so nothing changed.' })).toBeVisible();
  await expect(page.getByTestId('webhook-url')).toHaveCount(0);
  // Confirmed: the new address is shown once, differs from the old one, and is gone after a reload.
  await page.getByRole('button', { name: 'Make a new notification address' }).click();
  await page.getByRole('dialog', { name: 'Make a new notification address?' }).getByRole('button', { name: 'Confirm' }).click();
  await page.getByLabel('Authenticator code').fill(code(owner().secret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  const fresh = page.getByTestId('webhook-url');
  await expect(fresh).toContainText(/\/payments\/webhooks\/[A-Za-z0-9_-]{43}/);
  const second = ((await fresh.textContent()) ?? '').trim();
  expect(second).not.toBe(address);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Where this account stands' })).toBeVisible();
  await expect(page.getByTestId('webhook-url')).toHaveCount(0);
  await expect(page.getByText(second)).toHaveCount(0);

  // Leave nothing active for the other suites: pause it again (confirming a coverage loss if this was the last card account).
  const id = new URL(page.url()).searchParams.get('account')!;
  const paused = await page.evaluate(async (account) => {
    const call = (path: string, init: RequestInit = {}) => fetch(`/api${path}`, { credentials: 'same-origin', ...init, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-MT-CSRF': '1' } });
    const { version } = (await (await call(`/admin/payments/provider-accounts/${account}/setup`)).json()) as { version: number };
    const r = await call(`/admin/payments/provider-accounts/${account}/status`, { method: 'POST', body: JSON.stringify({ version, status: 'paused', confirmCoverageLoss: true }) });
    return { status: r.status, code: ((await r.json()) as { code?: string }).code };
  }, id);
  expect(paused.status, paused.code).toBe(200);
});

test('a_live_looking_stripe_key_is_refused_on_its_field_and_never_shown', async ({ page }) => {
  await signIn(page, owner(37));
  await page.goto('/admin/gateways/connect/stripe');
  await expect(page.getByRole('heading', { level: 1, name: 'Gateway setup' })).toBeVisible();
  // Events to subscribe to, disputes included, folded under "Technical details" (task 20.2); steps without a documented
  // link are plain text.
  const notices = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'Payment notifications' }) });
  await expect(notices.getByTestId('webhook-events')).toBeHidden();
  await notices.locator('summary', { hasText: 'Technical details' }).click();
  await expect(notices.getByTestId('webhook-events')).toBeVisible();
  await expect(notices.getByTestId('webhook-events')).toContainText('charge.dispute.');
  // The view with no account chosen.
  await audit(page);

  const key = ['sk', 'live', 'x'.repeat(24)].join('_');
  const name = `E2E live-looking ${Date.now().toString(36)}`;
  await page.getByLabel('Account name').fill(name);
  const field = page.locator('#create-secretKey');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await field.fill(key);
  await page.getByRole('button', { name: 'Add test account' }).click();

  const errors = page.getByTestId('create-errors');
  await expect(errors).toBeVisible();
  await expect(errors).toContainText('looks like a live (real-money) key');
  await expect(errors).toBeFocused();
  await expect(errors.getByRole('link')).toHaveAttribute('href', '#create-secretKey');
  // The form with its error summary.
  await audit(page);
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveValue('');
  expect(await page.content()).not.toContain(key);
  expect(page.url()).not.toContain('live');
  // Nothing was created.
  await page.reload();
  await expect(page.locator('#setup-account option', { hasText: name })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toContain('sk_');
});
