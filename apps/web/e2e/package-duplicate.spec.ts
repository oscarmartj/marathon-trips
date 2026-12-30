import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

// Task 16.4: "Duplicate package" copies a package as a draft into its own edition, with every part and its prices as a new draft.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_75 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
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

test('duplicate_package_in_the_same_edition_shows_a_draft_with_every_part', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, owner());
  const run = Date.now().toString(36);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
    const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  const race = await call('post', '/admin/catalogue/races', { slug: `dup-${run}`, name: text(`Duplicate Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const marathon = await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const pool = async (kind: string, label: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label, capacity: 10 })).id as string;
  const [entries, rooms, extraStock] = [await pool('entry', 'Marathon entries'), await pool('room', 'Rooms'), await pool('extra', 'Tour seats')];
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text('Race weekend'), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' },
  });
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: marathon.id, entryPoolId: entries });
  const hotel = await call('post', '/admin/catalogue/hotels', { name: `Old Camp ${run}`, address: '1 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 4 });
  const linked = await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: rooms });
  const withExtra = await call('post', `/admin/catalogue/packages/${pkg.id}/extras`, { kind: 'excursion', name: text('Reef tour'), pricingUnit: 'per_person', poolId: extraStock });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  const roomId = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).hotels[0].rooms[0].id as string;
  const draft = await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'Early prices' });
  await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '20000' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: marathon.id, amountPerPersonMinor: '30000' }],
    extraRates: [{ extraId: withExtra.extras[0].id, amountMinor: '12000' }],
  });

  await page.goto(`/admin/packages/${pkg.id}`);
  // Task 19.6: "Duplicate package" is under "More" in the sticky bar; choosing it shows the form and moves focus there.
  await expect(page.locator('section[aria-labelledby="package-duplicate-title"]')).toHaveCount(0);
  const bar = page.getByRole('region', { name: 'Package actions' });
  await bar.getByText('More', { exact: true }).click();
  await bar.getByRole('button', { name: 'Duplicate package' }).click();
  const section = page.locator('section[aria-labelledby="package-duplicate-title"]');
  await expect(section.getByLabel('Copy into edition')).toBeFocused();
  await expect(section.getByRole('heading', { name: 'Duplicate package' })).toBeVisible();
  expect((await auditPage(page)).filter((f) => !(f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail)))).toEqual([]);
  await expect(section.getByLabel('Copy into edition')).toHaveValue(edition.id);
  await expect(section.getByLabel('Name')).toHaveValue('Race weekend (copy)');
  await section.getByRole('button', { name: 'Duplicate package' }).click();

  await expect(page).not.toHaveURL(new RegExp(`/admin/packages/${pkg.id}$`));
  await expect(page.getByRole('heading', { level: 2, name: 'Race weekend (copy)' })).toBeVisible();
  await expect(page.getByText('Current status: Draft.')).toBeVisible();
  const copyId = page.url().split('/').pop()!;
  await expect(page.getByText('Marathon, from Marathon entries').first()).toBeVisible();
  await expect(page.getByText(/Double room \(Double\), 1 to 2 people, from Rooms/).first()).toBeVisible();
  await expect(page.getByText(`Old Camp ${run}`).first()).toBeVisible();
  await expect(page.getByText(/Reef tour \(/).first()).toBeVisible();

  // The data: same edition, a new slug, the deposit and who can book, and the prices as a new draft.
  const copy = await call('get', `/admin/catalogue/packages/${copyId}`);
  expect(copy).toMatchObject({ editionId: edition.id, saleStatus: 'draft', slug: `weekend-${run}-copy`, deposit: { mode: 'per_person', amountMinor: '50000' } });
  expect(copy.participationOptions.map((o: { type: string }) => o.type).sort()).toEqual(['runner_with_entry', 'supporter']);
  const versions = await call('get', `/admin/pricing/packages/${copyId}/price-versions`);
  expect(versions.items).toHaveLength(1);
  expect(versions.items[0]).toMatchObject({ status: 'draft', label: 'Copy of Early prices' });
  const rates = (await call('get', `/admin/pricing/price-versions/${versions.items[0].id}`)).rates;
  expect(rates.roomRates).toHaveLength(1);
  expect(rates.roomRates[0].roomOptionId).toBe(copy.hotels[0].rooms[0].id);
  expect(rates.extraRates[0]).toMatchObject({ extraId: copy.extras[0].id, amountMinor: '12000' });
  // The original still has its own draft, untouched.
  expect((await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).items).toHaveLength(1);
});
