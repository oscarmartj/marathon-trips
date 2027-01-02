// Task 24.4: what the system does between a restore and the moment the background jobs are switched on. A database of its
// own, the real application, the real backup and restore scripts and the real console orders.
//
// It creates and drops databases, so it needs a superuser in PGHOST / PGUSER / PGPASSWORD, as ops/backup.test.ts does.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli';
import { PaymentRemindersService } from '../../src/modules/payments/core/reminders.service';
import { JobsService } from '../../src/platform/jobs/jobs.service';
import { QUEUES } from '../../src/platform/jobs/queues';
import { restoreReport } from '../../src/restore/report';
import { PERMISSIONS } from '../../src/platform/access/permissions';
import { AppError } from '../../src/platform/errors/safe-error';
import { MAIL_NOT_SENDABLE, MailService } from '../../src/platform/mail/mail.service';
import { MailTemplateRegistry } from '../../src/platform/mail/templates';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff, uniqueEmail } from '../support/auth';
import { PayingCustomer, SimAccount, approvedBooking, deliver, ensureTerms, eventFor, payingCustomer, paymentsStaff, simulatorAccount } from '../support/payments';
import { privacyCustomer, privacyStaff } from '../support/privacy';
import { pricedWorld } from '../support/pricing';
import { approvedImage, mediaClient, newRace } from '../support/race-media';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const root = resolve(__dirname, '../../../..');
const scripts = join(root, 'scripts/backup');
const migrations = join(root, 'apps/api/prisma/migrations');
const suffix = randomBytes(4).toString('hex');
const database = `mt_after_${suffix}`;
const restoredDatabase = `mt_after_${suffix}_restored`;
const tmp = mkdtempSync(join(tmpdir(), 'mt-after-restore-'));
const files = join(tmp, 'private');
const passFile = join(tmp, 'pass');
const before = { DATABASE_URL: process.env.DATABASE_URL!, MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL!, FILE_STORAGE_DIR: process.env.FILE_STORAGE_DIR, PUBLIC_MEDIA_DIR: process.env.PUBLIC_MEDIA_DIR };
const onDatabase = (url: string, name = database) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};

function sh(cmd: string, args: string[], env: Record<string, string> = {}, input?: string): string {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', ...env }, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} failed (PGHOST, PGUSER and PGPASSWORD must give superuser access, see CLAUDE.md): ${r.stderr}`);
  return r.stdout.trim();
}
/** psql as the administrator (PGHOST, PGUSER, PGPASSWORD). */
const psql = (db: string, input: string) => sh('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', db, '-f', '-'], {}, input);

const cli = async (...argv: string[]) => {
  const lines: string[] = [];
  const code = await runCli(argv, (l) => lines.push(l));
  return { code, text: lines.join('\n') };
};

let t: TestApp;
let admin: Awaited<ReturnType<typeof paymentsStaff>>;
let account: SimAccount;
let customer: PayingCustomer;
let schedulesBeforeBoot: number;
const app = (env: Record<string, string> = {}) => makeApp({ JOBS_WORKERS: 'off', ...env });

beforeAll(async () => {
  psql('postgres', readFileSync(join(root, 'docker/db/init/01-roles.sql'), 'utf8').replaceAll('marathon_trips', database));
  for (const m of readdirSync(migrations).filter((d) => /^\d{4}_/.test(d)).sort()) {
    psql(database, `SET ROLE mt_owner;\n${readFileSync(join(migrations, m, 'migration.sql'), 'utf8')}`);
  }
  writeFileSync(passFile, 'correct horse battery staple\n');
  // The console orders and the test support that writes as the owner read these.
  process.env.DATABASE_URL = onDatabase(before.DATABASE_URL);
  process.env.MIGRATION_DATABASE_URL = onDatabase(before.MIGRATION_DATABASE_URL);
  process.env.FILE_STORAGE_DIR = files;
  process.env.PUBLIC_MEDIA_DIR = join(tmp, 'public');
  schedulesBeforeBoot = Number(psql(database, 'SELECT count(*) FROM pgboss.schedule'));
  t = await app();
  admin = await paymentsStaff(t);
  account = await simulatorAccount(t);
  customer = await payingCustomer(t);
  await ensureTerms(t);
});

