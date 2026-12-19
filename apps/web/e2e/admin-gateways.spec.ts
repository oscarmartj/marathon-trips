import { expect, test, type Locator, type Page } from '@playwright/test';
import { payReadinessViewSchema } from '@mt/shared';
import { auditPage } from './a11y-audit';
import { goThroughMenu } from './admin-menu';
import { Secret, TOTP } from 'otpauth';

// Task 4.1: an owner adds a simulator account from the panel (test mode, born paused), sees its webhook address once,
// tests it, activates, pauses, retires and archives it. The API decides; the page only shows and asks.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_30 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/**
 * Pausing or retiring the last card account asks for a confirmation; other suites may have left one active. Waits for
 * either the new status or the question, answers it if asked, then for the status.
 */
async function settle(page: Page, row: Locator, status: string) {
  const proceed = page.getByRole('button', { name: 'Go ahead anyway' });
  await expect(row.getByRole('cell', { name: status, exact: true }).or(proceed)).toBeVisible();
  if (await proceed.isVisible()) await proceed.click();
  await expect(row.getByRole('cell', { name: status, exact: true })).toBeVisible();
}

test('admin_creates_pauses_retires_and_archives_a_gateway_account', async ({ page }) => {
  await signIn(page, owner());
  await goThroughMenu(page, 'Money', 'Payment gateways');
  await expect(page.getByRole('heading', { level: 1, name: 'Payment gateways' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Available gateways' })).toBeVisible();

  const name = `E2E simulator ${Date.now().toString(36)}`;
  await page.getByLabel('Gateway', { exact: true }).selectOption('simulator');
  await page.getByLabel('Account name').fill(name);
  await page.getByRole('button', { name: 'Add account' }).click();
  const url = page.getByTestId('webhook-url');
  await expect(url).toContainText(/\/payments\/webhooks\/[A-Za-z0-9_-]{43}/);
  const address = (await url.textContent()) ?? '';
  // The accounts table only: since 4.2 the routing rules table also names the account.
  const row = page.locator('[data-testid^="account-"]').filter({ hasText: name });
  await expect(row.getByRole('cell', { name: 'Paused', exact: true })).toBeVisible();
  await expect(row).toContainText('Passed');

  // Task 20.2 (plan 20.2, D1 and R2): a gateway made in the panel has no routing rule, so it is not offered to customers
  // (its row says so) until the explicit "Offer" step, which adds the defaults (card, Apple Pay, Google Pay; never buy now,
  // pay later). Before 20.2 the account came with them (task 4.2).
  await expect(page.getByRole('heading', { name: 'Routing rules' })).toBeVisible();
  const rules = page.locator('[data-testid^="rule-"]').filter({ hasText: name });
  await expect(rules).toHaveCount(0);
  await expect(row.locator('[data-offer="notOffered"]')).toHaveText('Not offered to customers yet.');
  await row.getByRole('button', { name: 'Offer Card, Apple Pay and Google Pay to customers' }).click();
  await expect(page.getByRole('status').filter({ hasText: `${name}: Customers are now offered Card, Apple Pay and Google Pay through this account, in test mode.` })).toBeVisible();
  await expect(rules).toHaveCount(3);
  await expect(rules.filter({ hasText: 'Buy now, pay later' })).toHaveCount(0);
  // Paused with its rules on: the row says it is offered the moment it is activated (review of the plan, R3).
  await expect(row.locator('[data-offer="offeredWhenActivated"]')).toHaveText('Customers will be offered it as soon as you activate it.');

  // Add a rule and ask who would take a payment: the paused account is listed with its reason.
  await page.getByLabel('Account', { exact: true }).selectOption({ label: name });
  await page.getByLabel('Maximum amount (A$, optional)', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Routing rule saved.' })).toBeVisible();
  await expect(rules).toHaveCount(4);
  await expect(rules.filter({ hasText: 'A$100.00' })).toHaveCount(1);
  await page.getByLabel('Amount (A$, optional)', { exact: true }).fill('50');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.getByRole('listitem').filter({ hasText: `Card · ${name}: account is not active` }).first()).toBeVisible();

  // Shown once: gone after a reload.
  await page.reload();
  await expect(page.getByTestId('webhook-url')).toHaveCount(0);
  await expect(page.getByText(address, { exact: false })).toHaveCount(0);

  await row.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('status').filter({ hasText: `${name}: Passed` })).toBeVisible();
  await row.getByRole('button', { name: 'Activate' }).click();
  await settle(page, row, 'Active');
  await row.getByRole('button', { name: 'Pause' }).click();
  await settle(page, row, 'Paused');
  await row.getByRole('button', { name: 'Retire' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await settle(page, row, 'Retired');
  await row.getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await settle(page, row, 'Archived');
  await expect(row.getByRole('button', { name: 'Archive' })).toHaveCount(0);

  // Task 20.2: "Can customers pay?" on this page, with no gateway account (replayed) and with this database's answer.
  await canCustomersPayWithNoAccount(page);
});

/**
 * Task 20.2 (criterion 9): "Can customers pay?" with no gateway account. The shared e2e database always holds the
 * simulator accounts of other suites, so this one case replays the API's answer, checked against the shared schema; the
 * real states are covered by apps/api/test/modules/payments/pay-readiness.test.ts and the other suites. Called from the
 * signed-in test above: one sign-in per authenticator code.
 */
async function canCustomersPayWithNoAccount(page: Page) {
  const none = payReadinessViewSchema.parse({
    currency: 'AUD', environmentMode: 'test', allAccountsTest: true, salesCountries: ['AU'], uncoveredCountries: ['AU'], ways: [],
    missing: [{ code: 'no_gateway_account' }], verdict: 'nobody',
  });
  await page.route('**/api/admin/payments/pay-readiness', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(none) }));
  await page.goto('/admin/gateways');
  const pay = page.locator('section[aria-labelledby="pay-readiness-title"]');
  await expect(pay.getByRole('heading', { level: 2, name: 'Can customers pay?' })).toBeVisible();
  await expect(pay).toContainText('Customers cannot pay yet.');
  await expect(pay.locator('[data-code="no_gateway_account"]').getByRole('link')).toHaveAttribute('href', '/admin/gateways/connect');
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The real answer of this database: the same schema, and never more than test mode.
  await page.unroute('**/api/admin/payments/pay-readiness');
  const real = await page.evaluate(async () => (await fetch('/api/admin/payments/pay-readiness', { credentials: 'same-origin', headers: { Accept: 'application/json' } })).json());
  const view = payReadinessViewSchema.parse(real);
  expect(view.verdict).not.toBe('real');
  await page.reload();
  if (view.verdict === 'test_only') await expect(pay).toContainText('in test mode only: no real money is taken');
}
