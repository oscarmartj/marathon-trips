import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

// Task 16.3: a package set up from nothing to open for booking without leaving its page. The checklist and the "Open for
// booking" button follow the API's readiness check; prices go into a draft and are published from the same page with the
// pricing API's own route. Task 19.6: one price grid, and the main action ("Publish changes", "Open for booking") in the
// sticky bar.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (name: 'E2E_STAFF_80' | 'E2E_STAFF_81' | 'E2E_STAFF_82'): Staff => JSON.parse(process.env[name] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// The panel frame has no header or footer landmark on any admin page (see admin-gateway-wizard.spec.ts).
const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);

async function emptyPackage(page: Page, run: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
    const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  const race = await call('post', '/admin/catalogue/races', { slug: `setup-${run}`, name: text(`Setup Run ${run}`), countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A river course.') });
  await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: yearOf(daysFromToday(214)), startDate: daysFromToday(214), endDate: daysFromToday(214), dateStatus: 'confirmed' });
  await call('post', '/admin/catalogue/hotels', { name: `0 ${run} Setup Lodge`, address: '1 River Street', city: 'Brisbane', countryCode: 'AU', starRating: 4 });
  await call('post', `/admin/catalogue/races/${race.id}/extras`, { kind: 'excursion', name: text(`Harbour cruise ${run}`), pricingUnit: 'per_person', availableTo: 'all' });
  // No deposit, no kind of traveller, no entry, no hotel, no prices.
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text(`Weekend ${run}`), checkInDate: daysFromToday(212), checkOutDate: daysFromToday(215), balanceDueDate: daysFromToday(153), maxTravellers: 4 });
  return { call, pkg };
}

