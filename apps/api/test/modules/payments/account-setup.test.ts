// The gateway setup wizard's API (task 13.1a, plan docs/plans/13.1-gateway-connect-wizard.md, sections 3 to 9), through
// HTTP and the database. Test mode only: the registry's Stripe adapters are swapped for ones with the fake Stripe's
// transport, so nothing reaches Stripe. Failure paths first: secrets in answers or logs, live-looking keys, wrong keys and
// provider errors, deliveries with a wrong or old secret, concurrent changes, and anything that could look like live mode.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { signStripe } from '../../../src/modules/payments/adapters/stripe/mapping';
import { StripeProvider } from '../../../src/modules/payments/adapters/stripe/stripe';
import type { StripeTransport } from '../../../src/modules/payments/adapters/stripe/stripe';
import { StripeBnplProvider } from '../../../src/modules/payments/adapters/stripe/bnpl';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import type { PaymentProvider } from '../../../src/modules/payments/core/provider';
import { TestApp, createStaff, makeApp, signInStaff } from '../../support/auth';
import { CATALOGUE_AND_PRICING, staffClient } from '../../support/catalogue';
import type { Client } from '../../support/catalogue';
import { ALL_PAYMENT_PERMISSIONS, sendWebhook } from '../../support/payments';
import { FakeStripe } from '../../contract/subjects/stripe-fake';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let t: TestApp;
const fake = new FakeStripe();
/** How the fake gateway answers: normally, with a 500, or with a network failure. */
let failMode: 'none' | 'http500' | 'network' = 'none';
const transport: StripeTransport = async (req) => {
  if (failMode === 'http500') return { status: 500, headers: {}, body: '{"error":{"type":"api_error"}}' };
  if (failMode === 'network') throw new Error('connect ECONNRESET');
  return fake.transport(req);
};
const saved = new Map<string, PaymentProvider>();
const byKey = (app: TestApp) => (app.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
const swapStripe = (app: TestApp) => {
  byKey(app).set('stripe', new StripeProvider({ transport, now: () => fake.now() }));
  byKey(app).set('stripe_bnpl', new StripeBnplProvider({ transport, now: () => fake.now() }));
};

const PERMS = [...CATALOGUE_AND_PRICING, ...ALL_PAYMENT_PERMISSIONS];
const ACCOUNTS = '/admin/payments/provider-accounts';
const GUIDES = '/admin/payments/setup-guides';
const whsec = () => `whsec_${randomBytes(24).toString('hex')}`;
const name = (p = 'Setup') => `${p} ${randomUUID().slice(0, 8)}`;
const pause = () => new Promise((r) => setTimeout(r, 15));

type Setup = {
  version: number; mode: string;
  steps: Array<{ id: string; state: string; code?: string }>;
  signedEvents: { required: Array<{ event: string; seenAt: string | null }>; lastEventAt: string | null } | null;
  methods: Array<{ method: string; declared: boolean; routingRule?: string; status?: string }>;
  live: { eligible: boolean; blockers: string[] };
};
const setupOf = async (who: Client, id: string): Promise<Setup> => {
  const r = await who.get(`${ACCOUNTS}/${id}/setup`);
  expect(r.status).toBe(200);
  return r.body as Setup;
};
const step = (s: Setup, id: string) => s.steps.find((x) => x.id === id)!;

/** A readable Stripe event of `type` (an expired session unless told otherwise), signed with `secret`. */
function stripeEvent(secret: string, type = 'checkout.session.expired') {
  const eventId = `evt_${randomBytes(8).toString('hex')}`;
  const object = { id: `cs_test_${randomBytes(8).toString('hex')}`, object: 'checkout.session', amount_total: 1000, currency: 'aud', status: 'expired' };
  const body = Buffer.from(JSON.stringify({ id: eventId, object: 'event', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object } }));
  return { body, eventId, headers: { 'content-type': 'application/json', 'stripe-signature': signStripe(secret, body, new Date()) } };
}

