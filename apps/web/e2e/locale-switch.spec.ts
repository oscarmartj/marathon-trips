import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

// Task 12.1: an owner switches es-ES on and off in the panel (real route, with the step-up code) and the web server that
// follows the switch (:3100, no ENABLED_LOCALES pin, see playwright.config.ts) shows it at once after the purge. The
// assertions on :3100 use pages rendered per request (the race list, the sitemap) or the proxy, because both web servers
// share the build's cache of generated pages.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
// Slot 34 is an owner (see global-setup.ts).
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_34 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const FOLLOWER = 'http://localhost:3100';

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** Second factor ten minutes old (signed in a while ago): an owner is still not asked on this non-critical switch. */
const staleStepUp = (email: string) =>
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stale-step-up.ts', email], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

/** The purge on the follower server, with the owner's session (cookies are not tied to a port). */
const purgeFollower = (request: APIRequestContext) =>
  request.post(`${FOLLOWER}/admin/settings/languages/refresh`, { headers: { Origin: FOLLOWER, 'X-MT-CSRF': '1' } });

/** The slow part of a switch (page load, ageing the second factor through a script): done before any timing starts. */
async function prepare(page: Page, reason: string) {
  await page.goto('/admin/settings/languages');
  await expect(page.getByRole('heading', { level: 1, name: 'Languages' })).toBeVisible();
  await expect(page.getByText('Before you switch Spanish on')).toBeVisible();
  await page.getByLabel('Reason (required, kept in the change history)').fill(reason);
  staleStepUp(owner().email);
}

/**
 * The switch itself and the saved message. Task fix-owner-step-up (requirement change, 2026-12-06): content.locale.manage
 * is not a critical permission, so an owner whose sign-in check is ten minutes old is no longer asked for a code.
 */
async function commit(page: Page, name: 'on' | 'off') {
  await page.getByRole('button', { name: `Switch Spanish (Spain) ${name}` }).click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /es-ES/ })).toContainText(name === 'on' ? 'Served' : 'Not served');
}

async function flip(page: Page, name: 'on' | 'off', reason: string) {
  await prepare(page, reason);
  await commit(page, name);
}

// Next.js's own headers: the 404 page is never stored; a generated page is shared for its revalidate (60 s) and its
// stale copy for up to a year minus that (the build's "Expire 1y").
const NOT_FOUND_CACHE = 'private, no-cache, no-store, max-age=0, must-revalidate';
const ISR_CACHE = 's-maxage=60, stale-while-revalidate=31535940';
/** Under the proxy's 30-second memory: a change seen faster than that came from the purge, not from the proxy re-reading. */
const PROXY_MEMORY_MS = 30_000;

test.use({ actionTimeout: 15_000 });

test('locale_switch_on_and_off_in_the_panel_shows_at_once_on_the_site', async ({ page }) => {
  test.setTimeout(180_000);
  const request = page.request;
  await signIn(page, owner());
  // Start from off, whatever an earlier run left.
  await page.goto('/admin/settings/languages');
  await expect(page.getByText('Before you switch Spanish on')).toBeVisible();
  if (await page.getByRole('button', { name: 'Switch Spanish (Spain) off' }).isVisible()) await flip(page, 'off', 'Reset before the e2e run');
  // The :3000 server is pinned for languages.spec.ts, and the panel says so.
  await expect(page.getByText(/pins its languages with ENABLED_LOCALES \(es-ES\)/)).toBeVisible();
  try {
    // Each switch: the slow steps first, then a purge so the follower's proxy reads the old state at a known time, then
    // switch, purge and expect the new state, all within the proxy's 30-second memory from that read. Only the memory
    // shared with the purge route can explain the change.
    await prepare(page, 'Native review done (e2e)');
    // The purge makes the follower read the list now: its proxy memory starts here.
    const warmedOff = Date.now();
    expect((await purgeFollower(request)).status()).toBe(200);
    const off = await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 });
    expect(off.status()).toBe(404);
    expect(off.headers()['cache-control']).toBe(NOT_FOUND_CACHE);
    expect((await request.get(`${FOLLOWER}/es-ES`, { maxRedirects: 0 })).status()).toBe(404);
    await commit(page, 'on');
    const purged = await purgeFollower(request);
    expect(purged.status()).toBe(200);
    expect(await purged.json()).toEqual({ ok: true, locales: ['en-AU', 'es-ES'] });
    const on = await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 });
    expect(Date.now() - warmedOff).toBeLessThan(PROXY_MEMORY_MS);
    expect(on.status()).toBe(200);
    expect(await on.text()).toContain('<html lang="es-ES"');
    // (The request above remembered Spanish, so the race list may come in Spanish: look for the switcher itself.)
    await page.goto(`${FOLLOWER}/races`);
    await expect(page.locator('nav.language-switcher')).toBeVisible();
    expect(await page.locator('link[rel="alternate"][hreflang="es-ES"]').getAttribute('href')).toBe(`${FOLLOWER}/es-ES/races`);
    const sitemapOn = await (await request.get(`${FOLLOWER}/sitemap.xml`)).text();
    expect(sitemapOn).toContain(`${FOLLOWER}/es-ES/about`);
    // Still incrementally generated, not rendered per request.
    expect((await request.get(`${FOLLOWER}/about`)).headers()['cache-control']).toBe(ISR_CACHE);

    // Off again, then purge: 404 straight away, no switcher, no es-ES in hreflang or the sitemap, the cookie ignored.
    await prepare(page, 'Back off after the e2e check');
    const warmedOn = Date.now();
    expect((await purgeFollower(request)).status()).toBe(200);
    expect((await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 })).status()).toBe(200);
    await commit(page, 'off');
    expect((await purgeFollower(request)).status()).toBe(200);
    const offAgain = await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 });
    expect(Date.now() - warmedOn).toBeLessThan(PROXY_MEMORY_MS);
    expect(offAgain.status()).toBe(404);
    expect(offAgain.headers()['cache-control']).toBe(NOT_FOUND_CACHE);
    expect((await request.get(`${FOLLOWER}/es-ES`, { maxRedirects: 0 })).status()).toBe(404);
    await page.context().addCookies([{ name: 'mt_locale', value: 'es-ES', domain: 'localhost', path: '/' }]);
    await page.goto(`${FOLLOWER}/races`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-AU');
    await expect(page.locator('nav.language-switcher')).toHaveCount(0);
    expect(await page.locator('link[rel="alternate"][hreflang="es-ES"]').count()).toBe(0);
    await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveCount(1);
    const sitemapOff = await (await request.get(`${FOLLOWER}/sitemap.xml`)).text();
    expect(sitemapOff).not.toContain('/es-ES');
    expect(sitemapOff).toContain('hreflang="x-default"');
  } finally {
    // Leave es-ES off for any later run (the other specs use the pinned server, so they are not affected meanwhile).
    await page.context().clearCookies({ name: 'mt_locale' });
    await page.goto('/admin/settings/languages');
    await expect(page.getByText('Before you switch Spanish on')).toBeVisible();
    if (await page.getByRole('button', { name: 'Switch Spanish (Spain) off' }).isVisible()) await flip(page, 'off', 'Cleanup after the e2e run');
  }
});
