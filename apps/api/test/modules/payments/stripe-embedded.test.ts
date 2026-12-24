// Task 20.3 (plan docs/plans/20.3-stripe-embedded.md): Stripe inside the site, through HTTP, the real webhook ingestion
// and PostgreSQL, against the fake Stripe (test/contract/subjects/stripe-fake.ts). The registry's Stripe adapters are
// swapped for ones with the fake's transport for this file only; nothing reaches Stripe. Every key here is invented.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { StripeProvider, stripeManifest } from '../../../src/modules/payments/adapters/stripe/stripe';
import type { StripeTransport } from '../../../src/modules/payments/adapters/stripe/stripe';
import { StripeBnplProvider, stripeBnplManifest } from '../../../src/modules/payments/adapters/stripe/bnpl';
import { ProviderAccountsService } from '../../../src/modules/payments';
import { BROWSER_SECRET_FAMILY_KEYS, redactsBrowserSecrets } from '../../../src/modules/payments/core/browser-secrets';
import { bornEmbedded, credentialsAad, exposedValue, webhookSecretAad } from '../../../src/modules/payments/core/gateway';
import { PaymentWebhooksService, webhookPathTokenHash } from '../../../src/modules/payments/core/webhooks.service';
import { coverageLostTaskRef } from '../../../src/modules/payments/core/refunds.service';
import { PaymentAdapterRegistry } from '../../../src/modules/payments/core/registry';
import { ProviderError } from '../../../src/modules/payments/core/provider';
import type { CreatePaymentInput, PaymentProvider } from '../../../src/modules/payments/core/provider';
import { createAdapters } from '../../../src/modules/payments/adapters';
import { STATE_HEADERS, TestApp, WEB_ORIGIN, makeApp } from '../../support/auth';
import { closeCatalogue } from '../../support/catalogue';
import { cleanBookingEvents } from '../../support/bookings';
import { pricedWorld } from '../../support/pricing';
import { PayingCustomer, approvedBooking, cleanPayments, onlyAccount, payingCustomer, paymentsStaff, sendWebhook } from '../../support/payments';
import type { SimAccount } from '../../support/payments';
import { FakeStripe } from '../../contract/subjects/stripe-fake';
import { secretForms, secretLeaks } from '../../support/secret-forms';
import { ledgerOf } from '../../support/ledger';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ACCOUNTS = '/admin/payments/provider-accounts';
const PK = `pk_test_${'A1b2C3d4'.repeat(3)}`;

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
const fake = new FakeStripe();
/** The next session create reaches the fake, then its answer is lost. */
let loseNextCreateAnswer = false;
/** The next session create never reaches the fake. */
let dropNextCreate = false;
/** Calls that expire a session at Stripe (task 20.4). */
let expireCalls = 0;
const transport: StripeTransport = async (req) => {
  if (req.method === 'POST' && req.path.endsWith('/expire')) expireCalls += 1;
  if (dropNextCreate && req.method === 'POST' && req.path === '/v1/checkout/sessions') {
    dropNextCreate = false;
    throw new ProviderError('provider_timeout', true);
  }
  const res = await fake.transport(req);
  if (loseNextCreateAnswer && req.method === 'POST' && req.path === '/v1/checkout/sessions') {
    loseNextCreateAnswer = false;
    throw new ProviderError('provider_timeout', true);
  }
  return res;
};
const registered = new Map<string, PaymentProvider | undefined>();
const creates: CreatePaymentInput[] = [];
interface StripeAccount extends SimAccount { key: string }
let acc: StripeAccount;

async function stripeAccount(): Promise<StripeAccount> {
  const key = fake.newAccount();
  const secret = `whsec_${randomBytes(24).toString('hex')}`;
  const { id, webhookUrl } = await t.app.get(ProviderAccountsService).createStripeTestAccount({ secretKey: key, webhookSecret: secret, displayName: `Stripe ${randomUUID().slice(0, 8)}` });
  return { id, key, secret, pathToken: webhookUrl.split('/').pop()! };
}

const view = async (id: string) => {
  const r = await admin.get(ACCOUNTS);
  expect(r.status).toBe(200);
  return (r.body.items as Array<Record<string, unknown> & { id: string; version: number }>).find((a) => a.id === id)!;
};
const setSwitch = async (id: string, enabled: boolean) => admin.put(`${ACCOUNTS}/${id}/embedded-checkout`, { enabled, version: (await view(id)).version });
const putKey = async (id: string, publishableKey: string) => admin.put(`${ACCOUNTS}/${id}/credentials`, { version: (await view(id)).version, credentials: { publishableKey } });
/** Stores the account's credentials as given (a test's way to take the key away after the fact). */
async function storeCredentials(id: string, credentials: Record<string, string>): Promise<void> {
  const sealed = t.box.encrypt(JSON.stringify(credentials), credentialsAad(id));
  await t.prisma.$executeRawUnsafe(`UPDATE provider_accounts SET "credentialsCiphertext" = $2, "credentialsKeyVersion" = $3, "credentialsChangedAt" = clock_timestamp(), version = version + 1 WHERE id = $1::uuid`, id, sealed.ciphertext, sealed.keyVersion);
}

