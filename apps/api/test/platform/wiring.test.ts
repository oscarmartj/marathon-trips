// Task 23.1: what the system does by itself, run for real. Every other test file runs with JOBS_WORKERS=off and calls
// the handlers by hand (fast and exact), so none of them notices a worker or a schedule that is no longer registered.
// This file boots the application with workers on, against a database of its own, and never calls a handler: it
// asserts what was registered, then causes work and waits for its effect.
//
// It creates and drops that database, so it needs a superuser in PGHOST / PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaimsSweepService } from '../../src/modules/catalogue/claims-sweep.service';
import { JobsService } from '../../src/platform/jobs/jobs.service';
import { DAILY_JOBS, QUEUES } from '../../src/platform/jobs/queues';
import { STATE_HEADERS, TestApp, cookieFrom, makeApp, uniqueEmail } from '../support/auth';
import { requestBody } from '../support/bookings';
import type { CustomerClient } from '../support/bookings';
import { PayingCustomer, SimAccount, approvedBooking, eventFor, expireNow, paymentsStaff, sendWebhook, simulatorAccount } from '../support/payments';
import { pricedWorld } from '../support/pricing';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

/**
 * Every schedule the running API registers, as pg-boss stores it. Cron times are UTC; Brisbane is UTC+10 all year.
 * Adding, removing or moving a schedule must show in a diff of this list.
 */
const SCHEDULES: ReadonlyArray<readonly [queue: string, cron: string]> = [
  ['auth.maintenance', '17 3 * * *'], // 03:17 UTC, 13:17 in Brisbane
  ['auth.sign_in_summary', '7 * * * *'],
  ['automations.maintenance', '17 * * * *'],
  ['automations.tick', '* * * * *'],
  ['bookings.maintenance', '*/10 * * * *'],
  ['crm.maintenance', '*/10 * * * *'],
  ['events.maintenance', '*/5 * * * *'],
  ['keydates.maintenance', '*/30 * * * *'],
  ['media.maintenance', '*/15 * * * *'],
  ['payments.ledger', '40 17 * * *'], // 17:40 UTC, 03:40 the next day in Brisbane
  ['payments.maintenance', '*/10 * * * *'],
  ['payments.receipts', '17 * * * *'],
  ['payments.reconciliation', '10 18 * * *'], // 18:10 UTC, 04:10 the next day in Brisbane
  ['payments.reminders', '*/30 * * * *'],
  ['platform.monitor_alert', '23 * * * *'],
  ['reports.tick', '*/5 * * * *'],
  ['suppliers.payment_alerts', '20 * * * *'],
  ['webhooks.maintenance', '*/5 * * * *'],
];

/** Every queue that has a worker in the running API. */
const WORKED_QUEUES: readonly string[] = [
  'auth.maintenance',
  'auth.sign_in_summary',
  'automations.maintenance',
  'automations.run',
  'automations.tick',
  'bookings.maintenance',
  'crm.maintenance',
  'events.deliver',
  'events.maintenance',
  'keydates.maintenance',
  'mail.send',
  'media.maintenance',
  'payments.attempts',
  'payments.ledger',
  'payments.maintenance',
  'payments.receipts',
  'payments.reconciliation',
  'payments.reminders',
  'payments.webhooks',
  'platform.monitor_alert',
  'reports.tick',
  'suppliers.payment_alerts',
  'webhooks.maintenance',
  'webhooks.send',
];