afterAll(async () => {
  try {
    await t?.app.close();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const db of [database, restoredDatabase]) psql('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    rmSync(tmp, { recursive: true, force: true });
  }
});

/** An approval whose time to pay ran out, and a sign-in email nobody has sent yet. */
let overdue: { reference: string; bookingId: string };
let waitingAddress: string;

describe('with the background jobs off', () => {
  beforeAll(async () => {
    overdue = await approvedBooking(t, admin, await pricedWorld(admin), customer, { acceptTerms: false });
    await t.prisma.$executeRaw`UPDATE bookings SET "approvalExpiresAt" = now() - interval '1 minute' WHERE id = ${overdue.bookingId}::uuid`;
    waitingAddress = uniqueEmail('paused');
    expect((await t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).send({ email: waitingAddress })).status).toBe(202);
    // What the schedule of a running server leaves in the queue, and a restored copy brings back.
    await t.app.get(JobsService).send(QUEUES.bookingsMaintenance, {});
  });

  it('nothing is scheduled, sent, expired or dispatched', async () => {
    // Longer than the poll of the workers (2 s) and of the event dispatcher.
    await new Promise((r) => setTimeout(r, 6_000));
    expect(Number(psql(database, 'SELECT count(*) FROM pgboss.schedule'))).toBe(schedulesBeforeBoot);
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: overdue.bookingId } })).status).toBe('approved');
    const email = await t.prisma.outboundEmail.findFirstOrThrow({ where: { to: waitingAddress } });
    expect([email.status, email.attempts]).toEqual(['queued', 0]);
    expect(t.mail.sent.filter((m) => m.to === waitingAddress)).toEqual([]);
    expect(await t.prisma.outboxEvent.count({ where: { dispatchedAt: null } })).toBeGreaterThan(0);
    expect(await t.prisma.eventDelivery.count()).toBe(0);
    expect(psql(database, "SELECT DISTINCT state FROM pgboss.job")).toBe('created');
    expect((t.app.get(JobsService) as unknown as { boss: { getWipData(): unknown[] } }).boss.getWipData()).toEqual([]);
  });

  it('the monitor gives it as a reason, and the staff session says so for the panel notice', async () => {
    const cookie = await signInStaff(t, await createStaff(t, { permissions: [PERMISSIONS.systemRead] }));
    const status = await t.http().get('/admin/system/status').set('Cookie', cookie);
    expect(status.body.status).toBe('attention');
    expect(status.body.reasons).toContain('jobs_paused');
    expect((await t.http().get('/auth/staff/session').set('Cookie', cookie)).body.backgroundWorkPaused).toBe(true);
  });
});

