import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 17.5: the new home page. The hero turns with CSS (no script): the first slide shows at once, choosing a slide with the
// keyboard stops the rotation, reduced motion keeps the first slide, and the page has no horizontal scroll at 320 px. The panel
// purges the home page after a collection changes, so a new collection shows up as a chip at once. Search goes to the race list.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_96 ?? '{}') as Staff;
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

async function publishedRace(page: Page, name: string, slug: string) {
  const race = await call(page, 'post', '/admin/catalogue/races', { slug, name: text(name), countryCode: 'AU', city: 'Cairns', timeZone: 'Australia/Brisbane', raceType: 'road', summary: text('A warm one.'), firstEdition: { startDate: daysFromToday(304) } });
  const detail = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
  await call(page, 'post', `/admin/catalogue/races/${race.id}/status`, { status: 'published', version: detail.version });
  const edition = await call(page, 'get', `/admin/catalogue/editions/${detail.editions[0].id}`);
  await call(page, 'post', `/admin/catalogue/editions/${detail.editions[0].id}/status`, { status: 'announced', version: edition.version });
  return { id: race.id as string, slug, name };
}

const shown = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((e) => getComputedStyle(e).visibility === 'visible' && Number(getComputedStyle(e).opacity) > 0.5));

test('home_hero_turns_without_script_stops_on_choice_and_respects_reduced_motion_and_collections_appear_at_once', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36);
  await signIn(page, owner());
  // Start from an empty featured list, whatever other runs left behind; then feature two races.
  const current = await call(page, 'get', '/admin/catalogue/featured-races');
  for (const r of current.items) await call(page, 'put', `/admin/catalogue/races/${r.id}/featured`, { featured: false, version: r.version });
  const alpha = await publishedRace(page, `Home ${run} Alpha`, `home-${run}-alpha`);
  const bravo = await publishedRace(page, `Home ${run} Bravo`, `home-${run}-bravo`);
  for (const race of [alpha, bravo]) {
    const d = await call(page, 'get', `/admin/catalogue/races/${race.id}`);
    await call(page, 'put', `/admin/catalogue/races/${race.id}/featured`, { featured: true, version: d.version });
  }
  await page.request.post('/admin/races/featured/refresh', { headers: WRITE });

  // A fresh visitor with scripts switched off: the page is complete and the first slide shows.
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const bare = await plain.newPage();
  await bare.goto('/');
  await expect(bare.getByRole('heading', { level: 1, name: 'Run the world. We sort the travel.' })).toBeVisible();
  expect(await shown(bare, '.home-hero__slide')).toEqual([true, false]);
  await expect(bare.getByRole('link', { name: new RegExp(`Home ${run} Alpha`) }).first()).toBeVisible();
  await plain.close();

  // With scripts on nothing changes: there is no script of ours, and the hero still turns by itself (about 7 seconds a slide).
  await page.goto('/');
  expect(await shown(page, '.home-hero__caption')).toEqual([true, false]);
  await expect.poll(() => shown(page, '.home-hero__caption'), { timeout: 15_000 }).toEqual([false, true]);

  // Keyboard: Tab to the slide buttons, choose the first with the arrow keys; the rotation stops there.
  await page.goto('/');
  const alphaDot = page.getByRole('radio', { name: `Home ${run} Alpha` });
  await alphaDot.focus();
  await expect(alphaDot).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const bravoDot = page.getByRole('radio', { name: `Home ${run} Bravo` });
  await expect(bravoDot).toBeChecked();
  expect(await shown(page, '.home-hero__slide')).toEqual([false, true]);
  expect(await shown(page, '.home-hero__caption')).toEqual([false, true]);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(8_500); // longer than one slide: nothing moves
  expect(await shown(page, '.home-hero__caption')).toEqual([false, true]);
  // The focus ring is visible and the pause switch is a real checkbox.
  await bravoDot.focus();
  const outline = await page.locator('label[for="hero-slide-1"]').evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
  await expect(page.getByRole('checkbox', { name: 'Pause slideshow' })).toBeVisible();

  // Pause switch: the animation is paused (not cancelled) while it is checked.
  await page.goto('/');
  await page.getByRole('checkbox', { name: 'Pause slideshow' }).check();
  expect(await page.locator('.home-hero__slide').first().evaluate((el) => getComputedStyle(el).animationPlayState)).toBe('paused');

  // Reduced motion: no animation at all, the first slide stays, the buttons still work.
  const calm = await browser.newContext({ reducedMotion: 'reduce' });
  const still = await calm.newPage();
  await still.goto('/');
  expect(await still.locator('.home-hero__slide').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await still.waitForTimeout(8_000);
  expect(await shown(still, '.home-hero__caption')).toEqual([true, false]);
  await still.getByRole('radio', { name: `Home ${run} Bravo` }).check({ force: true });
  expect(await shown(still, '.home-hero__caption')).toEqual([false, true]);
  await calm.close();

  // Search: the three fields go to the race list as its own filters.
  await page.goto('/');
  await page.getByLabel('Race or place').fill(`home-${run}`);
  await page.getByLabel('Month').selectOption('10');
  await page.getByLabel('Distance').selectOption('marathon');
  await page.getByRole('button', { name: 'Search races' }).click();
  await expect(page).toHaveURL(new RegExp(`/races\\?q=home-${run}&month=10&distance=marathon`));

  // A collection made in the panel shows on the home page at once (the panel asks for a fresh render), with a link that filters the list.
  await page.goto('/admin/races');
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Collections', exact: true }) });
  await section.locator('#collection-new-name').fill(`Home picks ${run}`);
  await section.locator('#collection-new-slug').fill(`home-picks-${run}`);
  await section.getByLabel('Published').check();
  await section.getByRole('button', { name: 'Add collection' }).click();
  await expect(section.getByText('Collection added.')).toBeVisible();
  await section.getByRole('button', { name: new RegExp(`Edit Home picks ${run}`) }).click();
  const editor = section.locator('[data-collection-editor]');
  await editor.getByLabel('Find a race to add').fill(alpha.slug);
  await editor.getByRole('button', { name: 'Search' }).click();
  await editor.getByLabel('Races found').selectOption({ label: alpha.name });
  await editor.getByRole('button', { name: 'Add race' }).click();
  await expect(editor.getByText(`${alpha.name} added.`)).toBeVisible();
  await page.goto('/');
  const chip = page.getByRole('navigation', { name: 'Race collections' }).getByRole('link', { name: `Home picks ${run}` });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page).toHaveURL(new RegExp(`/races\\?collection=home-picks-${run}`));
  await expect(page.getByRole('link', { name: alpha.name })).toBeVisible();
  await expect(page.getByRole('link', { name: bravo.name })).toHaveCount(0);

  // Tiles: both races are coming soon (no packages), each linking to its page where the alert form lives; the red band lists them.
  await page.goto('/');
  const tile = page.locator('.race-tile', { hasText: alpha.name });
  await expect(tile).toHaveClass(/race-tile--coming-soon/);
  await expect(tile.getByRole('link', { name: /Tell me when it opens/ })).toHaveAttribute('href', `/races/${alpha.slug}#alert-heading`);
  await expect(page.locator('#alerts').getByRole('link', { name: `Alert me: ${alpha.name}` })).toBeVisible();

  // Accessibility and reflow at desktop and at 320 px.
  expect(await auditPage(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await auditPage(page)).toEqual([]);
});
