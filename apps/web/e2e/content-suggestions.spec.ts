import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { type Browser, type Page, expect, test } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

// Task 22.3: someone who only writes drafts suggests a change to a published legal page; visitors see it once someone who
// publishes has confirmed it with their authenticator code.
interface Staff { email: string; password: string; secret: string }
const staff = (n: number): Staff => JSON.parse(process.env[`E2E_STAFF_${n}`] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const slug = `e2e-legal-${Date.now().toString(36)}`;

test.use({ actionTimeout: 15_000 });

async function signedIn(browser: Browser, who: Staff): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(who.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin(?!\/sign-in)/);
  return page;
}

test('a suggested change to a legal page waits until someone who can publish confirms it', async ({ browser, request, baseURL }) => {
  test.setTimeout(150_000);
  const headers = { 'X-MT-CSRF': '1', Origin: new URL(baseURL!).origin };
  const owner = await signedIn(browser, staff(2232));
  const post = async (path: string, data: object) => {
    const res = await owner.request.post(`/api/admin/content/pages${path}`, { headers, data });
    expect(res.ok(), `${path} ${res.status()}`).toBe(true);
    return (await res.json()) as { id: string; version: number };
  };
  const made = await post('', { slug, kind: 'legal', title: 'E2E policy', body: 'The reviewed words.' });
  const live = await post(`/${made.id}/status`, { status: 'published', version: made.version });
  await post(`/${made.id}/legal-review`, { pending: false, version: live.version });
  const seen = async () => (await (await request.get(`/api/content/pages/${slug}`)).json()) as { body: string; legalReviewPending: boolean };

  const writer = await signedIn(browser, staff(2230));
  await writer.goto('/admin/content/pages');
  const row = (page: Page) => page.getByRole('listitem').filter({ hasText: slug });
  await expect(row(writer).getByRole('button')).toHaveText(['Suggest a change']);
  await row(writer).getByRole('button', { name: 'Suggest a change' }).click();
  const form = writer.getByRole('region', { name: /^Suggest a change/ });
  await expect(form.getByText('visitors keep seeing the published version')).toBeVisible();
  await form.getByLabel(/^Text/).fill('The suggested words.');
  await form.getByRole('button', { name: 'Save suggestion' }).click();
  await expect(row(writer).getByRole('group', { name: /^Change waiting on/ })).toContainText('The suggested words.');
  expect(await seen()).toMatchObject({ body: 'The reviewed words.', legalReviewPending: false });

  const publisher = await signedIn(browser, staff(2231));
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stale-step-up.ts', staff(2231).email], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' } });
  await publisher.goto('/admin/content/pages');
  const waiting = row(publisher).getByRole('group', { name: /^Change waiting on/ });
  await expect(waiting).toContainText('The reviewed words.');
  await expect(waiting).toContainText('The suggested words.');
  // Meanwhile the writer changes the suggestion: what the publisher has on screen is not published, and the new one is shown.
  await writer.reload();
  await row(writer).getByRole('button', { name: 'Suggest a change' }).click();
  await form.getByLabel(/^Text/).fill('Words nobody has read.');
  await form.getByRole('button', { name: 'Save suggestion' }).click();
  await expect(row(writer).getByRole('group', { name: /^Change waiting on/ })).toContainText('Words nobody has read.');
  await waiting.getByRole('button', { name: /^Publish the change/ }).click();
  await expect(publisher.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  expect((await seen()).body).toBe('The reviewed words.');
  await publisher.getByLabel('Authenticator code').fill(code(staff(2231).secret));
  await publisher.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(waiting).toContainText('This change is not the one you were reading.');
  await expect(waiting).toContainText('Words nobody has read.');
  expect((await seen()).body).toBe('The reviewed words.');
  await waiting.getByRole('button', { name: /^Publish the change/ }).click();
  await expect(waiting).toHaveCount(0);
  await expect(row(publisher)).toContainText('Pending legal review');
  expect(await seen()).toMatchObject({ body: 'Words nobody has read.', legalReviewPending: true });
});
