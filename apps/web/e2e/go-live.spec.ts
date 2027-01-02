import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 19.5: "What's left before this trip is on sale". A trip set up through the API (race and edition still drafts, a
// complete package not open yet) goes from "Blocked" to visible on the public site using only the checklist's buttons.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_195 ?? '{}') as Staff;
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

async function must(r: Promise<Awaited<ReturnType<APIRequestContext['post']>>>, what: string) {
  const res = await r;
  expect(res.status(), `${what}: ${await res.text()}`).toBeLessThan(300);
  return res.json();
}

/** A draft race with a draft edition and a package that has everything it needs to open, except being opened. */
async function seedTrip(api: APIRequestContext, run: string) {
  const slug = `golive-${run}-marathon`;
  const race = await must(api.post('/api/admin/catalogue/races', {
    headers: WRITE,
    data: { slug, name: text(`Go live ${run} Marathon`), countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A flat, fast course.'), firstEdition: { startDate: daysFromToday(186) } },
  }), 'race');
  const editionId = (await (await api.get(`/api/admin/catalogue/races/${race.id}`)).json()).editions[0].id as string;
  const distance = await must(api.post(`/api/admin/catalogue/races/${race.id}/distances`, { headers: WRITE, data: { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') } }), 'distance');
  const pool = async (kind: string) => (await must(api.post(`/api/admin/catalogue/editions/${editionId}/pools`, { headers: WRITE, data: { kind, label: `${kind} ${run}`, capacity: 20 } }), `${kind} pool`)).id as string;
  const [entryPoolId, roomPoolId] = [await pool('entry'), await pool('room')];
  const pkgName = `Go live ${run} weekend`;
  const pkg = await must(api.post(`/api/admin/catalogue/editions/${editionId}/packages`, {
    headers: WRITE,
    data: { slug: `golive-${run}-weekend`, name: text(pkgName), checkInDate: daysFromToday(184), checkOutDate: daysFromToday(187), balanceDueDate: daysFromToday(122), maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' } },
  }), 'package');
  await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/entry-options`, { headers: WRITE, data: { raceDistanceId: distance.id, entryPoolId } }), 'entry option');
  const hotel = await must(api.post('/api/admin/catalogue/hotels', { headers: WRITE, data: { name: `Go live ${run} Hotel`, address: '1 Main Street', city: 'Brisbane', countryCode: 'AU', starRating: 4 } }), 'hotel');
  const linked = await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/hotels`, { headers: WRITE, data: { hotelId: hotel.id } }), 'link hotel');
  await must(api.post(`/api/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { headers: WRITE, data: { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId } }), 'room');
  const participation = await api.put(`/api/admin/catalogue/packages/${pkg.id}/participation`, { headers: WRITE, data: { types: ['runner_with_entry'] } });
  expect(participation.status()).toBe(200);
  // Prices: a draft that prices everything the package offers, published (the API says what is missing).
  const draft = await must(api.post(`/api/admin/pricing/packages/${pkg.id}/price-versions`, { headers: WRITE, data: { label: `Prices ${run}` } }), 'draft');
  const rooms: object[] = [];
  const parts: object[] = [];
  for (const m of draft.missing as Array<Record<string, unknown>>) {
    if (m.kind === 'room') rooms.push({ roomOptionId: m.roomOptionId, occupancy: m.occupancy, pricePerPersonMinor: '90000', extraNightPerPersonMinor: '20000' });
    if (m.kind === 'participation') parts.push({ participationType: m.participationType, raceDistanceId: m.raceDistanceId, amountPerPersonMinor: '30000' });
  }
  const rates = await api.put(`/api/admin/pricing/price-versions/${draft.id}/rates`, { headers: WRITE, data: { version: draft.version, roomRates: rooms, participationRates: parts, extraRates: [] } });
  expect(rates.status(), await rates.text()).toBe(200);
  const published = await api.post(`/api/admin/pricing/price-versions/${draft.id}/publish`, { headers: WRITE, data: { version: (await rates.json()).version, replacesVersionId: null } });
  expect(published.status(), await published.text()).toBe(200);
  return { slug, raceId: race.id as string, editionId, packageId: pkg.id as string, pkgName };
}

// The panel's pages have no site header or footer landmark (as in package-setup.spec.ts).
const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
const line = (page: Page, key: string, within?: string) => page.locator(`${within ?? ''} [data-line="${key}"]`.trim()).first();

test('a_trip_goes_from_blocked_to_visible_on_the_website_with_only_the_checklist_buttons', async ({ page, request }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, owner());
  const trip = await seedTrip(page.request, run);
  expect((await request.get(`/races/${trip.slug}`)).status()).toBe(404);

  // The package page: the twelve lines, and the truthful state of what visitors see.
  await page.goto(`/admin/packages/${trip.packageId}`);
  const list = page.getByRole('region', { name: "What's left before this trip is on sale" });
  await expect(list).toBeVisible();
  await expect(list.locator('[data-line]')).toHaveCount(12);
  await expect(line(page, 'website')).toHaveAttribute('data-state', 'blocked');
  await expect(line(page, 'website')).toContainText('Not on the website yet: the race is still a draft.');
  await expect(line(page, 'prices')).toHaveAttribute('data-state', 'done');
  await expect(line(page, 'racePublished')).toHaveAttribute('data-state', 'todo');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);

  // On the package page the line takes you to step 7, which has the one "Open for booking" button.
  await expect(line(page, 'open')).toHaveAttribute('data-state', 'todo');
  await expect(line(page, 'open').getByRole('link', { name: 'Go to Publish' })).toHaveAttribute('href', `/admin/packages/${trip.packageId}#package-step-publish-title`);
  await expect(page.getByRole('button', { name: 'Open for booking' })).toHaveCount(1);

  // The edition page: open the package from the checklist. It is open, but the list says it is hidden, never on the website.
  await page.goto(`/admin/editions/${trip.editionId}`);
  await expect(page.getByRole('region', { name: "What's left before this trip is on sale" })).toBeVisible();
  await line(page, 'open').getByRole('button', { name: 'Open for booking' }).click();
  await expect(line(page, 'open')).toHaveAttribute('data-state', 'blocked');
  await expect(line(page, 'open')).toContainText('Hidden: the race is still a draft.');
  await page.goto(`/admin/packages/${trip.packageId}`);
  await expect(page.getByText('Hidden: the race is still a draft. Publish the race to show it.')).toBeVisible();
  await expect(page.getByText('Open for booking: the package is shown on the website')).toHaveCount(0);

  // Back on the edition page: publish the race and show the edition, from the checklist only.
  await page.goto(`/admin/editions/${trip.editionId}`);
  await line(page, 'racePublished').getByRole('button', { name: 'Publish race' }).click();
  await expect(line(page, 'racePublished')).toHaveAttribute('data-state', 'done');
  await line(page, 'editionShown').getByRole('button', { name: 'Show this edition on the website' }).click();
  await expect(line(page, 'editionShown')).toHaveAttribute('data-state', 'done');
  await expect(line(page, 'open')).toHaveAttribute('data-state', 'done');
  await expect(line(page, 'website')).toHaveAttribute('data-state', 'done');
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
  const see = line(page, 'website').getByRole('link', { name: /See it on the website/ });
  await expect(see).toHaveAttribute('href', `/races/${trip.slug}`);

  // The public race page shows the package without waiting for the cache.
  await expect.poll(async () => (await request.get(`/races/${trip.slug}`)).status(), { timeout: 15_000 }).toBe(200);
  await expect.poll(async () => (await (await request.get(`/races/${trip.slug}`)).text()).includes(trip.pkgName), { timeout: 15_000 }).toBe(true);
});