beforeAll(async () => {
  t = await makeApp();
  const byKey = (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
  for (const k of ['stripe', 'stripe_bnpl']) registered.set(k, byKey.get(k));
  const stripe = new StripeProvider({ transport, now: () => fake.now() });
  const create = stripe.createPayment.bind(stripe);
  stripe.createPayment = (ctx, input) => (creates.push(input), create(ctx, input));
  byKey.set('stripe', stripe);
  byKey.set('stripe_bnpl', new StripeBnplProvider({ transport, now: () => fake.now() }));
  admin = await paymentsStaff(t);
  acc = await stripeAccount();
  await onlyAccount(t, acc.id);
  c = await payingCustomer(t);
  expect((await putKey(acc.id, PK)).status).toBe(200);
});
afterAll(async () => {
  const byKey = (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;
  for (const [k, v] of registered) if (v) byKey.set(k, v);
  await t.prisma.providerAccount.updateMany({ where: { adapterKey: { in: ['stripe', 'stripe_bnpl'] }, status: 'active' }, data: { status: 'paused' } });
  await t.prisma.providerAccount.updateMany({ where: { adapterKey: { in: ['stripe', 'stripe_bnpl'] }, embeddedCheckout: true }, data: { embeddedCheckout: false } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
});
beforeEach(async () => {
  await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true, status: 'active' } });
  fake.account(acc.key).withholdClientSecret = false;
  fake.account(acc.key).legacyUiMode = false;
});

const paymentsOf = (bookingId: string) => t.prisma.payment.findMany({ where: { bookingId }, orderBy: { attemptNumber: 'asc' } });
const read = (reference: string, body: object = { component: 'stripe' }, who: PayingCustomer = c) =>
  t.http().post(`/booking-requests/${reference}/payments/embedded`).set(STATE_HEADERS).set('Cookie', who.cookie).send(body);
const session = (id: string) => fake.account(acc.key).sessions.get(id)!;
const event = (objectId: string, opts: { type?: string; eventId?: string } = {}) => fake.event(acc.key, acc.secret, objectId, new Date(), opts);
async function deliver(a: StripeAccount, w: { body: Buffer; headers: Record<string, string>; eventId: string }): Promise<string> {
  const res = await sendWebhook(t, a, w);
  if (res.status !== 200) return `http_${res.status}`;
  const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: a.id, providerEventId: w.eventId } } });
  return t.app.get(PaymentWebhooksService).process(ev.id);
}

async function booking() {
  return approvedBooking(t, admin, await pricedWorld(admin), c);
}

/** A card payment asked inside the site, and the page's read. */
async function embedded() {
  const b = await booking();
  const start = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
  expect(start.status).toBe(201);
  const r = await read(b.reference);
  expect(r.status).toBe(200);
  const [p] = await paymentsOf(b.bookingId);
  return { ...b, start, read: r, paymentId: p!.id, ref: p!.providerPaymentRef! };
}

