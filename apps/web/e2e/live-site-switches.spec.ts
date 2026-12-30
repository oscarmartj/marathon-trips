import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 23.7: the panel says which switches a live site needs while they are off. This turns customer sign-in off and on
// through the panel and puts back whatever it found (the specs run one at a time).

const staff = JSON.parse(process.env.E2E_STAFF_2370 ?? '{}') as { email: string; password: string; secret: string };
const KEY = 'auth.customer_sign_in';

async function signIn(page: Page): Promise<void> {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(new TOTP({ secret: Secret.fromBase32(staff.secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** Opens a page and waits for the answer the notice is drawn from, so "not there" is never just "not there yet". */
async function open(page: Page, path: string): Promise<void> {
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/admin/flags/needed-for-live'));
  await page.goto(path);
  expect((await answered).status()).toBe(200);
}

test('the panel says a live site needs customer sign-in until it is switched on', async ({ page }) => {
  await signIn(page);
  await open(page, '/admin/flags');
  const state = page.getByTestId(`flag-state-${KEY}`);
  const toggle = page.getByRole('row', { name: /auth\.customer_sign_in/ }).getByRole('button');
  const notice = page.getByRole('region', { name: 'Switches a live site needs' });
  await expect(state).toHaveText(/^(On|Off)$/);
  const wasOn = (await state.textContent()) === 'On';
  try {
    if (wasOn) await toggle.click();
    await expect(notice).toContainText(KEY);

    await open(page, '/admin');
    await expect(notice).toContainText(KEY);
    // Only the notice's own findings: the rest of the start page has its own checks.
    const own = (await auditPage(page)).filter((f) => /Open the switches|Switches a live site|live-site/.test(f.detail));
    expect(own).toEqual([]);
    await notice.getByRole('link', { name: 'Open the switches' }).click();
    await expect(page).toHaveURL(/\/admin\/flags$/);

    await toggle.click();
    await expect(state).toHaveText('On');
    await expect(notice).toHaveCount(0);
    await open(page, '/admin');
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await expect(notice).toHaveCount(0);
  } finally {
    await page.goto('/admin/flags');
    await expect(state).toHaveText(/^(On|Off)$/);
    if (((await state.textContent()) === 'On') !== wasOn) {
      await toggle.click();
      await expect(state).toHaveText(wasOn ? 'On' : 'Off');
    }
  }
});
