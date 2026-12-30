import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { trip } from '../../api/test/support/trip';

// Task 16.2: stock is easy and safe. The kind stays as chosen after an add, unused stock can change kind or be deleted (used stock
// says why it cannot), and a room or a distance's entries default to their own stock or offer to create it in the same step.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
// A sign-in code works once, so each test has its own owner.
const owner = (n: 'E2E_STAFF_50' | 'E2E_STAFF_51'): Staff => JSON.parse(process.env[n] ?? '{}') as Staff;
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (page: Page, method: 'post' | 'put' | 'get', path: string, data?: object): Promise<any> => {
  const res = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: WRITE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
};

/** A race with an edition, a marathon and a half marathon, one package and a hotel linked to it, and some stock that is not the hotel's. */
async function world(page: Page) {
  const run = Date.now().toString(36);
  const race = await call(page, 'post', '/admin/catalogue/races', { slug: `stock-${run}`, name: text(`Stock Run ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.') });
  const edition = await call(page, 'post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  const marathon = await call(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  await call(page, 'post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'half', distanceMetres: 21097, name: text('Half marathon') });
  const pool = async (kind: string, label: string, capacity = 10) => (await call(page, 'post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label, capacity })).id as string;
  const otherRooms = await pool('room', 'Rooms - Another hotel');
  const marathonEntries = await pool('entry', 'Marathon entries');
  const pkg = await call(page, 'post', `/admin/catalogue/editions/${edition.id}/packages`, { slug: `weekend-${run}`, name: text('Race weekend'), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4 });
  const hotel = await call(page, 'post', '/admin/catalogue/hotels', { name: `Old Camp ${run}`, address: '1 Main Street', city: 'Cairns', countryCode: 'AU', starRating: 4 });
  await call(page, 'post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id });
  return { run, race, edition, marathon, pkg, hotelName: hotel.name as string, otherRooms, marathonEntries, pool };
}

test('stock_kind_stays_unused_stock_changes_and_deletes_used_stock_explains', async ({ page }) => {
  await signIn(page, owner('E2E_STAFF_50'));
  const w = await world(page);
  // A used pool: an entry option refers to it.
  await call(page, 'post', `/admin/catalogue/packages/${w.pkg.id}/entry-options`, { raceDistanceId: w.marathon.id, entryPoolId: w.marathonEntries });

  await page.goto(`/admin/editions/${w.edition.id}`);
  const form = page.locator('form', { has: page.getByRole('button', { name: 'Add places', exact: true }) });
  const table = page.getByRole('table', { name: 'Places available' });
  const add = async (label: string, capacity: string) => {
    await form.getByLabel('Label').fill(label);
    await form.getByLabel('Capacity').fill(capacity);
    await form.getByRole('button', { name: 'Add places', exact: true }).click();
    await expect(table.getByRole('rowheader', { name: label })).toBeVisible();
  };

  // The kind chosen for the first pool is still chosen for the second.
  await form.getByLabel('Kind').selectOption({ label: 'Extras' });
  await add('Unused pool 1', '5');
  await expect(form.getByLabel('Kind')).toHaveValue('extra');
  await expect(form.getByLabel('Label')).toHaveValue('');
  await add('Unused pool 2', '5');
  await expect(form.getByLabel('Kind')).toHaveValue('extra');
  await expect(table.getByRole('row', { name: /Unused pool 2/ })).toContainText('Extras');

  // Unused stock created in the wrong kind changes kind.
  const edit1 = page.locator('details', { hasText: 'Edit Unused pool 1' });
  await edit1.locator('summary').click();
  await edit1.getByLabel('Kind').selectOption({ label: 'Rooms' });
  await edit1.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(table.getByRole('row', { name: /Unused pool 1/ })).toContainText('Rooms');

  // ...and unused stock is deleted.
  const edit2 = page.locator('details', { hasText: 'Edit Unused pool 2' });
  await edit2.locator('summary').click();
  await edit2.getByRole('button', { name: 'Delete Unused pool 2' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(table.getByRole('rowheader', { name: 'Unused pool 2' })).toHaveCount(0);
  await expect(table.getByRole('rowheader', { name: 'Unused pool 1' })).toBeVisible();

  // Stock a package uses cannot change kind or be deleted, and the panel says why.
  const used = page.locator('details', { hasText: 'Edit Marathon entries' });
  await used.locator('summary').click();
  await expect(used.getByLabel('Kind')).toHaveCount(0);
  await expect(used.getByRole('button', { name: /^Delete/ })).toHaveCount(0);
  await expect(used.getByText('cannot be deleted while 1 package, supplier or booking records use them')).toBeVisible();
  await expect(used.getByText('The kind stays Entries because')).toBeVisible();

  // The API refuses it too, with a clear code, and nothing changed.
  const res = await page.request.delete(`/api/admin/catalogue/pools/${w.marathonEntries}`, { headers: WRITE });
  expect(res.status()).toBe(409);
  expect((await res.json()).code).toBe('pool_in_use');
  expect((await auditPage(page)).filter((f) => f.rule !== '1.3.1 landmarks' && !f.detail.startsWith('<a>'))).toEqual([]);
});

test('room_and_entry_stock_default_to_their_own_or_offer_to_create_it', async ({ page }) => {
  await signIn(page, owner('E2E_STAFF_51'));
  const w = await world(page);
  await page.goto(`/admin/packages/${w.pkg.id}`);

  // Rooms: the hotel has no stock, so the page offers to create it (and does not pick the other hotel's stock). Task 19.6:
  // one stock per room type and hotel by default, made from "Places available"; the choice is under "Use other stock".
  await page.locator('summary', { hasText: `Add a room to ${w.hotelName}` }).click();
  const roomForm = page.locator('form', { has: page.getByRole('button', { name: 'Add room', exact: true }) });
  const roomStock = roomForm.getByLabel('Room places');
  await expect(roomStock.locator('option:checked')).toHaveText(`Add new places: Double rooms - ${w.hotelName}`);
  await roomForm.getByLabel('Room name').fill('Double room');
  await roomForm.getByLabel('Places available').fill('6');
  await roomForm.getByRole('button', { name: 'Add room', exact: true }).click();
  await expect(page.getByText(new RegExp(`Double room \\(Double\\), 1 to 2 people, from Double rooms - ${w.hotelName}`))).toBeVisible();
  const pools = (await call(page, 'get', `/admin/catalogue/editions/${w.edition.id}/pools`)) as Array<{ label: string; kind: string; capacity: number }>;
  expect(pools.find((p) => p.label === `Double rooms - ${w.hotelName}`)).toMatchObject({ kind: 'room', capacity: 6 });

  // The next double room of this hotel defaults to that stock; no second one is created.
  await expect(roomStock.locator('option:checked')).toHaveText(`Double rooms - ${w.hotelName}`);
  await expect(roomForm.getByLabel('Places available')).toHaveCount(0);
  await expect(roomForm.getByText(`Uses the places of “Double rooms - ${w.hotelName}” (6 in all).`)).toBeVisible();
  // Another room type gets its own stock, and sleeps the people of its type unless changed.
  await roomForm.getByLabel('Room type').selectOption({ label: 'Triple' });
  await expect(roomStock.locator('option:checked')).toHaveText(`Add new places: Triple rooms - ${w.hotelName}`);
  await expect(roomForm.getByText('People per room: 1 to 3 (change)')).toBeVisible();
  await roomForm.getByLabel('Room type').selectOption({ label: 'Double' });

  // Entries: a distance without stock offers to create "<distance> entries"; a distance with its own stock picks it.
  const entryForm = page.locator('form', { has: page.getByRole('button', { name: 'Add entry option', exact: true }) });
  await entryForm.getByLabel('Distance').selectOption({ label: 'Half marathon' });
  await expect(entryForm.getByLabel('Entry places').locator('option:checked')).toHaveText('Add new places: Half marathon entries');
  await entryForm.getByLabel('Distance').selectOption({ label: 'Marathon' });
  await expect(entryForm.getByLabel('Entry places').locator('option:checked')).toHaveText('Marathon entries');
  await entryForm.getByLabel('Distance').selectOption({ label: 'Half marathon' });
  await entryForm.getByLabel('Places available').fill('25');
  await entryForm.getByRole('button', { name: 'Add entry option', exact: true }).click();
  await expect(page.getByText('Half marathon, from Half marathon entries')).toBeVisible();
  const after = (await call(page, 'get', `/admin/catalogue/editions/${w.edition.id}/pools`)) as Array<{ label: string; kind: string; capacity: number }>;
  expect(after.find((p) => p.label === 'Half marathon entries')).toMatchObject({ kind: 'entry', capacity: 25 });
  expect((await auditPage(page)).filter((f) => f.rule !== '1.3.1 landmarks' && !f.detail.startsWith('<a>'))).toEqual([]);
});
