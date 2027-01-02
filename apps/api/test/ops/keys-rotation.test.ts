// Task 24.5: changing APP_ENCRYPTION_KEY through the real application and the real console. One database is filled once, through
// the API, under a first key; every test works on its own copy of it. The orders act on every row of a database, so none of
// this can run on the shared one. It needs a superuser in PGHOST / PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { type AddressInfo, createServer as createSocket } from 'node:net';
import { resolve } from 'node:path';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { Client as Pg } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli';
import { ALL_ENCRYPTED_COLUMNS } from '../../src/encrypted-columns';
import { ProviderAccountsService } from '../../src/modules/payments';
import { webhookSecretAad as accountSecretAad } from '../../src/modules/payments/core/gateway';
import { SecretBox } from '../../src/platform/crypto/secret-box';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { WebhookDeliveryService, webhookSecretAad } from '../../src/platform/integrations/webhook-delivery.service';
import { signatureHeader } from '../../src/platform/integrations/webhook-signing';
import { SecretKeysService } from '../../src/platform/crypto/secret-keys.service';
import { SystemMonitorService } from '../../src/platform/monitor/system-monitor.service';
import { totpAad } from '../../src/platform/auth/second-factor';
import { totpCode } from '../../src/platform/auth/totp';
import { makeApp, signInCustomer, signInStaff, type StaffFixture, STATE_HEADERS, type TestApp, uniqueEmail } from '../support/auth';
import { clientFor } from '../support/catalogue';
import { asOwner, copyDatabase, createDatabase, type OwnDatabase, psql } from '../support/own-database';
import { approvedBooking, onlyAccount, payingCustomer, paymentsStaff, simulatorAccount } from '../support/payments';
import { pricedWorld } from '../support/pricing';
import { enableTwoFactor, freshTotp, signInWithSecondFactor } from '../support/two-factor';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

interface Key { text: string; version: number }
const newKey = (version: number): Key => ({ text: randomBytes(32).toString('base64'), version });
const A = newKey(1);
const B = newKey(2);
const boxOf = (k: Key, as = k.version) => new SecretBox(Buffer.from(k.text, 'base64'), as);

/** What the env file says: the current key and, during a change, the previous one. */
const env = (db: OwnDatabase, current: Key, previous?: Key): Record<string, string> => ({
  DATABASE_URL: db.url, MIGRATION_DATABASE_URL: db.ownerUrl, WEBHOOK_DEV_ALLOWLIST: origin, JOBS_WORKERS: 'off',
  APP_ENCRYPTION_KEY: current.text, APP_ENCRYPTION_KEY_VERSION: String(current.version),
  APP_ENCRYPTION_KEY_PREVIOUS: previous?.text ?? '', APP_ENCRYPTION_KEY_PREVIOUS_VERSION: previous ? String(previous.version) : '',
});

const printed: string[] = [];
/** The console, in this process. Everything it prints is kept: no test may find a secret in it. */
async function order(command: string, vars: Record<string, string>): Promise<{ code: number; lines: string[] }> {
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(' '))));
  const streams = [process.stdout, process.stderr].map((s) => vi.spyOn(s, 'write').mockImplementation((chunk: unknown) => { printed.push(String(chunk)); return true; }));
  try {
    const code = await runCli([command], (line) => lines.push(line));
    return { code, lines };
  } finally {
    for (const s of [...spies, ...streams]) s.mockRestore();
    printed.push(...lines);
    vi.unstubAllEnvs();
  }
}
const last = (r: { lines: string[] }) => r.lines[r.lines.length - 1];
/** iv.tag.data, as SecretBox writes it. */
const CIPHERTEXT = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+/;
const NOTHING = 'Nothing needs a previous key.';

async function withApp<T>(vars: Record<string, string>, use: (t: TestApp) => Promise<T>): Promise<T> {
  const t = await makeApp(vars);
  try {
    return await use(t);
  } finally {
    await t.close();
  }
}

async function withDb<T>(url: string, use: (c: Pg) => Promise<T>): Promise<T> {
  const c = new Pg({ connectionString: url });
  await c.connect();
  try {
    return await use(c);
  } finally {
    await c.end();
  }
}

interface Stored { column: string; id: string; ciphertext: string; version: number }
const stored = (db: OwnDatabase): Promise<Stored[]> => withDb(db.url, async (c) => {
  const out: Stored[] = [];
  for (const e of ALL_ENCRYPTED_COLUMNS) {
    const { rows } = await c.query<{ id: string; ciphertext: string; version: number }>(`SELECT id, "${e.column}" AS ciphertext, "${e.versionColumn}" AS version FROM ${e.table} WHERE "${e.column}" <> '' ORDER BY id`);
    out.push(...rows.map((r) => ({ column: `${e.table}.${e.column}`, ...r })));
  }
  return out;
});
const versionsOf = (rows: Stored[]) => [...new Set(rows.map((r) => r.version))].sort();
/** Every stored secret with this key alone, as an application that knows no other would read it. */
const readAll = async (db: OwnDatabase, k: Key) => {
  const box = boxOf(k);
  const aad = new Map(ALL_ENCRYPTED_COLUMNS.map((c) => [`${c.table}.${c.column}`, c.aad]));
  return new Map((await stored(db)).map((r) => [`${r.column} ${r.id}`, box.decrypt(r.ciphertext, r.version, aad.get(r.column)!(r.id))]));
};
/** The rows that hold a secret, whole, without the secret and its version. */
const rest = (db: OwnDatabase) => withDb(db.url, async (c) => {
  const out: unknown[] = [];
  for (const table of new Set(ALL_ENCRYPTED_COLUMNS.map((e) => e.table))) {
    const drop = ALL_ENCRYPTED_COLUMNS.filter((e) => e.table === table).flatMap((e) => [`'${e.column}'`, `'${e.versionColumn}'`]).join(' - ');
    out.push(...(await c.query(`SELECT to_jsonb(x) - ${drop} AS row FROM ${table} x ORDER BY id`)).rows);
  }
  return out;
});
const audited = (db: OwnDatabase) => withDb(db.url, async (c) => (await c.query<{ action: string; entityId: string; requestId: string; changes: { _context?: Record<string, unknown> } }>(
  `SELECT action, "entityId", "requestId", changes FROM audit_logs WHERE action LIKE 'platform.keys.%' OR action LIKE '%eencrypted' ORDER BY "occurredAt", id`)).rows);