const root = resolve(__dirname, '../../../..');
const migrations = join(root, 'apps/api/prisma/migrations');
const database = `mt_wiring_${randomBytes(4).toString('hex')}`;
const files = mkdtempSync(join(tmpdir(), 'mt-wiring-test-'));
const onDatabase = (url: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

/** psql as the administrator (PGHOST, PGUSER, PGPASSWORD). */
function psql(db: string, input: string): string {
  const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', db, '-f', '-'], { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed (PGHOST, PGUSER and PGPASSWORD must give superuser access, see CLAUDE.md): ${r.stderr ?? r.error?.message}`);
  return r.stdout.trim();
}

/** The database as docker/db/init and `prisma migrate deploy` would leave it, under a name of its own. */
function createDatabase(): void {
  psql('postgres', readFileSync(join(root, 'docker/db/init/01-roles.sql'), 'utf8').replaceAll('marathon_trips', database));
  for (const m of readdirSync(migrations).filter((d) => /^\d{4}_/.test(d)).sort()) {
    psql(database, `SET ROLE mt_owner;\n${readFileSync(join(migrations, m, 'migration.sql'), 'utf8')}`);
  }
}

/** Real time (nothing here fakes the clock): polls until `read` returns something. */
async function waitFor<T>(what: string, read: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

let t: TestApp;
let closed = false;
let jobs: JobsService;
let boss: PgBoss;
let claimsCheck: ReturnType<typeof vi.spyOn>;
let schedulesBeforeBoot: number;
const ownerUrlBefore = process.env.MIGRATION_DATABASE_URL;

let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let account: SimAccount;
let customer: PayingCustomer;

beforeAll(async () => {
  createDatabase();
  schedulesBeforeBoot = Number(psql(database, 'SELECT count(*) FROM pgboss.schedule'));
  // Test support that writes as the owner (expireNow) must reach the same database.
  process.env.MIGRATION_DATABASE_URL = onDatabase(ownerUrlBefore!);
  claimsCheck = vi.spyOn(ClaimsSweepService.prototype, 'openTaskForStoredTexts');
  t = await makeApp({
    JOBS_WORKERS: 'on',
    DATABASE_URL: onDatabase(process.env.DATABASE_URL!),
    // The media sweep deletes files nothing refers to: it gets directories of its own.
    FILE_STORAGE_DIR: join(files, 'private'),
    PUBLIC_MEDIA_DIR: join(files, 'public'),
  });
  jobs = t.app.get(JobsService);
  boss = (jobs as unknown as { boss: PgBoss }).boss;
});

afterAll(async () => {
  try {
    if (t && !closed) await t.app.close();
  } finally {
    process.env.MIGRATION_DATABASE_URL = ownerUrlBefore;
    claimsCheck?.mockRestore();
    psql('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    rmSync(files, { recursive: true, force: true });
  }
});

/** A customer signed in by magic link; the email is sent by the mail worker, not by the test. */
async function signInThroughTheMailWorker(): Promise<PayingCustomer> {
  const email = uniqueEmail('wiring');
  const asked = await t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).send({ email });
  expect(asked.status).toBe(202);
  const message = await waitFor('the sign-in email at the sender', async () => t.mail.sent.find((m) => m.to === email));
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(message.text)?.[1];
  const res = await t.http().post('/auth/customer/magic-link/verify').set(STATE_HEADERS).send({ token });
  expect(res.status).toBe(200);
  const cookie = `mt_customer_session=${cookieFrom(res, 'mt_customer_session')}`;
  const user = await t.prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'customer', email } } });
  const base: CustomerClient = {
    cookie, email, userId: user.id,
    request: (body, key = randomUUID()) => t.http().post('/booking-requests').set(STATE_HEADERS).set('Cookie', cookie).set('Idempotency-Key', key).send(body),
    get: (ref) => t.http().get(`/booking-requests/${ref}`).set('Cookie', cookie),
  };
  return {
    ...base,
    plan: (ref) => t.http().get(`/booking-requests/${ref}/payment-plan`).set('Cookie', cookie),
    pay: (ref, body, key = randomUUID()) => t.http().post(`/booking-requests/${ref}/payments`).set(STATE_HEADERS).set('Cookie', cookie).set('Idempotency-Key', key).send(body),
  };
}

/** An approved booking with a card attempt waiting at the simulator, made through the API. */
async function liveAttempt() {
  const { reference, bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), customer);
  const res = await customer.pay(reference, { method: 'card' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const payment = await t.prisma.payment.findFirstOrThrow({ where: { bookingId } });
  return { reference, bookingId, payment };
}

const eventRow = (eventId: string) => t.prisma.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: account.id, providerEventId: eventId } } });

