import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage, auditReflow } from './a11y-audit';

// Task 23.10: what a form does when the browser submits it by itself, before the page's scripts have loaded or without
// them. The address stays as it was, no request carries a field in its address, and the person reads what happened.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (slot: string): Staff => JSON.parse(process.env[slot] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const api = (...args: string[]) =>
  execFileSync('pnpm', ['exec', 'tsx', ...args], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

const PHRASE = 'plum-otter-lantern-42';
const MESSAGES = {
  'en-AU': { title: "This page wasn't ready yet", link: 'Open the page again' },
  'es-ES': { title: 'Esta página aún no estaba lista', link: 'Volver a abrir la página' },
};

test.use({ actionTimeout: 15_000 });

/** Every way a value may be written in an address. */
const spellings = (value: string) => [value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)];

/**
 * Presses the form's own button and checks what the browser did. `values` are what was typed. `start` is where the page is
 * read again after the link, and by default the form's button is there once more.
 */
async function submitAndCheck(page: Page, button: string, values: string[], opts: { lang?: keyof typeof MESSAGES; back?: () => Promise<void> } = {}) {
  const { title, link } = MESSAGES[opts.lang ?? 'en-AU'];
  const before = page.url();
  const asked: Array<{ method: string; url: string; referer: string; document: boolean }> = [];
  page.on('request', (r) => asked.push({ method: r.method(), url: r.url(), referer: r.headers()['referer'] ?? '', document: r.isNavigationRequest() }));
  const answered = page.waitForResponse((r) => r.request().isNavigationRequest());
  await page.getByRole('button', { name: button, exact: true }).click();
  const res = await answered;
  await page.waitForLoadState('load');

  expect(page.url()).toBe(before);
  for (const value of values) {
    for (const s of spellings(value)) {
      expect(asked.filter((r) => r.url.includes(s) || r.referer.includes(s))).toEqual([]);
    }
  }
  expect(asked.filter((r) => r.document).map((r) => [r.method, r.url])).toEqual([['POST', before]]);
  expect(res.status()).toBe(405);
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(res.headers()['content-security-policy']).toContain("script-src 'none'");
  expect(res.headers()['x-frame-options']).toBe('DENY');

  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  const html = await page.content();
  for (const value of values) expect(html).not.toContain(value);
  expect(await auditPage(page, opts.lang ?? 'en-AU', 'main')).toEqual([]);

  // The way back is a plain link to the same page, and works from the keyboard.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: link })).toBeFocused();
  const again = page.waitForRequest((r) => r.isNavigationRequest());
  await page.keyboard.press('Enter');
  expect((await again).method()).toBe('GET');
  if (opts.back) await opts.back();
  else await expect(page.getByRole('button', { name: button, exact: true })).toBeVisible();
  expect(page.url()).toBe(before);
}

/** The page's script no longer hears the form, as before it has loaded: the browser does what the HTML says. */
const detachScripts = (page: Page) => page.evaluate(() => window.addEventListener('submit', (e) => e.stopImmediatePropagation(), { capture: true }));

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// The two ways the scripts can be missing: turned off, or on their way and never arriving.
const WITHOUT: Array<[string, BrowserContextOptions, boolean]> = [
  ['JavaScript off', { javaScriptEnabled: false }, false],
  ['script files that never arrive', {}, true],
];
async function open(browser: Browser, options: BrowserContextOptions, block: boolean, path: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: 'http://localhost:3000', ...options });
  if (block) await context.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(path);
  return page;
}

for (const [how, options, block] of WITHOUT) {
  test(`staff sign-in with ${how}`, async ({ browser }) => {
    const page = await open(browser, options, block, '/admin/sign-in');
    await page.getByLabel('Email').fill('runner+staff@example.test');
    await page.getByLabel('Password').fill(PHRASE);
    await submitAndCheck(page, 'Continue', ['runner+staff@example.test', PHRASE]);
    await page.context().close();
  });

  test(`customer sign-in with ${how}`, async ({ browser }) => {
    const page = await open(browser, options, block, '/account/sign-in');
    await page.getByLabel('Email', { exact: true }).fill('runner+customer@example.test');
    await submitAndCheck(page, 'Email me a sign-in link', ['runner+customer@example.test']);
    await page.context().close();
  });
}

