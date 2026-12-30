import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 15.2c (plan docs/plans/15.2c-public-media.md): the owner gives a race a main image, a gallery image and a video
// through the same API the panel uses; the public pages show them. The video stays hidden while catalogue.video_embeds is
// off; once on, nothing is requested from the provider (and no cookie set) until the visitor presses play.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (): Staff => JSON.parse(process.env.E2E_STAFF_40 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };
const THIRD_PARTY = /youtube|youtu\.be|ytimg|googlevideo|vimeo|vimeocdn/i;
const FRAME_HOSTS = 'https://www.youtube-nocookie.com https://player.vimeo.com';

test.use({ actionTimeout: 15_000 });

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** A PNG generated here (no downloaded photo): a two-band picture, with a per-run colour so no earlier upload matches. */
function png(width: number, height: number, seed: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    const [r, g, b] = y < height * 0.6 ? [20, 60 + (seed % 120), 120] : [230, 150, seed % 256];
    for (let x = 0; x < width; x++) raw.set([r, g, b], row + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function setVideoFlag(page: Page, on: boolean) {
  await page.goto('/admin/flags');
  const state = page.getByTestId('flag-state-catalogue.video_embeds');
  if ((await state.textContent()) !== (on ? 'On' : 'Off')) {
    await page.getByRole('row', { name: /catalogue\.video_embeds/ }).getByRole('button').click();
    await expect(state).toHaveText(on ? 'On' : 'Off');
  }
}

const refresh = async (page: Page) => expect((await page.request.post('/admin/races/media/refresh', { headers: WRITE })).status()).toBe(200);

test('race_images_on_public_pages_and_video_loads_only_after_play', async ({ page, context }) => {
  test.setTimeout(240_000);
  const run = `e2e${Date.now().toString(36)}`;
  const name = `${run} Media Marathon`;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await signIn(page, owner());
  await setVideoFlag(page, false);

  try {
    // A published race, made through the panel's API.
    const created = await page.request.post('/api/admin/catalogue/races', {
      headers: WRITE,
      data: { slug, name: { 'en-AU': name }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'A flat, fast course.' }, firstEdition: { startDate: daysFromToday(186) } },
    });
    expect(created.status()).toBe(201);
    const race = await created.json();
    const published = await page.request.post(`/api/admin/catalogue/races/${race.id}/status`, { headers: WRITE, data: { status: 'published', version: race.version } });
    expect(published.status()).toBe(200);
    const base = `/api/admin/catalogue/races/${race.id}`;

    // Upload a generated PNG, describe it, confirm the rights, and make it the main image and a gallery image.
    const up = await page.request.post(`${base}/media/images`, { headers: { ...WRITE, 'Content-Type': 'image/png' }, data: png(1600, 900, Date.now() % 997) });
    expect(up.status()).toBe(201);
    const img = await up.json();
    const described = await page.request.patch(`${base}/media/images/${img.id}`, {
      headers: WRITE, data: { version: img.version, altText: 'Blue sky over an orange running track', credit: 'Tabiso test fixture', licence: 'own', rightsConfirmed: true },
    });
    expect(described.status()).toBe(200);
    const asset = await described.json();
    const raceNow = await (await page.request.get(base)).json();
    const main = await page.request.put(`${base}/main-image`, { headers: WRITE, data: { imageId: asset.id, imageVersion: asset.version, version: raceNow.version } });
    expect(main.status()).toBe(200);
    const { imageVersion } = await main.json();
    const gallery = await page.request.post(`${base}/gallery/images`, { headers: WRITE, data: { imageId: asset.id, imageVersion, caption: { 'en-AU': 'The finish straight' } } });
    expect(gallery.status()).toBe(201);
    const video = await page.request.post(`${base}/gallery/videos`, { headers: WRITE, data: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: { 'en-AU': 'The course in two minutes' }, hasCaptions: true } });
    expect(video.status()).toBe(201);
    await refresh(page);

    // Every request the public pages make, from here on.
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    const problems: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy|Refused to (execute|load|frame|display)/i.test(m.text())) problems.push(m.text());
    });

    // Race page, flag off: header image and gallery image, no video anywhere, nothing from a video provider.
    const pagePath = `/races/${slug}`;
    await page.goto(pagePath);
    const hero = page.locator('.race-hero img');
    await expect(hero).toHaveAttribute('alt', 'Blue sky over an orange running track');
    await expect(hero).toHaveAttribute('loading', 'eager');
    expect(Number(await hero.getAttribute('width'))).toBeGreaterThan(0);
    expect(Number(await hero.getAttribute('height'))).toBeGreaterThan(0);
    expect(await hero.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await expect(page.getByText('Photo: Tabiso test fixture').first()).toBeVisible();
    const galleryList = page.locator('section[aria-labelledby="gallery-heading"]');
    await expect(galleryList.getByText('The finish straight')).toBeVisible();
    await expect(page.locator('.video-facade')).toHaveCount(0);
    await expect(page.locator('iframe')).toHaveCount(0);
    expect(requests.filter((u) => THIRD_PARTY.test(u))).toEqual([]);

    // Share image and structured data: the og crop as an absolute address.
    const og = await page.locator('meta[property="og:image"]').getAttribute('content');
    expect(og).toMatch(/^http:\/\/localhost:3000\/media\/[0-9a-f-]+\/[^/]+\.jpg$/);
    expect(await page.locator('meta[name="twitter:image"]').getAttribute('content')).toBe(og);
    expect(await page.locator('meta[property="og:image:alt"]').getAttribute('content')).toBe('Blue sky over an orange running track');
    expect((await page.request.get(og!)).status()).toBe(200);

    // The race list tile shows the card crop, decorative there (the name is beside the link).
    await page.goto(`/races?q=${encodeURIComponent(run)}`);
    const card = page.locator('.race-tile', { hasText: name });
    await expect(card.locator('img')).toHaveAttribute('alt', '');
    expect(await card.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

    // Flag on: the facade appears; still nothing from the provider, and no cookie for it, before the click.
    await setVideoFlag(page, true);
    await refresh(page);
    // The player is answered here, so the test needs no outside network; the request is still seen and logged.
    await page.route(/^https:\/\/www\.youtube-nocookie\.com\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Player stub</title><p>Player</p>' }));
    requests.length = 0;
    await page.goto(pagePath);
    const play = page.getByRole('button', { name: 'Play video: The course in two minutes (loads YouTube)' });
    await expect(play).toBeVisible();
    await expect(page.getByText('Captions available')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(requests.filter((u) => THIRD_PARTY.test(u))).toEqual([]);
    expect((await context.cookies()).filter((c) => THIRD_PARTY.test(c.domain))).toEqual([]);
    await expect(page.locator('iframe')).toHaveCount(0);

    // The page itself (gallery and facade included) passes the WCAG 2.2 AA audit.
    expect(await auditPage(page)).toEqual([]);

    // Keyboard: reach the button with Tab, press Enter; the player replaces it and takes focus.
    await play.focus();
    await expect(play).toBeFocused();
    await page.keyboard.press('Enter');
    const frame = page.locator('iframe');
    await expect(frame).toHaveCount(1);
    await expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&autoplay=1');
    await expect(frame).toHaveAttribute('title', 'The course in two minutes');
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
    await expect(frame).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    await expect(frame).toHaveAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
    await expect(frame).toBeFocused();
    await expect.poll(() => requests.filter((u) => u.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).length).toBeGreaterThan(0);
    expect(requests.filter((u) => THIRD_PARTY.test(u) && !u.startsWith('https://www.youtube-nocookie.com/'))).toEqual([]);
    expect(problems).toEqual([]);

    // Task 19.fix-1: the same with the page's main thread busy when the player takes focus (as on a slow device, or a CI
    // runner under load). Chrome loads the player in another process; a frame that is given its address before it is
    // focused can have the player swapped in first, and then the focus is lost (the iframe stays the active element, but
    // no document has focus and Tab goes past the player). Focusing the frame is held up for a second here: the player
    // must still end up with focus.
    await page.goto(pagePath);
    await page.evaluate(() => {
      const focus = HTMLIFrameElement.prototype.focus;
      HTMLIFrameElement.prototype.focus = function (this: HTMLIFrameElement, options?: FocusOptions) {
        const until = performance.now() + 1000;
        while (performance.now() < until) {
          // The main thread is busy; the browser and the player's process are not.
        }
        focus.call(this, options);
      };
    });
    await play.focus();
    await page.keyboard.press('Enter');
    await expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&autoplay=1');
    await expect(frame).toBeFocused();

    // Without JavaScript the facade is a plain link to the provider's page.
    const noJs = await page.context().browser()!.newContext({ javaScriptEnabled: false, baseURL: 'http://localhost:3000' });
    const plain = await noJs.newPage();
    await plain.goto(pagePath);
    await expect(plain.getByRole('link', { name: 'Watch on YouTube: The course in two minutes' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    await expect(plain.locator('iframe')).toHaveCount(0);
    await noJs.close();

    // Page policy: only the race page may frame the two players.
    const csp = async (path: string) => (await page.request.get(path, { maxRedirects: 0 })).headers()['content-security-policy'] ?? '';
    expect(await csp(pagePath)).toContain(`frame-src ${FRAME_HOSTS};`);
    for (const other of ['/', '/races', `${pagePath}/build`, '/faq']) expect(await csp(other), other).toContain("frame-src 'none'");
  } finally {
    await setVideoFlag(page, false);
    await refresh(page);
  }
});
