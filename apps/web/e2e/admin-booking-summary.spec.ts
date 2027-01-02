import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type APIResponse, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { mediumDate, trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_1971 ?? '{}') as Staff;
const bookingReader = (): Staff => JSON.parse(process.env.E2E_STAFF_1972 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
const env = { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' };

async function signInStaff(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function signedInCustomer(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const { token, email } = JSON.parse(execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-customer.ts'], { cwd: apiDir, env, encoding: 'utf8' })) as { email: string; token: string };
  const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const page = await context.newPage();
  await page.goto(`/account/sign-in/verify#token=${token}`);
  await page.getByRole('button', { name: `Continue as ${email}` }).click();
  await expect(page).toHaveURL(/\/account$/);
  return { context, page };
}

/** Machine-checkable WCAG 2.2 AA (task 8.3); the panel frame's missing header and footer landmarks are the frame's. */
async function audit(page: Page) {
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
}

// Task 19.7: the booking page answers who, what and how much is owed. A customer books a runner and a supporter, the team
// approves, she pays the deposit with the simulator and names the runner. The page shows the trip, the room, the travellers
// by name and kind, the price as booked, "Paid · Balance due" and the cancellation line, all as the API sent them; Cancel is
// under "More actions" and still asks first. A session that may read bookings but not customers sees no names.
test('booking_summary_who_what_how_much_and_more_actions', async ({ page, browser }) => {
  test.setTimeout(480_000);
  const run = Date.now().toString(36);
  const raceName = `Noosa Run ${run}`;
  // A family name unique to this run, in letters only (names take no digits).
  const family = `Quill${run.replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]!)}`;
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signInStaff(page, owner());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get' | 'patch', path: string, data?: object): Promise<{ status: number; body: any }> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return { status: res.status(), body };
  };

  execFileSync('pnpm', ['exec', 'tsx', 'src/cli.ts', 'payments:simulator-account', '--name', `E2E simulator ${run}`], { cwd: apiDir, env, encoding: 'utf8' });
  const pages = (await call('get', '/admin/content/pages?pageSize=100')).body.items as Array<{ id: string; slug: string; locale: string; status: string; version: number }>;
  let terms = pages.find((p) => p.slug === 'terms' && p.locale === 'en-AU');
  if (!terms) terms = (await call('post', '/admin/content/pages', { slug: 'terms', kind: 'legal', title: 'Terms of booking', intro: 'Read these before you pay.', body: `First clause.\n\nSummary clause ${run}.` })).body;
  if (terms!.status !== 'published') await call('post', `/admin/content/pages/${terms!.id}/status`, { status: 'published', version: terms!.version });

  // ---- A package: a double room at Beach Hotel, a marathon entry and a supporter place ----
  const race = (await call('post', '/admin/catalogue/races', { slug: `noosa-${run}`, name: text(raceName), countryCode: 'AU', city: 'Noosa', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('Beaches.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `weekend-${run}`, name: text(`Race weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4,
    maxExtraNightsBefore: 1, maxExtraNightsAfter: 2, deposit: { mode: 'per_person', amountMinor: '50000' },
  })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = (await call('post', '/admin/catalogue/hotels', { name: `Beach Hotel ${run}`, address: '1 Main Street', city: 'Noosa', countryCode: 'AU', starRating: 4 })).body;
  const linked = (await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry', 'supporter'] });
  const full = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body;
  const roomId = full.hotels[0].rooms[0].id as string;
  const draft = (await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'E2E prices' })).body;
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '25000' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id, amountPerPersonMinor: '30000' }, { participationType: 'supporter', raceDistanceId: null, amountPerPersonMinor: '2500' }],
    extraRates: [],
  });
  const lists = (await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).body;
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.body.version, replacesVersionId: lists.lastId ?? null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  const ed = (await call('get', `/admin/catalogue/editions/${edition.id}`)).body;
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: ed.version });
  const fresh = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: fresh.version });

  // It sells under a cancellation policy that keeps 10%.
  const policy = (await call('post', '/admin/pricing/cancellation-policies', { name: `Ten per cent ${run}`, description: text('We keep 10%.') })).body;
  const tiered = (await call('put', `/admin/pricing/cancellation-policies/${policy.id}/tiers`, { version: policy.version, tiers: [{ minDaysBeforeDeparture: 0, penaltyMode: 'percent', penaltyBps: 1000, penaltyMinor: null, currency: null }] })).body;
  const active = (await call('post', `/admin/pricing/cancellation-policies/${policy.id}/activate`, { version: tiered.version })).body;
  const assigned = (await call('get', `/admin/pricing/packages/${pkg.id}/cancellation-policy`)).body;
  await call('put', `/admin/pricing/packages/${pkg.id}/cancellation-policy`, { policyId: active.id, version: assigned.version });

  // ---- The customer requests it (a runner and a supporter in the double: $1,325.00); the team approves ----
  const a = await signedInCustomer(browser);
  a.page.on('pageerror', (e) => pageErrors.push(e.message));
  const req = await a.page.request.post('/api/booking-requests', {
    headers: { ...STATE, 'Idempotency-Key': randomUUID() },
    data: { packageId: pkg.id, rooms: [{ roomOptionId: roomId, travellers: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id }, { participationType: 'supporter' }] }], contact: { givenName: 'Ada', familyName: 'Runner', phone: '+61 400 000 000', countryOfResidence: 'AU' }, cancellationPolicy: { id: active.id, digest: active.digest } },
  });
  expect(req.status()).toBe(201);
  const reference = (await req.json()).reference as string;
  const list = (await call('get', `/admin/bookings?status=requested&packageId=${pkg.id}`)).body.items as Array<{ id: string; reference: string }>;
  const bookingId = list.find((b) => b.reference === reference)!.id;

  // Before approval: the request, what to do next, and no payment plan yet.
  await page.goto(`/admin/bookings/${bookingId}`);
  const summary = page.locator('section[aria-labelledby="booking-summary-title"]');
  await expect(summary.getByRole('heading', { level: 2, name: `Booking ${reference}` })).toBeVisible();
  await expect(page.getByTestId('booking-next')).toContainText('Approve or decline this request by');
  await expect(page.getByTestId('booking-paid')).toHaveText('Paid $0.00. The payment plan is made when the request is approved.');
  await page.getByRole('button', { name: 'Approve request' }).click();
  await page.getByRole('dialog', { name: /^Approve request / }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Request approved. The customer has been emailed.')).toBeVisible();
  await expect(page.getByTestId('booking-paid')).toHaveText(new RegExp(`^Paid \\$0\\.00 · Balance \\$1,325\\.00 due ${mediumDate(trip.balanceDue)}$`));

  // ---- She pays the deposit ($1,000.00) and names the runner ----
  await a.page.goto(`/account/bookings/${reference}`);
  await a.page.getByRole('link', { name: /^Pay \$1,000\.00 now$/ }).click();
  await expect(a.page).toHaveURL(new RegExp(`/checkout/${reference}$`));
  await a.page.getByRole('checkbox', { name: /I have read and accept the booking terms/ }).check();
  await a.page.getByRole('button', { name: 'Pay now' }).click();
  await expect(a.page).toHaveURL(/\/api\/payments\/simulator\/checkout\//);
  await a.page.getByRole('button', { name: 'Pay (test)' }).click();
  await a.page.getByRole('link', { name: 'Back to the site' }).click();
  await expect(a.page.getByRole('heading', { level: 2, name: 'Payment received' })).toBeVisible({ timeout: 30_000 });
  // Traveller details open once the booking is confirmed: wait for it on her booking page, as the customer would.
  await a.page.getByRole('link', { name: 'View your booking' }).click();
  await expect(a.page).toHaveURL(new RegExp(`/account/bookings/${reference}$`));
  await expect(a.page.getByText('Booking confirmed.', { exact: true })).toBeVisible({ timeout: 30_000 });
  const named = await a.page.request.put(`/api/account/bookings/${reference}/travellers/1`, { headers: STATE, data: { givenName: 'Ada', familyName: family, dateOfBirth: '1985-07-02' } });
  expect([named.status(), named.status() === 200 ? '' : await named.text()]).toEqual([200, '']);

  // ---- The panel: who, what and how much is owed, from the API ----
  await page.goto(`/admin/bookings/${bookingId}`);
  await expect(summary).toContainText(`${raceName} ${trip.year}, Race weekend ${run}`);
  await expect(summary).toContainText(`Double room at Beach Hotel ${run}, 2 people`);
  const travellers = page.getByTestId('booking-travellers');
  await expect(travellers.getByRole('listitem')).toHaveText([`Ada ${family}: runner with a race entry (Marathon), lead traveller`, 'Traveller 2 (name not given yet): supporter']);
  const price = page.getByTestId('booking-price');
  await expect(price).toContainText('$1,000.00');
  await expect(price).toContainText('$325.00');
  await expect(price).toContainText('$1,325.00');
  await expect(page.getByTestId('booking-paid')).toHaveText(new RegExp(`^Paid \\$1,000\\.00 · Balance \\$325\\.00 due ${mediumDate(trip.balanceDue)}$`), { timeout: 30_000 });
  await expect(page.getByTestId('booking-if-cancelled')).toHaveText(/^If cancelled today: keep \$[0-9,]+\.\d{2}, refund \$[0-9,]+\.\d{2}\.$/);
  await expect(page.getByTestId('booking-next')).toContainText(`Waiting for the balance, due ${mediumDate(trip.balanceDue)}.`);
  await expect(page.getByRole('heading', { level: 2, name: 'Emails about this booking' })).toBeVisible();
  await audit(page);

  // ---- Cancel, Refunds and Changes are under "More actions", closed; Cancel still asks first ----
  await expect(page.getByRole('button', { name: 'Cancel booking' })).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: 'Refunds and disputes' })).toBeHidden();
  await page.locator('#booking-more > summary').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Cancel', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Refunds and disputes' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel booking' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('this cannot be undone');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await call('get', `/admin/bookings/${bookingId}`)).body.status).toBe('confirmed');
  await audit(page);

  // ---- The customer page: who she is, the booking with its status and balance, her emails ----
  await summary.getByRole('link', { name: 'Ada Runner' }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/[0-9a-f-]{36}$/);
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: reference }) });
  await expect(row).toContainText('Confirmed');
  await expect(row).toContainText('$1,325.00');
  await expect(row).toContainText(`$325.00, due ${mediumDate(trip.balanceDue)}`);
  await expect(page.getByRole('heading', { level: 2, name: 'Emails', exact: true })).toBeVisible();
  await audit(page);

  // ---- A session that may read bookings but not customers or payments: no names, no emails, no money ----
  const reader = await browser.newContext({ baseURL: 'http://localhost:3000' });
  const rp = await reader.newPage();
  await signInStaff(rp, bookingReader());
  await rp.goto(`/admin/bookings/${bookingId}`);
  await expect(rp.getByTestId('booking-travellers').getByRole('listitem')).toHaveText(['Traveller 1: runner with a race entry (Marathon), lead traveller', 'Traveller 2: supporter']);
  await expect(rp.getByText('Names are hidden: you need permission to see customers.')).toBeVisible();
  await expect(rp.getByText('Payments are hidden: you need permission to see payments.')).toBeVisible();
  await expect(rp.getByRole('heading', { level: 2, name: 'Emails about this booking' })).toHaveCount(0);
  expect(await rp.content()).not.toContain(family);

  // The team has the booking open, with "We called it off" untouched, when somebody else calls the race off (task 21.4).
  await page.goto(`/admin/bookings/${bookingId}`);
  await page.locator('#booking-more > summary').click();
  const cancelling = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'Cancel', exact: true }) }).last();
  const ours = cancelling.getByRole('checkbox', { name: /^We called it off/ });
  await expect(ours).not.toBeChecked();
  await expect(cancelling).toContainText('$132.50');
  await cancelling.getByLabel('Reason').fill('Race called off');

  // ---- Task 21.4: the race is called off. She is told so, with no amount and nothing to press ----
  const running = (await call('get', `/admin/catalogue/editions/${edition.id}`)).body;
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'cancelled', version: running.version });
  await a.page.goto(`/account/bookings/${reference}`);
  await expect(a.page.getByRole('heading', { name: 'This race has been called off' })).toBeVisible();
  await expect(a.page.getByRole('link', { name: 'Cancel this booking' })).toHaveCount(0);
  await a.page.goto(`/account/bookings/${reference}/cancel`);
  await expect(a.page.getByRole('heading', { name: 'This race has been called off' })).toBeVisible();
  await expect(a.page.getByText('We will contact you about your booking and your money.')).toBeVisible();
  await expect(a.page.locator('main')).not.toContainText('$');
  await expect(a.page.locator('main').getByRole('button')).toHaveCount(0);
  expect(await auditPage(a.page)).toEqual([]);

  // ---- The page that was open does not keep the penalty: it is refused, says why and ticks the box ----
  await cancelling.getByRole('button', { name: 'Cancel booking' }).click();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(cancelling.getByText('What cancelling this booking means has changed. Look at the new amounts and try again.')).toBeVisible();
  await expect(ours).toBeChecked();
  await expect(cancelling).toContainText('This race was called off, so "We called it off" is ticked');
  await expect(cancelling).toContainText('Called off by us: nothing kept');
  expect((await call('get', `/admin/bookings/${bookingId}`)).body.status).toBe('confirmed');

  // ---- The team: "We called it off" is ticked. Unticking it names what she would lose, and asks for it ----
  await page.goto(`/admin/bookings/${bookingId}`);
  await expect(page.getByTestId('booking-if-cancelled')).toHaveText('This race was called off. Decide what is kept, if anything, under More actions.');
  await page.locator('#booking-more > summary').click();
  await expect(ours).toBeChecked();
  await expect(cancelling).toContainText('Called off by us: nothing kept');
  await expect(cancelling.getByText('would still lose')).toHaveCount(0);
  await audit(page);
  await ours.uncheck();
  await expect(cancelling.getByText('The race was called off, and the customer would still lose $132.50.')).toBeVisible();
  await cancelling.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(dialog).toContainText('the customer loses $132.50');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await ours.check();
  await expect(cancelling.getByText('would still lose')).toHaveCount(0);
  expect((await call('get', `/admin/bookings/${bookingId}`)).body.status).toBe('confirmed');

  expect(pageErrors).toEqual([]);
  await Promise.all([a.context.close(), reader.close()]);
});
