// Task 24.14: a customer comes back from the bank's card authentication through the web app's /api proxy. The real route
// handler of the web app, this API on a port, real bookings, checkouts and payment links, and a fake Pin transport.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PinPaymentsGateway } from '../../src/modules/payments/adapters/pin_payments/pin';
import { PrismaCardSessionStore } from '../../src/modules/payments/core/card-sessions/prisma-store';
import { CardSessionProvider } from '../../src/modules/payments/core/card-sessions/provider';
import { credentialsAad, webhookSecretAad } from '../../src/modules/payments/core/gateway';
import type { PaymentProvider } from '../../src/modules/payments/core/provider';
import { PaymentAdapterRegistry } from '../../src/modules/payments/core/registry';
import { insertDefaultRules } from '../../src/modules/payments/core/routing-admin.service';
import { webhookPathTokenHash } from '../../src/modules/payments/core/webhooks.service';
import { TasksService } from '../../src/platform/common/tasks/tasks.service';
import { FLAGS } from '../../src/platform/flags/flag-registry';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { MailService } from '../../src/platform/mail/mail.service';
import { FakePin } from '../contract/subjects/pin-fake';
import { STATE_HEADERS, TestApp, WEB_ORIGIN, makeApp } from '../support/auth';
import { cleanBookingEvents } from '../support/bookings';
import { closeCatalogue } from '../support/catalogue';
import { ledgerOf } from '../support/ledger';
import { PayingCustomer, approvedBooking, cleanPayments, ensureTerms, onlyAccount, payingCustomer, paymentsStaff, resetGatewayHealth } from '../support/payments';
import { pricedWorld } from '../support/pricing';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

type Handler = (req: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;
const FALLBACK = '/payments/return';
const fake = new FakePin();
const savedEnv = { API_BASE_URL: process.env.API_BASE_URL, WEB_ORIGIN: process.env.WEB_ORIGIN };
let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let c: PayingCustomer;
let registered: PaymentProvider | undefined;
let acc: { id: string; secretKey: string; publishableKey: string };
let web: { GET: Handler };
let apiAddress: string;

const adapters = () => (t.app.get(PaymentAdapterRegistry) as unknown as { byKey: Map<string, PaymentProvider> }).byKey;

beforeAll(async () => {
  t = await makeApp();
  registered = adapters().get('pin_payments');
  adapters().set('pin_payments', new CardSessionProvider(new PinPaymentsGateway({ transport: fake.transport }), new PrismaCardSessionStore(t.prisma, t.app.get(TasksService)), { cardPageOrigin: WEB_ORIGIN, usable: true }));
  admin = await paymentsStaff(t);
  const keys = fake.newAccount();
  const id = randomUUID();
  const creds = t.box.encrypt(JSON.stringify({ secretKey: keys.secretKey, publishableKey: keys.publishableKey }), credentialsAad(id));
  const secret = t.box.encrypt(keys.webhookKey, webhookSecretAad(id));
  await t.prisma.$transaction(async (tx) => {
    const row = await tx.providerAccount.create({
      data: {
        id, adapterKey: 'pin_payments', displayName: `Pin ${id.slice(0, 8)}`, mode: 'test', status: 'active',
        credentialsCiphertext: creds.ciphertext, credentialsKeyVersion: creds.keyVersion, webhookSecretCiphertext: secret.ciphertext, webhookKeyVersion: secret.keyVersion,
        webhookPathTokenHash: webhookPathTokenHash(t.config.AUTH_HMAC_KEY, randomBytes(32).toString('base64url')),
      },
      select: { createdAt: true },
    });
    await insertDefaultRules(tx, id, adapters().get('pin_payments')!.manifest, row.createdAt);
  });
  acc = { id, secretKey: keys.secretKey, publishableKey: keys.publishableKey };
  await onlyAccount(t, id);
  c = await payingCustomer(t);
  await ensureTerms(t);
  await t.app.listen(0, '127.0.0.1');
  apiAddress = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
  process.env.API_BASE_URL = apiAddress;
  process.env.WEB_ORIGIN = WEB_ORIGIN;
  // Loaded at run time: it lives outside this package.
  web = (await import(resolve(__dirname, '../../../web/src/app/api/[...path]/route.ts'))) as { GET: Handler };
});
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await resetGatewayHealth(t);
});
afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  if (registered) adapters().set('pin_payments', registered);
  await t.prisma.providerAccount.updateMany({ where: { adapterKey: 'pin_payments', status: 'active' }, data: { status: 'paused' } });
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  await closeCatalogue(t);
});

