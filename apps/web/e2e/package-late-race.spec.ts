import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_1973 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
/** How long the race's answer is held: a busy server (1 to 2.5 s were measured to break the old form). */
const HOLD_MS = 1500;

async function signInStaff(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

// Task 19.fix-5: the package page reads the race (its distances) after the package. The "Add entry option" form used to be
// mounted before that answer and mounted again when it came, with its defaults: the stock the person had chosen was lost
// and "Add entry option" then did nothing. Here the race answers late; the person chooses the stock as soon as the form is
// there and adds the option only after the answer has arrived, so a form that starts again would lose it.
test('package_entry_option_survives_a_late_race_answer', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, owner());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'get', path: string, data?: object): Promise<any> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request.post(`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  const race = await call('post', '/admin/catalogue/races', { slug: `late-${run}`, name: text(`Late Race ${run}`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Reef.') });
  const edition = await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' });
  await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') });
  const pool = await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind: 'entry', label: 'Shared entries', capacity: 10, lowStockThreshold: 2 });
  const pkg = await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4,
  });

  const raceUrl = new RegExp(`/api/admin/catalogue/races/${race.id}$`);
  await page.route(raceUrl, async (route) => {
    if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, HOLD_MS));
    await route.continue();
  });
  const raceAnswered = page.waitForResponse((r) => raceUrl.test(r.url()) && r.request().method() === 'GET');
  await page.goto(`/admin/packages/${pkg.id}`);

  // As soon as the form is there, the person picks the shared stock...
  const f = page.locator('form', { has: page.getByRole('button', { name: 'Add entry option', exact: true }) });
  await f.getByText('Use other places (advanced)').click();
  await f.getByLabel('Entry places').selectOption({ label: 'Shared entries' });
  // ...and adds the option after the race has answered: what was chosen is still there, and the click does its work.
  await raceAnswered;
  await expect(f.getByLabel(/^Distance/)).toContainText('Marathon');
  await expect(f.getByLabel('Entry places')).toHaveValue(pool.id);
  await f.getByRole('button', { name: 'Add entry option' }).click();
  await expect(page.getByText('Marathon, from Shared entries')).toBeVisible();
  expect((await call('get', `/admin/catalogue/packages/${pkg.id}`)).entryOptions.map((o: { entryPool: { id: string } }) => o.entryPool.id)).toEqual([pool.id]);
  expect(pageErrors).toEqual([]);
});