describe('mail discarded after a restore, in the panel', () => {
  it('has its own status, not the one for an address that is blocked', async () => {
    const c = await privacyCustomer(t, 'Discarded');
    for (const [n, error] of ['discarded_after_restore', 'recipient_suppressed'].entries()) {
      await t.prisma.outboundEmail.create({ data: { to: c.email, templateKey: 'after_restore_test', templateVersion: 1, locale: 'en-AU', subject: `s${n}`, dedupeKey: `discarded:${c.id}:${n}`, customerId: c.id, status: 'suppressed', error } });
    }
    const owner = await privacyStaff(t, { owner: true });
    const r = await owner.get(`/admin/customers/${c.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const status = Object.fromEntries((r.body.emails as Array<{ subject: string; status: string }>).map((e) => [e.subject, e.status]));
    expect(status).toEqual({ s0: 'discarded', s1: 'suppressed' });
    expect(JSON.stringify(r.body.emails)).not.toContain('discarded_after_restore');
  });
});

describe("the guide's statements for closing access before the web is up", () => {
  it('run as the owner against the real schema and do what they say', async () => {
    const guide = readFileSync(join(root, 'docs/deploy/guide.md'), 'utf8');
    const block = /<!-- restore-access-sql -->\s*```sql\n([\s\S]*?)```/.exec(guide)![1]!;
    const staff = await createStaff(t, { permissions: ['bookings.booking.read'] });
    const session = await signInStaff(t, staff);
    const signedIn = () => t.http().get('/auth/staff/session').set('Cookie', session);
    expect((await signedIn()).status).toBe(200);
    // One real row for each statement to act on.
    const [role] = await t.prisma.userRole.findMany({ where: { userId: staff.id }, select: { role: { select: { key: true, permissions: { select: { permissionKey: true } } } } } });
    const permission = role!.role.permissions[0]!.permissionKey;
    const prefix = 'aaaabbbbcccc';
    const theirs = await t.prisma.apiKey.create({ data: { name: 'theirs', prefix: 'ddddeeeeffff', secretHash: 'x', scopes: ['bookings.booking.read'], ownerUserId: staff.id, expiresAt: new Date(Date.now() + 86_400_000) }, select: { id: true } });
    const other = await createStaff(t);
    const key = await t.prisma.apiKey.create({ data: { name: 'guide', prefix, secretHash: 'x', scopes: ['bookings.booking.read'], ownerUserId: other.id, expiresAt: new Date(Date.now() + 86_400_000) }, select: { id: true } });
    const gateway = await t.prisma.providerAccount.findFirstOrThrow({ where: { status: 'active' }, select: { id: true, displayName: true } });
    const hook = await t.prisma.webhookSubscription.create({ data: { id: randomUUID(), description: 'guide', url: 'https://receptor.example.test/in', eventTypes: ['booking.requested'], secretCiphertext: 'x', keyVersion: 1, createdById: staff.id }, select: { id: true } });
    const own = block.replaceAll('persona@example.test', staff.email).replaceAll('nombre_del_rol', role!.role.key).replaceAll('nombre.del.permiso', permission)
      .replaceAll('prefijo_de_la_clave', prefix).replaceAll('Nombre de la cuenta', gateway.displayName);
    expect(own.trim().split('\n')).toHaveLength(7);
    psql(database, `SET ROLE mt_owner;\n${own}`);
    expect(psql(database, `SELECT status FROM users WHERE id = '${staff.id}'`)).toBe('disabled');
    expect((await signedIn()).status).toBe(401);
    expect(await t.prisma.userRole.count({ where: { userId: staff.id } })).toBe(0);
    expect(psql(database, `SELECT count(*) FROM role_permissions p JOIN roles r ON r.id = p."roleId" WHERE r.key = '${role!.role.key}' AND p."permissionKey" = '${permission}'`)).toBe('0');
    expect((await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt).not.toBeNull();
    expect((await t.prisma.apiKey.findUniqueOrThrow({ where: { id: theirs.id } })).revokeReason).toBe('owner_disabled');
    expect((await t.prisma.providerAccount.findUniqueOrThrow({ where: { id: gateway.id } })).status).toBe('paused');
    expect((await t.prisma.webhookSubscription.findUniqueOrThrow({ where: { id: hook.id } })).enabled).toBe(false);
    // Put back what later tests pay through.
    await t.prisma.providerAccount.update({ where: { id: gateway.id }, data: { status: 'active', pauseReasonCode: null } });
  });
});

describe('restore:report', () => {
  let paid: { bookingId: string; due: string; reference: string };

  beforeAll(async () => {
    const b = await approvedBooking(t, admin, await pricedWorld(admin), customer);
    const res = await customer.pay(b.reference, { method: 'card' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const payment = await t.prisma.payment.findFirstOrThrow({ where: { bookingId: b.bookingId } });
    await deliver(t, account, await eventFor(t, account, payment.id, { status: 'succeeded' }));
    const balance = await t.prisma.paymentScheduleItem.findFirstOrThrow({ where: { bookingId: b.bookingId, state: 'active', kind: 'balance' } });
    paid = { ...b, due: balance.dueDate.toISOString().slice(0, 10) };
  });

  it('lists what the jobs would act on, the queued mail and who has access, with no customer data and no secret', async () => {
    const owner = await createStaff(t, { owner: true });
    const r = await cli('restore:report');
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain('Restored at: not recorded');
    expect(r.text).toContain(`Approvals past their payment deadline: 1 (${overdue.reference})`);
    expect(r.text).toContain('Booking requests past their deadline: 0');
    expect(r.text).toMatch(/customer_magic_link|magic/);
    expect(r.text).toContain('bookings.maintenance 1');
    expect(r.text).toContain(owner.email);
    for (const secret of [customer.email, waitingAddress, 'Ada', 'Runner', '+61 400']) expect(r.text).not.toContain(secret);
    expect(r.text).not.toMatch(/argon2|whsec_|mtk_/);
  });

  it('only reads, and is audited as the system', async () => {
    const snapshot = () => psql(database, `SELECT (SELECT count(*) FROM outbound_emails WHERE status = 'queued'), (SELECT string_agg(status::text || version, ',' ORDER BY id) FROM bookings), (SELECT count(*) FROM pgboss.job), (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM privacy_requests)`);
    const was = snapshot();
    const audits = () => t.prisma.auditLog.findMany({ where: { action: 'platform.restore.reported' } });
    const n = (await audits()).length;
    expect((await cli('restore:report')).code).toBe(0);
    expect(snapshot()).toBe(was);
    const after = await audits();
    expect(after).toHaveLength(n + 1);
    expect(after.at(-1)!.actorType).toBe('system');
  });

  it('counts the reminders the sweep would queue', async () => {
    const now = new Date(`${new Date(Date.parse(`${paid.due}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10)}T10:00:00+10:00`);
    const lines = (await restoreReport(t.prisma, {}, now)).join('\n');
    expect(lines).toContain(`Payment reminders not yet queued (up to): 1 (${paid.reference})`);
    expect((await t.app.get(PaymentRemindersService).run(now)).queued).toBe(1);
    expect((await restoreReport(t.prisma, {}, now)).join('\n')).toContain('Payment reminders not yet queued (up to): 0');
  });

  it('refuses a file that is not a list, without printing what is in it', async () => {
    const bad = join(tmp, 'bad.json');
    writeFileSync(bad, '{"email":"someone@example.test"}');
    for (const flag of ['--erasures', '--retirements']) {
      const r = await cli('restore:report', flag, bad);
      expect(r.code).toBe(2);
      expect(r.text).not.toContain('someone@example.test');
      expect((await cli('restore:report', flag)).code).toBe(2);
    }
  });
});

describe('back up, erase and take down, back up again, restore the older copy', () => {
  const backups = join(tmp, 'backups');
  const remote = join(tmp, 'remote');
  let erased: { id: string; email: string };
  // M1: an account that was there at the time of the older backup and only later became a customer, and a customer who
  // did not exist at all then. Both are erased after it.
  let accountOnly: { userId: string; customerId: string; email: string };
  let unknown: { id: string };
  let imageId: string;
  let older: string;
  let lists: string;
  let failedInBackup: string;
  /** An email that the send step gave up on: it can no longer be sent as it is, which "send again" may put right. */
  async function failedEmail(target: TestApp, name: string): Promise<string> {
    const { id } = await target.app.get(MailService).enqueue({ to: uniqueEmail(name), templateKey: 'auth.customer_two_factor_enabled', templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.13:${name}:${randomUUID()}` });
    const template = target.app.get(MailTemplateRegistry).get('auth.customer_two_factor_enabled', 1)!;
    const gone = vi.spyOn(template, 'render').mockRejectedValueOnce(new AppError(MAIL_NOT_SENDABLE, 'gone'));
    try {
      expect(await target.app.get(MailService).processSend(id)).toBe('failed');
    } finally {
      gone.mockRestore();
    }
    return id;
  }
  const backup = () => sh('bash', [join(scripts, 'backup.sh')], { PGDATABASE: database, BACKUP_DIR: backups, FILES_DIR: files, BACKUP_REMOTE_KIND: 'dir', BACKUP_REMOTE_TARGET: remote, BACKUP_PASSPHRASE_FILE: passFile });
  const newest = (prefix: string) => readdirSync(remote).filter((f) => f.startsWith(prefix) && f.endsWith('.enc')).sort().at(-1)!;
  const listArgs = () => ['--erasures', join(lists, 'erasures.json'), '--retirements', join(lists, 'media-retirements.json')];

  beforeAll(async () => {
    sh('mkdir', ['-p', backups, remote]);
    erased = await privacyCustomer(t, 'Forget');
    const media = await mediaClient(t);
    imageId = (await approvedImage(media, (await newRace(media)).id)).id;
    const email = uniqueEmail('later-customer');
    const user = await t.prisma.user.create({ data: { kind: 'customer', email }, select: { id: true } });
    accountOnly = { userId: user.id, customerId: '', email };
    failedInBackup = await failedEmail(t, 'before');
    backup();
    older = join(tmp, 'older.tar.enc');
    sh('cp', [join(remote, newest('mt-backup-')), older]);

    const owner = await privacyStaff(t, { owner: true });
    const done = await owner.post(`/admin/privacy/customers/${erased.id}/erasure`);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    accountOnly.customerId = (await t.prisma.customer.create({ data: { email: accountOnly.email, userId: accountOnly.userId, givenName: 'LaterGiven', familyName: 'Customer', countryOfResidence: 'AU', source: 'panel' }, select: { id: true } })).id;
    unknown = await privacyCustomer(t, 'Unknown');
    for (const id of [accountOnly.customerId, unknown.id]) expect((await owner.post(`/admin/privacy/customers/${id}/erasure`)).status).toBe(200);
    expect((await cli('media:takedown', '--image', imageId, '--reason', 'Photographer asked')).code).toBe(0);
    await new Promise((r) => setTimeout(r, 1_100)); // file names carry the second
    backup();

    lists = join(tmp, 'lists');
    sh('bash', [join(scripts, 'open-lists.sh'), join(remote, newest('mt-lists-')), lists], { BACKUP_PASSPHRASE_FILE: passFile });
    const restoredFiles = join(tmp, 'restored-files');
    sh('bash', [join(scripts, 'restore.sh'), older, '--database', restoredDatabase, '--files-dir', restoredFiles], { BACKUP_PASSPHRASE_FILE: passFile, RESTORE_LIVE_DATABASE: database });
    // The console orders below run against the restored copy, as in the api container after the rename.
    process.env.DATABASE_URL = onDatabase(before.DATABASE_URL, restoredDatabase);
    process.env.MIGRATION_DATABASE_URL = onDatabase(before.MIGRATION_DATABASE_URL, restoredDatabase);
    process.env.FILE_STORAGE_DIR = restoredFiles;
    process.env.PUBLIC_MEDIA_DIR = join(tmp, 'restored-public');
  });

  afterAll(() => {
    process.env.DATABASE_URL = onDatabase(before.DATABASE_URL);
    process.env.MIGRATION_DATABASE_URL = onDatabase(before.MIGRATION_DATABASE_URL);
    process.env.FILE_STORAGE_DIR = files;
    process.env.PUBLIC_MEDIA_DIR = join(tmp, 'public');
  });

  const restored = (sql: string) => psql(restoredDatabase, sql);

  it('the restored copy has the customer and the image back, and the newest lists name both', async () => {
    expect(restored(`SELECT email FROM customers WHERE id = '${erased.id}'`)).toBe(erased.email);
    expect(restored(`SELECT status FROM image_assets WHERE id = '${imageId}'`)).toBe('ready');
    const r = await cli('restore:report', ...listArgs());
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/Restored at: \d{4}-/);
    expect(r.text).toContain('3 in the file: 2 still to apply (privacy:erasures-reapply), 1 unmatched');
    expect(r.text).toContain(`customer ${erased.id}`);
    expect(r.text).toContain(`account ${accountOnly.userId}`);
    expect(r.text).toContain(`unmatched ${unknown.id}`);
    expect(r.text).not.toContain(accountOnly.email);
    expect(r.text).toContain('1 in the file, 1 still to apply (media:retirements-reapply).');
    expect(r.text).toContain(`image ${imageId}`);
    expect(r.text).not.toContain(erased.email);
    expect(r.text).not.toContain('ForgetGiven');
  });

  it('the lists are applied again with the existing orders', async () => {
    // Non-zero: one entry could be neither applied nor confirmed. It is named.
    const first = await cli('privacy:erasures-reapply', join(lists, 'erasures.json'));
    expect(first.code, first.text).toBe(1);
    expect(first.text).toContain(`${erased.id}: erased again`);
    expect(first.text).toContain(`${accountOnly.customerId}: account ${accountOnly.userId} erased again`);
    expect(first.text).toContain(`${unknown.id}: unmatched`);
    expect(restored(`SELECT "anonymisedAt" IS NOT NULL FROM users WHERE id = '${accountOnly.userId}'`)).toBe('t');
    expect(restored(`SELECT count(*) FROM users WHERE email = '${accountOnly.email}'`)).toBe('0');
    // Again: what was applied is confirmed as applied, and only the unmatched one still fails.
    const again = await cli('privacy:erasures-reapply', join(lists, 'erasures.json'));
    expect(again.code, again.text).toBe(1);
    expect(again.text).toContain(`${erased.id}: already erased`);
    expect(again.text).toContain(`${accountOnly.customerId}: already erased`);
    const known = join(tmp, 'known.json');
    writeFileSync(known, JSON.stringify((JSON.parse(readFileSync(join(lists, 'erasures.json'), 'utf8')) as Array<{ customerId: string }>).filter((e) => e.customerId !== unknown.id)));
    expect((await cli('privacy:erasures-reapply', known)).code).toBe(0);
    expect((await cli('media:retirements-reapply', join(lists, 'media-retirements.json'))).code).toBe(0);
    expect(restored(`SELECT "anonymisedAt" IS NOT NULL FROM customers WHERE id = '${erased.id}'`)).toBe('t');
    expect(restored(`SELECT status FROM image_assets WHERE id = '${imageId}'`)).toBe('retired');
    const r = await cli('restore:report', ...listArgs());
    expect(r.text).toContain('3 in the file: 1 unmatched');
    expect(r.text.match(/0 still to apply/g)).toHaveLength(1); // the images; never the erasures while one is unmatched
    expect(r.text).toContain('1 in the file, 0 still to apply (media:retirements-reapply).');
  });

  describe('mail:discard-queued', () => {
    // As in the api container while the guide's steps run.
    beforeAll(() => void (process.env.JOBS_WORKERS = 'off'));

    it('refuses while the background workers are on', async () => {
      const was = queued();
      for (const value of ['on', undefined]) {
        if (value) process.env.JOBS_WORKERS = value;
        else delete process.env.JOBS_WORKERS;
        const r = await cli('mail:discard-queued', '--before', restoredAt(), '--apply');
        expect(r.code, r.text).toBe(1);
        expect(r.text).toContain('JOBS_WORKERS=off');
      }
      process.env.JOBS_WORKERS = 'off';
      expect(queued()).toBe(was);
    });

    const queued = () => restored(`SELECT count(*) FROM outbound_emails WHERE status = 'queued'`);
    const restoredAt = () => restored(`SELECT current_setting('mt.restored_at')`);
    const insert = (key: string) => restored(`INSERT INTO outbound_emails (id, "to", "templateKey", "templateVersion", locale, "dedupeKey", "updatedAt") VALUES (gen_random_uuid(), 'new@example.test', 'after_restore_test', 1, 'en-AU', '${key}', now())`);

    it('is a dry run unless asked, and prints no address', async () => {
      const was = queued();
      const r = await cli('mail:discard-queued', '--before', restoredAt());
      expect(r.code, r.text).toBe(0);
      expect(r.text).toContain(`Dry run: ${was} queued email(s)`);
      expect(r.text).not.toContain('@');
      expect(queued()).toBe(was);
      expect(restored(`SELECT count(*) FROM audit_logs WHERE action = 'mail.queued.discarded'`)).toBe('0');
    });

    it('refuses a cut-off after the restore, a time with no zone and anything it does not understand', async () => {
      insert('after-restore:1');
      const was = queued();
      const later = new Date(Date.parse(restoredAt()) + 60_000).toISOString();
      for (const args of [
        ['--before', later],
        // A later time of the restore typed by hand does not move the recorded one.
        ['--before', later, '--restored-at', new Date().toISOString()],
        ['--before', restoredAt().replace('Z', '')],
        ['--before', restoredAt(), '--kind'],
        ['--before', restoredAt(), '--kinds', 'after_restore_test'],
        ['--apply'],
      ]) {
        const r = await cli('mail:discard-queued', ...args, '--apply');
        expect(r.code, `${args.join(' ')}: ${r.text}`).not.toBe(0);
      }
      expect(queued()).toBe(was);
    });

    it('discards only the kind asked for, then the rest, never what was queued after the restore, and audits counts only', async () => {
      const other = await cli('mail:discard-queued', '--before', restoredAt(), '--kind', 'no_such_kind', '--apply');
      expect(other.text).toContain('0 queued email(s)');
      const r = await cli('mail:discard-queued', '--before', restoredAt(), '--apply');
      expect(r.code, r.text).toBe(0);
      expect(restored(`SELECT DISTINCT "dedupeKey" FROM outbound_emails WHERE status = 'queued'`)).toBe('after-restore:1');
      expect(Number(restored(`SELECT count(*) FROM outbound_emails WHERE status = 'suppressed' AND error = 'discarded_after_restore'`))).toBeGreaterThan(0);
      const audit = restored(`SELECT "actorType", changes::text FROM audit_logs WHERE action = 'mail.queued.discarded'`);
      expect(audit).toContain('system');
      expect(audit).not.toContain('@');
    });

    it('ends with its own exit code when it had to leave mail that a send claimed (task 24.13)', async () => {
      const status = () => restored(`SELECT status FROM outbound_emails WHERE "dedupeKey" = 'after-restore:claimed'`);
      insert('after-restore:claimed');
      restored(`UPDATE outbound_emails SET "createdAt" = current_setting('mt.restored_at')::timestamptz - interval '1 minute', "claimedUntil" = now() + interval '4 minutes' WHERE "dedupeKey" = 'after-restore:claimed'`);
      // As the guide runs it, a process of its own: its exit code is what a script sees.
      const script = (...args: string[]) => spawnSync('pnpm', ['--silent', 'cli', 'mail:discard-queued', ...args], { cwd: join(root, 'apps/api'), encoding: 'utf8' });
      const run = script('--before', restoredAt(), '--apply');
      expect(run.stdout, run.stderr).toContain('NOT all discarded: 1 email(s) left queued');
      expect(run.status).toBe(3);
      expect(script().status).toBe(2);
      const dry = await cli('mail:discard-queued', '--before', restoredAt());
      expect(dry.code, dry.text).toBe(0);
      for (let i = 0; i < 2; i += 1) {
        const r = await cli('mail:discard-queued', '--before', restoredAt(), '--apply');
        expect(r.code, r.text).toBe(3);
        expect(r.text).toContain('NOT all discarded: 1 email(s) left queued');
        expect(status()).toBe('queued');
      }
      restored(`UPDATE outbound_emails SET "claimedUntil" = now() - interval '1 second' WHERE "dedupeKey" = 'after-restore:claimed'`);
      const done = await cli('mail:discard-queued', '--before', restoredAt(), '--apply');
      expect(done.code, done.text).toBe(0);
      expect(status()).toBe('suppressed');
    });

    it('refuses an impossible date as the cut-off (task 24.13)', async () => {
      const r = await cli('mail:discard-queued', '--before', `${new Date().getFullYear() - 1}-02-30T00:00:00Z`);
      expect(r.code, r.text).toBe(2);
    });

    it('refuses a database with no record of a restore unless the time is given', async () => {
      process.env.DATABASE_URL = onDatabase(before.DATABASE_URL);
      const was = psql(database, `SELECT count(*) FROM outbound_emails WHERE status = 'queued'`);
      const now = new Date().toISOString();
      const r = await cli('mail:discard-queued', '--before', now, '--apply');
      expect(r.code).toBe(1);
      expect(r.text).toContain('no record of when it was restored');
      expect(psql(database, `SELECT count(*) FROM outbound_emails WHERE status = 'queued'`)).toBe(was);
      const count = () => psql(database, `SELECT count(*) FROM outbound_emails WHERE status = 'queued'`);
      psql(database, `INSERT INTO outbound_emails (id, "to", "templateKey", "templateVersion", locale, "dedupeKey", "updatedAt") VALUES (gen_random_uuid(), 'new@example.test', 'no_marker_test', 1, 'en-AU', 'no-marker:1', now())`);
      const stamp = new Date().toISOString();
      const args = ['--before', stamp, '--restored-at', stamp, '--kind', 'no_marker_test'];
      // The dry run shows how old and how new the mail is that the typed time reaches; applying it needs the confirmation.
      const given = await cli('mail:discard-queued', ...args);
      expect(given.code, given.text).toBe(0);
      expect(given.text).toMatch(/Oldest created \d{4}-\S+, newest created \d{4}-/);
      const unconfirmed = await cli('mail:discard-queued', ...args, '--apply');
      expect(unconfirmed.code).toBe(1);
      expect(unconfirmed.text).toContain('--i-have-checked-the-time');
      const withMail = count();
      const confirmed = await cli('mail:discard-queued', ...args, '--i-have-checked-the-time', '--apply');
      expect(confirmed.code, confirmed.text).toBe(0);
      expect(Number(count())).toBe(Number(withMail) - 1);
    });
  });

  describe('failed mail that the backup brought back (task 24.13)', () => {
    let rt: TestApp;
    let afterwards: string;
    const status = (id: string) => restored(`SELECT status FROM outbound_emails WHERE id = '${id}'`);
    const retry = (...args: string[]) => cli('mail:retry-failed', '--since', new Date(Date.now() - 86_400_000).toISOString(), ...args);
    beforeAll(async () => {
      process.env.DATABASE_URL = onDatabase(before.DATABASE_URL, restoredDatabase);
      process.env.MIGRATION_DATABASE_URL = onDatabase(before.MIGRATION_DATABASE_URL, restoredDatabase);
      rt = await app();
      afterwards = await failedEmail(rt, 'after');
    });
    afterAll(async () => {
      await rt?.app.close();
      process.env.DATABASE_URL = onDatabase(before.DATABASE_URL);
      process.env.MIGRATION_DATABASE_URL = onDatabase(before.MIGRATION_DATABASE_URL);
    });

    it('"send again" asks for a confirmation first', async () => {
      const cookie = await signInStaff(rt, await createStaff(rt, { permissions: [PERMISSIONS.mailResend] }));
      const listed = await rt.http().get('/admin/mail/failed').set('Cookie', cookie);
      const flags = Object.fromEntries((listed.body.items as Array<{ id: string; beforeRestore: boolean }>).map((i) => [i.id, i.beforeRestore]));
      expect([flags[failedInBackup], flags[afterwards]]).toEqual([true, false]);
      const send = (body: object) => rt.http().post(`/admin/mail/${failedInBackup}/resend`).set('Cookie', cookie).set(STATE_HEADERS).send(body);
      expect((await send({})).body.result).toBe('before_restore');
      expect((await send({ confirmBeforeRestore: false })).body.result).toBe('before_restore');
      expect(status(failedInBackup)).toBe('failed');
      expect(restored(`SELECT count(*) FROM audit_logs WHERE action = 'platform.mail.resent' AND "entityId" = '${failedInBackup}'`)).toBe('0');
    });

    it('the bulk order leaves it, unless it is told to include it', async () => {
      const dry = await retry('--dry-run');
      expect(dry.text).toContain('mail_not_sendable skipped_before_restore: 1');
      expect(dry.text).toContain('mail_not_sendable would_queue: 1');
      expect(dry.text).toContain('--include-before-restore');
      const real = await retry();
      expect(real.code, real.text).toBe(0);
      expect([status(failedInBackup), status(afterwards)]).toEqual(['failed', 'queued']);
      const all = await retry('--include-before-restore');
      expect(all.text).toContain('mail_not_sendable queued: 1');
      expect(status(failedInBackup)).toBe('queued');
    });
  });
});

// The control for the first block: the same database with the jobs on does act on what was waiting.
describe('switching the jobs on', () => {
  it('then expires the approval and sends the waiting email, and the notice goes away', async () => {
    await t.app.close();
    t = await app({ JOBS_WORKERS: 'on' });
    const end = Date.now() + 40_000;
    for (;;) {
      const booking = await t.prisma.booking.findUniqueOrThrow({ where: { id: overdue.bookingId } });
      if (booking.status === 'expired' && t.mail.sent.some((m) => m.to === waitingAddress)) break;
      expect(Date.now(), `booking ${booking.status}, ${t.mail.sent.length} email(s) sent`).toBeLessThan(end);
      await new Promise((r) => setTimeout(r, 500));
    }
    const cookie = await signInStaff(t, await createStaff(t, { permissions: [PERMISSIONS.systemRead] }));
    expect((await t.http().get('/admin/system/status').set('Cookie', cookie)).body.reasons).not.toContain('jobs_paused');
    expect((await t.http().get('/auth/staff/session').set('Cookie', cookie)).body.backgroundWorkPaused).toBe(false);
  });
});
