import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

// Task 21.5: redirects from the content manager against the real build. A page of the application is never redirected, even
// by a row stored before the API refused it, and one that leaves the site asks for a code and takes nothing with it.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
/** May read content and manage redirects, and nothing else. */
const editor = (): Staff => JSON.parse(process.env.E2E_STAFF_2150 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const script = (name: string, ...args: string[]) =>
  execFileSync('pnpm', ['exec', 'tsx', `scripts/${name}`, ...args], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

const OUTSIDE = 'https://elsewhere.example';
const VERIFY = '/account/sign-in/verify';
const run = Date.now().toString(36);
const inside = `/e2e-inside-${run}`;
const away = `/e2e-away-${run}`;

test.use({ actionTimeout: 15_000 });

test.afterAll(() => {
  for (const from of [VERIFY, inside, away]) script('e2e-legacy-redirect.ts', 'remove', from);
});

test('a redirect stored for the sign-in page before the rule does nothing, and one that leaves the site carries no secret', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);
  // Written straight to the database, and only here: the API refuses to create this row now, and the point is a row that was
  // already there when it began to.
  script('e2e-legacy-redirect.ts', 'add', VERIFY, `${OUTSIDE}/collect`);
  script('e2e-legacy-redirect.ts', 'add', inside, '/faq');
  script('e2e-legacy-redirect.ts', 'add', away, `${OUTSIDE}/landing`);
  const location = async (path: string) => (await request.get(path, { maxRedirects: 0 })).headers()['location'] ?? null;
  // The web app keeps its list for up to 30 seconds. Once the other rows work, it has read the hostile one too.
  await expect.poll(() => location(inside), { timeout: 60_000, intervals: [1_000] }).toMatch(/\/faq$/);
  expect(await location(VERIFY)).toBeNull();

  // Every address the browser asks for. (`page.route` would not see the ones a server redirect leads to.)
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));
  for (const path of [VERIFY, `${VERIFY}/`, `/es-ES${VERIFY}`, '/%61ccount/sign-in/verify', '/account/sign-in/%76erify']) {
    await page.goto(`${path}?x=1#token=not-a-real-token`);
    expect(new URL(page.url()).origin, path).toBe(new URL(baseURL!).origin);
  }
  expect(asked.length).toBeGreaterThan(5);
  expect(asked.filter((url) => url.startsWith(OUTSIDE))).toEqual([]);

  // The query string stays here, and a fragment of its own stops the browser from passing on the one it has. This is the header
  // as it leaves the server: Next.js drops an empty fragment on the way, which a test of the proxy alone does not show.
  expect(await location(`${away}?token=one-time`)).toBe(`${OUTSIDE}/landing#top`);
});

test('in the panel, a redirect to another website asks for the authenticator code first', async ({ page }) => {
  test.setTimeout(90_000);
  const staff = editor();
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(staff.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin(?!\/sign-in)/);
  script('e2e-stale-step-up.ts', staff.email);

  await page.goto('/admin/content/redirects');
  const form = page.getByRole('region', { name: 'Add' });
  const outside = `/e2e-panel-${run}`;
  const add = async (from: string, to: string) => {
    await form.getByLabel(/^Old address/).fill(from);
    await form.getByLabel(/^New address/).fill(to);
    await form.getByRole('button').click();
  };
  await add(VERIFY, '/faq');
  await expect(form.getByText('That old address belongs to the site itself')).toBeVisible();
  await add(outside, `${OUTSIDE}/partner`);
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  await page.getByLabel('Authenticator code').fill(code(staff.secret));
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const row = page.getByRole('listitem').filter({ hasText: outside });
  await expect(row).toBeVisible();
  // Deleting it needs no code: taking an outside address away is always possible.
  await row.getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(row).toHaveCount(0);
});