/** What the browser gets at the address the gateway was given (`callback_url`), with the query the bank adds. */
async function comeBack(ref: string, query: string, method = 'GET') {
  const path = ['payments', 'card-sessions', ref, 'authenticated'];
  const res = await web.GET(new Request(`${WEB_ORIGIN}/api/${path.join('/')}${query}`, { method }), { params: Promise.resolve({ path }) });
  expect(await res.text()).toBe('');
  return { status: res.status, location: res.headers.get('location'), cache: res.headers.get('cache-control') };
}
const to = (location: string) => ({ status: 303, location, cache: 'no-store' });
const charges = () => fake.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/1/charges')).length;
const verifies = () => fake.requests.filter((r) => r.url.includes('/charges/verify')).length;
const refresh = (reference: string) => t.http().post(`/booking-requests/${reference}/payments/refresh`).set(STATE_HEADERS).set('Cookie', c.cookie).send({});

/** The customer submits a card on the card page of the booking's payment, and finishes the bank's page. */
async function authenticate(bookingId: string, outcome: 'pay' | 'decline') {
  const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId }, orderBy: { attemptNumber: 'desc' } });
  const ref = p.providerPaymentRef!;
  const s = await t.http().post('/payments/card-sessions/submit').set(STATE_HEADERS).send({ ref, cardToken: fake.tokenise(acc.publishableKey, 'pay') });
  expect([s.status, s.body.next]).toEqual([200, 'redirect']);
  const { chargeRef } = await t.prisma.cardSession.findUniqueOrThrow({ where: { ref } });
  const query = `?session_token=${fake.finishChallenge(acc.secretKey, chargeRef!, outcome)}`;
  const state = async () => ({
    session: (await t.prisma.cardSession.findUniqueOrThrow({ where: { ref } })).status,
    payment: (await t.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status,
    ledger: (await ledgerOf(t, bookingId)).map((x) => x.idempotencyKey),
  });
  return { ref, query, state, paid: { session: 'succeeded', payment: 'succeeded', ledger: [`payment:${p.id}:succeeded`] } };
}
async function fromCheckout(outcome: 'pay' | 'decline' = 'pay') {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
  expect((await c.pay(reference, { method: 'card' })).status).toBe(201);
  return { reference, page: `/payments/return?ref=${reference}`, ...(await authenticate(bookingId, outcome)) };
}

