import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday, yearOf } from '../../api/test/support/trip';

// Task 17.6: the new race page with data made through the API (race story, itinerary, a priced open package with a deposit,
// an extra) and a race with nothing open. Axe, no sideways scroll at 320 px, targets of at least 24 px, the accent colour on
// the main button, and the alert form kept on #alert-heading. One owner per test (a sign-in code works once).
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (n: 'E2E_STAFF_98' | 'E2E_STAFF_99'): Staff => JSON.parse(process.env[n] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
const script = (name: string, ...args: string[]): string => execFileSync('pnpm', ['exec', 'tsx', `scripts/${name}.ts`, ...args], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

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

/** A published race with its story and itinerary and an announced edition; `open` also makes one priced package, with an extra, and opens it. */
async function makeRace(page: Page, open: boolean) {
  const run = Date.now().toString(36);
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `page-${run}`, name: text(`Page Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one by the reef.'), firstEdition: { startDate: daysFromToday(304) } });
  const first = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
  const editionId = first.editions[0].id as string;
  await call(page, 'put', `/admin/catalogue/races/${race.id}/story`, {
    version: first.version, accent: 'sky',
    challengeFacts: [{ value: text('42.2 km'), label: text('Marathon, Saturday') }, { value: text('Warm'), label: text('Typical race day') }],
    knowBeforeYouGo: [text('Bring sun protection.')],
  });
  const edition0 = await call(page, 'get', `/admin/catalogue/editions/${editionId}`);
  await call(page, 'put', `/admin/catalogue/editions/${editionId}/itinerary`, {
    version: edition0.version,
    days: [
      { date: daysFromToday(303), title: text('Walk the esplanade'), text: text('A gentle look at the course.'), raceDay: false },
      { date: daysFromToday(304), title: text('Marathon'), text: {}, raceDay: true },
    ],
  });
  let packageId: string | null = null;
  if (open) {
    script('../src/cli', 'payments:simulator-account', '--name', `E2E race page simulator ${run}`);
    const distance = await call(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
    const pool = async (kind: string) => (await call(page, 'post', `/admin/catalogue/editions/${editionId}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).id as string;
    const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
    const pkg = await call(page, 'post', `/admin/catalogue/editions/${editionId}/packages`, {
      slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: daysFromToday(302), checkOutDate: daysFromToday(305), balanceDueDate: daysFromToday(243), maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' },
    });
    packageId = pkg.id as string;
    await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
    const hotel = await call(page, 'post', '/admin/catalogue/hotels', { name: 'Esplanade Hotel', address: '1 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 4 });
    const linked = await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
    await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
    await call(page, 'put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry'] });
    const extra = await call(page, 'post', `/admin/catalogue/races/${race.id}/extras`, { kind: 'excursion', name: text('Reef cruise'), description: text('A day out on the Great Barrier Reef.'), pricingUnit: 'per_person' });
    await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/extras`, { raceExtraId: extra.id });
    const full = await call(page, 'get', `/admin/catalogue/packages/${pkg.id}`);
    const roomId = full.hotels[0].rooms[0].id as string;
    const extraId = full.extras[0].id as string;
    const draft = await call(page, 'post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'Race page prices' });
    const rates = await call(page, 'put', `/admin/pricing/price-versions/${draft.id}/rates`, {
      version: draft.version,
      roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '25000' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' }],
      participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id, amountPerPersonMinor: '30000' }],
      extraRates: [{ extraId, amountMinor: '12000' }],
    });
    const lists = await call(page, 'get', `/admin/pricing/packages/${pkg.id}/price-versions`);
    await call(page, 'post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.version, replacesVersionId: lists.lastId ?? null });
  }
  const race1 = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
  await call(page, 'post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race1.version });
  const edition = await call(page, 'get', `/admin/catalogue/editions/${editionId}`);
  await call(page, 'post', `/admin/catalogue/editions/${editionId}/status`, { status: 'announced', version: edition.version });
  if (packageId) {
    const fresh = await call(page, 'get', `/admin/catalogue/packages/${packageId}`);
    await call(page, 'post', `/admin/catalogue/packages/${packageId}/sale-status`, { status: 'open', version: fresh.version });
  }
  return { slug: race.slug as string, name: `Page Run ${run}` };
}

async function reflowAndAxe(page: Page, path: string) {
  expect(await auditPage(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(path);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await auditPage(page)).toEqual([]);
}

test('race_page_with_an_open_package_shows_story_days_from_price_deposit_and_extras', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, owner('E2E_STAFF_98'));
  const race = await makeRace(page, true);

  await page.goto(`/races/${race.slug}`);
  await expect(page.getByRole('heading', { level: 1, name: race.name })).toBeVisible();
  // The accent colour tints the main button (sky, #7fd6ff) and the figures.
  await expect(page.getByRole('link', { name: 'Build your trip' }).first()).toHaveCSS('background-color', 'rgb(127, 214, 255)');
  await expect(page.getByText('42.2 km')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Know before you go' })).toBeVisible();
  await expect(page.getByText('Bring sun protection.')).toBeVisible();
  // Days: the race day is dark and said in words.
  const days = page.locator('#days .day-card');
  await expect(days).toHaveCount(2);
  await expect(days.nth(1)).toHaveClass(/day-card--race/);
  await expect(days.nth(1)).toContainText('Race day');
  // Packages: "From" price from the API (80000 for one person, 50000 each for two: the engine chose, the page only shows it),
  // what it corresponds to, the deposit, and the way to the builder.
  const card = page.locator('.pkg').first();
  await expect(card.getByText(/^From \$[\d,]+\.\d{2} per person$/)).toBeVisible();
  await expect(card.getByText(/Based on .*, staying at Esplanade Hotel\./)).toBeVisible();
  await expect(card.getByText('Deposit $500.00 per person')).toBeVisible();
  await expect(card.getByRole('link', { name: /Build this package/ })).toHaveAttribute('href', new RegExp(`/races/${race.slug}/build\\?edition=${yearOf(daysFromToday(304))}&package=weekend-`));
  // Extras of the race catalogue: name and description, no price.
  const extras = page.locator('.extra');
  await expect(extras).toHaveCount(1);
  await expect(extras).toContainText('Reef cruise');
  await expect(extras).toContainText('A day out on the Great Barrier Reef.');
  await expect(extras).not.toContainText('$');
  // A package is open, so there is no alert form.
  await expect(page.locator('#alert-heading')).toHaveCount(0);
  await reflowAndAxe(page, `/races/${race.slug}`);
});

test('race_page_with_nothing_open_keeps_the_alert_form_on_alert_heading_and_leaves_out_empty_sections', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, owner('E2E_STAFF_99'));
  const race = await makeRace(page, false);

  await page.goto(`/races/${race.slug}#alert-heading`);
  await expect(page.getByRole('heading', { level: 2, name: 'Be first to know when packages open' })).toHaveAttribute('id', 'alert-heading');
  await expect(page.getByRole('button', { name: 'Alert me' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Get an alert' }).first()).toHaveAttribute('href', '#alert-heading');
  await expect(page.getByText('No packages are on sale for this edition yet.')).toBeVisible();
  await expect(page.locator('.extra')).toHaveCount(0);
  await expect(page.getByText(/From \$/)).toHaveCount(0);
  await reflowAndAxe(page, `/races/${race.slug}`);
});
