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

/** Second factor ten minutes old, so the switch asks for a fresh code (the API decides; this proves the prompt). */
const staleStepUp = (email: string) =>
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/e2e-stale-step-up.ts', email], { cwd: join(__dirname, '..', '..', 'api'), env: { ...process.env, APP_ENV: process.env.APP_ENV ?? 'test' }, encoding: 'utf8' });

/** The purge on the follower server, with the owner's session (cookies are not tied to a port). */
const purgeFollower = (request: APIRequestContext) =>
  request.post(`${FOLLOWER}/admin/settings/languages/refresh`, { headers: { Origin: FOLLOWER, 'X-MT-CSRF': '1' } });

async function flip(page: Page, name: 'on' | 'off', reason: string) {
  await page.goto('/admin/settings/languages');
  await expect(page.getByRole('heading', { level: 1, name: 'Languages' })).toBeVisible();
  await page.getByLabel('Reason (required, kept in the audit log)').fill(reason);
  staleStepUp(owner().email);
  await page.getByRole('button', { name: `Switch Spanish (Spain) ${name}` }).click();
  await expect(page.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
  await page.getByLabel('Authenticator code').fill(code(owner().secret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await expect(page.getByRole('row', { name: /es-ES/ })).toContainText(name === 'on' ? 'Served' : 'Not served');
}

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
    // Warm the follower's proxy with "off": the 404 is the site's page and never cached by a shared cache.
    expect((await purgeFollower(request)).status()).toBe(200);
    const off = await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 });
    expect(off.status()).toBe(404);
    expect(off.headers()['cache-control'] ?? '').toContain('no-store');
    expect((await request.get(`${FOLLOWER}/es-ES`, { maxRedirects: 0 })).status()).toBe(404);

    // On, then purge: 200 straight away (no waiting out the proxy's 30 seconds: the memory is shared with the purge).
    await flip(page, 'on', 'Native review done (e2e)');
    const purged = await purgeFollower(request);
    expect(purged.status()).toBe(200);
    expect(await purged.json()).toEqual({ ok: true, locales: ['en-AU', 'es-ES'] });
    const on = await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 });
    expect(on.status()).toBe(200);
    expect(await on.text()).toContain('<html lang="es-ES"');
    // (The request above remembered Spanish, so the race list may come in Spanish: look for the switcher itself.)
    await page.goto(`${FOLLOWER}/races`);
    await expect(page.locator('nav.language-switcher')).toBeVisible();
    expect(await page.locator('link[rel="alternate"][hreflang="es-ES"]').getAttribute('href')).toBe(`${FOLLOWER}/es-ES/races`);
    const sitemapOn = await (await request.get(`${FOLLOWER}/sitemap.xml`)).text();
    expect(sitemapOn).toContain(`${FOLLOWER}/es-ES/about`);
    // Still incrementally generated, not rendered per request.
    expect((await request.get(`${FOLLOWER}/about`)).headers()['cache-control'] ?? '').toMatch(/s-maxage=\d+/);

    // Off again, then purge: 404 straight away, no switcher, no es-ES in hreflang or the sitemap, the cookie ignored.
    await flip(page, 'off', 'Back off after the e2e check');
    expect((await purgeFollower(request)).status()).toBe(200);
    expect((await request.get(`${FOLLOWER}/es-ES/races`, { maxRedirects: 0 })).status()).toBe(404);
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