const jobStates = async (queue: string, singletonKey: string) =>
  (await t.prisma.$queryRaw<Array<{ state: string }>>`SELECT state::text AS state FROM pgboss.job WHERE name = ${queue} AND singleton_key = ${singletonKey}`).map((r) => r.state);

describe('what a running API registers (task 23.1)', () => {
  it('registers exactly these schedules, in UTC', async () => {
    expect(schedulesBeforeBoot).toBe(0);
    const rows = await t.prisma.$queryRaw<Array<{ name: string; cron: string; timezone: string }>>`SELECT name, cron, timezone FROM pgboss.schedule ORDER BY name COLLATE "C"`;
    expect(rows.map((r) => [r.name, r.cron, r.timezone])).toEqual(SCHEDULES.map(([name, cron]) => [name, cron, 'UTC']));
  });

  // Task 24.6: a new daily schedule must be listed in DAILY_JOBS, or nothing says when it stops running.
  it('lists every once-a-day schedule as a daily job, and catches each up after an outage', async () => {
    const daily = SCHEDULES.filter(([, cron]) => /^\d+ \d+ \* \* \*$/.test(cron)).map(([name]) => name);
    expect(DAILY_JOBS.map((q) => q.name).sort()).toEqual(daily);
    const rows = await t.prisma.$queryRaw<Array<{ name: string }>>`SELECT name FROM pgboss.schedule WHERE options->>'missed' = 'once' ORDER BY name COLLATE "C"`;
    expect(rows.map((r) => r.name)).toEqual(daily);
  });

  it('has a worker on exactly these queues', () => {
    expect([...new Set(boss.getWipData().map((w) => w.name))].sort()).toEqual(WORKED_QUEUES);
  });

  it('runs the start-up check of stored claim texts', () => {
    expect(claimsCheck).toHaveBeenCalledTimes(1);
  });
});

describe('end to end, with no handler called by the test (task 23.1)', () => {
  beforeAll(async () => {
    admin = await paymentsStaff(t);
    account = await simulatorAccount(t);
  });

  // First: the tests below act as this customer.
  it('a queued email reaches the sender, and its sign-in link works', async () => {
    customer = await signInThroughTheMailWorker();
  });

  it('a signed simulator webhook sent over HTTP ends with the payment recorded', async () => {
    const { payment } = await liveAttempt();
    const webhook = await eventFor(t, account, payment.id, { status: 'succeeded' });
    expect((await sendWebhook(t, account, webhook)).status).toBe(200);
    await waitFor('the payment to be recorded', async () => (await t.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status === 'succeeded');
    await waitFor('the event to be marked processed', async () => (await eventRow(webhook.eventId)).status === 'processed');
    // The outbox poller sends the event on and its worker delivers it.
    await waitFor('the payment event to be delivered', async () => {
      const event = await t.prisma.outboxEvent.findFirst({ where: { type: 'payments.payment.succeeded', aggregateId: payment.id }, include: { deliveries: true } });
      return !!event?.dispatchedAt && event.deliveries.length > 0 && event.deliveries.every((d) => d.status === 'done');
    });
  });

  it('a booking request past its time is expired by the job of the schedule', async () => {
    const res = await customer.request(requestBody(await pricedWorld(admin)));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const reference = res.body.reference as string;
    await t.prisma.$executeRaw`UPDATE bookings SET "requestExpiresAt" = "requestedAt" + interval '1 millisecond' WHERE reference = ${reference}`;
    // What the schedule sends. Null means one is already waiting, which does the same.
    await jobs.send(QUEUES.bookingsMaintenance, {});
    await waitFor('the request to expire', async () => (await t.prisma.booking.findUniqueOrThrow({ where: { reference } })).status === 'expired');
  });

  it('the job of the reconciliation schedule checks the gateway account', async () => {
    await jobs.send(QUEUES.paymentsReconciliation, {});
    await waitFor('a scheduled reconciliation run', async () => {
      const run = await t.prisma.reconciliationRun.findFirst({ where: { providerAccountId: account.id, trigger: 'scheduled' } });
      return !!run && run.status !== 'running';
    });
  });

  // Last: it takes the webhook worker away.
  it('the payments sweep puts a job back for a stuck webhook and queues the expiry of an attempt', async () => {
    const { payment } = await liveAttempt();
    await boss.offWork(QUEUES.paymentsWebhooks.name, { wait: true });
    const webhook = await eventFor(t, account, payment.id, { status: 'pending' });
    expect((await sendWebhook(t, account, webhook)).status).toBe(200);
    const stored = await eventRow(webhook.eventId);
    const key = `webhook:${stored.id}`;
    // The job is lost (a restore, a broken queue): the stored event is all that is left.
    await t.prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = 'payments.webhooks' AND singleton_key = ${key}`;
    expect(await jobStates('payments.webhooks', key)).toEqual([]);
    expect(await jobStates('payments.attempts', `expire:${payment.id}`)).toEqual([]);
    await ageWebhookEvent(stored.id, 11);
    await expireNow(payment.id);

    await jobs.send(QUEUES.paymentsMaintenance, {});
    await waitFor('the webhook job to be queued again', async () => (await jobStates('payments.webhooks', key)).includes('created'));
    await waitFor('the expiry of the attempt to be queued', async () => (await jobStates('payments.attempts', `expire:${payment.id}`)).length > 0);
  });
});

describe('stopping (task 23.1)', () => {
  it('closing the application leaves no worker and no connection behind', async () => {
    await t.close();
    closed = true;
    expect(jobs.started).toBe(false);
    expect(boss.getWipData()).toEqual([]);
    await waitFor('every connection to close', async () => psql('postgres', `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}'`) === '0', 15_000);
  });
});