test('the explanation is in the language of the page', async ({ browser }) => {
  const page = await open(browser, { javaScriptEnabled: false }, false, '/es-ES/account/sign-in');
  await page.locator('#email').fill('runner+es@example.test');
  const button = (await page.locator('form button[type="submit"]').first().textContent())!.trim();
  await submitAndCheck(page, button, ['runner+es@example.test'], { lang: 'es-ES' });
  await page.context().close();
});

test('the explanation reads on a narrow screen', async ({ browser }) => {
  const page = await open(browser, {}, true, '/account/sign-in');
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(MESSAGES['en-AU'].title);
  expect(await auditReflow(page)).toEqual([]);
  await page.context().close();
});

// The forms below are drawn by the scripts after an action, so they exist only once those have run. The script is then
// taken away from the form and the person presses its button.
test('the second step of staff sign-in', async ({ page }) => {
  const s = staff('E2E_STAFF_2310');
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill('135790');
  await detachScripts(page);
  await submitAndCheck(page, 'Sign in', ['135790'], { back: () => expect(page.getByLabel('Password')).toBeVisible() });
});

test('staff set-up, and a password reset, which is the same page', async ({ page }) => {
  test.setTimeout(120_000);
  const email = `e2e-forms-${Date.now().toString(36)}@example.test`;
  for (const command of ['staff:create', 'staff:reset']) {
    const link = /https?:\/\/\S+#\S+/.exec(api('src/cli.ts', command, '--email', email))![0];
    const { pathname, hash } = new URL(link);
    await page.goto('about:blank');
    await page.goto(`${pathname}${hash}`);
    await page.getByRole('button', { name: 'Start set-up' }).click();
    await page.getByLabel('Password (at least 12 characters)').fill(PHRASE);
    await page.getByLabel('Code from the app').fill('246801');
    await detachScripts(page);
    // The one-time link was taken out of the address when the page opened, so the page asks for it again.
    await submitAndCheck(page, 'Finish set-up', [PHRASE, '246801', hash.replace(/^#(token=)?/, '')], { back: () => expect(page.getByText('This set-up link is missing, used or expired.')).toBeVisible() });
  }
});

test('confirming it is you, for staff', async ({ page }) => {
  const s = staff('E2E_STAFF_2311');
  await signIn(page, s);
  api('scripts/e2e-stale-step-up.ts', s.email);
  await page.goto('/admin/content/redirects');
  const form = page.getByRole('region', { name: 'Add' });
  await form.getByLabel(/^Old address/).fill(`/e2e-forms-${Date.now().toString(36)}`);
  await form.getByLabel(/^New address/).fill('https://elsewhere.example/partner');
  await form.getByRole('button').click();
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  await page.getByLabel('Authenticator code').fill('975310');
  await detachScripts(page);
  await submitAndCheck(page, 'Confirm', ['975310'], { back: () => expect(page.getByRole('heading', { level: 1 })).toBeVisible() });
});

test('confirming it is you, for customers', async ({ page }) => {
  const c = JSON.parse(api('scripts/e2e-customer.ts')) as { token: string; email: string };
  await page.goto(`/account/sign-in/verify#token=${c.token}`);
  await page.getByRole('button', { name: `Continue as ${c.email}` }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.goto('/account/security');
  await page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('Code from the email').fill('864209');
  await detachScripts(page);
  await submitAndCheck(page, 'Confirm', ['864209'], { back: () => expect(page.getByRole('button', { name: 'Turn on two-step verification' })).toBeVisible() });
});

test('the credentials of a payment gateway', async ({ page }) => {
  await signIn(page, staff('E2E_STAFF_2312'));
  await page.goto('/admin/gateways');
  await page.getByLabel('Gateway', { exact: true }).selectOption('stripe');
  await page.getByLabel('Account name').fill('Forms before scripts');
  const fields = page.locator('form').filter({ has: page.getByLabel('Account name') }).locator('input[type="password"]');
  await expect(fields.first()).toBeVisible();
  const values: string[] = [];
  for (const [i, field] of (await fields.all()).entries()) {
    values.push(`made-up-value-${i}-${PHRASE}`);
    await field.fill(values[i]!);
  }
  await detachScripts(page);
  await submitAndCheck(page, 'Add account', ['Forms before scripts', ...values]);
  // Nothing was made of it.
  await expect(page.locator('[data-testid^="account-"]').filter({ hasText: 'Forms before scripts' })).toHaveCount(0);
});