/** A paused Stripe test account from the panel with a fake key and, unless told not to, a webhook secret. */
async function stripeAccount(who: Client, opts: { secret?: boolean; adapterKey?: string } = {}) {
  const key = fake.newAccount();
  const r = await who.post(ACCOUNTS, { adapterKey: opts.adapterKey ?? 'stripe', displayName: name('Stripe'), mode: 'test', credentials: { secretKey: key } });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  const pathToken = (r.body.webhookUrl as string).split('/').pop()!;
  let secret = '';
  if (opts.secret !== false) {
    secret = whsec();
    const set = await who.put(`${ACCOUNTS}/${id}/webhook-secret`, { version: (await setupOf(who, id)).version, webhookSecret: secret });
    expect([set.status, set.body.connectionTest]).toEqual([200, 'ok']);
  }
  return { id, key, secret, pathToken };
}

const deliver = async (a: { id: string; pathToken: string }, secret: string, type?: string) => {
  const res = await sendWebhook(t, { id: a.id, pathToken: a.pathToken, secret }, stripeEvent(secret, type));
  await pause();
  return res.status;
};

beforeAll(async () => {
  t = await makeApp();
  for (const k of ['stripe', 'stripe_bnpl']) saved.set(k, byKey(t).get(k)!);
  swapStripe(t);
});
afterAll(async () => {
  for (const [k, v] of saved) byKey(t).set(k, v);
  await t.prisma.providerAccount.updateMany({ where: { status: 'active', displayName: { startsWith: 'Stripe ' } }, data: { status: 'paused' } });
  await t.close();
});

describe('the reads never leak and never write (plan 13.1, sections 6 and 9)', () => {
  it('setup_routes_never_return_secrets: guides and setup hold no key, secret, ciphertext or URL token, in answers or in any log line; no-store', async () => {
    const loud = await makeApp({}, { allLogs: true });
    swapStripe(loud);
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => (written.push(String(chunk)), out(chunk as never, ...(rest as [])))) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => (written.push(String(chunk)), err(chunk as never, ...(rest as [])))) as typeof process.stderr.write;
    const bodies: string[] = [];
    let a: { id: string; key: string; secret: string; pathToken: string } | undefined;
    try {
      const staff = await createStaff(loud, { permissions: PERMS });
      const cookie = await signInStaff(loud, staff);
      const who: Client = {
        get: (p: string) => loud.http().get(p).set('Cookie', cookie),
        post: (p: string, b: object = {}) => loud.http().post(p).set('Origin', 'http://localhost:3000').set('X-MT-CSRF', '1').set('Cookie', cookie).send(b),
        put: (p: string, b: object) => loud.http().put(p).set('Origin', 'http://localhost:3000').set('X-MT-CSRF', '1').set('Cookie', cookie).send(b),
        patch: (p: string, b: object) => loud.http().patch(p).set('Origin', 'http://localhost:3000').set('X-MT-CSRF', '1').set('Cookie', cookie).send(b),
        delete: (p: string) => loud.http().delete(p).set('Origin', 'http://localhost:3000').set('X-MT-CSRF', '1').set('Cookie', cookie),
      };
      a = await stripeAccount(who);
      for (const path of [GUIDES, `${ACCOUNTS}/${a.id}/setup`]) {
        const r = await who.get(path);
        expect([path, r.status, r.headers['cache-control']]).toEqual([path, 200, 'no-store']);
        bodies.push(JSON.stringify(r.body));
      }
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
      await loud.close();
    }
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a!.id } });
    const forbidden = [a!.key, a!.secret, a!.pathToken, row.credentialsCiphertext, row.webhookSecretCiphertext!, row.webhookPathTokenHash, 'credentialsCiphertext', 'webhookSecretCiphertext', 'webhookPathTokenHash', 'webhookKeyVersion', 'pattern'];
    for (const f of forbidden) {
      for (const b of bodies) expect([f.slice(0, 12), b.includes(f)]).toEqual([f.slice(0, 12), false]);
      expect([f.slice(0, 12), written.join('').includes(f)]).toEqual([f.slice(0, 12), false]);
    }
  });

  it('setup_routes_are_read_only_and_take_no_mode: only GET exists; a mode in the query changes nothing; live is never eligible', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin, { secret: false });
    const before = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    for (const path of [GUIDES, `${ACCOUNTS}/${a.id}/setup`]) {
      for (const r of [await admin.post(path, { mode: 'live' }), await admin.put(path, { mode: 'live' }), await admin.patch(path, { mode: 'live' }), await admin.delete(path)]) {
        expect([path, r.status]).toEqual([path, 404]);
      }
    }
    const s = (await admin.get(`${ACCOUNTS}/${a.id}/setup?mode=live`)).body as Setup;
    expect(s.mode).toBe('test');
    expect(s.live).toEqual({ eligible: false, blockers: ['live_mode_not_built', 'environment_not_production', 'adapter_not_verified', 'gateway_identity_not_bound', 'provider_approval_not_recorded'] });
    expect([step(s, 'live_eligible').state, step(s, 'live').state]).toEqual(['blocked', 'blocked']);
    const after = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    expect(after).toEqual(before);
    for (const g of (await admin.get(GUIDES)).body.items as Array<{ mode: string; liveBlockers: string[] }>) {
      expect(g.mode).toBe('test');
      expect(g.liveBlockers).toContain('live_mode_not_built');
    }
  });

  it('setup_read_needs_read_permission: none → 403; unknown account → 404; malformed id → 400', async () => {
    const nobody = await staffClient(t, CATALOGUE_AND_PRICING);
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin, { secret: false });
    expect((await nobody.get(GUIDES)).status).toBe(403);
    expect((await nobody.get(`${ACCOUNTS}/${a.id}/setup`)).status).toBe(403);
    expect((await admin.get(`${ACCOUNTS}/${randomUUID()}/setup`)).status).toBe(404);
    expect((await admin.get(`${ACCOUNTS}/not-a-uuid/setup`)).status).toBe(400);
  });
});

