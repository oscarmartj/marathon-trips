import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../src/generated/prisma/client';
import { PAYMENTS_PERMISSIONS, ProviderAccountsService } from '../../src/modules/payments';
import { SimulatorControl, SIMULATOR_WORLD } from '../../src/modules/payments/adapters/simulator/simulator';
import type { SignedWebhook } from '../../src/modules/payments/adapters/simulator/simulator';
import { webhookSecretAad } from '../../src/modules/payments/core/gateway';
import { termsDigest } from '../../src/modules/payments/core/terms.service';
import { STATE_HEADERS } from './auth';
import type { TestApp } from './auth';
import { ALL_BOOKING_PERMISSIONS, customerClient, requestBody } from './bookings';
import type { CustomerClient } from './bookings';
import { CATALOGUE_AND_PRICING, Client, staffClient } from './catalogue';
import type { PricedWorld } from './pricing';
import { daysFromToday } from './trip';

export const sim = new SimulatorControl(SIMULATOR_WORLD);

type Db = Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

/**
 * A valid payment plan for a booking, written by SQL as the API role (plan 3.1, section 14, point 1): deposit and
 * balance from the current snapshot, in the caller's transaction. For tests that move a booking to `approved` by SQL,
 * so the "approved booking has a plan whose items add up" check holds at commit.
 */
export async function insertValidSchedule(db: Db, bookingId: string): Promise<void> {
  const [s] = await db.$queryRawUnsafe<Array<{ totalMinor: bigint; depositMinor: bigint; currency: string }>>(
    `SELECT s."totalMinor", s."depositMinor", s.currency FROM bookings b JOIN booking_snapshots s ON s."bookingId" = b.id AND s.version = b."currentSnapshotVersion" WHERE b.id = $1::uuid`, bookingId);
  if (!s) throw new Error('no snapshot');
  const scheduleId = randomUUID();
  await db.$executeRawUnsafe(`INSERT INTO payment_schedules (id, "bookingId", currency, version, "updatedAt") VALUES ($1::uuid, $2::uuid, $3, 1, now())`, scheduleId, bookingId, s.currency);
  let seq = 0;
  for (const [kind, amount] of [['deposit', s.depositMinor], ['balance', s.totalMinor - s.depositMinor]] as const) {
    if (amount <= 0n) continue;
    seq += 1;
    await db.$executeRawUnsafe(
      `INSERT INTO payment_schedule_items (id, "scheduleId", "bookingId", currency, kind, sequence, "planVersion", "amountMinor", "dueDate", "updatedAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::"PaymentScheduleItemKind", $6::int, 1, $7::bigint, $8::date + $6::int, now())`,
      randomUUID(), scheduleId, bookingId, s.currency, kind, seq, amount, daysFromToday(2),
    );
  }
}

export const ALL_PAYMENT_PERMISSIONS = Object.values(PAYMENTS_PERMISSIONS);

/** Staff with catalogue, pricing, bookings and payments permissions. */
export const paymentsStaff = (t: TestApp): Promise<Client> => staffClient(t, [...CATALOGUE_AND_PRICING, ...ALL_BOOKING_PERMISSIONS, ...ALL_PAYMENT_PERMISSIONS]);

export interface SimAccount {
  id: string;
  pathToken: string;
  secret: string;
}

/** A simulator account (test mode) with its path token and webhook secret, read back for the test only. */
export async function simulatorAccount(t: TestApp): Promise<SimAccount> {
  const { id, webhookUrl } = await t.app.get(ProviderAccountsService).createSimulatorAccount({ displayName: `Sim ${id8()}` });
  const row = await t.prisma.providerAccount.findUniqueOrThrow({ where: { id } });
  return { id, pathToken: webhookUrl.split('/').pop()!, secret: t.box.decrypt(row.webhookSecretCiphertext!, row.webhookKeyVersion!, webhookSecretAad(id)) };
}

const id8 = () => Math.random().toString(36).slice(2, 10);

/** Pauses every other active account so routing picks `keep` (tests share one database). */
/**
 * Gateway health (task 4.2) is per account and outlives a test: a test that makes the simulator fail on purpose would
 * open the breaker for the next test on the same account. Suites that share an account reset it before each test.
 */
export async function resetGatewayHealth(t: TestApp): Promise<void> {
  await t.prisma.$executeRawUnsafe(`UPDATE provider_account_health SET "consecutiveFailures" = 0, "lastFailureAt" = NULL, "lastFailureCode" = NULL, "openedAt" = NULL, "openUntil" = NULL, "probeUntil" = NULL, "retestAt" = NULL, retests = 0`);
}

export async function onlyAccount(t: TestApp, keep: string | null): Promise<void> {
  await t.prisma.providerAccount.updateMany({ where: { status: 'active', ...(keep ? { id: { not: keep } } : {}) }, data: { status: 'paused' } });
}

