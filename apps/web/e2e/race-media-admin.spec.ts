import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { auditPage } from './a11y-audit';
import { daysFromToday } from '../../api/test/support/trip';

// Task 15.2b: staff upload a generated PNG for a race, describe it, confirm the rights, set the focal point and use it as
// the main image and in the gallery, all from the keyboard where it matters. Also: a clash with another change (409), and a
// reader who may look but not change.
interface Staff {
  email: string;
  password: string;
  secret: string;
}
const owner = (slot = 41): Staff => JSON.parse(process.env[`E2E_STAFF_${slot}`] ?? '{}') as Staff;
const reader = (): Staff => JSON.parse(process.env.E2E_STAFF_42 ?? '{}') as Staff;
const code = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate();
const WRITE = { 'X-MT-CSRF': '1', Origin: 'http://localhost:3000' };

async function signIn(page: Page, s: Staff) {
  await page.goto('/admin/sign-in');
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(s.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Authenticator code').fill(code(s.secret));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/** A PNG made here in code (no photo is downloaded or committed): a solid colour with a bright block, 1600 x 900. */
function png(width = 1600, height = 900): Buffer {
  const crc = (buf: Buffer): number => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  const raw = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = y * row.length + 1 + x * 3;
      const block = x > 200 && x < 600 && y > 500 && y < 800;
      raw[o] = block ? 240 : 34;
      raw[o + 1] = block ? 200 : 102;
      raw[o + 2] = block ? 40 : 170;
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function newRace(page: Page, name: string): Promise<string> {
  const created = await page.request.post('/api/admin/catalogue/races', {
    headers: WRITE,
    data: { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: { 'en-AU': name }, countryCode: 'AU', city: 'Brisbane', timeZone: 'Australia/Brisbane', raceType: 'road', summary: { 'en-AU': 'A flat, fast course.' }, firstEdition: { startDate: daysFromToday(186) } },
  });
  expect(created.status()).toBe(201);
  return (await created.json()).id as string;
}

const listOf = async (page: Page, raceId: string) => (await page.request.get(`/api/admin/catalogue/races/${raceId}/media`)).json();

test('owner_uploads_describes_confirms_rights_sets_focus_and_uses_the_image_as_main_and_in_the_gallery', async ({ page }) => {
  test.setTimeout(180_000);
  const name = `e2e${Date.now().toString(36)} Media Marathon`;
  await signIn(page, owner());
  const raceId = await newRace(page, name);
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  await expect(section.getByRole('button', { name: 'Choose image' })).toBeVisible();

  // Upload from the keyboard: Enter on the button opens the file chooser. Progress and the result are announced.
  await section.getByRole('button', { name: 'Choose image' }).focus();
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  (await chooser).setFiles({ name: 'start-line.png', mimeType: 'image/png', buffer: png() });
  const status = section.locator('.media-live');
  await expect(status).toContainText('start-line.png was uploaded');
  const card = section.locator('article.media-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('New image, 1600 x 900 pixels');

  // The preview comes through the staff-only route and really loads.
  await expect.poll(() => card.locator('.media-preview--header img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

  // Nothing can be used until the details are complete, and the reasons are listed.
  await expect(card.getByRole('button', { name: 'Use as main image' })).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Add to gallery' })).toBeDisabled();
  await expect(card.getByText('Write a text description, or tick that the image is decoration only.').first()).toBeVisible();

  // Details: alt text, licence and the rights box. A missing licence is still reported before saving.
  await card.getByLabel('Text description (alt text)').fill('Runners at the start line at sunrise');
  await card.getByLabel(/^Licence/).selectOption('own');
  await card.getByLabel('I confirm we have the right to publish this image on the website').check();
  await card.getByRole('button', { name: 'Save details' }).click();
  await expect(status).toContainText('Image details saved.');
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('Runners at the start line at sunrise');
  await expect(card.getByText('Approved', { exact: true })).toBeVisible();

  // Focal point with the keyboard alternatives: typed percentages, then arrow keys on the marker.
  await card.getByLabel('Across (%)').fill('25');
  await card.getByLabel('Down (%)').fill('75');
  const marker = card.getByRole('button', { name: /Focal point marker/ });
  await marker.focus();
  await page.keyboard.press('ArrowRight');
  await expect(marker).toHaveAccessibleName('Focal point marker, 26% across and 75% down');
  await card.getByRole('button', { name: 'Save focal point' }).click();
  await expect(status).toContainText('Focal point saved');
  const afterFocus = (await listOf(page, raceId)).images[0];
  expect(afterFocus.focusXBp).toBe(2600);
  expect(afterFocus.focusYBp).toBe(7500);

  // Main image, then the gallery, with no reload in between: the panel uses the version each answer carries.
  await card.getByRole('button', { name: 'Use as main image' }).click();
  await expect(status).toContainText('The image is now the main image.');
  await expect(card.getByText('Main image', { exact: true })).toBeVisible();
  const afterMain = await listOf(page, raceId);
  expect(afterMain.race.mainImageId).toBe(afterMain.images[0].id);
  await card.getByLabel('Gallery caption (optional)').fill('Start line');
  await card.getByRole('button', { name: 'Add to gallery' }).click();
  await expect(status).toContainText('The image was added to the gallery.');
  await expect(section.getByRole('list', { name: 'Gallery items in order' }).locator('li')).toHaveCount(1);
  await expect(section.getByText('1 of 24 gallery items.')).toBeVisible();
  expect((await listOf(page, raceId)).gallery).toHaveLength(1);

  // An image in use cannot be deleted, and the panel says where it is used.
  await expect(card.getByRole('button', { name: 'Delete image' })).toBeDisabled();
  await expect(card.getByText('This image is in use (main image, gallery).')).toBeVisible();

  // Video is off by default: the form is disabled and says why.
  await expect(section.getByText('Video is switched off for now.')).toBeVisible();
  await expect(section.getByLabel('YouTube or Vimeo link')).toBeDisabled();

  // Controls are big enough and nothing is drag-only.
  for (const button of await section.locator('button').all()) {
    if (!(await button.isVisible())) continue;
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  await expect(section.locator('[draggable="true"]')).toHaveCount(0);

  // The machine-checkable parts of WCAG 2.2 AA (names, labels, id references, contrast, target size) on this page. The panel's
  // frame (no banner or footer) and the race page's older links are not part of this task, so they are left out of the list.
  const findings = (await auditPage(page)).filter((f) => f.rule !== '1.3.1 landmarks' && !f.detail.startsWith('<a>'));
  expect(findings).toEqual([]);
});

test('a_change_made_elsewhere_gives_the_conflict_message_and_the_list_loads_again', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, owner(43));
  const raceId = await newRace(page, `e2e${Date.now().toString(36)} Conflict Marathon`);
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  await section.locator('#media-upload-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png() });
  const card = section.locator('article.media-card');
  await expect(card).toHaveCount(1);
  const image = (await listOf(page, raceId)).images[0];
  // Someone else saves details first: the version the panel holds is now out of date.
  const other = await page.request.patch(`/api/admin/catalogue/races/${raceId}/media/images/${image.id}`, { headers: WRITE, data: { version: image.version, altText: 'Written by someone else' } });
  expect(other.status()).toBe(200);
  await card.getByLabel('Text description (alt text)').fill('My own text');
  await card.getByRole('button', { name: 'Save details' }).click();
  await expect(section.getByRole('alert')).toContainText('Someone else changed this');
  // The list was loaded again, so the card shows the other person's text.
  await expect(card.getByRole('heading', { level: 3 })).toHaveText('Written by someone else');
});

test('uploads_that_cannot_work_say_why_in_plain_words', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, owner(44));
  const raceId = await newRace(page, `e2e${Date.now().toString(36)} Errors Marathon`);
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  const input = section.locator('#media-upload-input');
  const alert = section.getByRole('alert');
  // A phone photo in HEIC: refused before sending, with what to do instead.
  await input.setInputFiles({ name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('x') });
  await expect(alert).toContainText('normal-resolution JPEG, PNG or WebP');
  // Not an image at all.
  await input.setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(alert).toContainText('is not a JPEG, PNG, WebP or AVIF image');
  // Over the limit: refused in the browser, nothing sent.
  await input.setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(21 * 1024 * 1024) });
  await expect(alert).toContainText('is larger than 20 MB');
  // Bytes that are not an image, whatever the name says: the server says so.
  await input.setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('this is not a png at all') });
  await expect(alert).toContainText('Only JPEG, PNG, WebP and AVIF images are accepted.');
  await expect(section.getByRole('button', { name: 'Try fake.png again' })).toBeVisible();
  await expect(section.locator('article.media-card')).toHaveCount(0);
});

