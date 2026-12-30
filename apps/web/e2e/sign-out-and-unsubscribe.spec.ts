import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

// Task 22.6: the screen never says "signed out" while the server says otherwise, and opening an alert unsubscribe link
// changes nothing. A refusal of the server is simulated in the browser; everything else is the real API.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_2260 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const apiDir = join(__dirname, '..', '..', 'api');
const FAILED = 'We could not sign you out. Try again.';
const REFUSALS = [502, 429, 403, 'network'] as const;
type Refusal = (typeof REFUSALS)[number] | 401;

test.use({ actionTimeout: 15_000 });

const refuse = (page: Page, url: string, how: Refusal) =>
  page.route(url, (route) => (how === 'network' ? route.abort() : route.fulfill({ status: how, contentType: 'application/json', body: '{}' })));

test('staff_sign_out_that_fails_says_so', async ({ page }) => {
  const s = owner();
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);

  const url = '**/api/auth/staff/sign-out';
  const button = page.getByRole('button', { name: 'Sign out', exact: true });
  for (const how of REFUSALS) {
    await page.goto('/admin');
    await refuse(page, url, how);
    await button.click();
    await expect(page.getByRole('alert').filter({ hasText: FAILED }), String(how)).toBeVisible();
    await expect(page, String(how)).toHaveURL(/\/admin$/);
    await expect(button).toBeEnabled();
    await page.unroute(url);
  }
  // The server accepts: the sign-in page is loaded and the panel is closed.
  await button.click();
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
  expect(await page.content()).not.toContain(s.email);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
});

test('customer_sign_out_that_fails_says_so_and_success_leaves_nothing_behind', async ({ page }) => {
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  await page.goto(`/account/sign-in/verify#token=${token}`);
  await page.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(page).toHaveURL(/\/account$/);
  const signedIn = page.getByText(`Signed in as ${email}`);
  const bookings = page.getByRole('heading', { name: 'Your bookings' });
  const button = page.getByRole('button', { name: 'Sign out', exact: true });
  await expect(signedIn).toBeVisible();

  // A session that cannot be checked is not a session that has ended: say so and keep the way out.
  const session = '**/api/auth/customer/session';
  const signedOut = page.getByText("You're not signed in.", { exact: false });
  for (const how of [429, 502, 'network'] as const) {
    await refuse(page, session, how);
    await page.reload();
    await expect(page.getByRole('alert').filter({ hasText: 'We could not check whether you are signed in.' }), String(how)).toBeVisible();
    await expect(button).toBeVisible();
    await expect(bookings).toBeVisible();
    await expect(signedOut).toHaveCount(0);
    await page.unroute(session);
  }
  // Only a clear "no session" answer shows signed out.
  await refuse(page, session, 401);
  await page.reload();
  await expect(signedOut).toBeVisible();
  await expect(button).toHaveCount(0);
  await page.unroute(session);
  await page.reload();
  await expect(signedIn).toBeVisible();

  const url = '**/api/auth/customer/sign-out';
  for (const how of REFUSALS) {
    await refuse(page, url, how);
    await button.click();
    await expect(page.getByRole('alert').filter({ hasText: FAILED }), String(how)).toBeVisible();
    await expect(signedIn).toBeVisible();
    await expect(bookings).toBeVisible();
    await page.unroute(url);
    await page.reload();
    await expect(signedIn, String(how)).toBeVisible();
  }

  const loaded = page.waitForEvent('load', { timeout: 15_000 });
  await button.click();
  await loaded;
  await expect(page.getByText("You're not signed in.", { exact: false })).toBeVisible();
  await expect(bookings).toHaveCount(0);
  expect(await page.content()).not.toContain(email);
});

test('opening_an_alert_unsubscribe_link_changes_nothing_until_the_button_is_pressed', async ({ page }) => {
  const posts: unknown[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/alerts/unsubscribe')) posts.push(r.postDataJSON());
  });
  const subscriptionId = '11111111-1111-4111-8111-111111111111';
  const token = 'a'.repeat(64);
  const link = `/alerts/unsubscribe?s=${subscriptionId}&t=${token}`;
  const button = page.getByRole('button', { name: 'Unsubscribe', exact: true });

  await page.goto(link);
  await expect(button).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(posts).toEqual([]);
  await expect(page).toHaveURL(/\/alerts\/unsubscribe$/);

  // A passing failure keeps the button: the link is no longer in the address bar to open again.
  const url = '**/api/alerts/unsubscribe';
  for (const how of [429, 502, 'network'] as const) {
    await refuse(page, url, how);
    await button.click();
    await expect(page.getByRole('alert').filter({ hasText: 'We could not unsubscribe you just now. Try again.' }), String(how)).toBeVisible();
    await expect(button).toBeEnabled();
    await page.unroute(url);
  }

  // By keyboard, against the real API: this signature is not a real one.
  posts.length = 0;
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'This unsubscribe link is not valid.' })).toBeFocused();
  expect(posts).toEqual([{ subscriptionId, token }]);

  // Accepted: the confirmation is announced and takes the focus of the button it replaces.
  await page.route(url, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"unsubscribed":true}' }));
  await page.goto(link);
  await button.click();
  await expect(page.getByRole('status').filter({ hasText: 'You are unsubscribed.' })).toBeFocused();
  await expect(button).toHaveCount(0);

  // A link cut short by a mail client: the real API refuses its shape, and no retry would help.
  await page.unroute(url);
  for (const cut of [`/alerts/unsubscribe?s=${subscriptionId}&t=${'a'.repeat(50)}`, `/alerts/unsubscribe?s=${subscriptionId.slice(0, 20)}&t=${token}`]) {
    await page.goto(cut);
    const answer = page.waitForResponse((r) => r.url().endsWith('/api/alerts/unsubscribe'), { timeout: 15_000 });
    await button.click();
    expect((await answer).status()).toBe(422);
    await expect(page.getByRole('alert').filter({ hasText: 'This unsubscribe link is not valid.' })).toBeVisible();
    await expect(button).toHaveCount(0);
  }

  // An address without the link's parts.
  await page.goto('/alerts/unsubscribe');
  await expect(page.getByRole('alert').filter({ hasText: 'This unsubscribe link is not valid.' })).toBeVisible();
});