// Task 24.6: the API was down when the daily jobs were due. pg-boss's record of its last pass is aged, as two days
// without the API would leave it, and the application is started again. No job is sent by the test.
describe('a daily run missed while the API was down', () => {
  const completed = () =>
    psql(database, `SELECT name || ':' || count(*) FROM pgboss.job WHERE state = 'completed' AND name IN (${DAILY_JOBS.map((q) => `'${q.name}'`).join(',')}) GROUP BY name ORDER BY name COLLATE "C"`);
  const counts = () => new Map(completed().split('\n').filter(Boolean).map((l) => l.split(':') as [string, string]).map(([n, c]) => [n, Number(c)]));

  it('is made up once when it starts again', async () => {
    const before = counts();
    psql(database, `UPDATE pgboss.version SET cron_on = now() - interval '2 days'; UPDATE pgboss.schedule SET created_on = now() - interval '3 days';`);
    const again = await makeApp({ JOBS_WORKERS: 'on', DATABASE_URL: onDatabase(process.env.DATABASE_URL!), FILE_STORAGE_DIR: join(files, 'private'), PUBLIC_MEDIA_DIR: join(files, 'public') });
    try {
      await waitFor('every daily job to run', async () => {
        const now = counts();
        return DAILY_JOBS.every((q) => (now.get(q.name) ?? 0) > (before.get(q.name) ?? 0));
      }, 60_000);
    } finally {
      await again.app.close();
    }
  });
});

/** receivedAt cannot be changed by the API role: written as the owner with the guard off in one transaction (as expireNow). */
async function ageWebhookEvent(id: string, minutes: number): Promise<void> {
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE webhook_events DISABLE TRIGGER webhook_events_guard');
    await owner.query(`UPDATE webhook_events SET "receivedAt" = "receivedAt" - make_interval(mins => $2) WHERE id = $1::uuid`, [id, minutes]);
    await owner.query('ALTER TABLE webhook_events ENABLE TRIGGER webhook_events_guard');
    await owner.query('COMMIT');
  } finally {
    // An open transaction is rolled back when the connection ends.
    await owner.end();
  }
}