describe('back from card authentication, through the web proxy to this API', () => {
  it('paid: the customer lands on the payment page of the booking, and repeats change nothing', async () => {
    const x = await fromCheckout();
    const [sent, asked] = [charges(), verifies()];
    // A link scanner's HEAD does not spend one of the session's verifications.
    expect(await comeBack(x.ref, x.query, 'HEAD')).toEqual(to(FALLBACK));
    expect(verifies() - asked).toBe(0);
    expect(await comeBack(x.ref, x.query)).toEqual(to(x.page));
    expect(verifies() - asked).toBe(1);
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual(x.paid);
    // Reload and back button, once it is all over.
    for (let i = 0; i < 2; i++) expect(await comeBack(x.ref, x.query)).toEqual(to(x.page));
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual(x.paid);
    expect([charges() - sent, verifies() - asked]).toEqual([0, 1]);
  });

  it('six at once: everyone lands on the payment page, nothing is charged again, one ledger entry', async () => {
    const x = await fromCheckout();
    const sent = charges();
    expect(await Promise.all(Array.from({ length: 6 }, () => comeBack(x.ref, x.query)))).toEqual(Array(6).fill(to(x.page)));
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual(x.paid);
    expect(charges() - sent).toBe(0);
  });

  it('declined: the same page, which says so and lets them pay again; a reload does not revive it', async () => {
    const x = await fromCheckout('decline');
    expect(await comeBack(x.ref, x.query)).toEqual(to(x.page));
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual({ session: 'failed', payment: 'failed', ledger: [] });
    expect(await comeBack(x.ref, x.query)).toEqual(to(x.page));
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual({ session: 'failed', payment: 'failed', ledger: [] });
    expect((await c.pay(x.reference, { method: 'card' })).status).toBe(201);
  });

  it('without a token: the payment page, and nothing is taken as paid on the strength of the address', async () => {
    const x = await fromCheckout();
    expect(await comeBack(x.ref, '')).toEqual(to(x.page));
    expect(await x.state()).toEqual({ session: 'authenticating', payment: 'requires_action', ledger: [] });
  });

  it('paid with a payment link: its own page, for a holder who may have no session', async () => {
    const { bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), c);
    const link = await admin.post(`/admin/payments/bookings/${bookingId}/payment-links`, {});
    expect(link.status).toBe(201);
    const email = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${link.body.id as string}` } });
    await t.app.get(MailService).processSend(email.id);
    const token = /\/pay#token=([A-Za-z0-9_-]{43})/.exec(t.mail.sent.at(-1)!.text)![1]!;
    const holder = (path: string, body: object = {}) => t.http().post(`/payment-links/${path}`).set(STATE_HEADERS).set('Idempotency-Key', randomUUID()).send({ token, ...body });
    expect((await holder('payments', { method: 'card' })).status).toBe(201);
    const x = await authenticate(bookingId, 'pay');
    expect(await comeBack(x.ref, x.query)).toEqual(to('/pay/return'));
    expect((await holder('refresh')).status).toBe(200);
    expect(await x.state()).toEqual(x.paid);
  });

  it('an unknown reference: the page that says how to find the booking', async () => {
    expect(await comeBack(`cs_${randomBytes(16).toString('hex')}`, '?session_token=se_aaaaaaaaaaaaaaaa')).toEqual(to(FALLBACK));
  });

  it('maintenance and an API that is down: the same page, and the return still works afterwards', async () => {
    const x = await fromCheckout();
    await t.app.get(FeatureFlagService).ensure(FLAGS.maintenance, false);
    const maintenance = (enabled: boolean) => t.prisma.featureFlag.update({ where: { key: FLAGS.maintenance }, data: { enabled } });
    try {
      await maintenance(true);
      expect(await comeBack(x.ref, x.query)).toEqual(to(FALLBACK));
    } finally {
      await maintenance(false);
    }
    try {
      process.env.API_BASE_URL = 'http://127.0.0.1:9';
      expect(await comeBack(x.ref, x.query)).toEqual(to(FALLBACK));
    } finally {
      process.env.API_BASE_URL = apiAddress;
    }
    expect(await comeBack(x.ref, x.query)).toEqual(to(x.page));
    expect((await refresh(x.reference)).status).toBe(200);
    expect(await x.state()).toEqual(x.paid);
  });
});

it('the proxy waits well past the limit the API gives a gateway, so a verification that is still running is not given up', async () => {
  // Not exported, so it is read: CALL_TIMEOUT_MS in src/modules/payments/core/gateway.ts.
  const gateway = /^const CALL_TIMEOUT_MS = ([\d_]+);$/m.exec(readFileSync(resolve(__dirname, '../../src/modules/payments/core/gateway.ts'), 'utf8'));
  const limit = Number(gateway![1]!.replace(/_/g, ''));
  expect(limit).toBeGreaterThan(0);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    await comeBack(`cs_${randomBytes(16).toString('hex')}`, '');
    expect(timeout).toHaveBeenCalledTimes(1);
    // The rest is for the API's own reads and writes around that call.
    expect(timeout.mock.calls[0]![0]).toBeGreaterThanOrEqual(limit + 5_000);
  } finally {
    timeout.mockRestore();
  }
});

it('the API answers a redirect in two places only, both known to the web proxy (add a third to it before adding it here)', () => {
  const src = resolve(__dirname, '../../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.includes('generated')).map((f) => join(src, f));
  const redirects = files.flatMap((f) => (readFileSync(f, 'utf8').match(/\.redirect\(|@Redirect\(|\.location\(|(?:setHeader|@?header|\.set|\.append)\(\s*(?:\{[^}]*?)?['"]?location['"]?\s*[,:]|writeHead\(\s*3\d\d/gi) ?? []).map(() => relative(src, f)));
  expect(redirects.sort()).toEqual(['modules/payments/card-sessions.controller.ts', 'modules/privacy/controllers.ts']);
});
