// Task 24.7: the List-Unsubscribe header of a marketing email with a public API address, and what the one-click POST of
// a mail provider (RFC 8058: no cookie, no Origin, no CSRF header) does through the API. The same request through the web
// app's /api proxy is in apps/web/e2e/one-click-unsubscribe.spec.ts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { emailHash } from '../../../src/platform/crypto/hmac';
import { MailService } from '../../../src/platform/mail/mail.service';
import { TestApp, makeApp, uniqueEmail } from '../../support/auth';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ API_BASE_URL: 'https://trips.example.test/api' });
});
afterAll(async () => {
  await t.close();
});

/** Queues and sends a marketing email the way the product does, and returns the headers the provider receives. */
async function sendMarketing(to: string) {
  const mail = t.app.get(MailService);
  const m = await t.prisma.$transaction((tx) => mail.enqueue({ to, templateKey: 'test.one_click', templateVersion: 1, locale: 'en-AU', dedupeKey: `oc:${randomUUID()}`, category: 'marketing' }, tx));
  expect(await mail.processSend(m.id)).toBe('sent');
  return t.mail.sent.filter((x) => x.to === to).at(-1)!.headers!;
}

/** The API path behind the public address: the web proxy serves the API under /api. */
const apiPath = (header: string) => new URL(header.slice(1, -1)).pathname.replace(/^\/api/, '');
const scopeOf = async (email: string) => (await t.prisma.emailSuppression.findUnique({ where: { emailHash: emailHash(t.config.EMAIL_HASH_KEY, email) } }))?.scope ?? null;

describe('one-click unsubscribe with a public API address', () => {
  beforeAll(async () => {
    const { MailTemplateRegistry } = await import('../../../src/platform/mail/templates');
    t.app.get(MailTemplateRegistry).register({ key: 'test.one_click', version: 1, render: async () => ({ subject: 's', text: 't' }) });
  });

  it('the headers name the public https address and ask for one-click', async () => {
    const headers = await sendMarketing(uniqueEmail('hdr'));
    expect(headers['List-Unsubscribe']).toMatch(/^<https:\/\/trips\.example\.test\/api\/unsubscribe\/[0-9a-f-]{36}\.[0-9a-f]{64}>$/);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=b'])('a POST of %s with no cookie, Origin or CSRF header unsubscribes that recipient from marketing only', async (type) => {
    const mine = uniqueEmail('mine');
    const other = uniqueEmail('other');
    const path = apiPath((await sendMarketing(mine))['List-Unsubscribe']!);
    await sendMarketing(other);
    expect((await t.http().get(path)).status).toBe(303);
    expect(await scopeOf(mine)).toBeNull();
    const body = type.startsWith('multipart') ? '--b\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--b--\r\n' : 'List-Unsubscribe=One-Click';
    expect((await t.http().post(path).set('Content-Type', type).send(body)).status).toBe(200);
    // "marketing", never "all": transactional email to the same address still goes.
    expect(await scopeOf(mine)).toBe('marketing');
    expect(await scopeOf(other)).toBeNull();
  });
});