test('set_up_a_package_from_nothing_to_open_without_leaving_its_page', async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, staff('E2E_STAFF_80'));
  const run = Date.now().toString(36);
  const { call, pkg } = await emptyPackage(page, run);
  const hotel = `0 ${run} Setup Lodge`;
  const cruise = `Harbour cruise ${run}`;

  await page.goto(`/admin/packages/${pkg.id}`);
  const checklist = page.getByRole('navigation', { name: 'Setup steps' });
  await expect(checklist.getByRole('link', { name: 'Details', exact: true })).toBeVisible();
  await expect(checklist.getByText('To do')).not.toHaveCount(0);
  const open = page.getByRole('button', { name: 'Open for booking' });
  await expect(open).toHaveAttribute('aria-disabled', 'true');
  const missing = page.locator('#open-missing');
  await expect(missing.getByText('Choose who can book this package (step 1).')).toBeVisible();
  await expect(missing.getByText('Set the deposit (step 6).')).toBeVisible();
  await expect(missing.getByText('Add a hotel with at least one room (step 3).')).toBeVisible();
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // Step 1: who can book, with the new names.
  const kinds = page.locator('form', { has: page.getByLabel('Runner, travel only (has own entry)', { exact: true }) });
  await kinds.getByLabel('Runner, race entry included', { exact: true }).check();
  await kinds.getByLabel('Runner, travel only (has own entry)', { exact: true }).check();
  await kinds.getByLabel('Supporter (not racing)', { exact: true }).check();
  await kinds.getByRole('button', { name: 'Save changes' }).click();
  await expect(missing.getByText('Add a race entry: the package offers runners with the race entry included (step 2).')).toBeVisible();

  // Step 2: an entry, with its stock made in the same step ("Places available", task 19.6), and its price in the grid.
  const entryForm = page.locator('form', { has: page.getByRole('button', { name: 'Add entry option', exact: true }) });
  await entryForm.getByLabel('Distance').selectOption({ label: 'Marathon' });
  await entryForm.getByLabel('Places available').fill('20');
  await entryForm.getByRole('button', { name: 'Add entry option', exact: true }).click();
  await expect(page.getByText('Marathon, from Marathon entries')).toBeVisible();
  const grid = page.getByRole('form', { name: 'Prices per person (AUD)' });
  // Task 19.fix-9: the supporter's free price shows in its box with its words; nothing is saved yet.
  const supporter = grid.getByLabel('Supporter (not racing): price per person (AUD)');
  await expect(supporter).toHaveValue('0.00');
  await expect(grid.getByText('Free for supporters unless you change it.')).toBeVisible();
  expect((await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).items).toEqual([]);
  await grid.getByLabel('Race entry: Marathon: price per runner (AUD)').fill('450');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  // Saved with the first save, as shown: the draft has the supporter at 0, and the words go (it is a saved price now).
  const firstDraftId = (await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).items[0].id as string;
  expect((await call('get', `/admin/pricing/price-versions/${firstDraftId}`)).rates.participationRates).toContainEqual(expect.objectContaining({ participationType: 'supporter', amountPerPersonMinor: '0' }));
  await expect(grid.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  await expect(supporter).toHaveValue('0.00');
  // Task 19.6: the draft is named by its date and starts from the prices in force.
  await expect(grid.getByText(/Your changes are kept in “Changes of \d{1,2} [A-Z][a-z]{2} \d{4}” until you publish them\./)).toBeVisible();

  // Step 3: a hotel and a room, with the room's stock, and its prices by number of people.
  const hotelForm = page.locator('form', { has: page.getByRole('button', { name: 'Add hotel', exact: true }) });
  await hotelForm.locator('select').selectOption({ label: `${hotel} (Brisbane)` });
  await hotelForm.getByRole('button', { name: 'Add hotel', exact: true }).click();
  await page.getByText(`Add a room to ${hotel}`).click();
  const roomForm = page.locator('form', { has: page.getByRole('button', { name: 'Add room', exact: true }) });
  await roomForm.getByLabel('Room name').fill('Twin room');
  await roomForm.getByLabel('Places available').fill('8');
  await roomForm.getByRole('button', { name: 'Add room', exact: true }).click();
  await grid.getByLabel(`${hotel}: Twin room, 1 person: price per person (AUD)`).fill('1200');
  await grid.getByLabel(`${hotel}: Twin room, 2 people: price per person (AUD)`).fill('900');
  // Unsaved prices are said, in the grid and in the bar, until they are saved.
  await expect(grid.getByText('Not saved yet.')).toBeVisible();
  const bar = page.getByRole('region', { name: 'Package actions' });
  await expect(bar.getByText(/You have price changes that are not saved yet/)).toBeVisible();
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();

  // Step 4: an extra from the race's catalogue, priced in the grid.
  const offer = page.getByLabel(`Offer ${cruise} in this package`);
  await offer.click();
  await expect(offer).toBeChecked();
  await grid.getByLabel(`${cruise}: price per person (AUD)`).fill('99.50');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();

  // Step 5: the travel-only runner. The supporter's 0 was saved with the first save (task 19.fix-9: no "Keep" any more).
  await grid.getByLabel('Runner, travel only (has own entry): price per person (AUD)').fill('300');
  await grid.getByRole('button', { name: 'Save prices' }).click();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(supporter).toHaveValue('0.00');
  await expect(grid.getByText('Free for supporters unless you change it.')).toHaveCount(0);
  const draftId = (await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).items[0].id as string;
  const saved = (await call('get', `/admin/pricing/price-versions/${draftId}`)).rates.participationRates as Array<{ participationType: string; amountPerPersonMinor: string }>;
  expect(saved.map((r) => r.participationType).sort()).toEqual(['runner_own_entry', 'runner_with_entry', 'supporter']);
  expect(saved.find((r) => r.participationType === 'supporter')!.amountPerPersonMinor).toBe('0');
  await expect(grid.getByRole('button', { name: /^Keep A\$/ })).toHaveCount(0);
  await expect(bar.getByText(/shown but not saved yet/)).toHaveCount(0);
  await expect(grid.getByRole('button', { name: 'Save prices' })).toBeDisabled();
  await expect(grid.getByText('Prices saved. Publish them when you are ready.')).toBeVisible();
  await expect(page.getByText('The draft has a price for everything the package offers.')).toBeVisible();
  // Publishing is the bar's main action, after a question that lists every price that changes.
  await bar.getByRole('button', { name: 'Publish changes' }).click();
  const review = page.getByRole('dialog', { name: 'Publish 6 price changes?' });
  await expect(review.getByText(`${hotel}: Twin room, 2 people: no price → A$900.00`)).toBeVisible();
  await review.getByRole('button', { name: 'Publish now' }).click();
  await expect(page.getByText('Published. These prices are now current.')).toBeVisible();
  // Dollars typed in the grid are published as integer cents; the supporter's 0 was written only once kept.
  const published = await call('get', `/admin/pricing/price-versions/${draftId}`);
  expect(published.status).toBe('published');
  expect(published.rates.roomRates.map((r: { pricePerPersonMinor: string }) => r.pricePerPersonMinor).sort()).toEqual(['120000', '90000']);
  expect(published.rates.participationRates).toContainEqual(expect.objectContaining({ participationType: 'supporter', amountPerPersonMinor: '0' }));
  // Step 6: the deposit. Then nothing is missing and the package opens from step 7.
  const deposit = page.locator('form', { has: page.getByLabel('Deposit type') });
  await deposit.getByLabel('Deposit type').selectOption({ label: 'Fixed amount per person' });
  await deposit.getByLabel('Amount (AUD)').fill('500');
  await deposit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Everything needed is in place. You can open this package for booking.')).toBeVisible();
  await expect(bar.getByText('Ready to open: everything needed is in place.')).toBeVisible();
  await expect(open).not.toHaveAttribute('aria-disabled', 'true');
  // Task 17.4: opening asks the web server to render the public pages again ("from" prices).
  const purged = page.waitForResponse((r) => r.url().endsWith('/admin/pricing/refresh') && r.request().method() === 'POST');
  await open.click();
  await expect(page.getByText('Current status: Open for booking.')).toBeVisible();
  expect((await purged).status()).toBe(200);
  // Task 19.5: the race is still a draft, so the page says the package is hidden instead of "shown on the website".
  await expect(page.getByText('Open for booking: travellers can send booking requests once the website shows it.')).toBeVisible();
  await expect(page.getByText('Hidden: the race is still a draft. Publish the race to show it.')).toBeVisible();
  await expect(page.getByText('Open for booking: the package is shown on the website and travellers can send booking requests.')).toHaveCount(0);
  await expect(page.getByText(/draft package is hidden/i)).toHaveCount(0);
  const readiness = await call('get', `/admin/catalogue/packages/${pkg.id}/readiness`);
  expect(readiness).toMatchObject({ ready: true, saleStatus: 'open', steps: { details: 'done', entries: 'done', hotels: 'done', extras: 'optional', prices: 'done', deposit: 'done', publish: 'done' } });
  await expect(checklist.getByText('To do')).toHaveCount(0);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('without permission to manage prices the amounts are shown, not editable', async ({ page }) => {
  test.setTimeout(120_000);
  // A sign-in code works once, so this test builds its package with its own owner.
  await signIn(page, staff('E2E_STAFF_82'));
  const run = `${Date.now().toString(36)}r`;
  const { call, pkg } = await emptyPackage(page, run);
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['supporter'] });
  await page.context().clearCookies();
  await signIn(page, staff('E2E_STAFF_81'));
  await page.goto(`/admin/packages/${pkg.id}`);
  await expect(page.getByText('You can see prices but not change them.', { exact: false })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Supporter (not racing)' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Confirm price/ })).toHaveCount(0);
  // Task 19.6: the grid shows the amounts as text, with no input, no "Keep", no "Save prices" and no "Publish changes".
  await expect(page.getByRole('table', { name: 'Prices per person (AUD)' })).toBeVisible();
  await expect(page.getByLabel('Supporter (not racing): price per person (AUD)')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Keep A\$/ })).toHaveCount(0);
  // Task 19.fix-9: with nothing saved, the supporter's price reads "No price", never a free price nobody saved.
  const readOnly = page.getByRole('table', { name: 'Prices per person (AUD)' }).getByRole('row', { name: /Supporter \(not racing\)/ });
  await expect(readOnly).toContainText('No price');
  await expect(readOnly).not.toContainText('A$0.00');
  await expect(page.getByRole('button', { name: 'Save prices' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Package actions' }).getByRole('button', { name: 'Publish changes' })).toHaveCount(0);
});
