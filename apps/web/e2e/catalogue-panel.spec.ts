import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { openNewRace } from './new-race';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Each spec file signs in with its own owner: the API refuses a TOTP code it has already accepted, so two sign-ins
// of one account inside 30 seconds would fail.
const owner = (name: 'E2E_STAFF_4' | 'E2E_STAFF_5'): Staff => JSON.parse(process.env[name] ?? '{}') as Staff;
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

/** The form that holds a given button, so labels that repeat on a page (such as "Name") are found in the right form. */
const formWith = (page: Page, button: string): Locator => page.locator('form', { has: page.getByRole('button', { name: button, exact: true }) });
const searchRaces = async (page: Page, text: string) => {
  const search = page.getByRole('search', { name: 'Search races' });
  await search.getByLabel(label('Search')).fill(text);
  await search.getByRole('button', { name: 'Search', exact: true }).click();
};
/** A label with or without the required marker (" *") that the form adds after the text. */
const label = (text: string) => new RegExp(`^${text}(?: \\*)?$`);
const publicRace = (page: Page, slug: string) => page.request.get(`/api/catalogue/races/${slug}`);

const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
/** Creates a draft price version, fills every missing rate with 10 000 cents and publishes it (task 2.1). */
async function publishPricesThroughApi(page: Page, packageId: string) {
  const draft = await (await page.request.post(`/api/admin/pricing/packages/${packageId}/price-versions`, { headers: STATE, data: { label: 'E2E prices' } })).json();
  const amount = '10000';
  const rates = { roomRates: [] as object[], participationRates: [] as object[], extraRates: [] as object[] };
  for (const m of draft.missing as Array<Record<string, unknown>>) {
    if (m.kind === 'room') rates.roomRates.push({ roomOptionId: m.roomOptionId, occupancy: m.occupancy, pricePerPersonMinor: amount, extraNightPerPersonMinor: amount });
    if (m.kind === 'participation') rates.participationRates.push({ participationType: m.participationType, raceDistanceId: m.raceDistanceId, amountPerPersonMinor: amount });
    if (m.kind === 'extra') rates.extraRates.push({ extraId: m.extraId, amountMinor: amount });
  }
  const set = await page.request.put(`/api/admin/pricing/price-versions/${draft.id}/rates`, { headers: STATE, data: { version: draft.version, ...rates } });
  expect(set.status()).toBe(200);
  const published = await page.request.post(`/api/admin/pricing/price-versions/${draft.id}/publish`, { headers: STATE, data: { version: (await set.json()).version, replacesVersionId: null } });
  expect(published.status()).toBe(200);
}

// Phase 1 criterion: create a race with an edition, package, hotel and extra in the panel, publish it and see it on the website.
// The public pages are task 1.3, so "see it" is checked on the public catalogue API that those pages read.
const raceDate = daysFromToday(186);
const year = yearOf(raceDate);

