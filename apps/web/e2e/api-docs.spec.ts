import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 18.1: the API documentation. Kept to two short tests (the e2e job is close to its time limit); the access rules
// and the documents themselves are covered by the API's tests (test/platform/api-docs.test.ts).

interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_181 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const apiDir = join(__dirname, '..', '..', 'api');

/** Records every Content-Security-Policy violation, from before the first script of the page runs. */
async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

/** Every request the page makes to another origin. */
function watchOrigins(page: Page): string[] {
  const foreign: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol !== 'data:' && u.protocol !== 'blob:' && u.origin !== 'http://localhost:3000') foreign.push(r.url());
  });
  return foreign;
}

test('public_api_docs_render_from_our_origin_without_csp_violations', async ({ page }) => {
  const violations = await watchCsp(page);
  const foreign = watchOrigins(page);
  await page.goto('/docs/api');
  await expect(page.getByRole('heading', { level: 1, name: 'Tabiso Run API' })).toBeVisible();
  await expect(page.locator('.swagger-ui .opblock-tag').first()).toBeVisible();
  // Open an operation whose body is a shared schema ($ref), so the schema renderer runs too.
  await page.locator('.swagger-ui .opblock-tag[data-tag="catalogue"]').click();
  const op = page.locator('.swagger-ui .opblock-post').filter({ has: page.locator('[data-path="/admin/catalogue/races"]') }).first();
  await op.locator('.opblock-summary-control').click();
  await expect(op.getByText('Request body')).toBeVisible();
  // Swagger UI's styles and ours arrived with it (loaded on demand, from our origin).
  await expect(op.locator('.opblock-summary-method')).toHaveCSS('background-color', 'rgb(31, 107, 58)');
  expect(await violations()).toEqual([]);
  expect(foreign).toEqual([]);
  // Our own page passes the audit; Swagger UI's own markup is judged apart (its findings are listed in docs/done/18.1.md).
  const all = await auditPage(page);
  await page.evaluate(() => document.querySelector('.api-docs__swagger')?.replaceChildren());
  const ours = await auditPage(page);
  expect(ours).toEqual([]);
  test.info().annotations.push({ type: 'swagger-ui findings', description: JSON.stringify(all.filter((f) => !ours.some((o) => o.detail === f.detail))) });
});

test('full_api_docs_only_for_staff_with_the_permission', async ({ page, request, browser }) => {
  // Anonymous: the full document is refused; the public one is served without being stored, through the web proxy.
  expect((await request.get('/admin/api-docs/openapi.json')).status()).toBe(401);
  const pub = await request.get('/docs/api/openapi.json');
  expect(pub.status()).toBe(200);
  expect(pub.headers()['cache-control']).toBe('no-store');

  // A signed-in customer: refused too.
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' })) as { email: string; token: string };
  const customer = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const cpage = await customer.newPage();
  await cpage.goto(`/account/sign-in/verify#token=${token}`);
  await cpage.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(cpage).toHaveURL(/\/account$/);
  // The footer links to the public documentation while docs.public_api is on (a page rendered per request, so the
  // link does not depend on when an incrementally generated page was last built).
  await expect(cpage.getByRole('contentinfo').getByRole('link', { name: 'API', exact: true })).toHaveAttribute('href', '/docs/api');
  expect((await cpage.request.get('/admin/api-docs/openapi.json')).status()).toBe(401);
  await customer.close();

  // Staff with the system monitor permission: the panel view shows the administration operations, from our origin only.
  const violations = await watchCsp(page);
  const foreign = watchOrigins(page);
  const s = owner();
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/api-docs');
  await expect(page.getByRole('heading', { level: 1, name: 'API documentation' })).toBeVisible();
  await page.locator('.swagger-ui .opblock-tag[data-tag="access"]').click();
  await expect(page.locator('.swagger-ui [data-path="/admin/staff"]').first()).toBeVisible();
  expect(await violations()).toEqual([]);
  expect(foreign).toEqual([]);
});