describe('the publishable key and the switch (C1, C3, C8)', () => {
  it('a_new_account_without_the_key_cannot_switch_on: 422 audited outside the refused change; retired says retired', async () => {
    const other = await stripeAccount();
    const before = await view(other.id);
    expect([before.embeddedCheckout, before.embeddedCheckoutAvailable]).toEqual([false, true]);
    const r = await setSwitch(other.id, true);
    expect([r.status, r.body.code]).toEqual([422, 'publishable_key_missing']);
    expect((await view(other.id)).version).toBe(before.version);
    expect(await t.prisma.auditLog.count({ where: { entityId: other.id, action: 'payments.providerAccount.embeddedCheckoutRefused' } })).toBe(1);
    expect(await t.prisma.auditLog.count({ where: { entityId: other.id, action: 'payments.providerAccount.embeddedCheckoutChanged' } })).toBe(0);
    // A retired account answers as retired, before the key is ever looked at.
    await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'retired' } });
    const retired = await setSwitch(other.id, true);
    expect([retired.status, retired.body.code]).toEqual([409, 'provider_account_retired']);
    expect(await t.prisma.auditLog.count({ where: { entityId: other.id, action: 'payments.providerAccount.embeddedCheckoutRefused' } })).toBe(1);
  });

  it('the_key_is_checked_by_shape: live and other keys refused; a test key moves credentialsChangedAt; the switch does not', async () => {
    const other = await stripeAccount();
    const live = await putKey(other.id, `pk_live_${'x'.repeat(24)}`);
    expect([live.status, live.body.code]).toEqual([422, 'credentials_invalid']);
    // Reported as looking like a real (live) key, by field name only (task 13.1a).
    expect(JSON.stringify(live.body)).toMatch(/"liveLooking":\["publishableKey"\]/);
    expect(JSON.stringify(live.body)).not.toContain('pk_live_');
    expect((await putKey(other.id, `sk_test_${'x'.repeat(24)}`)).status).toBe(422);
    const before = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: other.id } });
    expect((await putKey(other.id, PK)).status).toBe(200);
    const after = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: other.id } });
    expect(after.credentialsChangedAt.getTime()).toBeGreaterThan(before.credentialsChangedAt.getTime());
    const on = await setSwitch(other.id, true);
    expect([on.status, on.body.embeddedCheckout]).toEqual([200, true]);
    const switched = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: other.id } });
    expect(switched.credentialsChangedAt).toEqual(after.credentialsChangedAt);
    expect((await view(other.id)).embeddedCheckout).toBe(true);
    // The secret key is still there: putting the publishable key is a partial change.
    const creds = JSON.parse(t.box.decrypt(switched.credentialsCiphertext, switched.credentialsKeyVersion, credentialsAad(other.id))) as Record<string, string>;
    expect(creds).toEqual({ secretKey: other.key, publishableKey: PK });
    // Nothing the panel reads holds a credential.
    const all = JSON.stringify((await admin.get(ACCOUNTS)).body);
    expect(all).not.toContain(PK);
    expect(all).not.toContain(other.key);
    await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'paused', embeddedCheckout: false } });
  });

  it('putting_the_key_on_an_account_that_had_received_events_sends_the_steps_back_to_waiting (20.2 C6)', async () => {
    const other = await stripeAccount();
    const b = await booking();
    // An event the account received before the key: the step is done.
    const s = await t.app.get(PaymentAdapterRegistry).get('stripe')!.createPayment({ accountId: other.id, mode: 'test', credentials: { secretKey: other.key }, webhookSecret: other.secret }, {
      amount: { amountMinor: 1000n, currency: 'AUD' }, method: 'card', idempotencyKey: `t20.3:${randomUUID()}`, metadata: { paymentId: randomUUID(), bookingId: b.bookingId },
      returnUrl: `${WEB_ORIGIN}/payments/return?ref=${b.reference}`, customerCountry: 'AU', createdAt: new Date(),
    });
    fake.expire(other.key, s.ref);
    expect((await sendWebhook(t, other, fake.event(other.key, other.secret, s.ref, new Date()))).status).toBe(200);
    const stepOf = async () => ((await admin.get(`${ACCOUNTS}/${other.id}/setup`)).body.steps as Array<{ id: string; state: string }>).find((x) => x.id === 'signed_event_received')!.state;
    expect(await stepOf()).toBe('done');
    expect((await putKey(other.id, PK)).status).toBe(200);
    expect(await stepOf()).toBe('waiting');
    await t.prisma.providerAccount.update({ where: { id: other.id }, data: { status: 'paused' } });
  });

  it('the_catalogue_says_which_adapters_embed_and_which_fields_are_optional; pay later never does', async () => {
    const cat = await admin.get('/admin/payments/adapters');
    expect(cat.status).toBe(200);
    const items = cat.body.items as Array<{ key: string; embeddedCheckout: boolean; credentialFields: Array<{ key: string; optional?: true }> }>;
    const stripe = items.find((a) => a.key === 'stripe')!;
    expect(stripe.embeddedCheckout).toBe(true);
    expect(stripe.credentialFields.map((f) => [f.key, f.optional ?? false])).toEqual([['secretKey', false], ['publishableKey', true]]);
    const bnpl = items.find((a) => a.key === 'stripe_bnpl')!;
    expect(bnpl.embeddedCheckout).toBe(false);
    expect(bnpl.credentialFields.map((f) => f.key)).toEqual(['secretKey']);
  });
});

