import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { today, yearOf } from '../../api/test/support/trip';

// Task 19.2: publishing a race, or announcing an edition, purges the public race page and the race list, so staff see the
// change at once instead of the 404 (or the old page) that was cached for up to a minute (`revalidate = 60`).
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_193 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// The page must not already mention the year before the purge, so the edition is in the year after this one.
const editionYear = yearOf(today()) + 1;

test('publishing_the_race_and_announcing_the_edition_show_on_the_public_site_without_waiting_for_the_cache', async ({ page, request }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const name = `Purge ${run} Marathon`;
  const slug = `purge-${run}-marathon`;
  await signIn(page, owner());
  const created = await page.request.post('/api/admin/catalogue/races', {
    headers: WRITE,
    data: { slug, name: { 'en-AU': name }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'A flat, fast course.' }, firstEdition: { startDate: `${editionYear}-07-04` } },
  });
  expect(created.status()).toBe(201);
  const race = await created.json();
  const detail = await (await page.request.get(`/api/admin/catalogue/races/${race.id}`)).json();
  const editionId = detail.editions[0].id as string;

  // A draft race is not on the site. This visit also caches the 404 for the next minute.
  expect((await request.get(`/races/${slug}`)).status()).toBe(404);

  // Publish from the panel: the race page is there on the very next visit.
  await page.goto(`/admin/races/${race.id}`);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Current status: Published.')).toBeVisible();
  await expect.poll(async () => (await request.get(`/races/${slug}`)).status(), { timeout: 10_000 }).toBe(200);
  expect(await (await request.get(`/races/${slug}`)).text()).toContain(name);

  // The edition is still a draft, so the race page does not list its year. Announce it from the panel and the page shows it.
  expect(await (await request.get(`/races/${slug}`)).text()).not.toContain(String(editionYear));
  await page.goto(`/admin/editions/${editionId}`);
  await expect(page.getByText('Visitors cannot see this edition.')).toBeVisible();
  await page.getByRole('button', { name: 'Announce' }).click();
  await expect(page.getByText('Current status: Announced.')).toBeVisible();
  await expect(page.getByText('Visitors can see this edition on the race page', { exact: false })).toBeVisible();
  await expect.poll(async () => (await (await request.get(`/races/${slug}`)).text()).includes(String(editionYear)), { timeout: 10_000 }).toBe(true);
});
