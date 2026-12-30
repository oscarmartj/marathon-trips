import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAGIC_LINK_MS, MAGIC_LINKS_PER_ADDRESS } from '../../src/platform/auth/customer-auth.service';
import { CONFIRMATIONS_PER_ADDRESS } from '../../src/modules/alerts/alerts.service';
import { MailService } from '../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, makeApp, uniqueEmail } from '../support/auth';
import { Client, World, announceEdition, buildWorld, closeCatalogue, staffClient } from '../support/catalogue';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Task 22.4: the caps on emails to one address protect its inbox, and a third party must not be able to use them up
// against the person who reads it. TRUST_PROXY=loopback: X-Forwarded-For is the client address, as behind the web app.
const MIN = 60_000;
let t: TestApp;
let admin: Client;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback' });
  admin = await staffClient(t);
});
afterAll(async () => {
  await t.prisma.race.updateMany({ where: { status: 'published', isDemo: false, slug: { startsWith: 'race-' } }, data: { status: 'archived' } });
  await t.prisma.$executeRawUnsafe(`DELETE FROM event_deliveries WHERE "eventId" IN (SELECT id FROM outbox_events WHERE type LIKE 'alerts.%')`);
  await t.prisma.$executeRawUnsafe(`DELETE FROM outbox_events WHERE type LIKE 'alerts.%'`);
  await closeCatalogue(t);
});

const post = (ip: string, path: string, body: object) => t.http().post(path).set(STATE_HEADERS).set('X-Forwarded-For', ip).send(body);
const count = (to: string, templateKey: string) => t.prisma.outboundEmail.count({ where: { to, templateKey } });
/** Sends what is queued for the address and returns the tokens of its emails, oldest first. */
async function inbox(to: string): Promise<string[]> {
  for (const m of await t.prisma.outboundEmail.findMany({ where: { to, status: 'queued' }, orderBy: { createdAt: 'asc' } })) await t.app.get(MailService).processSend(m.id);
  return t.mail.sent.filter((m) => m.to === to).map((m) => /#token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? '');
}

describe('sign-in links: a third party cannot use up a customer\'s emails', () => {
  const ask = (ip: string, email: string) => post(ip, '/auth/customer/magic-link', { email });
  const verify = (token: string) => post('203.0.113.60', '/auth/customer/magic-link/verify', { token });
  /** Moves the clock: everything this address was sent happened `ms` earlier. */
  async function pass(email: string, ms: number): Promise<void> {
    await t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = "createdAt" - ${ms} * interval '1 millisecond' WHERE "to" = ${email}`;
    await t.prisma.$executeRaw`UPDATE login_tokens SET "createdAt" = "createdAt" - ${ms} * interval '1 millisecond', "expiresAt" = "expiresAt" - ${ms} * interval '1 millisecond' WHERE email = ${email}::citext`;
  }

  it('one address asking over and over: the customer who asks at the last minute still signs in, and the cap on the inbox stays', async () => {
    const email = uniqueEmail('customer');
    for (let i = 0; i < 10; i++) expect((await ask('198.51.100.60', email)).status).toBe(202);
    const links = await inbox(email);
    expect(links).toHaveLength(MAGIC_LINKS_PER_ADDRESS);
    await pass(email, 14.5 * MIN); // the links have half a minute left
    const own = await ask('203.0.113.60', email);
    expect([own.status, own.body]).toEqual([202, { status: 'sent' }]);
    await pass(email, 5 * MIN); // and the customer opens the inbox five minutes later
    expect((await verify(links.at(-1)!)).status).toBe(200);
    expect(await count(email, 'auth.magic_link')).toBe(MAGIC_LINKS_PER_ADDRESS);
  });

  it('many addresses use up the cap: the newest link already in the inbox works for another 15 minutes, never longer than 30', async () => {
    const email = uniqueEmail('customer');
    for (let i = 0; i < 6; i++) await ask(`198.51.100.${80 + i}`, email);
    const links = await inbox(email);
    expect(links).toHaveLength(MAGIC_LINKS_PER_ADDRESS);
    await pass(email, 14 * MIN);
    const own = await ask('203.0.113.61', email);
    expect([own.status, own.body]).toEqual([202, { status: 'sent' }]);
    expect(await count(email, 'auth.magic_link')).toBe(MAGIC_LINKS_PER_ADDRESS); // nothing more in the inbox
    await pass(email, 10 * MIN);
    // Asking again now that the cap has room sends a new email and leaves the old link alone: 30 minutes at most.
    await ask('203.0.113.61', email);
    const rows = await t.prisma.loginToken.findMany({ where: { email, purpose: 'magic_link' } });
    for (const r of rows) expect(r.expiresAt.getTime() - r.createdAt.getTime()).toBeLessThanOrEqual(2 * MAGIC_LINK_MS + 5_000);
    expect((await verify(links.at(-1)!)).status).toBe(200);
    // Single use all the same, and a used link is never brought back.
    await ask('203.0.113.62', email);
    expect((await verify(links.at(-1)!)).status).toBe(400);
  });
});

describe('alert confirmations: one source cannot use up somebody else\'s', () => {
  async function publishedWorld(): Promise<World> {
    const w = await buildWorld(admin);
    await admin.post(`/admin/catalogue/races/${w.race.id}/status`, { status: 'published', version: w.race.version });
    expect((await announceEdition(admin, w.edition.id)).status).toBe(200);
    return w;
  }

  it('subscribing the person to other races leaves room for the one they want', async () => {
    const worlds = [await publishedWorld(), await publishedWorld(), await publishedWorld()];
    const wanted = await publishedWorld();
    const email = uniqueEmail('fan');
    for (const w of worlds) {
      const year = (await t.prisma.raceEdition.findUniqueOrThrow({ where: { id: w.edition.id } })).year;
      expect((await post('198.51.100.90', '/alerts/subscriptions', { email, raceSlug: w.race.slug })).status).toBe(202);
      expect((await post('198.51.100.90', '/alerts/subscriptions', { email, raceSlug: w.race.slug, year })).status).toBe(202);
    }
    const own = await post('203.0.113.90', '/alerts/subscriptions', { email, raceSlug: wanted.race.slug });
    expect([own.status, own.body]).toEqual([202, { accepted: true }]);
    const token = (await inbox(email)).at(-1)!;
    expect((await post('203.0.113.90', '/alerts/confirm', { token })).status).toBe(200);
    expect(await t.prisma.alertSubscription.findFirstOrThrow({ where: { email, status: 'confirmed' } })).toMatchObject({ raceId: wanted.race.id });
    expect(await count(email, 'alerts.confirm')).toBe(CONFIRMATIONS_PER_ADDRESS);
    // An IPv6 site is one source whatever /64 it asks from.
    const other = uniqueEmail('fan');
    let site = 0;
    for (const w of [...worlds, wanted]) {
      const year = (await t.prisma.raceEdition.findUniqueOrThrow({ where: { id: w.edition.id } })).year;
      for (const extra of [{}, { year }]) await post(`2001:db8:77:${site++}::1`, '/alerts/subscriptions', { email: other, raceSlug: w.race.slug, ...extra });
    }
    expect(await count(other, 'alerts.confirm')).toBe(CONFIRMATIONS_PER_ADDRESS - 1);
  });
});