describe('the embedded session (C2, C4)', () => {
  it('pays_inside_the_site: our page in the start answer, the mount only in the read, one session, paid by the signed event', async () => {
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => vi.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' '))));
    const out = process.stdout.write.bind(process.stdout);
    const spyOut = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array, ...rest: unknown[]) => (logged.push(String(chunk)), out(chunk as string, ...(rest as []))));
    let s: Awaited<ReturnType<typeof embedded>>;
    try {
      s = await embedded();
    } finally {
      spies.forEach((x) => x.mockRestore());
      spyOut.mockRestore();
    }
    const cs = session(s.ref);
    expect([cs.ui_mode, cs.return_url, cs.success_url, cs.url]).toEqual(['embedded_page', `${WEB_ORIGIN}/payments/return?ref=${s.reference}`, null, null]);
    const secret = cs.client_secret as string;
    // The shape Stripe sends (task 20.4): percent-encoded base64, a few hundred characters; passed on byte for byte.
    expect(secret).toMatch(/^cs_test_[0-9a-f]+_secret_(?:[A-Za-z0-9]|%2B|%2F|%3D){250,}$/);
    for (const c of ['%2B', '%2F', '%3D']) expect(secret).toContain(c);
    // The search below can find it in each of its forms (it would be worthless otherwise).
    for (const [form, v] of Object.entries(secretForms(secret))) expect(secretLeaks(`GET /x?s=${v} 200`, secret), form).toContain(form);
    expect(s.start.body.nextAction).toEqual({ type: 'embedded', component: 'stripe', url: `${WEB_ORIGIN}/pay/embedded/stripe/${s.reference}` });
    expect(secretLeaks(JSON.stringify([s.start.body, s.start.headers]), secret)).toEqual([]);
    expect(s.read.body).toMatchObject({ status: 'requires_action', component: 'stripe', mount: { component: 'stripe', clientSecret: secret, publishableKey: PK } });
    expect(Object.keys(s.read.body.mount).sort()).toEqual(['clientSecret', 'component', 'publishableKey']);
    expect(s.read.headers['cache-control']).toContain('no-store');
    expect(secretLeaks(logged.join('\n'), secret)).toEqual([]);
    expect(logged.join('\n')).not.toContain(PK);
    // The core asked for it, once; a second read is the same session and the same secret.
    expect(creates.filter((i) => i.metadata.paymentId === s.paymentId).map((i) => i.presentation)).toEqual(['embedded']);
    expect((await read(s.reference)).body.mount.clientSecret).toBe(secret);
    expect(creates.filter((i) => i.metadata.paymentId === s.paymentId)).toHaveLength(1);

    fake.pay(acc.key, s.ref);
    const w = event(s.ref);
    expect(w.body.toString('utf8')).toContain(secret);
    expect(await deliver(acc, w)).toBe('processed');
    expect((await paymentsOf(s.bookingId))[0]!.status).toBe('succeeded');
    // The stored event goes without the browser secret, with the hash of what arrived; nothing else keeps it.
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: w.eventId } } });
    expect(secretLeaks(Buffer.from(ev.rawBody!).toString('utf8'), secret)).toEqual([]);
    expect(ev.rawBodySha256).toBe(createHash('sha256').update(w.body).digest('hex'));
    const audits = await t.prisma.auditLog.findMany({ where: { entityId: s.paymentId } });
    const outbox = await t.prisma.outboxEvent.findMany({ where: { aggregateId: s.paymentId } });
    const idempotency = await t.prisma.idempotencyRecord.findMany({ where: { resourceId: s.paymentId } });
    expect(secretLeaks(JSON.stringify([audits, outbox, idempotency, { ...ev, rawBody: null }], (_k, v) => (typeof v === 'bigint' ? v.toString() : v)), secret)).toEqual([]);
    expect((await read(s.reference)).status).toBe(409);
  });

  it('the_ledger_does_not_change: an embedded and a hosted payment leave the same entries', async () => {
    const inSite = await embedded();
    fake.pay(acc.key, inSite.ref);
    expect(await deliver(acc, event(inSite.ref))).toBe('processed');
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const hosted = await booking();
    const r = await c.pay(hosted.reference, { method: 'card', presentation: 'embedded' });
    expect(r.body.nextAction.type).toBe('redirect');
    const [h] = await paymentsOf(hosted.bookingId);
    fake.pay(acc.key, h!.providerPaymentRef!);
    expect(await deliver(acc, event(h!.providerPaymentRef!))).toBe('processed');
    const shape = async (bookingId: string) => (await ledgerOf(t, bookingId)).map((x) => x.idempotencyKey.replace(/[0-9a-f-]{36}/g, 'id'));
    expect(await shape(inSite.bookingId)).toEqual(await shape(hosted.bookingId));
  });

  it('decline_challenge_processing_and_expiry_keep_the_state_table (C4)', async () => {
    // A declined card: Checkout keeps the session open; the same secret mounts again.
    const declined = await embedded();
    fake.decline(acc.key, declined.ref);
    const again = await read(declined.reference);
    expect([again.status, again.body.status, again.body.mount.clientSecret]).toEqual([200, 'requires_action', declined.read.body.mount.clientSecret]);
    // 3-D Secure: still waiting for the customer.
    const challenged = await embedded();
    fake.challenge(acc.key, challenged.ref);
    expect((await read(challenged.reference)).body.status).toBe('requires_action');
    // Processing: pending, no mount, never paid.
    const slow = await embedded();
    fake.processing(acc.key, slow.ref);
    expect(await deliver(acc, event(slow.ref))).toBe('processed');
    const p = await read(slow.reference);
    expect([p.status, p.body.status, p.body.mount]).toEqual([200, 'pending', undefined]);
    // Expiry: the session expires, the attempt is cancelled, nothing to read.
    const late = await embedded();
    fake.expire(acc.key, late.ref);
    expect(await deliver(acc, event(late.ref))).toBe('processed');
    expect((await paymentsOf(late.bookingId))[0]!.status).toBe('cancelled');
    const e = await read(late.reference);
    expect([e.status, e.body.code]).toEqual([409, 'payment_not_open']);
  });

  it('a_lost_answer_is_found_under_the_same_key: one session, mounted on the next read', async () => {
    const b = await booking();
    const sessionsBefore = fake.account(acc.key).sessions.size;
    loseNextCreateAnswer = true;
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    const r = await read(b.reference);
    expect(r.status).toBe(200);
    expect(r.body.mount.component).toBe('stripe');
    expect(fake.account(acc.key).sessions.size).toBe(sessionsBefore + 1);
  });

  it('wallets_stay_on_stripes_page_with_the_switch_on (C5)', async () => {
    for (const method of ['apple_pay', 'google_pay'] as const) {
      const b = await booking();
      const r = await c.pay(b.reference, { method, presentation: 'embedded' });
      expect(r.status).toBe(201);
      expect(r.body.nextAction.type).toBe('redirect');
      expect(r.body.nextAction.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      const [p] = await paymentsOf(b.bookingId);
      expect(session(p!.providerPaymentRef!).ui_mode).toBe('hosted_page');
      expect(creates.filter((i) => i.metadata.paymentId === p!.id).map((i) => i.presentation)).toEqual(['redirect']);
    }
  });
});

