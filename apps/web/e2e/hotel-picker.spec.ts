import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

// Task 16.5: "Add a hotel" lists the race's city first (or only), and the public builder names the hotel on each room.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_65 ?? '{}') as Staff;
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

test('hotel_picker_by_race_city_and_hotel_names_on_rooms', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, owner());
  const run = Date.now().toString(36);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
    const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  const raceSlug = `picker-${run}`;
  const packageSlug = `weekend-${run}`;
  const race = await call('post', '/admin/catalogue/races', { slug: raceSlug, name: text(`Picker Run ${run}`), countryCode: 'AU', city: 'Hobart', timeZone: 'Australia/Hobart', raceType: 'road', summary: text('A hilly course.') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const roomPool = (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind: 'room', label: 'Rooms', capacity: 10, lowStockThreshold: 2 })).id as string;
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: packageSlug, name: text(`Weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } });
  const mkHotel = (name: string, city: string, countryCode: string) => call('post', '/admin/catalogue/hotels', { name, address: '1 Main Street', city, countryCode, starRating: 4 });
  const near = await mkHotel(`Waterfront ${run}`, 'Hobart', 'AU');
  const nearTwo = await mkHotel(`Harbour ${run}`, 'Hobart', 'AU');
  await mkHotel(`Faraway ${run}`, 'Cairns', 'AU');

  // The panel: only the race's city by default, everything with the checkbox.
  await page.goto(`/admin/packages/${pkg.id}`);
  const select = page.locator('#link-hotel-hotelId');
  await expect(select.locator('option', { hasText: `Waterfront ${run}` })).toHaveCount(1);
  await expect(select.locator('option', { hasText: `Faraway ${run}` })).toHaveCount(0);
  await expect(page.getByText('Showing only hotels in Hobart.')).toBeVisible();
  await page.getByLabel('Show hotels in all cities').check();
  await expect(select.locator('option', { hasText: `Faraway ${run}` })).toHaveCount(1);
  expect(await select.locator('option').first().textContent()).toContain('Hobart');
  // The panel frame has no header or footer landmark on any admin page (see admin-gateway-wizard.spec.ts).
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // The builder: two hotels with the same room name, told apart by hotel.
  for (const h of [near, nearTwo]) {
    const linked = await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: h.id });
    const ph = linked.hotels.find((x: { hotel: { id: string } }) => x.hotel.id === h.id);
    await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${ph.id}/rooms`, { roomType: 'double', name: text('Double or twin room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
  }
  const full = await call('get', `/admin/catalogue/packages/${pkg.id}`);
  const draft = await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'Prices' });
  const roomRates = full.hotels.flatMap((h: { rooms: Array<{ id: string }> }) => h.rooms).flatMap((r: { id: string }) => [1, 2].map((occupancy) => ({ roomOptionId: r.id, occupancy, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' })));
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, { version: draft.version, roomRates, participationRates: [{ participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }], extraRates: [] });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['supporter'] });
  const lists = await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`);
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.version, replacesVersionId: lists.lastId ?? null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  const ed = await call('get', `/admin/catalogue/editions/${edition.id}`);
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: ed.version });
  const fresh = await call('get', `/admin/catalogue/packages/${pkg.id}`);
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: fresh.version });

  await page.goto(`/races/${raceSlug}/build?edition=${trip.year}&package=${packageSlug}`);
  const room = page.locator('#room-0');
  await expect(room.locator('option', { hasText: `Waterfront ${run}: Double or twin room` })).toHaveCount(1);
  await expect(room.locator('option', { hasText: `Harbour ${run}: Double or twin room` })).toHaveCount(1);
  await expect(page.getByTestId('quote-total')).toBeVisible();
  // The price breakdown names the hotel too, not just the select.
  await expect(page.locator('li:visible, span:visible, dt:visible, dd:visible, p:visible').filter({ hasText: `Waterfront ${run}: Double or twin room` }).first()).toBeVisible();
  expect(await auditPage(page)).toEqual([]);
});
