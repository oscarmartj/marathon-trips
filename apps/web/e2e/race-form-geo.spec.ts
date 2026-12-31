import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { openNewRace } from './new-race';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

// Task 14.2: the create race form links country, city and time zone, and the race date creates the first edition.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_38 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// A race over New Year's Eve, in a year that is still ahead: the edition belongs to the year it starts in.
const eve = yearOf(daysFromToday(366));

test('race_form_links_country_city_zone_and_creates_the_first_edition', async ({ page }) => {
  test.setTimeout(120_000);
  const run = `e2e${Date.now().toString(36)}`;
  const raceName = `${run} Brisbane Marathon`;
  await signIn(page, owner());
  await page.goto('/admin/races');
  await openNewRace(page);
  const form = page.locator('form', { has: page.getByRole('button', { name: 'Add race', exact: true }) });
  const country = form.getByLabel(/^Country/);
  const city = form.getByLabel(/^City/);
  const zone = form.getByLabel(/^Time zone/);

  // Australia by default; only its time zones are listed, and none is chosen for a country with several.
  await expect(country).toHaveValue('AU');
  await expect(zone).toBeEnabled();
  await expect(zone).toHaveValue('');
  expect(await zone.locator('option').allTextContents()).toEqual(expect.arrayContaining(['Australia/Brisbane', 'Australia/Perth']));
  expect((await zone.locator('option').allTextContents()).filter((z) => !z.startsWith('Australia/') && !z.startsWith('Antarctica/') && !z.startsWith('Select'))).toEqual([]);

  // The country select is reachable by keyboard type-ahead; a country with one zone preselects it and clears the city.
  // One letter, twice (Jamaica, then Japan): a browser starts a new search when a second passes between two keys, so a
  // typed word ends elsewhere on a busy machine, while the next "j" is Japan with or without that pause.
  await city.fill('Somewhere');
  await country.focus();
  await page.keyboard.press('j');
  await expect(country).toHaveValue('JM');
  await expect(city).toHaveValue('');
  await page.keyboard.press('j');
  await expect(country).toHaveValue('JP');
  await expect(zone).toHaveValue('Asia/Tokyo');
  await expect(city).toHaveValue('');

  // Back to Australia: the Japanese zone is gone, nothing is left over. A suggested city sets its zone.
  await country.selectOption({ label: 'Australia' });
  await expect(zone).toHaveValue('');
  await city.fill('Perth');
  await expect(zone).toHaveValue('Australia/Perth');
  await city.fill('Brisbane');
  await expect(zone).toHaveValue('Australia/Brisbane');
  // A town that is not in the list is accepted and keeps the zone.
  await city.fill('Brisbane Water');
  await expect(zone).toHaveValue('Australia/Brisbane');
  await city.fill('Brisbane');

  // The browser stops an empty required time zone before anything is sent; a confirmed date without a date is stopped with a message.
  await form.getByLabel(/^Name$|^Name \*$/).fill(raceName);
  await form.getByLabel('Summary').fill('A flat, fast course along the river.');
  await zone.selectOption('');
  await form.getByLabel('Date confirmed').check();
  await form.getByRole('button', { name: 'Add race', exact: true }).click();
  await expect(zone).toBeFocused();
  await city.fill('Brisbane Water');
  await city.fill('Brisbane');
  await expect(zone).toHaveValue('Australia/Brisbane');
  await form.getByRole('button', { name: 'Add race', exact: true }).click();
  await expect(form.getByText('Enter the race date before confirming it.')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/races$/);

  // The date: Usual month follows it and cannot be edited by hand meanwhile.
  await form.getByLabel('Race date').fill(`${eve}-12-31`);
  await expect(form.getByLabel('Usual month')).toHaveValue('12');
  await expect(form.getByLabel('Usual month')).toBeDisabled();
  await form.getByLabel('End date').fill(`${eve + 1}-01-01`);
  await form.getByRole('button', { name: 'Add race', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/races\/[0-9a-f-]{36}$/);

  // What was stored: the pair, the month and the first edition, with the calendar dates unshifted.
  const id = page.url().split('/').pop();
  const race = await (await page.request.get(`/api/admin/catalogue/races/${id}`)).json();
  expect(race).toMatchObject({ countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', typicalMonth: 12, status: 'draft' });
  expect(race.editions).toHaveLength(1);
  expect(race.editions[0]).toMatchObject({ year: eve, dateStatus: 'confirmed', status: 'draft' });
  expect(String(race.editions[0].startDate).slice(0, 10)).toBe(`${eve}-12-31`);
  expect(String(race.editions[0].endDate).slice(0, 10)).toBe(`${eve + 1}-01-01`);
});

// Task 22.9: whether "New race" starts open is decided once, by the first list. The list is answered here by the test, so it
// can be held back and be empty or not whatever other specs have left in the database.
const cardOwner = (): Staff => JSON.parse(process.env.E2E_STAFF_2290 ?? '{}') as Staff;

test('new_race_card_waits_for_the_first_list_and_later_lists_do_not_move_it', async ({ page }) => {
  let items: unknown[] = [];
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));
  await signIn(page, cardOwner());
  await page.route(
    (url) => url.pathname === '/api/admin/catalogue/races' && url.searchParams.get('pageSize') === '20',
    async (route) => {
      await held;
      await route.fulfill({ json: { items, page: 1, pageSize: 20, total: items.length } });
    },
  );
  const card = page.locator('section', { has: page.locator('#races-new-title') });
  const disclosure = card.locator('details');
  const name = card.getByLabel(/^Name( \*)?$/);

  // While the list loads there is nothing to fold or unfold, so no click can be undone by the list arriving.
  await page.goto('/admin/races');
  await expect(card.getByRole('heading', { name: 'New race' })).toBeVisible();
  await expect(card.getByRole('status')).toHaveText('Loading…');
  await expect(disclosure).toHaveCount(0);
  release();
  await expect(name).toBeVisible();

  // With races in the first list the card starts folded, and a search that finds nothing leaves it folded.
  items = [{ id: '00000000-0000-4000-8000-000000000000', slug: 'a-race', name: { 'en-AU': 'A race' }, city: 'Perth', countryCode: 'AU', status: 'draft', editionCount: 0, isDemo: false }];
  held = Promise.resolve();
  await page.reload();
  await expect(page.getByRole('link', { name: 'A race' })).toBeVisible();
  await expect(disclosure).not.toHaveAttribute('open');
  items = [];
  const search = page.getByRole('search', { name: 'Search races' });
  await search.getByLabel('Search', { exact: true }).fill('nothing like it');
  await search.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('link', { name: 'A race' })).toHaveCount(0);
  await expect(disclosure).not.toHaveAttribute('open');
});