describe('the presentation comes from the session, not from the switch (C3, C8)', () => {
  it('switch_turned_on_between_two_tries_of_one_key: the hosted session is found by key, never a second one', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const sessionsBefore = fake.account(acc.key).sessions.size;
    loseNextCreateAnswer = true;
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: true } });
    const r = await read(b.reference);
    expect([r.status, r.body.code]).toEqual([409, 'payment_not_embedded']);
    expect(Object.keys(r.body).sort()).toEqual(['code', 'message']);
    expect(fake.account(acc.key).sessions.size).toBe(sessionsBefore + 1);
    const [p] = await paymentsOf(b.bookingId);
    expect(session(p!.providerPaymentRef!).ui_mode).toBe('hosted_page');
    const tries = creates.filter((i) => i.metadata.paymentId === p!.id).map((i) => i.presentation);
    expect(tries).toEqual(['redirect', 'embedded']);
  });

  it('switch_turned_off_between_two_tries_of_one_key: the embedded session is still mounted (the object decides)', async () => {
    const b = await booking();
    loseNextCreateAnswer = true;
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const r = await read(b.reference);
    expect(r.status).toBe(200);
    expect(r.body.mount.component).toBe('stripe');
  });

  it('switch_off_from_the_start: embedded asked, hosted used; the page shows and its read says payment_not_embedded', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    const r = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
    expect(r.body.nextAction.type).toBe('redirect');
    expect((await c.plan(b.reference)).body.liveAttempt.embeddedComponent).toBe('stripe');
    const e = await read(b.reference);
    expect([e.status, e.body.code]).toEqual([409, 'payment_not_embedded']);
  });
});

