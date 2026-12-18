import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';

// Task 19.3 (plan docs/plans/19.3.md): the search at the top of the panel. The owner presses "/", types a name without its
// accent, sees the customer under "Customers" and a race under "Races", chooses with the arrow keys and opens the record
// with Enter. A member of staff who may only read races finds the race and gets no "Customers" group at all.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const staff = (slot: string): Staff => JSON.parse(process.env[`E2E_STAFF_${slot}`] ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const STATE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const text = (s: string) => ({ 'en-AU': s });
/** Letters only, unique per run, so the folded names are predictable and leftovers never match. */
const tag = Date.now().toString(36).replace(/\d/g, (d) => 'bcdfghjklm'[Number(d)]!);
const LABEL = 'Find customers, bookings, races and packages';

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function call(page: Page, path: string, data: object): Promise<{ id: string }> {
  const res: APIResponse = await page.request.post(`/api${path}`, { headers: STATE, data });
  const body = await res.json().catch(() => ({}));
  if (res.status() >= 300) throw new Error(`post ${path}: ${res.status()} ${JSON.stringify(body)}`);
  return body as { id: string };
}

/** Machine-checkable WCAG 2.2 AA (task 8.3); the panel frame's missing footer landmark is the frame's. */
async function audit(page: Page) {
  const frame = (f: { rule: string; detail: string }) => f.rule === '1.3.1 landmarks' && /no (banner|contentinfo)/.test(f.detail);
  expect((await auditPage(page)).filter((f) => !frame(f))).toEqual([]);
}

test('the owner finds a customer without typing the accent and opens the record from the keyboard', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await signIn(page, staff('1931'));
  const customer = await call(page, '/admin/customers', { email: `maria.${tag}@example.test`, givenName: 'María', familyName: `Fernández${tag}`, countryOfResidence: 'AU' });
  const race = await call(page, '/admin/catalogue/races', { slug: `search-${tag}`, name: text(`Fernández${tag} Trail`), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'trail', summary: text('A trail race.') });

  // "/" from anywhere on the page jumps to the search (on Settings, a page already checked against WCAG 2.2 AA in 19.1).
  await page.goto('/admin/settings');
  await page.locator('#main').focus();
  await page.keyboard.press('/');
  const box = page.getByRole('combobox', { name: LABEL });
  await expect(box).toBeFocused();
  await box.fill(`fernandez${tag}`);
  const list = page.getByRole('listbox', { name: 'Search results' });
  await expect(list.getByRole('group', { name: 'Customers' }).getByRole('option', { name: new RegExp(`María Fernández${tag}`) })).toBeVisible();
  await expect(list.getByRole('group', { name: 'Races' }).getByRole('option', { name: new RegExp(`Fernández${tag} Trail`) })).toBeVisible();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('status').filter({ hasText: '2 results' })).toBeAttached();
  await audit(page);

  // Arrow Down chooses the first result (the customer); Enter opens it.
  await box.press('ArrowDown');
  const first = list.getByRole('option').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(box).toHaveAttribute('aria-activedescendant', (await first.getAttribute('id'))!);
  await box.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/admin/customers/${customer.id}$`));

  // Escape closes the list, then clears the field.
  await page.keyboard.press('Control+K');
  await expect(box).toBeFocused();
  await box.fill(`trail ${tag}`);
  await expect(list.getByRole('option', { name: new RegExp(`Fernández${tag} Trail`) })).toBeVisible();
  await box.press('Escape');
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await box.press('Escape');
  await expect(box).toHaveValue('');

  // A member of staff who may only read races finds the race and is told nothing about customers.
  const other = await browser.newPage();
  await signIn(other, staff('1932'));
  const box2 = other.getByRole('combobox', { name: LABEL });
  await box2.fill(`fernandez ${tag}`);
  const list2 = other.getByRole('listbox', { name: 'Search results' });
  await expect(list2.getByRole('option', { name: new RegExp(`Fernández${tag} Trail`) })).toBeVisible();
  await expect(list2.getByRole('group', { name: 'Customers' })).toHaveCount(0);
  await expect(list2).not.toContainText(`maria.${tag}`);
  await list2.getByRole('option', { name: new RegExp(`Fernández${tag} Trail`) }).click();
  await expect(other).toHaveURL(new RegExp(`/admin/races/${race.id}$`));
  await other.close();
});