// ---- What there is under key A ----

const received: Array<{ headers: IncomingHttpHeaders; body: string }> = [];
let server: Server;
let origin: string;
let world: OwnDatabase;
let owner: StaffFixture;
let customer: { email: string; userId: string; secret: string; recoveryCodes: string[] };
let hook: { id: string; secret: string; before: string };
let account: { id: string; secret: string };
let refundId: string;
/** Every secret and key in clear: none may ever be printed. */
const secrets: string[] = [];
const DEST = { accountName: 'Ada Lovelace', payId: null, bank: { bsb: '062-000', accountNumber: '12345678' } };

/** A person of the staff sets up their account with the link the console prints. */
async function enrol(t: TestApp, vars: Record<string, string>): Promise<StaffFixture> {
  const email = uniqueEmail('owner');
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  const lines: string[] = [];
  expect(await runCli(['staff:create', '--email', email, '--owner'], (l) => lines.push(l))).toBe(0);
  vi.unstubAllEnvs();
  const token = lines[1]!.split('#token=')[1]!;
  const start = await t.http().post('/auth/staff/enrolment/start').set(STATE_HEADERS).send({ token });
  const password = `pw-${randomBytes(12).toString('hex')}`;
  const done = await t.http().post('/auth/staff/enrolment/complete').set(STATE_HEADERS).send({ token, password, code: totpCode(start.body.secret as string) });
  if (done.status !== 200) throw new Error(`enrolment ${done.status} ${JSON.stringify(done.body)}`);
  const { id } = await t.prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'staff', email } } });
  secrets.push(start.body.secret as string);
  return { id, email, password, secret: start.body.secret as string, recoveryCodes: done.body.recoveryCodes as string[] };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(200).end(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  world = createDatabase('mt_keys');
  const vars = env(world, A);
  await withApp(vars, async (t) => {
    owner = await enrol(t, vars);
    const signed = await signInCustomer(t);
    const two = await enableTwoFactor(t, signed);
    customer = { email: signed.email, userId: signed.userId, secret: two.secret, recoveryCodes: two.recoveryCodes };

    const as = clientFor(t, await signInStaff(t, owner));
    const made = await as.post('/admin/integrations/webhooks', { url: `${origin}/hook`, eventTypes: ['catalogue.package.sale_status_changed'], description: 'Receiver' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const turned = await as.post(`/admin/integrations/webhooks/${made.body.webhook.id}/rotate-secret`, {});
    expect(turned.status, JSON.stringify(turned.body)).toBeLessThan(300);
    hook = { id: made.body.webhook.id as string, secret: turned.body.secret as string, before: made.body.secret as string };

    const sim = await simulatorAccount(t);
    account = { id: sim.id, secret: sim.secret };
    await onlyAccount(t, sim.id);
    await t.app.get(ProviderAccountsService).createManualAccount({ displayName: 'Bank transfers' });
    const admin = await paymentsStaff(t);
    secrets.push((admin as unknown as { staff: StaffFixture }).staff.secret);
    const methods = await admin.get('/admin/payments/methods');
    const { version } = (methods.body.items as Array<{ method: string; version: number }>).find((m) => m.method === 'payid_transfer')!;
    expect((await admin.put('/admin/payments/methods/payid_transfer', {
      version, enabled: true, countries: ['AU'], displayOrder: 0, instructions: { 'en-AU': 'Pay with your banking app.' }, payeeName: 'Tabiso Run Pty Ltd', payId: { type: 'email', value: 'payments@example.com' }, bank: null,
    })).status).toBe(200);
    const { bookingId } = await approvedBooking(t, admin, await pricedWorld(admin), await payingCustomer(t));
    const b = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect((await admin.post(`/admin/payments/bookings/${bookingId}/inbound-payments`, { amountMinor: (b.totalMinor + 2500n).toString(), reference: 'IN-KEYS-1' })).status).toBe(200);
    const p = await t.prisma.payment.findFirstOrThrow({ where: { bookingId, origin: 'inbound' } });
    const asked = await admin.post(`/admin/payments/payments/${p.id}/refunds`, { paymentVersion: p.version, purpose: 'overpayment_return', reason: 'Sent too much by transfer' }).set('Idempotency-Key', randomUUID());
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    refundId = asked.body.id as string;
    expect((await admin.put(`/admin/payments/refunds/${refundId}/destination`, { ...DEST, version: asked.body.version })).status).toBe(200);
  });
  secrets.push(A.text, B.text, customer.secret, hook.secret, hook.before, account.secret, '12345678');
});
afterAll(async () => {
  world?.drop();
  await new Promise((r) => server?.close(r));
});

/** A copy of what there is under key A, for one test. */
async function onCopy(use: (db: OwnDatabase) => Promise<void>, from = world): Promise<void> {
  const db = copyDatabase(from);
  try {
    await use(db);
  } finally {
    db.drop();
  }
}

/** Each thing that hangs from the key, used as a person or a job would. True for what works. */
async function works(t: TestApp) {
  received.length = 0;
  const attempt = async (fn: () => Promise<boolean>) => fn().catch(() => false);
  let cookie = '';
  const staff = await attempt(async () => ((cookie = await signInStaff(t, owner)), true));
  await t.prisma.$executeRaw`UPDATE outbound_emails SET "createdAt" = now() - interval '1 hour'`;
  const code = await freshTotp(t, customer.userId, customer.secret);
  const twoStep = await attempt(async () => (await signInWithSecondFactor(t, customer.email, { code })).second.status === 200);
  // Without the authenticator a recovery code signs in, so that the rest can still be asked for.
  if (!staff) {
    const first = await t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).send({ email: owner.email, password: owner.password });
    const mfa = /mt_staff_mfa=([^;]+)/.exec(String(first.headers['set-cookie']))?.[1];
    const second = await t.http().post('/auth/staff/sign-in/second-factor').set(STATE_HEADERS).set('Cookie', `mt_staff_mfa=${mfa}`).send({ recoveryCode: owner.recoveryCodes[0] });
    cookie = `mt_staff_session=${/mt_staff_session=([^;]+)/.exec(String(second.headers['set-cookie']))?.[1]}`;
  }
  await t.prisma.session.updateMany({ where: { userId: owner.id, revokedAt: null }, data: { mfaVerifiedAt: new Date() } });
  const as = clientFor(t, cookie);
  const ping = await as.post(`/admin/integrations/webhooks/${hook.id}/test`, {});
  if (ping.status >= 300) throw new Error(`ping ${ping.status} ${JSON.stringify(ping.body)}`);
  await t.app.get(WebhookDeliveryService).processSend(ping.body.deliveryId as string);
  const got = received[0];
  const outgoing = !!got && got.headers['webhook-signature'] === signatureHeader([hook.secret, hook.before], got.headers['webhook-id'] as string, Number(got.headers['webhook-timestamp']), got.body);
  const tested = await as.post(`/admin/payments/provider-accounts/${account.id}/connection-test`, {});
  const seen = await as.get(`/admin/payments/refunds/${refundId}/destination`);
  return { staff, twoStep, outgoing, gateway: tested.body.result ?? tested.body.connectionTest, destination: seen.status === 200 && seen.body.bank.accountNumber === '12345678' };
}
const ALL_WORK = { staff: true, twoStep: true, outgoing: true, gateway: 'ok', destination: true };

