import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { trip } from '../../api/test/support/trip';

interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Slot 35 is an owner (see global-setup.ts).
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_35 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
const apiDir = join(__dirname, '..', '..', 'api');
const script = (name: string, ...args: string[]) =>
  execFileSync('pnpm', ['exec', 'tsx', `scripts/${name}.ts`, ...args], { cwd: apiDir, env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test.use({ actionTimeout: 15_000 });

// Task 12.2: create a customer email template in the panel, put wording into use, send a test to yourself, choose the
// template in an automation (limited to this spec's own package) and fire it with a real booking request. The emails go
// to a capturing sender (the development mailbox stand-in); only the customer gets the custom email and only the owner
// gets the test. The rule is switched off at the end.
test('custom_template_rule_and_test_send', async ({ page, browser }) => {
  test.setTimeout(300_000);
  const run = Date.now().toString(36);
  const name = `Race week hello ${run}`;
  const me = owner();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, me);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: 'post' | 'put' | 'get', path: string, data?: object): Promise<{ status: number; body: any }> => {
    const res: APIResponse = method === 'get' ? await page.request.get(`/api${path}`) : await page.request[method](`/api${path}`, { headers: STATE, data });
    const body = await res.json().catch(() => ({}));
    if (res.status() >= 300) throw new Error(`${method} ${path}: ${res.status()} ${JSON.stringify(body)}`);
    return { status: res.status(), body };
  };

  // The template: created in the panel, wording drafted, previewed and put into use.
  await page.goto('/admin/templates');
  await expect(page.getByRole('heading', { level: 1, name: 'Emails and documents' })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('The customer (a notice about their booking or quote)').check();
  await page.getByRole('button', { name: 'Create template' }).click();
  await expect(page.getByText(`“${name}” created.`)).toBeVisible();
  await expect(page.getByLabel('Template', { exact: true })).toHaveValue(/^custom\./);
  const key = await page.getByLabel('Template', { exact: true }).inputValue();
  await page.getByLabel('Subject').fill(`Race week for {{reference}} ${run}`);
  await page.getByLabel('Body').fill('Hi {{givenName}},\n\nRace week is close for {{trip}}. Your details: {{link}}\n\n{{brandName}}');
  await page.getByRole('button', { name: 'Preview with sample data' }).click();
  await expect(page.getByText(`Subject: Race week for BK-7QX4MD ${run}`)).toBeVisible();
  await page.getByRole('button', { name: 'Save as a new draft' }).click();
  await expect(page.getByText('Saved as draft revision 1.')).toBeVisible();
  await page.getByRole('button', { name: 'Put into use' }).click();
  await page.getByRole('dialog', { name: 'Put revision 1 into use?' }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Revision 1 is now in use.')).toBeVisible();
  // The test copy: to me only, and the panel says queued, never sent.
  await page.getByRole('button', { name: 'Send a test of revision 1 to my email address' }).click();
  await expect(page.getByText('A test of revision 1 is queued for your email address.')).toBeVisible();
  // A staff-only variable is refused for a customer template.
  await page.getByLabel('Body').fill('Open {{adminLink}}');
  await page.getByRole('button', { name: 'Preview with sample data' }).click();
  await expect(page.getByText('Body: the variable adminLink is not available in this template.')).toBeVisible();

  // This spec's own published, open, priced package, so the rule acts on nothing else.
  const race = (await call('post', '/admin/catalogue/races', { slug: `hello-${run}`, name: text(`Hello Run ${run}`), countryCode: 'AU', city: 'Hobart', timeZone: 'Australia/Hobart', raceType: 'road', summary: text('A coastal marathon.') })).body;
  const edition = (await call('post', `/admin/catalogue/races/${race.id}/editions`, { year: trip.year, startDate: trip.raceDay, endDate: trip.raceDay, dateStatus: 'confirmed' })).body;
  const distance = (await call('post', `/admin/catalogue/races/${race.id}/distances`, { kind: 'marathon', distanceMetres: 42195, name: text('Marathon') })).body;
  const pool = async (kind: string) => (await call('post', `/admin/catalogue/editions/${edition.id}/pools`, { kind, label: `${kind} pool`, capacity: 10, lowStockThreshold: 2 })).body.id as string;
  const [entryPool, roomPool] = [await pool('entry'), await pool('room')];
  const pkg = (await call('post', `/admin/catalogue/editions/${edition.id}/packages`, {
    slug: `hello-weekend-${run}`, name: text(`Hello weekend ${run}`), checkInDate: trip.start, checkOutDate: trip.end, balanceDueDate: trip.balanceDue, maxTravellers: 4, deposit: { mode: 'per_person', amountMinor: '50000' },
  })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/entry-options`, { raceDistanceId: distance.id, entryPoolId: entryPool });
  const hotel = (await call('post', '/admin/catalogue/hotels', { name: `Harbour Hotel ${run}`, address: '1 Pier Street', city: 'Hobart', countryCode: 'AU', starRating: 4 })).body;
  const linked = (await call('post', `/admin/catalogue/packages/${pkg.id}/hotels`, { hotelId: hotel.id })).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/hotels/${linked.hotels[0].id}/rooms`, { roomType: 'double', name: text('Double room'), minOccupancy: 1, maxOccupancy: 2, roomPoolId: roomPool });
  await call('put', `/admin/catalogue/packages/${pkg.id}/participation`, { types: ['runner_with_entry'] });
  const roomId = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body.hotels[0].rooms[0].id as string;
  const draft = (await call('post', `/admin/pricing/packages/${pkg.id}/price-versions`, { label: 'E2E prices' })).body;
  const rates = await call('put', `/admin/pricing/price-versions/${draft.id}/rates`, {
    version: draft.version,
    roomRates: [{ roomOptionId: roomId, occupancy: 1, pricePerPersonMinor: '80000', extraNightPerPersonMinor: '25000' }, { roomOptionId: roomId, occupancy: 2, pricePerPersonMinor: '50000', extraNightPerPersonMinor: '15000' }],
    participationRates: [{ participationType: 'runner_with_entry', raceDistanceId: distance.id, amountPerPersonMinor: '30000' }],
    extraRates: [],
  });
  const lists = (await call('get', `/admin/pricing/packages/${pkg.id}/price-versions`)).body;
  await call('post', `/admin/pricing/price-versions/${draft.id}/publish`, { version: rates.body.version, replacesVersionId: lists.lastId ?? null });
  await call('post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: race.version });
  const ed = (await call('get', `/admin/catalogue/editions/${edition.id}`)).body;
  await call('post', `/admin/catalogue/editions/${edition.id}/status`, { status: 'announced', version: ed.version });
  const fresh = (await call('get', `/admin/catalogue/packages/${pkg.id}`)).body;
  await call('post', `/admin/catalogue/packages/${pkg.id}/sale-status`, { status: 'open', version: fresh.version });

  // The rule: chosen in the panel's editor, which shows who receives each email; limited to this package.
  await page.goto('/admin/flags');
  const state = page.getByTestId('flag-state-module.automations');
  if ((await state.textContent()) !== 'On') {
    await page.getByRole('row', { name: /module\.automations/ }).getByRole('button').click();
    await expect(state).toHaveText('On');
  }
  await page.goto('/admin/automations');
  await page.getByLabel('Name', { exact: true }).fill(`Hello rule ${run}`);
  await page.getByLabel('Starts when').selectOption('bookings.booking.requested');
  await page.getByRole('button', { name: 'Add a condition' }).click();
  await page.getByLabel('Field').selectOption('packageId');
  await page.getByLabel('Comparison').selectOption('is');
  await page.getByLabel('Value', { exact: true }).fill(pkg.id);
  await page.getByLabel('What to do').selectOption('send_email');
  await page.getByLabel('Email', { exact: true }).selectOption({ label: `${name}, to the customer` });
  await page.getByRole('button', { name: 'Create automation' }).click();
  await expect(page).toHaveURL(/\/admin\/automations\/[0-9a-f-]{36}$/);
  const ruleId = /automations\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  await page.getByLabel(/I confirm the customer notices in this automation are service messages/).check();
  await page.getByRole('button', { name: 'Switch on for real' }).click();
  await expect(page.getByTestId('automation-state')).toHaveText('On');

  try {
    // A customer requests this package.
    const { email, token } = JSON.parse(script('e2e-customer')) as { email: string; token: string };
    const ctx = await browser.newContext({ baseURL: 'http://localhost:3000' });
    const shopper = await ctx.newPage();
    shopper.on('pageerror', (e) => pageErrors.push(e.message));
    await shopper.goto(`/account/sign-in/verify#token=${token}`);
    await shopper.getByRole('button', { name: `Continue as ${email}` }).click();
    await expect(shopper).toHaveURL(/\/account$/);
    await shopper.goto('/races');
    await shopper.getByLabel('Race or city').fill(`Hello Run ${run}`);
    await shopper.getByLabel('Race or city').press('Enter');
    await shopper.getByRole('link', { name: `Hello Run ${run}` }).first().click();
    await shopper.getByRole('link', { name: 'Build this package' }).first().click();
    await shopper.getByRole('link', { name: 'Request this trip' }).click();
    await shopper.getByLabel(/^Given name/).fill('Ada');
    await shopper.getByLabel(/^Family name/).fill('Runner');
    await shopper.getByRole('button', { name: 'Send booking request' }).click();
    await expect(shopper.getByRole('heading', { level: 1, name: 'Request received: this is not a confirmed booking yet' })).toBeVisible();
    await ctx.close();

    // What the background workers would do: deliver the event to this rule, run it, send the queued emails.
    const out = JSON.parse(script('e2e-mail', '--rule', ruleId, '--key', key, email, me.email)) as {
      sent: Array<{ to: string; subject: string }>;
      byKey: Array<{ to: string; status: string }>;
    };
    const custom = out.sent.filter((m) => m.subject.includes(`Race week for`) && !m.subject.startsWith('[Test]'));
    expect(custom).toHaveLength(1);
    expect(custom[0]!.to.toLowerCase()).toBe(email.toLowerCase());
    expect(custom[0]!.subject).toMatch(new RegExp(`^Race week for MT-[0-9A-Z]{6} ${run}$`));
    // Every email of this template, to any address, went to this customer.
    expect(out.byKey.length).toBe(1);
    expect(out.byKey.every((r) => r.to.toLowerCase() === email.toLowerCase() && r.status === 'sent')).toBe(true);
    // The test copy reached only the owner who asked for it.
    const tests = out.sent.filter((m) => m.subject.startsWith('[Test] '));
    expect(tests.map((m) => m.to.toLowerCase())).toEqual([me.email.toLowerCase()]);
    expect(tests[0]!.subject).toBe(`[Test] Race week for BK-7QX4MD ${run}`);
    expect(out.sent.some((m) => m.to.toLowerCase() === email.toLowerCase() && m.subject.startsWith('[Test]'))).toBe(false);

    // The run log says it sent the email.
    await page.reload();
    await expect(page.getByRole('table', { name: /Every time this automation ran/ })).toContainText('Send an email: done');
  } finally {
    await page.goto(`/admin/automations/${ruleId}`);
    if ((await page.getByTestId('automation-state').textContent()) !== 'Off') {
      await page.getByRole('button', { name: 'Switch off' }).click();
      await expect(page.getByTestId('automation-state')).toHaveText('Off');
    }
  }
  expect(pageErrors).toEqual([]);
});