describe('signed events since the last change (plan 13.1, section 5.2; review I2)', () => {
  it('rejected_delivery_never_counts: a wrong secret stores no event and the step is blocked, never done', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    expect(await deliver(a, whsec())).toBe(400);
    expect(await t.prisma.webhookEvent.count({ where: { providerAccountId: a.id } })).toBe(0);
    const s = await setupOf(admin, a.id);
    expect(step(s, 'signed_event_received')).toEqual({ id: 'signed_event_received', state: 'blocked', code: 'bad_signature_since_change' });
    expect(s.signedEvents!.required.every((r) => r.seenAt === null)).toBe(true);
  });

  it('no secret yet: the step waits for it', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin, { secret: false });
    const s = await setupOf(admin, a.id);
    expect(step(s, 'connection_tested')).toEqual({ id: 'connection_tested', state: 'waiting', code: 'webhook_secret_missing' });
    expect(step(s, 'signed_event_received')).toEqual({ id: 'signed_event_received', state: 'todo', code: 'webhook_secret_missing' });
  });

  it('signed_event_types_seen_since_change: each required type seen or not; one signed event is enough', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    expect(step(await setupOf(admin, a.id), 'signed_event_received')).toEqual({ id: 'signed_event_received', state: 'waiting', code: 'no_signed_event_yet' });
    expect(await deliver(a, a.secret, 'checkout.session.expired')).toBe(200);
    const s = await setupOf(admin, a.id);
    expect(step(s, 'signed_event_received').state).toBe('done');
    const seen = Object.fromEntries(s.signedEvents!.required.map((r) => [r.event, r.seenAt !== null]));
    expect(seen).toEqual({
      'checkout.session.completed': false, 'checkout.session.async_payment_succeeded': false, 'checkout.session.async_payment_failed': false, 'checkout.session.expired': true,
      'refund.created': false, 'refund.updated': false, 'refund.failed': false, 'charge.dispute.*': false,
    });
  });

  it('key_only_rotation_resets_signed_event_step: a new API key alone moves the change time, so the step waits again', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    expect(await deliver(a, a.secret)).toBe(200);
    expect(step(await setupOf(admin, a.id), 'signed_event_received').state).toBe('done');
    const r = await admin.put(`${ACCOUNTS}/${a.id}/credentials`, { version: (await setupOf(admin, a.id)).version, credentials: { secretKey: fake.newAccount() } });
    expect([r.status, r.body.connectionTest]).toEqual([200, 'ok']);
    const s = await setupOf(admin, a.id);
    expect(step(s, 'signed_event_received')).toEqual({ id: 'signed_event_received', state: 'waiting', code: 'no_signed_event_yet' });
    expect(s.signedEvents!.required.every((x) => x.seenAt === null)).toBe(true);
  });

  it('stale_retry_with_old_secret_blocks_until_new_event: an old-secret retry after a change blocks until a new-secret event arrives', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    expect(await deliver(a, a.secret)).toBe(200);
    const next = whsec();
    const set = await admin.put(`${ACCOUNTS}/${a.id}/webhook-secret`, { version: (await setupOf(admin, a.id)).version, webhookSecret: next });
    expect(set.status).toBe(200);
    await pause();
    expect(await deliver(a, a.secret)).toBe(400);
    expect(step(await setupOf(admin, a.id), 'signed_event_received')).toMatchObject({ state: 'blocked', code: 'bad_signature_since_change' });
    expect(await deliver(a, next)).toBe(200);
    expect(step(await setupOf(admin, a.id), 'signed_event_received').state).toBe('done');
    expect(await deliver(a, a.secret)).toBe(400);
    expect(step(await setupOf(admin, a.id), 'signed_event_received')).toMatchObject({ state: 'blocked', code: 'bad_signature_after_last_event' });
    expect(await deliver(a, next)).toBe(200);
    expect(step(await setupOf(admin, a.id), 'signed_event_received').state).toBe('done');
  });
});