test('a_reader_without_the_media_permission_sees_the_images_but_cannot_change_them', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, owner(45));
  const raceId = await newRace(page, `e2e${Date.now().toString(36)} Reader Marathon`);
  const up = await page.request.post(`/api/admin/catalogue/races/${raceId}/media/images`, { headers: { ...WRITE, 'Content-Type': 'image/png' }, data: png() });
  expect(up.status()).toBe(201);
  await page.context().clearCookies();
  await signIn(page, reader());
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  await expect(section.getByRole('note').filter({ hasText: 'You can look at this race\'s images but not change them.' })).toBeVisible();
  await expect(section.locator('article.media-card')).toHaveCount(1);
  await expect(section.getByRole('button', { name: 'Choose image' })).toBeDisabled();
  await expect(section.getByRole('button', { name: 'Use as main image' })).toHaveCount(0);
  await expect(section.getByLabel('Text description (alt text)')).toBeDisabled();
});

test('saving_the_story_then_using_an_image_as_main_gives_no_false_conflict_but_a_real_one_still_does', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner(192));
  const raceId = await newRace(page, `e2e${Date.now().toString(36)} Story Then Image Marathon`);
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  await section.locator('#media-upload-input').setInputFiles({ name: 'b.png', mimeType: 'image/png', buffer: png() });
  const card = section.locator('article.media-card');
  await expect(card).toHaveCount(1);
  await card.getByLabel('Text description (alt text)').fill('Runners at the finish');
  await card.getByLabel(/^Licence/).selectOption('own');
  await card.getByLabel('I confirm we have the right to publish this image on the website').check();
  await card.getByRole('button', { name: 'Save details' }).click();
  await expect(card.getByText('Approved', { exact: true })).toBeVisible();

  // Save the story on the same page (this raises the race version), then use the image as main: no "Someone else changed this".
  const story = page.locator('section', { has: page.getByRole('heading', { name: 'Race story' }) });
  await story.getByRole('radio', { name: /Sky/ }).check();
  await story.getByRole('button', { name: 'Save' }).click();
  await expect(story.getByText(/Saved\./)).toBeVisible();
  await card.getByRole('button', { name: 'Use as main image' }).click();
  await expect(section.locator('.media-live')).toContainText('The image is now the main image.');
  await expect(section.getByRole('alert')).toHaveCount(0);
  expect((await listOf(page, raceId)).race.mainImageId).toBe((await listOf(page, raceId)).images[0].id);

  // A real change by another session still gives the conflict message.
  const race = await (await page.request.get(`/api/admin/catalogue/races/${raceId}`)).json();
  const other = await page.request.put(`/api/admin/catalogue/races/${raceId}/story`, { headers: WRITE, data: { version: race.version, accent: 'amber' } });
  expect(other.status()).toBe(200);
  await card.getByRole('button', { name: 'Remove as main image' }).click();
  await expect(section.getByRole('alert')).toContainText('Someone else changed this');
});