test('create_publish_and_view_race', async ({ page }) => {
  test.setTimeout(150_000);
  const run = `e2e${Date.now().toString(36)}`;
  // The hotel list shows the first 500 by name, and other runs leave many "Riverside Hotel" rows: a leading digit keeps this one in view.
  const hotelName = `0 ${run} Riverside Hotel`;
  const raceName = `${run} Coast Marathon`;
  const slug = `${run}-coast-marathon`;
  await signIn(page, owner('E2E_STAFF_4'));

  // A hotel.
  await page.goto('/admin/hotels');
  await expect(page.getByRole('heading', { level: 1, name: 'Hotels' })).toBeVisible();
  let f = formWith(page, 'Add hotel');
  await f.getByLabel(label('Name')).fill(hotelName);
  await f.getByLabel('Address').fill('1 River Street');
  await f.getByLabel('City').fill('Brisbane');
  await f.getByRole('button', { name: 'Add hotel', exact: true }).click();
  await expect(page.getByText('Hotel added.')).toBeVisible();

  // A race, its distance and an edition.
  await page.goto('/admin/races');
  await expect(page.getByRole('heading', { level: 1, name: 'Races' })).toBeVisible();
  // Task 19.8: "New race" is a card at the top of the list; it is open on an empty list and folded away otherwise.
  await openNewRace(page);
  f = formWith(page, 'Add race');
  await f.getByLabel(label('Name')).fill(raceName);
  await f.getByLabel('City').fill('Gold Coast');
  await f.getByLabel('Summary').fill('A flat, fast course by the beach.');
  await f.getByRole('button', { name: 'Add race', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/races\/[0-9a-f-]{36}$/);
  const raceUrl = page.url();
  await expect(page.getByRole('heading', { level: 2, name: raceName })).toBeVisible();

  f = formWith(page, 'Add distance');
  await f.getByLabel(label('Name')).fill('Marathon');
  await f.getByRole('button', { name: 'Add distance', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Distances' }).getByRole('cell', { name: '42.195 km' })).toBeVisible();

  // Task 19.fix-10: the form follows the kind. A half marathon is named and measured by itself; a kind with no usual length
  // leaves the length empty; an unusual length is warned about and can still be saved.
  f = formWith(page, 'Add distance');
  await f.getByLabel('Kind').selectOption('half');
  await expect(f.getByLabel(label('Name'))).toHaveValue('Half marathon');
  await expect(f.getByLabel('Length in metres')).toHaveValue('21097');
  await f.getByLabel('Kind').selectOption('other');
  await expect(f.getByLabel('Length in metres')).toHaveValue('');
  await f.getByLabel('Length in metres').fill('12345');
  await f.getByLabel('Kind').selectOption('half');
  await expect(f.getByLabel('Length in metres')).toHaveValue('12345');
  await expect(f.getByRole('status').filter({ hasText: 'A half marathon is usually about 21.1 km' })).toBeVisible();
  await f.getByLabel('Length in metres').fill('21097');
  await expect(f.getByText('is usually about')).toHaveCount(0);
  await f.getByRole('button', { name: 'Add distance', exact: true }).click();
  const distances = page.getByRole('table', { name: 'Distances' });
  await expect(distances.getByRole('cell', { name: '21.097 km' })).toBeVisible();
  await expect(distances.getByRole('cell', { name: 'Half marathon', exact: true }).first()).toBeVisible();

  // Task 19.8: the editions are on their own tab, a real link whose address says so.
  await page.getByRole('tab', { name: 'Editions & packages' }).click();
  await expect(page).toHaveURL(/\/admin\/races\/[0-9a-f-]{36}\?tab=editions$/);
  await expect(page.getByRole('tab', { name: 'Editions & packages' })).toHaveAttribute('aria-selected', 'true');
  f = formWith(page, 'Add edition');
  await f.getByLabel('Year').fill(String(year));
  await f.getByLabel('Start date').fill(raceDate);
  await f.getByLabel('End date').fill(raceDate);
  await f.getByRole('button', { name: 'Add edition', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/editions\/[0-9a-f-]{36}$/);
  const editionUrl = page.url();
  // The date is not confirmed, and the panel says so in plain sight.
  await expect(page.getByRole('note').filter({ hasText: 'The dates for this edition are not confirmed' })).toBeVisible();

  // Stock: entries, rooms and extras, plus a pool that is nearly gone to trigger the low-stock warning.
  const addPool = async (kind: string, label: string, capacity: string, threshold = '') => {
    const pf = formWith(page, 'Add places');
    await pf.getByLabel('Label').fill(label);
    await pf.getByLabel('Kind').selectOption({ label: kind });
    await pf.getByLabel('Capacity').fill(capacity);
    await pf.getByLabel('Warn me when this many are left').fill(threshold);
    await pf.getByRole('button', { name: 'Add places', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Places available' }).getByRole('rowheader', { name: label })).toBeVisible();
  };
  await addPool('Entries', 'Entry places', '10', '2');
  await addPool('Rooms', 'Room places', '10');
  await addPool('Extras', 'Extra stock', '10');
  await expect(page.getByRole('status').filter({ hasText: 'Low stock' })).toHaveCount(0);
  await addPool('Entries', 'Nearly full entries', '2', '2');
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Low stock: 1 to check' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '2 of 2 left' })).toBeVisible();

  // A package.
  f = formWith(page, 'Add package');
  await f.getByLabel(label('Name')).fill('Race weekend');
  await f.getByLabel('Web address ending').fill('race-weekend');
  await f.getByLabel('Check-in date').fill(daysFromToday(184));
  await f.getByLabel('Check-out date').fill(daysFromToday(188));
  await f.getByLabel('Balance due date').fill(daysFromToday(123));
  await f.getByRole('button', { name: 'Add package', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/packages\/[0-9a-f-]{36}$/);
  const packageUrl = page.url();

  // Opening needs a deposit, among other things (task 16.3): the button is inactive and the list says what is missing.
  await expect(page.getByRole('button', { name: 'Open for booking' })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#open-missing').getByText('Set the deposit (step 6).')).toBeVisible();

  // Deposit (typed in dollars, stored as cents by the API), who can book, entry, hotel, room and extra.
  f = page.locator('form', { has: page.getByLabel('Deposit type') });
  await f.getByLabel('Deposit type').selectOption({ label: 'Fixed amount per person' });
  await f.getByLabel('Amount (AUD)').fill('500');
  await f.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Deposit: AUD 500.00 per person.')).toBeVisible();
  await page.getByLabel('Runner, race entry included').check();
  await formWith(page, 'Save changes').filter({ has: page.getByLabel('Supporter (not racing)') }).getByRole('button', { name: 'Save changes' }).click();

  f = formWith(page, 'Add entry option');
  // Task 19.6: shared stock is chosen under "Use other places (advanced)"; by default each distance gets its own.
  await f.getByText('Use other places (advanced)').click();
  await f.getByLabel('Entry places').selectOption({ label: 'Entry places' });
  await f.getByRole('button', { name: 'Add entry option' }).click();
  await expect(page.getByText('Marathon, from Entry places')).toBeVisible();

  f = formWith(page, 'Add hotel');
  await f.getByLabel(label('Hotel')).selectOption({ label: `${hotelName} (Brisbane)` });
  await f.getByRole('button', { name: 'Add hotel', exact: true }).click();
  await expect(page.getByRole('heading', { level: 3, name: new RegExp(hotelName) })).toBeVisible();
  await page.getByText(/Add a room to/).click();
  f = formWith(page, 'Add room');
  await f.getByLabel('Room name').fill('Double room');
  await f.getByText('Use other places (advanced)').click();
  await f.getByLabel('Room places').selectOption({ label: 'Room places' });
  await f.getByRole('button', { name: 'Add room', exact: true }).click();
  await expect(page.getByText(/Double room \(Double\), 1 to 2 people, from Room places/)).toBeVisible();

  // Since task 16.1b extras are made once in the race ("Extras and experiences") and ticked in the package.
  const packageUrlNow = page.url();
  await page.goto(`${raceUrl}?tab=editions`);
  f = formWith(page, 'Add to catalogue');
  await f.getByLabel(label('Name')).fill('City tour');
  await f.getByRole('button', { name: 'Add to catalogue', exact: true }).click();
  await expect(page.getByRole('rowheader', { name: 'City tour' })).toBeVisible();
  await page.goto(packageUrlNow);
  await page.getByLabel('Offer City tour in this package').click();
  await expect(page.getByText('Settings for City tour in this package')).toBeVisible();
  await page.getByText('Settings for City tour in this package').click();
  f = formWith(page, 'Save changes').filter({ has: page.getByLabel('Most per booking') });
  await f.getByLabel(label('Places available')).selectOption({ label: 'Extra stock' });
  await f.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Saved.').last()).toBeVisible();
  await expect(page.getByText(/City tour \(Excursion, per person, Everyone\)/)).toBeVisible();

  // Preview: staff can see the draft; the public site cannot.
  // Task 19.6: "Preview as a visitor" is under "More" in the bar.
  const more = page.getByRole('region', { name: 'Package actions' });
  await more.getByText('More', { exact: true }).click();
  await more.getByRole('link', { name: 'Preview as a visitor' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Package preview' })).toBeVisible();
  await expect(page.getByRole('note').filter({ hasText: 'not visible on the website yet' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Race weekend' })).toBeVisible();
  await expect(page.getByText('Marathon: Available')).toBeVisible();
  await expect(page.getByText('Prices are not shown yet.')).toBeVisible();
  await expect(page.getByText('Guaranteed entry', { exact: true })).toHaveCount(0);
  expect((await publicRace(page, slug)).status()).toBe(404);

  // Publish: race, edition, then package. Only then is it public.
  await page.goto(raceUrl);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Current status: Published.')).toBeVisible();
  await page.goto(editionUrl);
  await page.getByRole('button', { name: 'Announce' }).click();
  await expect(page.getByText('Current status: Announced.')).toBeVisible();
  await page.goto(packageUrl);
  expect((await publicRace(page, slug)).status()).toBe(200);
  expect((await (await publicRace(page, slug)).json()).editions[0].packages).toEqual([]); // the package is still a draft
  // Since task 2.1 a package opens only with complete prices in force. There is no price screen yet, so publish
  // them through the pricing API (every missing rate at A$100), the way a future panel screen will.
  await publishPricesThroughApi(page, packageUrl.split('/').pop()!);
  // The checklist is read when the page loads (task 16.3): load it again to see the prices just published behind its back.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Open for booking' })).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'Open for booking' }).click();
  await expect(page.getByText('Current status: Open for booking.')).toBeVisible();
  const body = await (await publicRace(page, slug)).json();
  expect(body).toMatchObject({ slug, editions: [{ year, dateConfirmed: false, packages: [{ slug: 'race-weekend', saleStatus: 'open', guaranteedEntry: false }] }] });
  expect(JSON.stringify(body)).not.toMatch(/capacity|consumed/);
  const pub = await (await page.request.get(`/api/catalogue/races/${slug}/editions/${year}/packages/race-weekend`)).json();
  expect(pub).toMatchObject({ hotels: [{ rooms: [{ availability: 'available' }] }], extras: [{ availability: 'available' }], entries: [{ availability: 'available' }] });
  // And on the website itself (task 1.3): the race page lists the open package and flags the unconfirmed date.
  await page.goto(`/races/${slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(raceName);
  await expect(page.getByRole('heading', { level: 3, name: `${year} edition` })).toBeVisible();
  await expect(page.getByRole('heading', { level: 4, name: 'Race weekend' })).toBeVisible();
  await expect(page.getByRole('note').filter({ hasText: /not (yet )?confirmed/i })).toBeVisible();
  await expect(page.getByText('Guaranteed entry')).toHaveCount(0);
  await page.goto(`/races?q=${run}`);
  await expect(page.getByRole('link', { name: new RegExp(raceName) }).first()).toBeVisible();
  await page.goto('/admin/races');
  await searchRaces(page, run);
  await expect(page.getByRole('link', { name: raceName, exact: true })).toBeVisible();

  // Copy the package to the next edition.
  await page.goto(`${raceUrl}?tab=editions`);
  f = formWith(page, 'Add edition');
  await f.getByLabel('Year').fill(String(year + 1));
  await f.getByRole('button', { name: 'Add edition', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/editions\/[0-9a-f-]{36}$/);
  await page.goto(packageUrl);
  // Task 19.6: "Duplicate package" is under "More" in the bar.
  const bar = more;
  await bar.getByText('More', { exact: true }).click();
  await bar.getByRole('button', { name: 'Duplicate package' }).click();
  f = formWith(page, 'Duplicate package');
  await f.getByLabel('Copy into edition').selectOption({ label: String(year + 1) });
  await f.getByLabel('Web address ending').fill(`race-weekend-${year + 1}`);
  await f.getByLabel('Check-in date').fill(daysFromToday(555));
  await f.getByLabel('Check-out date').fill(daysFromToday(558));
  await f.getByLabel('Balance due date').fill(daysFromToday(494));
  await f.getByRole('button', { name: 'Duplicate package' }).click();
  await expect(page).toHaveURL(/\/admin\/packages\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Current status: Draft.')).toBeVisible();
  await expect(page.getByText('Deposit: AUD 500.00 per person.')).toBeVisible();
  await expect(page.getByText('Marathon, from Entry places')).toBeVisible();
  expect((await page.request.get(`/api/catalogue/races/${slug}/editions/${year + 1}/packages/race-weekend-${year + 1}`)).status()).toBe(404);
});

test('catalogue_csv_check_import_and_export', async ({ page }) => {
  test.setTimeout(120_000);
  const run = `e2c${Date.now().toString(36)}`;
  await signIn(page, owner('E2E_STAFF_5'));
  await page.goto('/admin/races');
  const header = 'slug,name,countryCode,city,timeZone,raceType,typicalMonth,summary,websiteUrl';
  const row = (s: string) => `${s},${s} Run,AU,Cairns,Australia/Brisbane,road,6,A scenic course.,`;

  // A bad file imports nothing and says where the problem is, without echoing the value.
  const file = page.getByLabel('CSV file');
  await file.setInputFiles({ name: 'races.csv', mimeType: 'text/csv', buffer: Buffer.from([header, row(`${run}-a`).replace(',AU,', ',Australia,')].join('\n')) });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('The file has problems. Nothing was imported.')).toBeVisible();
  await expect(page.getByText('Row 1, column countryCode: the value is not valid')).toBeVisible();

  // A good file: check, then import. Imported races are drafts.
  await file.setInputFiles({ name: 'races.csv', mimeType: 'text/csv', buffer: Buffer.from([header, row(`${run}-a`), row(`${run}-b`)].join('\n')) });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('The file is valid: 2 rows ready to import.')).toBeVisible();
  await page.getByRole('button', { name: 'Import records' }).click();
  await expect(page.getByText('Imported 2 records.')).toBeVisible();
  await searchRaces(page, run);
  await expect(page.getByRole('table', { name: 'Races' }).getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('table', { name: 'Races' }).getByRole('cell', { name: 'Draft' })).toHaveCount(2);

  // The same names again are refused; the export carries them.
  await page.getByLabel('CSV file').setInputFiles({ name: 'again.csv', mimeType: 'text/csv', buffer: Buffer.from([header, row(`${run}-a`)].join('\n')) });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('this web address is already used').first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^catalogue-races-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await readFile((await download.path())!, 'utf8');
  expect(text).toContain(`${run}-a`);
  expect(text).toContain('slug,name,countryCode');
  // None of them is public.
  expect((await page.request.get(`/api/catalogue/races/${run}-a`)).status()).toBe(404);
});
