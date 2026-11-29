import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

// Task 10.3: a customer turns two-step verification on, signs in on a second device with the link and a code, signs
// that device out from the first, and a staff member sees their own sessions. No mailbox is read: test-only scripts
// make the sign-in links and set a known emailed code (they refuse to run outside test and ci).

interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_32 ?? '{}') as Staff;
const apiDir = join(__dirname, '..', '..', 'api');
const script = (name: string, args: string[] = []) =>
  JSON.parse(execFileSync('pnpm', ['exec', 'tsx', `scripts/${name}.ts`, ...args], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as Record<string, string>;

/** TOTP codes that the API has not seen yet: each one is for a later time step than the last (the API refuses reuse). */
function codes(secret: string) {
  const totp = new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' });
  let last = -1;
  return async (): Promise<string> => {
    let now = Math.floor(Date.now() / 30_000);
    // The API accepts the current step and the next one.
    while (last + 1 > now + 1) {
      await new Promise((r) => setTimeout(r, 1000));
      now = Math.floor(Date.now() / 30_000);
    }
    const step = Math.max(now, last + 1);
    last = step;
    return totp.generate({ timestamp: step * 30_000 });
  };
}

async function openLink(browser: Browser, email?: string): Promise<{ page: Page; email: string }> {
  const r = script('e2e-customer', email ? ['--email', email] : []);
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const page = await context.newPage();
  await page.goto(`/account/sign-in/verify#token=${r.token}`);
  await page.getByRole('button', { name: `Continue as ${r.email}` }).click();
  return { page, email: r.email! };
}

async function emailStepUp(page: Page, email: string) {
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText("We've sent a code to your email.")).toBeVisible();
  await page.getByLabel('Code from the email').fill(script('e2e-step-up-code', ['--email', email]).code!);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
}

test('a customer turns on two-step verification, signs in with it, and signs another device out', async ({ browser }) => {
  // Three authenticator codes, each for a later 30-second step than the last: the third may wait for the clock.
  test.setTimeout(120_000);
  const first = await openLink(browser);
  await expect(first.page).toHaveURL(/\/account$/);
  await first.page.getByRole('link', { name: 'Security and sign-in' }).click();
  await first.page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await emailStepUp(first.page, first.email);
  const secret = (await first.page.locator('code.secret').textContent())!.trim();
  const next = codes(secret);
  await first.page.getByLabel('6-digit code from the app').fill(await next());
  await first.page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(first.page.getByRole('heading', { name: 'Your recovery codes' })).toBeVisible();
  await expect(first.page.locator('ul.codes li')).toHaveCount(10);
  await first.page.getByRole('button', { name: "I've saved these codes" }).click();
  await expect(first.page.getByText('Two-step verification is on.')).toBeVisible();

  // A second device: the link alone is not enough.
  const second = await openLink(browser, first.email);
  await expect(second.page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  await second.page.getByLabel('6-digit code').fill(await next());
  await second.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(second.page).toHaveURL(/\/account$/);

  // Back on the first: sign the other device out, confirming with the authenticator.
  await first.page.reload();
  await expect(first.page.getByText('This device')).toBeVisible();
  await first.page.getByRole('button', { name: 'Sign out of all other devices' }).click();
  await first.page.getByLabel('6-digit code').fill(await next());
  await first.page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(first.page.getByText('Other devices signed out: 1.')).toBeVisible();
  await second.page.goto('/account/security');
  await expect(second.page.getByRole('link', { name: 'Sign in to manage your security settings.' })).toBeVisible();
});

test('with two-step verification on, the privacy page asks for the code before the download and before deleting the account', async ({ browser }) => {
  test.setTimeout(120_000);
  const c = await openLink(browser);
  await expect(c.page).toHaveURL(/\/account$/); // signed in before leaving the page
  await c.page.goto('/account/security');
  await c.page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await emailStepUp(c.page, c.email);
  const next = codes((await c.page.locator('code.secret').textContent())!.trim());
  await c.page.getByLabel('6-digit code from the app').fill(await next());
  await c.page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await c.page.getByRole('button', { name: "I've saved these codes" }).click();

  // The download: refused for want of a fresh code, the page asks for it, runs the download again and saves the file.
  await c.page.goto('/account/privacy');
  await c.page.getByRole('button', { name: 'Download my data' }).click();
  await expect(c.page.getByRole('heading', { name: "Confirm it's you" })).toBeFocused();
  await c.page.getByLabel('6-digit code').fill(await next());
  const download = c.page.waitForEvent('download');
  await c.page.getByRole('button', { name: 'Confirm', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/data-\d{4}-\d{2}-\d{2}\.json$/);

  // The deletion goes through the same step-up once the last check is old.
  script('e2e-step-up-code', ['--email', c.email, '--age-step-ups']);
  await c.page.getByLabel('I understand that this deletes my sign-in account and cannot be undone').check();
  await c.page.getByRole('button', { name: 'Delete my sign-in account' }).click();
  await c.page.getByLabel('6-digit code').fill(await next());
  await c.page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(c.page.getByText('Your sign-in account has been deleted.')).toBeVisible();
});

test('a staff member sees their own sessions in the panel', async ({ page }) => {
  const s = owner();
  const totp = codes(s.secret);
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(await totp());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/account');
  await expect(page.getByRole('heading', { name: 'Your sessions', level: 1 })).toBeVisible();
  await expect(page.getByText('This session')).toBeVisible();
});