describe('failure paths of the read (plan 20.3, section 16, point 3)', () => {
  it('paused_account: 200 without a mount and without the publishable key', async () => {
    const s = await embedded();
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { status: 'paused' } });
    const r = await read(s.reference);
    expect([r.status, r.body.mount]).toEqual([200, undefined]);
    const body = JSON.stringify(r.body);
    expect(body).not.toContain(PK);
    expect(secretLeaks(body, s.read.body.mount.clientSecret)).toEqual([]);
  });

  it('a_booking_that_cannot_pay: 409 with no secret', async () => {
    const s = await embedded();
    await t.prisma.$executeRawUnsafe(`UPDATE bookings SET "approvalExpiresAt" = clock_timestamp() - interval '1 minute' WHERE id = $1::uuid`, s.bookingId);
    const r = await read(s.reference);
    expect([r.status, r.body.code]).toEqual([409, 'approval_expired']);
    expect(secretLeaks(JSON.stringify(r.body), s.read.body.mount.clientSecret)).toEqual([]);
    expect(JSON.stringify(r.body)).not.toContain(PK);
  });

  it('a_booking_under_payment_review: 409 with no secret, and no session is made for an attempt that had none', async () => {
    // One attempt already has its session (there is a secret to leak); the other never reached Stripe (a read would make it).
    const mounted = await embedded();
    const fresh = await booking();
    fake.account(acc.key).faults.push(429);
    expect((await c.pay(fresh.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    expect((await paymentsOf(fresh.bookingId))[0]!.providerPaymentRef).toBeNull();
    for (const b of [mounted, fresh]) {
      await t.prisma.task.create({ data: { title: 'Payment review (test)', entityType: 'Booking', entityId: b.bookingId, source: 'system', sourceRef: coverageLostTaskRef(b.bookingId) } });
    }
    const before = { creates: fake.account(acc.key).createCalls, sessions: fake.account(acc.key).sessions.size };
    for (const b of [mounted, fresh]) {
      const r = await read(b.reference);
      expect([r.status, r.body.code]).toEqual([409, 'booking_payment_under_review']);
      expect(Object.keys(r.body).sort()).toEqual(['code', 'message']);
      const body = JSON.stringify(r.body);
      expect(secretLeaks(body, mounted.read.body.mount.clientSecret)).toEqual([]);
      expect(body).not.toContain('pk_test_');
    }
    expect({ creates: fake.account(acc.key).createCalls, sessions: fake.account(acc.key).sessions.size }).toEqual(before);
    // The review was the only reason: once it is closed, the same attempt gets its one session and mounts.
    await t.prisma.task.updateMany({ where: { sourceRef: coverageLostTaskRef(fresh.bookingId) }, data: { status: 'done' } });
    expect((await read(fresh.reference)).body.mount?.component).toBe('stripe');
    expect(fake.account(acc.key).createCalls).toBe(before.creates + 1);
  });

  it('the_other_components_page: simulator on a Stripe attempt is a 404', async () => {
    const s = await embedded();
    expect((await read(s.reference, { component: 'simulator' })).status).toBe(404);
    expect((await read(s.reference, { component: 'stripe', clientSecret: 'x' })).status).toBe(422);
  });

  it('switch_set_by_hand_without_the_key: drive makes a hosted session (second lock)', async () => {
    await storeCredentials(acc.id, { secretKey: acc.key });
    try {
      const b = await booking();
      const r = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
      expect([r.status, r.body.nextAction.type]).toEqual([201, 'redirect']);
      const [p] = await paymentsOf(b.bookingId);
      expect(session(p!.providerPaymentRef!).ui_mode).toBe('hosted_page');
      expect(creates.filter((i) => i.metadata.paymentId === p!.id).map((i) => i.presentation)).toEqual(['redirect']);
    } finally {
      await storeCredentials(acc.id, { secretKey: acc.key, publishableKey: PK });
    }
  });

  it('the_key_taken_away_after_the_session_was_made: 409 embedded_component_unavailable, no secret', async () => {
    const s = await embedded();
    await storeCredentials(acc.id, { secretKey: acc.key });
    try {
      const r = await read(s.reference);
      expect([r.status, r.body.code]).toEqual([409, 'embedded_component_unavailable']);
      expect(secretLeaks(JSON.stringify(r.body), s.read.body.mount.clientSecret)).toEqual([]);
    } finally {
      await storeCredentials(acc.id, { secretKey: acc.key, publishableKey: PK });
    }
  });

  it('an_embedded_session_without_a_client_secret: 503 and one task for staff, never a page with nothing to mount', async () => {
    fake.account(acc.key).withholdClientSecret = true;
    const b = await booking();
    const start = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
    expect([start.status, start.body.code]).toEqual([503, 'provider_unavailable']);
    const r = await read(b.reference);
    expect([r.status, r.body.code]).toEqual([503, 'provider_unavailable']);
    const [p] = await paymentsOf(b.bookingId);
    expect(p!.status).toBe('requires_action');
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:embedded-unmountable:${p!.id}`, status: 'open' } })).toBe(1);
  });

  it('a_session_that_comes_back_with_another_ui_mode_and_no_url: 503 and one task, its secret never handed out', async () => {
    fake.account(acc.key).legacyUiMode = true;
    const b = await booking();
    const start = await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
    const [p] = await paymentsOf(b.bookingId);
    const cs = session(p!.providerPaymentRef!);
    expect([cs.ui_mode, cs.url, typeof cs.client_secret]).toEqual(['embedded', null, 'string']);
    const answers = [start, await read(b.reference), await read(b.reference)];
    expect(answers.map((r) => [r.status, r.body.code])).toEqual(Array.from({ length: 3 }, () => [503, 'provider_unavailable']));
    expect(JSON.stringify(answers.map((r) => r.body))).not.toContain(cs.client_secret as string);
    expect(secretLeaks(JSON.stringify(answers.map((r) => [r.body, r.headers])), cs.client_secret as string)).toEqual([]);
    expect((await paymentsOf(b.bookingId)).map((x) => x.status)).toEqual(['requires_action']);
    // Three failures, one task (not closed and opened again either).
    expect(await t.prisma.task.count({ where: { sourceRef: `payments:embedded-unmountable:${p!.id}` } })).toBe(1);
  });

  // ---- Task 20.4 (plan docs/plans/20.4-embedded-fallback.md, sections 2.2, 2.6 and 6.2) ----

  it('the_fallback_goes_to_stripes_page: the embedded session is expired first, one open session is left', async () => {
    const s = await embedded();
    const before = expireCalls;
    const r = await c.pay(s.reference, { method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    expect([r.status, r.body.nextAction.type]).toEqual([201, 'redirect']);
    expect(r.body.nextAction.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const rows = await paymentsOf(s.bookingId);
    expect(rows.map((p) => [p.status, p.presentation, session(p.providerPaymentRef!).ui_mode, session(p.providerPaymentRef!).status]))
      .toEqual([['cancelled', 'embedded', 'embedded_page', 'expired'], ['requires_action', 'redirect', 'hosted_page', 'open']]);
    expect(expireCalls - before).toBe(1);
  });

  it('the_fallback_works_for_a_session_that_cannot_be_shown (no client secret): the very case drive() answers with a 503', async () => {
    fake.account(acc.key).withholdClientSecret = true;
    const b = await booking();
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    fake.account(acc.key).withholdClientSecret = false;
    fake.account(acc.key).legacyUiMode = false;
    const [p] = await paymentsOf(b.bookingId);
    session(p!.providerPaymentRef!).client_secret = null;
    const r = await c.pay(b.reference, { method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    expect([r.status, r.body.nextAction?.type]).toEqual([201, 'redirect']);
    expect(session(p!.providerPaymentRef!).status).toBe('expired');
  });

  it('from_checkout_to_the_fallback_after_a_503 (code review, point 1): the same bodies checkout sends, and the plan says where to go', async () => {
    fake.account(acc.key).withholdClientSecret = true;
    const b = await booking();
    const fromCheckout = { method: 'card', presentation: 'embedded' };
    // Checkout never reaches the page with the fallback, and asking again changes nothing.
    for (let i = 0; i < 2; i++) expect((await c.pay(b.reference, fromCheckout)).status).toBe(503);
    // What checkout reads next: the payment is one of our page's, still open, and its method can be paid another way.
    const plan = (await c.plan(b.reference)).body;
    expect(plan).toMatchObject({ payable: true, liveAttempt: { method: 'card', status: 'requires_action', embeddedComponent: 'stripe' } });
    expect(plan.methods).toContain('card');
    const r = await c.pay(b.reference, { method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
    expect([r.status, r.body.nextAction?.type]).toEqual([201, 'redirect']);
    const rows = await paymentsOf(b.bookingId);
    expect(rows.map((p) => [p.status, session(p.providerPaymentRef!).status])).toEqual([['cancelled', 'expired'], ['requires_action', 'open']]);
  });

  it('a_session_already_on_stripes_page_is_never_expired_for_another, its answer lost or not (C9)', async () => {
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const before = expireCalls;
    for (const lost of [false, true]) {
      const b = await booking();
      loseNextCreateAnswer = lost;
      expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(lost ? 503 : 201);
      const sessions = fake.account(acc.key).sessions.size;
      const r = await c.pay(b.reference, { method: 'card', presentation: 'redirect', replaceLiveAttempt: true });
      expect([r.status, r.body.nextAction?.type]).toEqual([201, 'redirect']);
      expect(fake.account(acc.key).sessions.size).toBe(sessions);
      expect((await paymentsOf(b.bookingId)).map((p) => p.status)).toEqual(['requires_action']);
    }
    expect(expireCalls).toBe(before);
  });

  it('the_session_runs_out_before_the_attempt (45 of 60 minutes): the page says it ended, and checkout starts another', async () => {
    const s = await embedded();
    fake.expire(acc.key, s.ref);
    const r = await read(s.reference);
    expect([r.status, r.body.status, r.body.mount]).toEqual([200, 'cancelled', undefined]);
    const again = await c.pay(s.reference, { method: 'card', presentation: 'embedded' });
    expect([again.status, again.body.nextAction.type]).toEqual([201, 'embedded']);
    expect((await paymentsOf(s.bookingId)).map((p) => p.status)).toEqual(['cancelled', 'requires_action']);
  });

  it('a_creation_that_never_reached_stripe_read_after_14_minutes: nothing is made late, the attempt ends and another starts', async () => {
    const b = await booking();
    dropNextCreate = true;
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(503);
    const sessions = fake.account(acc.key).sessions.size;
    const real = fake.now;
    fake.now = () => new Date(Date.now() + 15 * 60_000);
    try {
      const r = await read(b.reference);
      expect([r.status, r.body.status, r.body.mount]).toEqual([200, 'failed', undefined]);
    } finally {
      fake.now = real;
    }
    expect(fake.account(acc.key).sessions.size).toBe(sessions);
    expect((await c.pay(b.reference, { method: 'card', presentation: 'embedded' })).status).toBe(201);
    expect((await paymentsOf(b.bookingId)).map((p) => p.status)).toEqual(['failed', 'requires_action']);
  });

  describe('new accounts start inside the site only with the key (C5)', () => {
    const make = async (adapterKey: string, credentials: Record<string, string>) => {
      const r = await admin.post(ACCOUNTS, { adapterKey, displayName: `Born ${randomUUID().slice(0, 8)}`, mode: 'test', credentials });
      expect(r.status).toBe(201);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { entityId: r.body.id as string, action: 'payments.providerAccount.created' } });
      const row = await view(r.body.id as string);
      expect(Object.keys(r.body).sort()).toEqual(['connectionTest', 'id', 'webhookUrl']);
      return { id: r.body.id as string, on: row.embeddedCheckout, status: row.status, audited: (audit.changes as Record<string, { after?: unknown }>).embeddedCheckout?.after };
    };

    it('stripe_from_the_panel: on with the key, off without it; either way paused, with no rule, and audited', async () => {
      const withKey = await make('stripe', { secretKey: fake.newAccount(), publishableKey: PK });
      expect([withKey.on, withKey.status, withKey.audited]).toEqual([true, 'paused', true]);
      expect(await t.prisma.routingRule.count({ where: { providerAccountId: withKey.id } })).toBe(0);
      const without = await make('stripe', { secretKey: fake.newAccount() });
      expect([without.on, without.status]).toEqual([false, 'paused']);
      // It can be switched off again like any other.
      expect((await setSwitch(withKey.id, false)).body.embeddedCheckout).toBe(false);
    });

    it('adding_the_key_later_switches_nothing_on, and no other gateway, the console or the simulator starts inside', async () => {
      const later = await make('stripe', { secretKey: fake.newAccount() });
      expect((await putKey(later.id, PK)).status).toBe(200);
      expect((await view(later.id)).embeddedCheckout).toBe(false);
      expect((await make('stripe_bnpl', { secretKey: fake.newAccount() })).on).toBe(false);
      expect((await make('simulator', {})).on).toBe(false);
      expect((await view((await stripeAccount()).id)).embeddedCheckout).toBe(false);
      // Pin's publishable key belongs to its own card page, never to this switch; a malformed key counts as none.
      const registry = t.app.get(PaymentAdapterRegistry);
      const pin = registry.get('pin_payments')!.manifest;
      expect(bornEmbedded(pin, Object.fromEntries(pin.account.fields.map((f) => [f.key, f.samples.valid])))).toBe(false);
      expect(bornEmbedded(stripeManifest(), { secretKey: fake.newAccount(), publishableKey: `pk_live_${'x'.repeat(24)}` })).toBe(false);
      expect(bornEmbedded(stripeManifest(), { secretKey: fake.newAccount(), publishableKey: PK })).toBe(true);
    });

    it('accounts_that_exist_do_not_change: the column is still off by default and nothing walks the accounts', async () => {
      const [col] = await t.prisma.$queryRawUnsafe<Array<{ d: string }>>(`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'provider_accounts' AND column_name = 'embeddedCheckout'`);
      expect(col!.d).toBe('false');
      const existing = await stripeAccount();
      await storeCredentials(existing.id, { secretKey: existing.key, publishableKey: PK });
      const again = await makeApp();
      try {
        expect((await view(existing.id)).embeddedCheckout).toBe(false);
      } finally {
        await again.app.close();
      }
    });
  });

  it('exposed_value_never_gives_a_field_without_its_exposure', () => {
    const ctx = { credentials: { secretKey: acc.key, publishableKey: PK } };
    expect(exposedValue(stripeManifest(), ctx, 'embedded_page')).toBe(PK);
    expect(exposedValue(stripeManifest(), { credentials: { secretKey: acc.key } }, 'embedded_page')).toBeNull();
    expect(exposedValue(stripeManifest(), { credentials: { secretKey: acc.key, publishableKey: `pk_live_${'x'.repeat(24)}` } }, 'embedded_page')).toBeNull();
    // Pay later has no exposed field: nothing, not its secret key.
    expect(exposedValue(stripeBnplManifest(), ctx, 'embedded_page')).toBeNull();
  });
});

describe('pay later (C4, review point 1)', () => {
  async function bnplAccount(key: string): Promise<StripeAccount> {
    const id = randomUUID();
    const pathToken = randomBytes(32).toString('base64url');
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const creds = t.box.encrypt(JSON.stringify({ secretKey: key }), credentialsAad(id));
    const sealed = t.box.encrypt(secret, webhookSecretAad(id));
    await t.prisma.providerAccount.create({
      data: {
        id, adapterKey: 'stripe_bnpl', displayName: `Pay later ${id.slice(0, 8)}`, mode: 'test', status: 'paused', pauseReasonCode: 'staff',
        credentialsCiphertext: creds.ciphertext, credentialsKeyVersion: creds.keyVersion, webhookSecretCiphertext: sealed.ciphertext, webhookKeyVersion: sealed.keyVersion,
        webhookPathTokenHash: webhookPathTokenHash(t.config.AUTH_HMAC_KEY, pathToken), lastConnectionTestResult: 'ok', lastConnectionTestAt: new Date(),
      },
    });
    return { id, key, secret, pathToken };
  }

  it('its_switch_cannot_be_turned_on, and the family list covers every adapter on Stripe Checkout', async () => {
    const bnpl = await bnplAccount(fake.newAccount());
    const r = await setSwitch(bnpl.id, true);
    expect([r.status, r.body.code]).toEqual([422, 'embedded_checkout_unsupported']);
    expect(BROWSER_SECRET_FAMILY_KEYS).toEqual(['stripe_bnpl']);
    for (const a of createAdapters({ webOrigin: 'http://localhost:3000' })) {
      if (a.manifest.checkoutOrigin === 'https://checkout.stripe.com') expect(redactsBrowserSecrets(a.manifest), a.manifest.key).toBe(true);
    }
    expect(redactsBrowserSecrets(createAdapters({ webOrigin: 'http://localhost:3000' }).find((a) => a.manifest.key === 'paypal')!.manifest)).toBe(false);
  });

  it('events_of_a_shared_stripe_account_are_stored_without_the_secret: verified on the original, hashed; others byte for byte', async () => {
    // The pay-later account shares the card account's Stripe account (docs/adding-a-payment-adapter.md, "Stripe pago aplazado").
    const bnpl = await bnplAccount(acc.key);
    const s = await embedded();
    const secret = s.read.body.mount.clientSecret as string;
    const w = fake.event(acc.key, bnpl.secret, s.ref, new Date());
    expect(w.body.toString('utf8')).toContain(secret);
    // Signed over the stored (redacted) copy instead of the original: refused.
    const redactedBody = Buffer.from(w.body.toString('utf8').split(JSON.stringify(secret)).join('null'), 'utf8');
    const forged = { body: redactedBody, headers: w.headers, eventId: w.eventId };
    expect((await sendWebhook(t, bnpl, forged)).status).toBe(400);
    expect((await sendWebhook(t, bnpl, w)).status).toBe(200);
    const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: bnpl.id, providerEventId: w.eventId } } });
    expect(secretLeaks(Buffer.from(ev.rawBody!).toString('utf8'), secret)).toEqual([]);
    expect(Buffer.from(ev.rawBody!)).toEqual(redactedBody);
    expect(ev.rawBodySha256).toBe(createHash('sha256').update(w.body).digest('hex'));
    // A hosted session's event (client_secret null): stored as received, no hash.
    await t.prisma.providerAccount.update({ where: { id: acc.id }, data: { embeddedCheckout: false } });
    const b = await booking();
    await c.pay(b.reference, { method: 'card', presentation: 'embedded' });
    const [p] = await paymentsOf(b.bookingId);
    const hostedEvent = fake.event(acc.key, bnpl.secret, p!.providerPaymentRef!, new Date());
    expect((await sendWebhook(t, bnpl, hostedEvent)).status).toBe(200);
    const plain = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: bnpl.id, providerEventId: hostedEvent.eventId } } });
    expect(Buffer.from(plain.rawBody!)).toEqual(hostedEvent.body);
    expect(plain.rawBodySha256).toBeNull();
    // The same on the card account itself.
    const own = event(p!.providerPaymentRef!);
    expect((await sendWebhook(t, acc, own)).status).toBe(200);
    const ownRow = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: acc.id, providerEventId: own.eventId } } });
    expect([Buffer.from(ownRow.rawBody!).equals(own.body), ownRow.rawBodySha256]).toEqual([true, null]);
  });
});