export interface PayingCustomer extends CustomerClient {
  plan: (ref: string) => ReturnType<ReturnType<TestApp['http']>['get']>;
  pay: (ref: string, body: object, key?: string) => ReturnType<ReturnType<TestApp['http']>['post']>;
}

export async function payingCustomer(t: TestApp): Promise<PayingCustomer> {
  const c = await customerClient(t);
  return {
    ...c,
    plan: (ref) => t.http().get(`/booking-requests/${ref}/payment-plan`).set('Cookie', c.cookie),
    pay: (ref, body, key = randomUUID()) => t.http().post(`/booking-requests/${ref}/payments`).set(STATE_HEADERS).set('Cookie', c.cookie).set('Idempotency-Key', key).send(body),
  };
}

/** A real request by the customer, approved by staff through the API (the approval hook creates the plan). */
export async function approvedBooking(t: TestApp, admin: Client, w: PricedWorld, c: CustomerClient, opts: { acceptTerms?: boolean } = {}): Promise<{ reference: string; bookingId: string }> {
  const res = await c.request(requestBody(w));
  if (res.status !== 201) throw new Error(`request failed: ${res.status} ${JSON.stringify(res.body)}`);
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference: res.body.reference as string } });
  const ok = await admin.post(`/admin/bookings/${b.id}/approve`, { version: b.version });
  if (ok.status !== 200) throw new Error(`approve failed: ${ok.status} ${JSON.stringify(ok.body)}`);
  // Paying needs the booking terms accepted (task 3.5); these tests are about payments, so the customer accepts first.
  if (opts.acceptTerms !== false) await acceptCurrentTerms(t, c, b.reference);
  return { reference: b.reference, bookingId: b.id };
}

/** Publishes the `terms` page (or edits it in place, as staff do) and returns it. */
export async function ensureTerms(t: TestApp, over: { title?: string; intro?: string; body?: string } = {}): Promise<{ version: number; title: string; body: string }> {
  const data = { title: over.title ?? 'Terms of booking', intro: over.intro ?? 'Read these before you pay.', body: over.body ?? 'First paragraph.\n\nSecond paragraph.' };
  const where = { locale_slug: { locale: 'en-AU', slug: 'terms' } };
  const existing = await t.prisma.contentPage.findUnique({ where });
  if (!existing) return t.prisma.contentPage.create({ data: { slug: 'terms', locale: 'en-AU', kind: 'legal', status: 'published', publishedAt: new Date(), ...data }, select: { version: true, title: true, body: true } });
  return t.prisma.contentPage.update({ where, data: { ...data, status: 'published', publishedAt: existing.publishedAt ?? new Date(), version: { increment: 1 } }, select: { version: true, title: true, body: true } });
}

/** The customer reads the current terms and accepts them, through the API. */
export async function acceptCurrentTerms(t: TestApp, c: { cookie: string }, reference: string): Promise<void> {
  if (!(await t.prisma.contentPage.findUnique({ where: { locale_slug: { locale: 'en-AU', slug: 'terms' } }, select: { status: true } }))?.status) await ensureTerms(t);
  const view = await t.http().get(`/booking-requests/${reference}/checkout-terms`).set('Cookie', c.cookie);
  if (view.status !== 200) throw new Error(`terms failed: ${view.status} ${JSON.stringify(view.body)}`);
  const ok = await t.http().post(`/booking-requests/${reference}/terms-acceptance`).set(STATE_HEADERS).set('Cookie', c.cookie).send({ version: view.body.version, digest: view.body.digest, cancellationPolicyDigest: view.body.cancellationPolicy?.digest ?? null });
  if (ok.status !== 200) throw new Error(`accept failed: ${ok.status} ${JSON.stringify(ok.body)}`);
}

export const sendWebhook = (t: TestApp, a: SimAccount, w: SignedWebhook) => {
  let r = t.http().post(`/payments/webhooks/${a.pathToken}`);
  for (const [k, v] of Object.entries(w.headers)) r = r.set(k, v);
  // A string, not the Buffer: superagent would serialise a Buffer as JSON.
  return r.send(w.body.toString("utf8"));
};