describe('credentials: live-looking keys, wrong keys, provider errors and refusals (plan 13.1, section 4)', () => {
  it('live_looking_key_refused_with_hint_and_never_stored: creation and change say which field, never the value; the webhook secret never', async () => {
    const admin = await staffClient(t, PERMS);
    const before = await t.prisma.providerAccount.count();
    const liveKey = `sk_live_${'a'.repeat(24)}`;
    const created = await admin.post(ACCOUNTS, { adapterKey: 'stripe', displayName: name(), mode: 'test', credentials: { secretKey: liveKey } });
    expect([created.status, created.body.code, created.body.fields, created.body.liveLooking]).toEqual([422, 'credentials_invalid', ['secretKey'], ['secretKey']]);
    expect(JSON.stringify(created.body)).not.toContain('sk_live');
    const publishable = await admin.post(ACCOUNTS, { adapterKey: 'stripe', displayName: name(), mode: 'test', credentials: { secretKey: `pk_test_${'a'.repeat(24)}` } });
    expect([publishable.status, publishable.body.liveLooking]).toEqual([422, undefined]);
    expect(await t.prisma.providerAccount.count()).toBe(before);
    const creationAudit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'payments.providerAccount.creationRefused', actorId: admin.staff.id }, orderBy: { occurredAt: 'asc' } });
    expect((creationAudit.changes as { _context: unknown })._context).toMatchObject({ code: 'credentials_invalid', liveLooking: true });

    const a = await stripeAccount(admin, { secret: false });
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    const v = (await setupOf(admin, a.id)).version;
    const rotated = await admin.put(`${ACCOUNTS}/${a.id}/credentials`, { version: v, credentials: { secretKey: `rk_live_${'b'.repeat(24)}` } });
    expect([rotated.status, rotated.body.code, rotated.body.liveLooking]).toEqual([422, 'credentials_invalid', ['secretKey']]);
    const secret = await admin.put(`${ACCOUNTS}/${a.id}/webhook-secret`, { version: v, webhookSecret: liveKey });
    expect([secret.status, secret.body.fields, secret.body.liveLooking]).toEqual([422, ['webhookSecret'], undefined]);
    const after = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    expect([after.credentialsCiphertext, after.webhookSecretCiphertext, after.version, after.credentialsChangedAt]).toEqual([row.credentialsCiphertext, null, row.version, row.credentialsChangedAt]);
    const refused = await t.prisma.auditLog.findMany({ where: { action: 'payments.providerAccount.credentialsRefused', entityId: a.id }, orderBy: { occurredAt: 'asc' } });
    const contexts = refused.map((x) => (x.changes as { _context: { kind: string } })._context).sort((p, q) => p.kind.localeCompare(q.kind));
    expect(contexts).toEqual([
      { code: 'credentials_invalid', kind: 'credentials', liveLooking: true },
      { code: 'credentials_invalid', kind: 'webhookSecret' },
    ]);
    const audits = JSON.stringify(await t.prisma.auditLog.findMany({ where: { actorId: admin.staff.id } }));
    for (const s of ['sk_live', 'rk_live', a.key]) expect(audits).not.toContain(s);
  });

  it('wrong_keys_and_provider_errors_change_nothing: 401, 500 and a network failure refuse the change, audit it and leave the setup as it was', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    const setupBefore = await setupOf(admin, a.id);
    const cases: Array<['none' | 'http500' | 'network', string]> = [['none', `sk_test_${'9'.repeat(26)}`], ['http500', fake.newAccount()], ['network', fake.newAccount()]];
    try {
      for (const [mode, key] of cases) {
        failMode = mode;
        const r = await admin.put(`${ACCOUNTS}/${a.id}/credentials`, { version: row.version, credentials: { secretKey: key } });
        expect([mode, r.status, r.body.code]).toEqual([mode, 422, 'connection_test_failed']);
        expect(r.body.connectionTest).not.toBe('ok');
        expect(JSON.stringify(r.body)).not.toContain(key);
      }
    } finally {
      failMode = 'none';
    }
    const after = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: a.id } });
    expect([after.credentialsCiphertext, after.version, after.credentialsChangedAt, after.lastConnectionTestResult]).toEqual([row.credentialsCiphertext, row.version, row.credentialsChangedAt, row.lastConnectionTestResult]);
    expect(await setupOf(admin, a.id)).toEqual(setupBefore);
    const refused = await t.prisma.auditLog.findMany({ where: { action: 'payments.providerAccount.credentialsRefused', entityId: a.id } });
    expect(refused).toHaveLength(3);
    const contexts = refused.map((x) => (x.changes as { _context: { code: string; kind: string; connectionTest: string } })._context);
    for (const c of contexts) expect(c).toMatchObject({ code: 'connection_test_failed', kind: 'credentials' });
    expect(contexts.map((c) => c.connectionTest)).toContain('provider_auth_failed');
  });

  it('concurrent_rotations_one_wins: two changes on the same version, one 200 and one 409; the setup shows the winner', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin);
    const v = (await setupOf(admin, a.id)).version;
    const [x, y] = await Promise.all([fake.newAccount(), fake.newAccount()].map((k) => admin.put(`${ACCOUNTS}/${a.id}/credentials`, { version: v, credentials: { secretKey: k } })));
    expect([x!.status, y!.status].sort()).toEqual([200, 409]);
    expect((await setupOf(admin, a.id)).version).toBe(v + 1);
  });
});

