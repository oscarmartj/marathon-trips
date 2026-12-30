import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 17.2: staff write the race story (accent, challenge figures, "Know before you go") on the race page and the day-by-day
// itinerary on the edition page. The public race API carries both. One owner per test (a sign-in code works once).
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (n: 'E2E_STAFF_92' | 'E2E_STAFF_93'): Staff => JSON.parse(process.env[n] ?? '{}') as Staff;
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
const call = async (page: Page, method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
};

/** A published race with an announced edition, so the public race API lists it. */
async function publishedRace(page: Page) {
  const run = Date.now().toString(36);
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `story-${run}`, name: text(`Story Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.'), firstEdition: { startDate: daysFromToday(304) } });
  const detail = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
  const editionId = detail.editions[0].id as string;
  await call(page, 'post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: detail.version });
  const edition = await call(page, 'get', `/admin/catalogue/editions/${editionId}`);
  await call(page, 'post', `/admin/catalogue/editions/${editionId}/status`, { status: 'announced', version: edition.version });
  return { id: race.id as string, slug: race.slug as string, editionId };
}

test('owner_writes_the_race_story_sees_it_in_the_preview_and_the_public_api_and_is_refused_a_claim', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner('E2E_STAFF_92'));
  const race = await publishedRace(page);
  await page.goto(`/admin/races/${race.id}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Race story' }) });
  await expect(section.getByText('Nothing to show yet.').first()).toBeVisible();

  await section.getByRole('radio', { name: /Sky/ }).check();
  await section.getByRole('button', { name: 'Add a figure' }).click();
  await section.getByLabel('Value of figure 1').fill('42.2 km');
  await section.getByLabel('Label of figure 1').fill('Marathon, Saturday');
  await section.getByRole('button', { name: 'Add a point' }).click();
  await section.getByLabel('Point 1', { exact: true }).fill('Spikes are not included.');
  // The preview follows the form before anything is saved.
  await expect(section.getByTestId('facts-preview')).toContainText('42.2 km');
  await expect(section.getByTestId('know-preview')).toContainText('Spikes are not included.');

  // A claim the race does not have is refused, with its own sentence, and nothing is saved.
  await section.getByRole('button', { name: 'Add a point' }).click();
  await section.getByLabel('Point 2', { exact: true }).fill('Entry is guaranteed.');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText(/uses the word “guaranteed”\. This field cannot mention guaranteed entry/)).toBeVisible();
  expect((await call(page, 'get', `/catalogue/races/${race.slug}`)).knowBeforeYouGo).toEqual([]);

  await section.getByRole('button', { name: 'Remove point 2' }).click();
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText(/Saved\./)).toBeVisible();
  const pub = await call(page, 'get', `/catalogue/races/${race.slug}`);
  expect(pub.accent).toBe('sky');
  expect(pub.challengeFacts).toEqual([{ value: text('42.2 km'), label: text('Marathon, Saturday') }]);
  expect(pub.knowBeforeYouGo).toEqual([text('Spikes are not included.')]);

  // After a reload the saved values are in the form, and a stale version is refused.
  await page.reload();
  await expect(section.getByLabel('Value of figure 1')).toHaveValue('42.2 km');
  await expect(section.getByRole('radio', { name: /Sky/ })).toBeChecked();
  await call(page, 'put', `/admin/catalogue/races/${race.id}/story`, { version: (await call(page, 'get', `/admin/catalogue/races/${race.id}`)).version, accent: 'amber' });
  await section.getByLabel('Value of figure 1').fill('42.195 km');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText(/Someone else changed this/)).toBeVisible();
  await axe(page);
});

test('owner_writes_the_edition_itinerary_marks_race_days_and_sees_it_in_the_public_api', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner('E2E_STAFF_93'));
  const race = await publishedRace(page);
  await page.goto(`/admin/editions/${race.editionId}`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Itinerary' }) });
  await section.getByRole('button', { name: 'Add a day' }).click();
  await section.getByLabel('Date', { exact: true }).fill(daysFromToday(304));
  await section.getByLabel('Title').fill('Marathon');
  await section.getByLabel('Short text (optional)').fill('42.2 km from the ice cap to town.');
  await section.getByLabel('Race day').check();
  await section.getByRole('button', { name: 'Add a day' }).click();
  await section.getByLabel('Date', { exact: true }).nth(1).fill(daysFromToday(303));
  await section.getByLabel('Title').nth(1).fill('Walk the ice');

  // The same date twice is caught before the request; the preview shows the days in date order with the race day marked.
  await expect(section.getByTestId('itinerary-preview').locator('h4')).toHaveText(['Walk the ice', 'Marathon']);
  await expect(section.getByTestId('itinerary-preview').locator('[data-race-day="true"]')).toHaveCount(1);
  await section.getByLabel('Date', { exact: true }).nth(1).fill(daysFromToday(304));
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText('Two days have the same date or day number.')).toBeVisible();
  await section.getByLabel('Date', { exact: true }).nth(1).fill(daysFromToday(303));
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText(/Saved\./)).toBeVisible();

  const pub = await call(page, 'get', `/catalogue/races/${race.slug}`);
  expect(pub.editions[0].itinerary).toEqual([
    { dayNumber: null, date: daysFromToday(303), title: text('Walk the ice'), text: {}, raceDay: false },
    { dayNumber: null, date: daysFromToday(304), title: text('Marathon'), text: text('42.2 km from the ice cap to town.'), raceDay: true },
  ]);
  await axe(page);
});