/** Removes the jobs and events payments tests leave behind. */
export async function cleanPayments(t: TestApp): Promise<void> {
  await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name LIKE 'payments.%'`);
  await t.prisma.$executeRawUnsafe(`DELETE FROM event_deliveries WHERE "eventId" IN (SELECT id FROM outbox_events WHERE type LIKE 'payments.%' OR type LIKE 'bookings.%')`);
  await t.prisma.$executeRawUnsafe(`DELETE FROM outbox_events WHERE type LIKE 'payments.%' OR type LIKE 'bookings.%'`);
}

/**
 * Moves an attempt's expiry into the past. pendingExpiresAt is immutable for the API role, so this runs as the owner,
 * with the guard trigger off only inside one transaction (as in 2.4's tests), and checks it is back on afterwards.
 */
export async function expireNow(paymentId: string, minutesAgo = 1): Promise<void> {
  const pg = (await import('pg')).default;
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE payments DISABLE TRIGGER payments_guard');
    await owner.query(`UPDATE payments SET "pendingExpiresAt" = clock_timestamp() - make_interval(mins => $2) WHERE id = $1::uuid`, [paymentId, minutesAgo]);
    await owner.query('ALTER TABLE payments ENABLE TRIGGER payments_guard');
    await owner.query('COMMIT');
  } catch (err) {
    await owner.query('ROLLBACK');
    await owner.end();
    throw err;
  }
  const { rows } = await owner.query<{ tgenabled: string }>(`SELECT tgenabled FROM pg_trigger WHERE tgname = 'payments_guard'`);
  await owner.end();
  if (rows[0]?.tgenabled !== 'O') throw new Error('payments_guard left disabled');
}

/** The secret-free event a simulator would send for the current state of an attempt. */
export async function eventFor(t: TestApp, a: SimAccount, paymentId: string, over: { status?: 'requires_action' | 'pending' | 'succeeded' | 'failed' | 'cancelled'; amountMinor?: bigint; currency?: string; withId?: boolean; eventId?: string; ref?: string } = {}): Promise<SignedWebhook> {
  const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const remote = sim.find(a.id, { paymentId });
  const ref = over.ref ?? p.providerPaymentRef ?? remote?.ref;
  if (!ref) throw new Error('no reference for this payment');
  return sim.paymentEvent(a.secret, {
    ref, status: over.status ?? 'succeeded', amountMinor: over.amountMinor ?? p.amountMinor, currency: over.currency ?? p.currency,
    ...(over.withId === false ? {} : { paymentId }),
  }, over.eventId ? { eventId: over.eventId } : {});
}

/** Sends a signed webhook through HTTP, then runs its job as the worker would. Returns the HTTP status and the outcome. */
export async function deliver(t: TestApp, a: SimAccount, w: SignedWebhook): Promise<{ status: number; outcome?: string }> {
  const res = await sendWebhook(t, a, w);
  if (res.status !== 200) return { status: res.status };
  const ev = await t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: a.id, providerEventId: w.eventId } } });
  const { PaymentWebhooksService } = await import('../../src/modules/payments/core/webhooks.service');
  return { status: 200, outcome: await t.app.get(PaymentWebhooksService).process(ev.id) };
}

/** The digest the API gives a page's words (the same function the server uses). */
/**
 * The gateway ends a payment without money and tells us (task 22.2): it holds it as ended too, because an event that says
 * so is only believed once the gateway confirms it.
 */
export async function gatewayEnds(t: TestApp, a: SimAccount, paymentId: string, status: 'failed' | 'cancelled'): Promise<{ status: number; outcome?: string }> {
  const p = await t.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  sim.settle(a.id, p.providerPaymentRef!, status);
  return deliver(t, a, await eventFor(t, a, paymentId, { status }));
}

/**
 * An attempt of the booking that ended here (on its own simulator account), and whose object the gateway charges later in
 * another currency (task 22.2): call it before the attempt under test, and `charged` once that one is open. Leaves only
 * `account` taking payments.
 */
export async function chargedLater(t: TestApp, c: PayingCustomer, b: { reference: string; bookingId: string }, account: string): Promise<{ charged: () => Promise<void> }> {
  const first = await simulatorAccount(t);
  await onlyAccount(t, first.id);
  const started = await c.pay(b.reference, { method: 'card' });
  if (started.status !== 201) throw new Error(`chargedLater: ${started.status}`);
  const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId: b.bookingId }, orderBy: { attemptNumber: 'desc' } });
  await gatewayEnds(t, first, p.id, 'failed');
  await t.prisma.providerAccount.update({ where: { id: account }, data: { status: 'active', lastConnectionTestResult: 'ok', lastConnectionTestAt: new Date() } });
  await onlyAccount(t, account);
  return {
    charged: async () => {
      sim.alterPayment(first.id, p.providerPaymentRef!, { currency: 'NZD' });
      sim.settle(first.id, p.providerPaymentRef!, 'succeeded');
      const r = await deliver(t, first, await eventFor(t, first, p.id, { currency: 'NZD' }));
      if (r.outcome !== 'processed') throw new Error(`chargedLater: ${r.outcome}`);
    },
  };
}

export const digestOf = (p: { title: string; intro?: string; body: string }, intro = 'Read these before you pay.'): string =>
  termsDigest({ slug: 'terms', locale: 'en-AU', title: p.title, intro: p.intro ?? intro, body: p.body });