describe('methods of an account (plan 13.1, section 3; review B3)', () => {
  it('card follows its routing rule; pay later has none by default; Link is not offered', async () => {
    const admin = await staffClient(t, PERMS);
    const a = await stripeAccount(admin, { secret: false });
    const m = (s: Setup, method: string) => s.methods.find((x) => x.method === method)!;
    let s = await setupOf(admin, a.id);
    // Task 20.2: a gateway made in the panel has no rule until the explicit "Offer" step; then card's rule is on.
    expect(m(s, 'card')).toMatchObject({ declared: true, routingRule: 'none' });
    const offered = await admin.post(`${ACCOUNTS}/${a.id}/routing-rules/defaults`, {});
    expect([offered.status, offered.body.added]).toEqual([200, 3]);
    s = await setupOf(admin, a.id);
    expect(m(s, 'card')).toMatchObject({ declared: true, routingRule: 'enabled' });
    expect(m(s, 'link')).toMatchObject({ declared: false, status: 'not_offered' });
    await t.prisma.routingRule.updateMany({ where: { providerAccountId: a.id, method: 'card' }, data: { enabled: false } });
    s = await setupOf(admin, a.id);
    expect(m(s, 'card').routingRule).toBe('disabled');
    const bnpl = await stripeAccount(admin, { secret: false, adapterKey: 'stripe_bnpl' });
    expect(m(await setupOf(admin, bnpl.id), 'bnpl')).toMatchObject({ declared: true, routingRule: 'none' });
  });
});