// Task 19.1: the confirmation dialog in a real browser. It names what is asked, it is not shouted in capitals, the first
// focus is Cancel (so Enter cannot confirm), Escape and Cancel close it without a call and give focus back to the button
// that opened it, and Confirm deletes the image.
test('confirmation_dialog_title_focus_escape_cancel_and_confirm_on_deleting_an_image', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, owner(1916));
  const raceId = await newRace(page, `e2e${Date.now().toString(36)} Confirm Dialog Marathon`);
  await page.goto(`/admin/races/${raceId}?tab=page`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images and video', level: 2 }) });
  await section.locator('#media-upload-input').setInputFiles({ name: 'c.png', mimeType: 'image/png', buffer: png() });
  const card = section.locator('article.media-card');
  await expect(card).toHaveCount(1);
  const trigger = card.getByRole('button', { name: 'Delete image' });
  const dialog = page.getByRole('dialog');
  const images = async () => (await listOf(page, raceId)).images.length as number;

  // (a) It names the question, in sentence case (not forced to capitals), and (b) focus starts on Cancel.
  await trigger.click();
  await expect(dialog.getByRole('heading', { name: 'Delete this image?' })).toBeVisible();
  expect(await dialog.getByRole('heading').evaluate((h) => getComputedStyle(h).textTransform)).toBe('none');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  // Escape closes it, nothing is deleted, focus goes back to the button that opened it.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await images()).toBe(1);
  await expect(trigger).toBeFocused();
  // Cancel does the same.
  await trigger.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await images()).toBe(1);
  await expect(trigger).toBeFocused();

  // (c) Confirm deletes it, and focus is not lost to the page body.
  await trigger.click();
  await dialog.getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(images).toBe(0);
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(false);
});
