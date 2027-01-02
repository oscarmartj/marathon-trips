import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { openMenuGroup } from './admin-menu';
import { today, yearOf } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Slots 1911, 1913, 1914 and 1915 are owners (one per test: a code can be used once); slot 1912 may only read complaints (see global-setup.ts).
const owner = (slot = 1911): Staff => JSON.parse(process.env[`E2E_STAFF_${slot}`] ?? '{}') as Staff;
const reader = (): Staff => JSON.parse(process.env.E2E_STAFF_1912 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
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

const menu = (page: Page) => page.getByRole('navigation', { name: 'Admin navigation' });
const group = (page: Page, name: string) => page.locator('details.admin-menu__group').filter({ has: page.locator('summary', { hasText: name }) });

// An edition a few years ahead, so the calendar does not overtake it (task 23.3).
const raceYear = yearOf(today()) + 5;

test.use({ actionTimeout: 15_000 });

// Task 19.1: seven groups, the current one open, Advanced folded, the current link marked, and the page header with the
// record's name and a breadcrumb.
test('menu_groups_page_header_and_breadcrumb', async ({ page }) => {
  test.setTimeout(120_000);
  const run = `e2e${Date.now().toString(36)}`;
  await signIn(page, owner());

  await expect(page.locator('details.admin-menu__group > summary')).toHaveText(['Today', 'Trips', 'Bookings & customers', 'Money', 'Website', 'Settings', 'Advanced']);
  await expect(group(page, 'Today')).toHaveJSProperty('open', true);
  await expect(group(page, 'Advanced')).toHaveJSProperty('open', false);
  await expect(menu(page).getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
  await expect(menu(page).getByRole('link', { name: 'Feature switches' })).toBeHidden();

  // The menu stays in view while the page scrolls.
  expect(await page.locator('.admin__nav').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  // No forced capitals in titles.
  expect(await page.locator('h1').evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');

  // A race, an edition and a package, as the catalogue e2e makes them.
  const race = await page.request.post('/api/admin/catalogue/races', {
    headers: STATE,
    data: { slug: `menu-${run}`, name: { 'en-AU': `Menu race ${run}` }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'A race for the menu test.' } },
  });
  expect(race.status()).toBe(201);
  const raceId = ((await race.json()) as { id: string }).id;
  const edition = await page.request.post(`/api/admin/catalogue/races/${raceId}/editions`, { headers: STATE, data: { year: raceYear } });
  expect(edition.status()).toBe(201);
  const editionId = ((await edition.json()) as { id: string }).id;

  // The race page: the h1 is the race's name, the breadcrumb leads back, Races is the marked menu entry and its group is open.
  await page.goto(`/admin/races/${raceId}`);
  await expect(page.getByRole('heading', { level: 1, name: `Menu race ${run}` })).toBeVisible();
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByRole('link', { name: 'Races' })).toHaveAttribute('href', '/admin/races');
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText(`Menu race ${run}`);
  await expect(group(page, 'Trips')).toHaveJSProperty('open', true);
  await expect(menu(page).getByRole('link', { name: 'Races' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: /^Back to/ })).toHaveCount(0);
  await axe(page);

  // The edition page: Races › race › year.
  await page.goto(`/admin/editions/${editionId}`);
  await expect(page.getByRole('heading', { level: 1, name: `Menu race ${run} ${raceYear}` })).toBeVisible();
  await expect(crumbs.getByRole('link', { name: `Menu race ${run}` })).toHaveAttribute('href', `/admin/races/${raceId}`);
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText(String(raceYear));
});

test('settings_hub_has_no_placeholder_and_links_the_rest_of_the_set_up', async ({ page }) => {
  await signIn(page, owner(1913));
  await page.goto('/admin/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByText('This admin page is a placeholder')).toHaveCount(0);
  const main = page.locator('#main');
  for (const [name, href] of [['Team', '/admin/staff'], ['Custom fields', '/admin/settings/custom-fields'], ['Languages', '/admin/settings/languages'], ['My account', '/admin/account'], ['Payment gateways', '/admin/gateways']] as const) {
    await expect(main.locator('.admin__content').getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  await axe(page);
});

// A user who may only read complaints is shown nothing else, and a module that is switched off leaves the menu.
test('menu_hides_what_the_session_cannot_open', async ({ page }) => {
  await signIn(page, reader());
  await expect(page.locator('details.admin-menu__group > summary')).toHaveText(['Bookings & customers', 'Settings']);
  await openMenuGroup(page, 'Bookings & customers');
  await openMenuGroup(page, 'Settings');
  await expect(menu(page).getByRole('link')).toHaveText(['Complaints', 'Settings', 'My account']);
  await page.goto('/admin/settings');
  const content = page.locator('.admin__content');
  await expect(content.getByRole('link')).toHaveText(['My account']);
  // The page of a link that is not shown is still refused by the API, as before.
  expect((await page.request.get('/api/admin/flags')).status()).toBe(403);
});

test('menu_hides_the_links_of_a_module_that_is_off', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, owner(1914));
  const flag = async (on: boolean) => {
    await page.goto('/admin/flags');
    const state = page.getByTestId('flag-state-module.keydates');
    if ((await state.textContent()) !== (on ? 'On' : 'Off')) {
      await page.getByRole('row', { name: /module\.keydates/ }).getByRole('button').click();
      await expect(state).toHaveText(on ? 'On' : 'Off');
    }
  };
  try {
    await flag(false);
    await page.goto('/admin');
    await expect(menu(page).getByRole('link', { name: 'Deadlines' })).toHaveCount(0);
    await flag(true);
    await page.goto('/admin');
    await expect(menu(page).getByRole('link', { name: 'Deadlines' })).toBeVisible();
  } finally {
    await flag(true);
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('menu_is_folded_behind_a_button_below_the_heading', async ({ page }) => {
    await signIn(page, owner(1915));
    const button = page.locator('summary', { hasText: /^Menu$/ });
    await expect(button).toBeVisible();
    await expect(menu(page).getByRole('link', { name: 'Today' })).toBeHidden();
    const h1 = await page.locator('h1').boundingBox();
    const toggle = await button.boundingBox();
    expect(h1!.y).toBeLessThan(toggle!.y);
    await button.click();
    await expect(menu(page).getByRole('link', { name: 'Today' })).toBeVisible();
    await expect(menu(page).getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
    await axe(page);
  });
});
