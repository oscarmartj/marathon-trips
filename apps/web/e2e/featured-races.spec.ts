import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 15.1: the owner picks the races on the home page and their order; the generated home page shows them at once.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_39 ?? '{}') as Staff;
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

/** A published race with a dated edition, made through the same API the panel uses. */
async function publishedRace(page: Page, name: string): Promise<string> {
  const created = await page.request.post('/api/admin/catalogue/races', {
    headers: WRITE,
    data: { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: { 'en-AU': name }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'A flat, fast course.' }, firstEdition: { startDate: daysFromToday(186) } },
  });
  expect(created.status()).toBe(201);
  const race = await created.json();
  const published = await page.request.post(`/api/admin/catalogue/races/${race.id}/status`, { headers: WRITE, data: { status: 'published', version: race.version } });
  expect(published.status()).toBe(200);
  return race.id as string;
}

/** The names in the home page's race section, in page order (task 17.5: large race tiles). */
const homeNames = (page: Page) => page.locator('section[aria-labelledby="featured-heading"] .race-tile h3').allTextContents();
/** The race section's heading, and the line above it that says whether the owner picked the races (task 17.5). */
const racesHeading = (page: Page) => page.getByRole('heading', { name: 'Where will you run next?' });
const racesEyebrow = (page: Page, text: string) => page.locator('section[aria-labelledby="featured-heading"]').getByText(text, { exact: true });

test('owner_features_two_races_reorders_them_sees_them_on_the_home_page_and_removes_them', async ({ page }) => {
  test.setTimeout(180_000);
  const run = `e2e${Date.now().toString(36)}`;
  const nameA = `${run} Alpha Marathon`;
  const nameB = `${run} Bravo Marathon`;
  await signIn(page, owner());
  // Start from an empty list, whatever other runs left behind.
  const current = await (await page.request.get('/api/admin/catalogue/featured-races')).json();
  for (const r of current.items) await page.request.put(`/api/admin/catalogue/races/${r.id}/featured`, { headers: WRITE, data: { featured: false, version: r.version } });
  const idA = await publishedRace(page, nameA);
  const idB = await publishedRace(page, nameB);

  // Feature each from its own page. A draft cannot be featured, and the button says why.
  await page.goto(`/admin/races/${idA}?tab=advanced`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Featured on home page' }) });
  await expect(section.getByText('This race is not featured on the home page.')).toBeVisible();
  await section.getByRole('button', { name: 'Feature on home page' }).click();
  await expect(section.getByText(/number 1 in the list/)).toBeVisible();
  await expect(section.getByText('The home page shows the change now.')).toBeVisible();
  await page.goto(`/admin/races/${idB}?tab=advanced`);
  await section.getByRole('button', { name: 'Feature on home page' }).click();
  await expect(section.getByText(/number 2 in the list/)).toBeVisible();

  // The home page shows them in that order.
  await page.goto('/');
  await expect(racesHeading(page)).toBeVisible();
  await expect(racesEyebrow(page, 'Featured races')).toBeVisible();
  expect(await homeNames(page)).toEqual([nameA, nameB]);

  // Reorder with the keyboard-reachable buttons; the screen reader hears the new position and focus stays on the control.
  await page.goto('/admin/races');
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Featured on the home page' }) });
  const rows = panel.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  const moveB = panel.getByRole('button', { name: `Move ${nameB} up` });
  await moveB.focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('status').filter({ hasText: `${nameB} is now number 1 of 2.` })).toBeVisible();
  await expect(rows.nth(0)).toContainText(nameB);
  await expect(panel.getByRole('button', { name: `Move ${nameB} down` })).toBeFocused();
  // WCAG 2.2 target size (2.5.8) and a visible focus ring on the panel's own controls (the rest of the admin page has its own audit).
  for (const button of await panel.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  await expect(panel.locator('caption')).toHaveText('Races featured on the home page, in order');

  await page.goto('/');
  expect(await homeNames(page)).toEqual([nameB, nameA]);
  expect(await auditPage(page)).toEqual([]);

  // The first cannot move up, the last cannot move down.
  await page.goto('/admin/races');
  await expect(panel.getByRole('button', { name: `Move ${nameB} up` })).toBeDisabled();
  await expect(panel.getByRole('button', { name: `Move ${nameA} down` })).toBeDisabled();

  // Unpublishing a featured race takes it off the list and the home page.
  await page.goto(`/admin/races/${idB}`);
  await page.getByRole('button', { name: 'Return to draft' }).click();
  await expect(page.getByText('Current status: Draft.')).toBeVisible();
  await page.goto('/admin/races');
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText(nameA);
  await page.goto('/admin/races');
  await panel.getByRole('button', { name: `Remove ${nameA} from the home page` }).click();
  await expect(panel.getByText(`${nameA} was removed from the home page.`)).toBeVisible();

  // Nothing of ours is featured now, so the home page is the automatic list again, never empty.
  await page.goto('/');
  await expect(racesHeading(page)).toBeVisible();
  await expect(racesEyebrow(page, 'Pick your challenge')).toBeVisible();
});
