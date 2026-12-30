import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 17.3: staff manage race collections on the Races page (create, fill with races, publish, edit, delete). The public API lists
// a published collection that holds a visible race and filters the race list by it. One owner per test (a sign-in code works once).
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (n: 'E2E_STAFF_94' | 'E2E_STAFF_95'): Staff => JSON.parse(process.env[n] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const axe = async (page: Page) => expect((await auditPage(page)).filter((f) => f.rule !== '1.3.1 landmarks' && !f.detail.startsWith('<a>'))).toEqual([]);

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (page: Page, method: 'post' | 'put' | 'get' | 'delete', path: string, data?: object): Promise<any> => {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
};

/** A published race with an announced edition, so the public race API lists it. */
async function publishedRace(page: Page) {
  const run = Date.now().toString(36);
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `collection-run-${run}`, name: text(`Collection Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.'), firstEdition: { startDate: daysFromToday(304) } });
  const detail = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
  const editionId = detail.editions[0].id as string;
  await call(page, 'post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: detail.version });
  const edition = await call(page, 'get', `/admin/catalogue/editions/${editionId}`);
  await call(page, 'post', `/admin/catalogue/editions/${editionId}/status`, { status: 'announced', version: edition.version });
  return { id: race.id as string, slug: race.slug as string, name: `Collection Run ${run}`, editionId, run };
}


const collectionsSection = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Collections', exact: true }) });

test('owner_creates_a_collection_adds_a_race_publishes_it_and_sees_it_in_the_public_api', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner('E2E_STAFF_94'));
  const race = await publishedRace(page);
  const collectionSlug = `extreme-${race.run}`;
  await page.goto('/admin/races');
  const section = collectionsSection(page);
  await expect(section.getByText(/Leaving soon \(automatic\)/)).toBeVisible();

  // Wording that claims something is refused with its own sentence, and nothing is saved.
  await section.locator('#collection-new-name').fill('Official partner races');
  await section.locator('#collection-new-slug').fill(collectionSlug);
  await section.getByRole('button', { name: 'Add collection' }).click();
  await expect(section.getByText(/uses the word “official”, which can never be used in this field/)).toBeVisible();
  expect((await call(page, 'get', '/admin/catalogue/collections')).items.some((c: { slug: string }) => c.slug === collectionSlug)).toBe(false);

  await section.locator('#collection-new-name').fill(`Most extreme ${race.run}`);
  await section.locator('#collection-new-description').fill('The toughest courses we send runners to.');
  await section.getByRole('button', { name: 'Add collection' }).click();
  await expect(section.getByText('Collection added.')).toBeVisible();
  await section.getByRole('button', { name: new RegExp(`Edit Most extreme ${race.run}`) }).click();

  const editor = section.locator('[data-collection-editor]');
  await editor.getByLabel('Find a race to add').fill(race.slug);
  await editor.getByRole('button', { name: 'Search' }).click();
  await editor.getByLabel('Races found').selectOption({ label: race.name });
  await editor.getByRole('button', { name: 'Add race' }).click();
  await expect(editor.getByText(`${race.name} added.`)).toBeVisible();
  await expect(editor.getByRole('row', { name: new RegExp(race.name) })).toBeVisible();

  // Not published yet: the public list and the filter show nothing.
  const publicItems = async () => (await call(page, 'get', '/catalogue/collections')).items as Array<{ slug: string; raceCount: number }>;
  expect((await publicItems()).some((c) => c.slug === collectionSlug)).toBe(false);
  expect((await call(page, 'get', `/catalogue/races?collection=${collectionSlug}`)).items).toEqual([]);

  await editor.getByLabel('Published').check();
  await editor.getByRole('button', { name: 'Save collection' }).click();
  await expect(editor.getByText('Saved.')).toBeVisible();
  expect((await publicItems()).find((c) => c.slug === collectionSlug)).toMatchObject({ raceCount: 1 });
  const filtered = await call(page, 'get', `/catalogue/races?collection=${collectionSlug}`);
  expect(filtered.items.map((r: { slug: string }) => r.slug)).toEqual([race.slug]);
  await axe(page);
});

test('owner_sees_a_stale_edit_refused_unpublishes_and_deletes_a_collection', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner('E2E_STAFF_95'));
  const race = await publishedRace(page);
  const slugOf = `classics-${race.run}`;
  const made = await call(page, 'post', '/admin/catalogue/collections', { slug: slugOf, name: text(`Big city classics ${race.run}`), published: true });
  await call(page, 'put', `/admin/catalogue/collections/${made.id}/races`, { version: made.version, raceIds: [race.id] });
  expect((await call(page, 'get', '/catalogue/collections')).items.some((c: { slug: string }) => c.slug === slugOf)).toBe(true);

  // The public race list: chips with the active one marked, the collection's races only, an unknown slug is the empty state.
  // The collection list is cached for up to a minute, so the first visit may predate the collection: try again until it shows.
  const chipName = `Big city classics ${race.run}`;
  await expect(async () => {
    await page.goto(`/races?collection=${slugOf}`);
    await expect(page.getByRole('navigation', { name: 'Races by collection' }).getByRole('link', { name: chipName })).toHaveAttribute('aria-current', 'page', { timeout: 1_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByRole('navigation', { name: 'Races by collection' }).getByRole('link', { name: 'All races' })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: race.name }).first()).toBeVisible();
  await axe(page);
  await page.goto('/races?collection=no-such-collection');
  await expect(page.getByText('No races match those filters')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Races by collection' }).getByRole('link', { name: 'All races' })).toHaveAttribute('aria-current', 'page');

  await page.goto('/admin/races');
  const section = collectionsSection(page);
  await section.getByRole('button', { name: new RegExp(`Edit Big city classics ${race.run}`) }).click();
  const editor = section.locator('[data-collection-editor]');
  await expect(editor.getByRole('row', { name: new RegExp(race.name) })).toBeVisible();

  // Someone else saves first: this edit is refused with the version sentence, nothing is lost.
  const current = await call(page, 'get', `/admin/catalogue/collections/${made.id}`);
  await call(page, 'put', `/admin/catalogue/collections/${made.id}/races`, { version: current.version, raceIds: [race.id] });
  await editor.getByLabel('Published').uncheck();
  await editor.getByRole('button', { name: 'Save collection' }).click();
  await expect(editor.getByText(/Someone else changed this/)).toBeVisible();
  expect((await call(page, 'get', '/catalogue/collections')).items.some((c: { slug: string }) => c.slug === slugOf)).toBe(true);

  // After reloading the editor the change goes through and the collection leaves the public list and the filter.
  await page.reload();
  await collectionsSection(page).getByRole('button', { name: new RegExp(`Edit Big city classics ${race.run}`) }).click();
  const again = collectionsSection(page).locator('[data-collection-editor]');
  await again.getByLabel('Published').uncheck();
  await again.getByRole('button', { name: 'Save collection' }).click();
  await expect(again.getByText('Saved.')).toBeVisible();
  expect((await call(page, 'get', '/catalogue/collections')).items.some((c: { slug: string }) => c.slug === slugOf)).toBe(false);
  expect((await call(page, 'get', `/catalogue/races?collection=${slugOf}`)).total).toBe(0);

  // Delete, in two steps; the race stays.
  await again.getByRole('button', { name: 'Delete collection' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, delete it' }).click();
  await expect(collectionsSection(page).getByRole('button', { name: new RegExp(`Edit Big city classics ${race.run}`) })).toHaveCount(0);
  expect((await call(page, 'get', `/catalogue/races/${race.slug}`)).slug).toBe(race.slug);
  await axe(page);
});