/** The monitor after the count the API makes when it starts and every hour. */
async function monitored(t: TestApp) {
  await t.app.get(SecretKeysService).count();
  return t.app.get(SystemMonitorService).status();
}

/** Waits until a statement of the console is held back by a row lock. */
async function blocked(c: Pg): Promise<void> {
  for (let i = 0; i < 600; i++) {
    const { rows } = await c.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('nothing was held back');
}

describe('changing the key', () => {
  it('the first key: one secret in every column of the list, and everything works', async () => {
    const rows = await stored(world);
    expect([...new Set(rows.map((r) => r.column))].sort()).toEqual(ALL_ENCRYPTED_COLUMNS.map((c) => `${c.table}.${c.column}`).sort());
    expect(versionsOf(rows)).toEqual([1]);
    await onCopy(async (db) => withApp(env(db, A), async (t) => expect(await works(t)).toEqual(ALL_WORK)));
  });

  it('with the previous key configured everything is read, and a new secret is stored under the new key', async () => {
    await onCopy(async (db) => {
      const vars = env(db, B, A);
      await withApp(vars, async (t) => {
        expect(await works(t)).toEqual(ALL_WORK);
        const somebody = await enrol(t, vars);
        const row = await t.prisma.user.findUniqueOrThrow({ where: { id: somebody.id } });
        expect(row.totpKeyVersion).toBe(2);
        expect(boxOf(B).decrypt(row.totpSecretCiphertext!, 2, totpAad(row.id))).toBe(somebody.secret);
      });
    });
  });

  it('without the previous key nothing old is read, and the order, the monitor and the start-up say so', async () => {
    await onCopy(async (db) => {
      const vars = env(db, B);
      const n = (await stored(db)).length;
      const status = await order('keys:status', vars);
      expect([status.code, last(status)]).toEqual([4, `STOP: ${n} secret(s) cannot be read with the configured keys.`]);
      expect(status.lines).toContain(`users.totpSecretCiphertext ${owner.id}: cannot be read with key version 1`);
      await withApp(vars, async (t) => {
        expect(await works(t)).toEqual({ staff: false, twoStep: false, outgoing: false, gateway: 'credentials_unreadable', destination: false });
        const s = await monitored(t);
        expect(s.reasons).toContain('secrets_unreadable');
        expect(s.secrets).toEqual({ currentKeyVersion: 2, previousKeyVersion: null, onPreviousKey: 0, unreadable: n });
      });
      const log = await startLog(vars, /provider_accounts\.webhookSecretCiphertext.*cannot be read/);
      expect(log).toMatch(/users\.totpSecretCiphertext: \d+ stored secret\(s\) cannot be read with key version 1; run keys:status/);
    });
  });

  it('the check before the restart tells the right previous key from a wrong one, and changes nothing', async () => {
    await onCopy(async (db) => {
      const before = await stored(db);
      const right = await order('keys:status', env(db, B, A));
      expect([right.code, last(right)]).toEqual([3, `The previous key is still needed by ${before.length} secret(s). All of them can be read.`]);
      expect(right.lines[0]).toBe('Current key version: 2. Previous key version: 1.');
      const wrong = await order('keys:status', env(db, B, newKey(1)));
      expect([wrong.code, last(wrong)]).toEqual([4, `STOP: ${before.length} secret(s) cannot be read with the configured keys.`]);
      expect(await stored(db)).toEqual(before);
      expect(await audited(db)).toEqual([]);
      // The API still runs with the first key meanwhile.
      await withApp(env(db, A), async (t) => expect(await works(t)).toEqual(ALL_WORK));
    });
  });

  it('after the order nothing needs the old key: only secrets and versions changed, and the API works without it', async () => {
    await onCopy(async (db) => {
      const [before, clear, rows] = [await rest(db), await readAll(db, A), await stored(db)];
      const r = await order('keys:reencrypt', env(db, B, A));
      expect([r.code, last(r)]).toEqual([0, NOTHING]);
      expect(r.lines).toContain('refunds.destinationCiphertext: 1 stored again, 0 changed by somebody else meanwhile');
      expect(versionsOf(await stored(db))).toEqual([2]);
      expect(await readAll(db, B)).toEqual(clear);
      expect(await rest(db)).toEqual(before); // versions, dates and the connection test included

      const log = await audited(db);
      const [start, end] = [log[0]!, log[log.length - 1]!];
      expect([start.action, end.action]).toEqual(['platform.keys.reencryptionStarted', 'platform.keys.reencryptionFinished']);
      expect(start.changes._context).toEqual({ previousVersion: 1, currentVersion: 2, pending: rows.length });
      expect(end.changes._context).toEqual({ previousVersion: 1, currentVersion: 2, converted: rows.length, changedMeanwhile: 0, onPrevious: 0, unreadable: 0 });
      const own = log.slice(1, -1);
      expect(own).toHaveLength(rows.filter((x) => /^(provider_accounts|refunds)\./.test(x.column)).length);
      expect(new Set(log.map((x) => x.requestId)).size).toBe(1);

      // Again, with the previous key and without it: nothing to do and nothing written.
      const done = await stored(db);
      for (const vars of [env(db, B, A), env(db, B)]) {
        expect((await order('keys:reencrypt', vars)).code).toBe(0);
        const s = await order('keys:status', vars);
        expect([s.code, last(s)]).toEqual([0, NOTHING]);
      }
      expect(await stored(db)).toEqual(done);
      expect(await audited(db)).toHaveLength(log.length);
      expect(await startLog(env(db, B, A), /can be removed/)).toMatch(/Nothing needs APP_ENCRYPTION_KEY_PREVIOUS any more/);
      await withApp(env(db, B), async (t) => {
        expect(await works(t)).toEqual(ALL_WORK);
        expect((await monitored(t)).reasons.filter((x) => x.startsWith('secrets_'))).toEqual([]);
      });
    });
  });

  it('swapping the two keys undoes it: an application that knows only the first, as number 1, reads everything', async () => {
    await onCopy(async (db) => {
      const clear = await readAll(db, A);
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
      expect((await order('keys:reencrypt', env(db, A, B))).code).toBe(0);
      expect(await readAll(db, A)).toEqual(clear);
      await withApp(env(db, A), async (t) => expect(await works(t)).toEqual(ALL_WORK));
    });
  });
});

/** Every table and sequence of the database, with how many rows it has and a checksum of all of them. */
const fingerprint = (db: OwnDatabase): Record<string, string> => {
  const list = psql(db.name, `SELECT format(CASE c.relkind WHEN 'S' THEN 'SELECT %L, last_value || '' '' || is_called FROM %I.%I;' ELSE 'SELECT %L, count(*) || '' '' || coalesce(md5(string_agg(t::text, ''|'' ORDER BY t::text)), '''') FROM %I.%I t;' END, n.nspname || '.' || c.relname, n.nspname, c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'pgboss') AND c.relkind IN ('r', 'p', 'S') ORDER BY 1`);
  return Object.fromEntries(psql(db.name, list).split('\n').map((l) => l.split('|') as [string, string]));
};

describe('the check of a new release against the database of the old one, before its migrations', () => {
  /** What a new image can meet: a queue it needs and is not there yet, and a selling account whose gateway it does not have. */
  const older = (db: OwnDatabase) => {
    asOwner(db.name, `SELECT pgboss.delete_queue('auth.sign_in_summary')`);
    psql(db.name, `SET session_replication_role = replica;
      UPDATE provider_accounts SET "adapterKey" = 'gone_gateway' WHERE id = '${account.id}';
      DELETE FROM role_permissions WHERE "permissionKey" = 'platform.system.read'; DELETE FROM permissions WHERE key = 'platform.system.read';`);
  };

  it('keys:status answers, and not one row of any table is different afterwards', async () => {
    await onCopy(async (db) => {
      older(db);
      const before = fingerprint(db);
      expect(Object.keys(before).length).toBeGreaterThan(130);
      expect(await spawnConsole(env(db, A), 'keys:status')).toBe(0);
      expect(await spawnConsole(env(db, B, A), 'keys:status')).toBe(3);
      expect(await spawnConsole(env(db, B), 'keys:status')).toBe(4);
      expect(fingerprint(db)).toEqual(before);
    });
  });

  it('keys:status reads in a session in which PostgreSQL refuses every write', async () => {
    await onCopy(async (db) => {
      const state = SecretKeysService.prototype.state;
      const seen: string[] = [];
      const spy = vi.spyOn(SecretKeysService.prototype, 'state').mockImplementation(async function (this: SecretKeysService) {
        // The client the order itself was given: what it may do is what is checked.
        const prisma = (this as unknown as { prisma: PrismaService }).prisma;
        const [setting] = await prisma.$queryRawUnsafe<{ default_transaction_read_only: string }[]>('SHOW default_transaction_read_only');
        seen.push(setting!.default_transaction_read_only);
        // A write that would change no row is refused all the same.
        seen.push(await prisma.$executeRawUnsafe('UPDATE users SET id = id WHERE false').then(() => 'written', (e: unknown) => (String(e).includes('25006') || String(e).includes('read-only transaction') ? 'refused' : String(e))));
        return state.call(this);
      });
      try {
        expect((await order('keys:status', env(db, A))).code).toBe(0);
      } finally {
        spy.mockRestore();
      }
      expect(seen).toEqual(['on', 'refused']);
    });
  });

  it('keys:reencrypt changes the secrets, their versions and its own audit rows, and no other table', async () => {
    await onCopy(async (db) => {
      older(db);
      const [before, others, count] = [fingerprint(db), await rest(db), (await stored(db)).length];
      expect(await spawnConsole(env(db, B, A), 'keys:reencrypt')).toBe(0);
      const after = fingerprint(db);
      expect(Object.keys(after).filter((k) => after[k] !== before[k]).sort()).toEqual(['public.audit_logs', 'public.provider_accounts', 'public.refunds', 'public.users', 'public.webhook_subscriptions']);
      expect(await rest(db)).toEqual(others);
      const rows = (of: Record<string, string>, table: string) => Number(of[table]!.split(' ')[0]);
      expect(rows(after, 'public.audit_logs') - rows(before, 'public.audit_logs')).toBe((await audited(db)).length);
      expect((await audited(db)).length).toBeLessThanOrEqual(count + 2);
    });
  });

  it('a column this version has and the database not yet: it says so and stops, and nothing is changed', async () => {
    await onCopy(async (db) => {
      asOwner(db.name, 'ALTER TABLE webhook_subscriptions DROP COLUMN "previousSecretCiphertext"');
      const before = fingerprint(db);
      for (const command of ['keys:status', 'keys:reencrypt']) {
        const r = await order(command, env(db, B, A));
        expect(r.code, command).toBe(4);
        expect(r.lines, command).toContain('webhook_subscriptions.previousSecretCiphertext: not in this database yet');
        expect(last(r), command).toBe('STOP: this database is behind this version (1 thing missing). Every secret it has can be read.');
      }
      expect(fingerprint(db)).toEqual(before);
    });
  });

  it('without migration 0065 the check works and the change does not begin', async () => {
    await onCopy(async (db) => {
      asOwner(db.name, 'DROP FUNCTION public.payments_reencrypt_refund_destination(uuid, text, integer, text, integer, uuid)');
      expect((await order('keys:status', env(db, B, A))).code).toBe(3);
      const before = fingerprint(db);
      const r = await order('keys:reencrypt', env(db, B, A));
      expect([r.code, r.lines.includes('public.payments_reencrypt_refund_destination(): not in this database yet')]).toEqual([4, true]);
      expect(fingerprint(db)).toEqual(before);
    });
  });
});

describe('what goes wrong', () => {
  it('a wrong previous key: one line for each secret, the run ends, nothing is changed', async () => {
    await onCopy(async (db) => {
      const before = await stored(db);
      const r = await order('keys:reencrypt', env(db, B, newKey(1)));
      expect(r.code).toBe(4);
      const named = r.lines.filter((l) => /cannot be read with key version 1$/.test(l));
      expect(named.sort()).toEqual(before.map((x) => `${x.column} ${x.id}: cannot be read with key version 1`).sort());
      expect(await stored(db)).toEqual(before);
    });
  });

  it('one damaged secret does not stop the others, and is left as it is', async () => {
    await onCopy(async (db) => {
      const bad = (await stored(db)).find((r) => r.column === 'users.totpSecretCiphertext' && r.id === owner.id)!;
      const broken = `${bad.ciphertext.slice(0, -4)}AAAA`;
      await withDb(db.url, (c) => c.query('UPDATE users SET "totpSecretCiphertext" = $2 WHERE id = $1', [owner.id, broken]));
      // Unreadable and waiting at once: what cannot be read decides.
      const mixed = await order('keys:status', env(db, B, A));
      expect([mixed.code, last(mixed)]).toEqual([4, 'STOP: 1 secret(s) cannot be read with the configured keys.']);
      expect(mixed.lines).toContain(`users.totpSecretCiphertext ${owner.id}: cannot be read with key version 1`);
      const r = await order('keys:reencrypt', env(db, B, A));
      expect([r.code, last(r)]).toEqual([4, 'STOP: 1 secret(s) cannot be read with the configured keys.']);
      const after = await stored(db);
      expect(after.filter((x) => x.version === 1).map((x) => [x.id, x.ciphertext])).toEqual([[owner.id, broken]]);
      // staff:reset is the way out: then nothing is left.
      await withDb(db.url, (c) => c.query('UPDATE users SET "totpSecretCiphertext" = NULL, "totpKeyVersion" = NULL, "totpEnabledAt" = NULL WHERE id = $1', [owner.id]));
      expect((await order('keys:status', env(db, B, A))).code).toBe(0);
    });
  });

  it('a damaged secret under the current key is found by the order, the monitor and the start-up', async () => {
    await onCopy(async (db) => {
      await withDb(db.url, (c) => c.query(`UPDATE webhook_subscriptions SET "secretCiphertext" = "previousSecretCiphertext" || 'AAAA' WHERE id = $1`, [hook.id]));
      const vars = env(db, A);
      const before = await stored(db);
      expect((await order('keys:status', vars)).code).toBe(4);
      expect((await order('keys:reencrypt', vars)).code).toBe(4);
      expect(await stored(db)).toEqual(before);
      await withApp(vars, async (t) => expect((await monitored(t)).reasons).toContain('secrets_unreadable'));
      expect(await startLog(vars, /cannot be read/)).toMatch(/webhook_subscriptions\.secretCiphertext: 1 stored secret\(s\) cannot be read with key version 1/);
    });
  });

  it('a deleted webhook keeps the old number and no secret: it is not counted', async () => {
    await onCopy(async (db) => {
      await withApp(env(db, A), async (t) => {
        const as = clientFor(t, await signInStaff(t, owner));
        expect((await as.delete(`/admin/integrations/webhooks/${hook.id}`)).status).toBeLessThan(300);
        expect(await t.prisma.webhookSubscription.findUniqueOrThrow({ where: { id: hook.id } })).toMatchObject({ secretCiphertext: '', keyVersion: 1 });
      });
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
      expect((await order('keys:status', env(db, B))).code).toBe(0);
    });
  });

  it('cut half-way it leaves every secret whole, on one key or the other, and the next run finishes', async () => {
    await onCopy(async (db) => {
      await withDb(db.url, async (c) => {
        const clear = await readAll(db, A);
        const users = (await stored(db)).filter((r) => r.column === 'users.totpSecretCiphertext');
        expect(users.length).toBeGreaterThanOrEqual(3);
        await c.query('BEGIN');
        await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [users[1]!.id]);
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'keys:reencrypt'], { cwd: api, env: { ...process.env, ...env(db, B, A) }, stdio: 'ignore' });
        const ended = new Promise<string | null>((r) => child.on('exit', (_code, signal) => r(signal)));
        await withDb(db.url, blocked);
        child.kill('SIGKILL');
        expect(await ended).toBe('SIGKILL');
        await c.query('ROLLBACK');

        const half = await stored(db);
        expect(versionsOf(half)).toEqual([1, 2]);
        expect(half.find((r) => r.id === users[0]!.id)!.version).toBe(2);
        const status = await order('keys:status', env(db, B, A));
        expect(status.code).toBe(3);
        expect((await audited(db)).map((x) => x.action)).toEqual(['platform.keys.reencryptionStarted']);
        await withApp(env(db, B, A), async (t) => expect(await works(t)).toEqual(ALL_WORK));

        expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
        expect(await readAll(db, B)).toEqual(clear);
        const ends = (await audited(db)).filter((x) => x.action.startsWith('platform.keys.'));
        expect(ends.map((x) => x.action)).toEqual(['platform.keys.reencryptionStarted', 'platform.keys.reencryptionStarted', 'platform.keys.reencryptionFinished']);
        expect(ends[2]!.requestId).toBe(ends[1]!.requestId);
      });
    });
  });

  /** Holds a row, starts the order, changes the row once the order waits for it, and lets go. */
  async function changedDuring(db: OwnDatabase, table: string, id: string, change: (c: Pg) => Promise<unknown>) {
    return withDb(db.url, async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
      const running = order('keys:reencrypt', env(db, B, A));
      await withDb(db.url, blocked);
      await change(c);
      await c.query('COMMIT');
      return running;
    });
  }
  const now = (k: Key, plain: string, aad: string) => boxOf(k).encrypt(plain, aad).ciphertext;

  it('a secret changed during the run is kept, for a row of each table', async () => {
    const next = { totp: now(B, 'NEWTOTPSECRET', totpAad(owner.id)), hook: now(B, 'whsec_new', webhookSecretAad(hook.id)), account: now(B, 'new-account-secret', accountSecretAad(account.id)) };
    const cases: Array<[string, string, string, (c: Pg) => Promise<unknown>, string]> = [
      ['users', owner.id, 'users.totpSecretCiphertext', (c) => c.query('UPDATE users SET "totpSecretCiphertext" = $2, "totpKeyVersion" = 2 WHERE id = $1', [owner.id, next.totp]), 'NEWTOTPSECRET'],
      ['webhook_subscriptions', hook.id, 'webhook_subscriptions.secretCiphertext', (c) => c.query('UPDATE webhook_subscriptions SET "previousSecretCiphertext" = "secretCiphertext", "previousKeyVersion" = "keyVersion", "secretCiphertext" = $2, "keyVersion" = 2, version = version + 1 WHERE id = $1', [hook.id, next.hook]), 'whsec_new'],
      ['provider_accounts', account.id, 'provider_accounts.webhookSecretCiphertext', (c) => c.query('UPDATE provider_accounts SET "webhookSecretCiphertext" = $2, "webhookKeyVersion" = 2, "credentialsChangedAt" = clock_timestamp(), version = version + 1 WHERE id = $1', [account.id, next.account]), 'new-account-secret'],
    ];
    for (const [table, id, column, change, plain] of cases) {
      await onCopy(async (db) => {
        const r = await changedDuring(db, table, id, change);
        expect([r.code, last(r)], table).toEqual([0, NOTHING]);
        const all = await readAll(db, B);
        expect(all.get(`${column} ${id}`), table).toBe(plain);
        // The secret the rotation set aside was the old one, and it went to the new key too.
        if (table === 'webhook_subscriptions') expect(all.get(`webhook_subscriptions.previousSecretCiphertext ${id}`)).toBe(hook.secret);
      });
    }
  });

  it('a secret changed during the run by something still on the old key is stored again from its new value', async () => {
    await onCopy(async (db) => {
      const r = await changedDuring(db, 'users', owner.id, (c) => c.query('UPDATE users SET "totpSecretCiphertext" = $2 WHERE id = $1', [owner.id, now(A, 'STILLONTHEOLDKEY', totpAad(owner.id))]));
      expect(r.code).toBe(0);
      expect((await readAll(db, B)).get(`users.totpSecretCiphertext ${owner.id}`)).toBe('STILLONTHEOLDKEY');
    });
  });

  it('a secret removed during the run does not come back, for a row of each table', async () => {
    const cases: Array<[string, string, string]> = [
      ['users', owner.id, 'UPDATE users SET "totpSecretCiphertext" = NULL, "totpKeyVersion" = NULL, "totpEnabledAt" = NULL WHERE id = $1'],
      ['webhook_subscriptions', hook.id, `UPDATE webhook_subscriptions SET "deletedAt" = now(), enabled = false, url = '', "secretCiphertext" = '', "previousSecretCiphertext" = NULL, "previousKeyVersion" = NULL WHERE id = $1`],
      ['refunds', refundId, `UPDATE refunds SET status = 'failed', "destinationCiphertext" = NULL, "destinationKeyVersion" = NULL, version = version + 1 WHERE id = $1`],
    ];
    for (const [table, id, sql] of cases) {
      await onCopy(async (db) => {
        const r = await changedDuring(db, table, id, (c) => c.query(sql, [id]));
        expect([r.code, last(r)], table).toEqual([0, NOTHING]);
        expect((await stored(db)).filter((x) => x.id === id), table).toEqual([]);
      });
    }
  });

  it('a secret stored with the old key in a column already visited is caught in the same run', async () => {
    await onCopy(async (db) => {
      // Users come first, gateway accounts later: while the order waits at an account, the first user gets a new secret.
      const r = await changedDuring(db, 'provider_accounts', account.id, (c) => c.query('UPDATE users SET "totpSecretCiphertext" = $2, "totpKeyVersion" = 1 WHERE id = $1', [owner.id, now(A, 'LATEANDOLD', totpAad(owner.id))]));
      expect([r.code, last(r)]).toEqual([0, NOTHING]);
      expect((await readAll(db, B)).get(`users.totpSecretCiphertext ${owner.id}`)).toBe('LATEANDOLD');
    });
  });

  it('two orders at once: both end well and each secret is stored again once', async () => {
    await onCopy(async (db) => {
      const clear = await readAll(db, A);
      const own = (await stored(db)).filter((x) => /^(provider_accounts|refunds)\./.test(x.column)).length;
      const runs = [0, 1].map(() => spawnConsole(env(db, B, A)));
      expect(await Promise.all(runs)).toEqual([0, 0]);
      expect(await readAll(db, B)).toEqual(clear);
      const log = await audited(db);
      expect(log.filter((x) => x.action.endsWith('eencrypted'))).toHaveLength(own);
      const converted = log.filter((x) => x.action.endsWith('Finished')).reduce((n, x) => n + Number(x.changes._context!.converted), 0);
      expect(converted).toBe(clear.size);
    });
  });

  it('something that kept the old key after the order: the check and the monitor say so, and another run ends it', async () => {
    await onCopy(async (db) => {
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
      await withApp(env(db, A), async (t) => void (await enrol(t, env(db, A))));
      const s = await order('keys:status', env(db, B, A));
      expect([s.code, last(s)]).toEqual([3, 'The previous key is still needed by 1 secret(s). All of them can be read.']);
      await withApp(env(db, B, A), async (t) => expect((await monitored(t)).reasons).toContain('secrets_on_previous_key'));
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
    });
  });

  it('a backup taken half-way through a change holds two old keys: the missing number is named and two passes end it', async () => {
    await onCopy(async (db) => {
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(0);
      let late: StaffFixture | undefined;
      await withApp(env(db, A), async (t) => void (late = await enrol(t, env(db, A))));
      const C = newKey(3);
      secrets.push(C.text);
      const first = await order('keys:reencrypt', env(db, C, B));
      expect(first.code).toBe(4);
      expect(first.lines.filter((l) => l.includes('cannot be read'))).toContain(`users.totpSecretCiphertext ${late!.id}: cannot be read with key version 1`);
      expect(versionsOf(await stored(db))).toEqual([1, 3]);
      const second = await order('keys:reencrypt', env(db, C, A));
      expect([second.code, last(second)]).toEqual([0, NOTHING]);
      await withApp(env(db, C), async (t) => expect(await works(t)).toEqual(ALL_WORK));
    });
  });

  it('the key was changed once without its number: a third key and one pass for each of the two', async () => {
    await onCopy(async (db) => {
      const X = newKey(1); // the same number as A
      const n = (await stored(db)).length;
      await withApp(env(db, X), async (t) => void (await enrol(t, env(db, X))));
      const C = newKey(2);
      secrets.push(X.text, C.text);
      const before = await order('keys:status', env(db, X));
      expect([before.code, last(before)]).toEqual([4, `STOP: ${n} secret(s) cannot be read with the configured keys.`]);
      const first = await order('keys:reencrypt', env(db, C, A));
      expect([first.code, last(first)]).toEqual([4, 'STOP: 1 secret(s) cannot be read with the configured keys.']);
      const second = await order('keys:reencrypt', env(db, C, X));
      expect([second.code, last(second)]).toEqual([0, NOTHING]);
      await withApp(env(db, C), async (t) => expect(await works(t)).toEqual(ALL_WORK));
    });
  });

  it('when the start cannot be written down nothing is changed; when the database fails later, the start is there without its end', async () => {
    await onCopy(async (db) => {
      const before = await stored(db);
      asOwner(db.name, 'REVOKE INSERT ON audit_logs FROM mt_app');
      const refused = await order('keys:reencrypt', env(db, B, A));
      expect(refused.code).toBe(1);
      expect(refused.lines).toHaveLength(1);
      expect(refused.lines[0]).toMatch(/^The command failed \(/);
      expect(await stored(db)).toEqual(before);

      asOwner(db.name, `GRANT INSERT ON audit_logs TO mt_app;
        REVOKE EXECUTE ON FUNCTION public.payments_reencrypt_account_secret(uuid, text, text, integer, text, integer, uuid) FROM mt_app`);
      expect((await order('keys:reencrypt', env(db, B, A))).code).toBe(1);
      expect(versionsOf(await stored(db))).toEqual([1, 2]);
      expect((await audited(db)).map((x) => x.action)).toEqual(['platform.keys.reencryptionStarted']);
    });
  });

  it('the exit codes reach whoever runs the console from the root of the repository', async () => {
    await onCopy(async (db) => {
      const root = (command: string, vars: Record<string, string>) => {
        const r = spawnSync('pnpm', ['api:cli', command], { cwd: resolve(api, '../..'), env: { ...process.env, ...vars }, encoding: 'utf8' });
        printed.push(r.stdout, r.stderr);
        return r.status;
      };
      expect([root('keys:status', env(db, B, A)), root('keys:status', env(db, B)), root('keys:reencrypt', env(db, B, A)), root('keys:status', env(db, B))]).toEqual([3, 4, 0, 0]);
      expect(root('config:check', env(db, B, B))).toBe(1);
    });
  });

  it('what the service gives back, logs, writes to the audit and throws holds no key, ciphertext or secret', async () => {
    await onCopy(async (db) => {
      const clear = await readAll(db, A);
      // Not the bank transfer account's credentials: it has none, and an empty object is in every text.
      const planted = [...[...clear.values()].filter((v) => v !== '{}'), ...(await stored(db)).map((r) => r.ciphertext), A.text, B.text, Buffer.from(A.text, 'base64').toString('hex'), Buffer.from(B.text, 'base64').toString('hex')];
      const clean = (what: string, value: unknown) => {
        const text = `${inspect(value, { depth: 12, maxStringLength: null, showHidden: true })}\n${JSON.stringify(value) ?? ''}`;
        planted.forEach((s, i) => expect(text.includes(s), `${what} holds planted value ${i} (${s.length} characters)`).toBe(false));
        expect(text, what).not.toMatch(CIPHERTEXT);
      };
      const revoke = 'EXECUTE ON FUNCTION public.payments_reencrypt_account_secret(uuid, text, text, integer, text, integer, uuid)';
      asOwner(db.name, `REVOKE ${revoke} FROM mt_app`);
      await withApp(env(db, B, A), async (t) => {
        const keys = t.app.get(SecretKeysService);
        const lines: unknown[] = [];
        const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => vi.spyOn(Logger.prototype, m).mockImplementation((...x: unknown[]) => void lines.push(x)));
        const thrown = await keys.reencrypt().then(() => null, (e: unknown) => e);
        expect(thrown).toBeInstanceOf(Error);
        clean('thrown', thrown);
        asOwner(db.name, `GRANT ${revoke} TO mt_app`);
        clean('state', await keys.state());
        clean('count', await keys.count());
        await keys.warnAtStart();
        clean('reencrypt', await keys.reencrypt());
        for (const s of spies) s.mockRestore();
        expect(lines.length).toBeGreaterThan(0);
        clean('log', lines);
        clean('monitor', await monitored(t));
      });
      // The new ciphertexts too.
      planted.push(...(await stored(db)).map((r) => r.ciphertext));
      clean('audit', await withDb(db.url, async (c) => (await c.query(`SELECT * FROM audit_logs WHERE action LIKE 'platform.keys.%' OR action LIKE '%eencrypted'`)).rows));
      clean('audit values', await withDb(db.url, async (c) => (await c.query('SELECT * FROM audit_pii_values')).rows.map((r: Record<string, unknown>) => ({ ...r, id: 0 }))));
    });
  });

  // Last: it looks at what every test before it printed.
  it('nothing printed by any of these runs holds a key, a ciphertext or a secret', async () => {
    const text = printed.join('\n');
    expect(text).toContain('cannot be read with key version');
    for (const s of secrets) expect(text.includes(s)).toBe(false);
    expect(text).not.toMatch(CIPHERTEXT);
    expect(text).not.toMatch(/postgresql:\/\//);
  });
});

const api = resolve(__dirname, '../..');

function spawnConsole(vars: Record<string, string>, command = 'keys:reencrypt'): Promise<number | null> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', command], { cwd: api, env: { ...process.env, ...vars }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => printed.push(d.toString()));
  return new Promise((r) => child.on('exit', r));
}

/** What the real src/main.ts writes when it starts, up to the line that matches. */
async function startLog(vars: Record<string, string>, until: RegExp): Promise<string> {
  const port = await new Promise<number>((done) => {
    const s = createSocket().listen(0, () => {
      const { port: p } = s.address() as AddressInfo;
      s.close(() => done(p));
    });
  });
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: api, env: { ...process.env, ...vars, APP_ENV: 'test', API_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => (log += d.toString()));
  const ended = new Promise((r) => child.on('exit', r));
  for (let i = 0; i < 600 && child.exitCode === null && !until.test(log); i++) await new Promise((r) => setTimeout(r, 100));
  const up = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
  child.kill('SIGKILL');
  await ended;
  printed.push(log);
  expect(up, log).toBe(true); // it warns; it never stops the site
  return log;
}
