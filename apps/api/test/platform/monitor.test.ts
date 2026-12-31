import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OWNER_ROLE } from '../../src/platform/access/access.service';
import { PERMISSIONS } from '../../src/platform/access/permissions';
import { JobsService } from '../../src/platform/jobs/jobs.service';
import { DAILY_JOBS, QUEUES, QUEUE_LIST } from '../../src/platform/jobs/queues';
import { MailService } from '../../src/platform/mail/mail.service';
import { MONITOR_ALERT_SETTING, MonitorAlertService } from '../../src/platform/monitor/monitor-alert.service';
import { MONITOR_LIMITS, SystemMonitorService } from '../../src/platform/monitor/system-monitor.service';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { TestApp, createStaff, makeApp, signInStaff } from '../support/auth';
import { Platform, makePlatform } from '../support/platform';

const hoursAgo = (h: number): Date => new Date(Date.now() - h * 3600_000);
const tmp = mkdtempSync(join(tmpdir(), 'mt-monitor-'));
let t: TestApp;
let p: Platform;
/**
 * The monitor reports the whole database, so these tests start from a known state: queued and failed emails left by
 * earlier runs or other test files are removed (they are never real data in a test database), and each test removes
 * what it creates.
 */
const clearMailBacklog = () => t.prisma.outboundEmail.deleteMany({ where: { status: { in: ['queued', 'failed'] } } });
beforeAll(async () => {
  t = await makeApp();
  p = await makePlatform();
  await clearMailBacklog();
  await t.prisma.featureFlag.updateMany({ where: { key: 'platform.maintenance' }, data: { enabled: false } });
}, 60_000);
afterEach(async () => {
  await clearMailBacklog();
  await t.prisma.outboxEvent.deleteMany({ where: { type: { startsWith: 'testing.monitor' } } });
});
afterAll(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await p.close();
  await t.close();
}, 60_000);

const staff = async (permissions: string[]) => {
  const cookie = await signInStaff(t, await createStaff(t, { permissions }));
  return () => t.http().get('/admin/system/status').set('Cookie', cookie);
};
const email = (key: string, data: Record<string, unknown> = {}) =>
  t.prisma.outboundEmail.create({
    data: { to: 'secret-person@example.test', templateKey: 'test', templateVersion: 1, locale: 'en-AU', dedupeKey: `test-monitor:${key}`, ...data },
  });

describe('system monitor (task 8.6)', () => {
  it('needs_a_staff_session_and_the_permission', async () => {
    expect((await t.http().get('/admin/system/status')).status).toBe(401);
    expect((await (await staff([PERMISSIONS.flagRead]))()).status).toBe(403);
    expect((await (await staff([PERMISSIONS.systemRead]))()).status).toBe(200);
  });

  it('reports_every_declared_queue_the_database_and_the_maintenance_switch', async () => {
    const res = await (await staff([PERMISSIONS.systemRead]))();
    expect(res.body.database.up).toBe(true);
    expect(res.body.appEnv).toBe(t.config.APP_ENV);
    expect(res.body.maintenance).toBe(false);
    expect(res.body.queues.map((q: { name: string }) => q.name).sort()).toEqual(QUEUE_LIST.map((q) => q.name).sort());
    expect(res.body.backup.state).toBe('unknown');
    expect(res.body.reasons).not.toContain('backup_unknown'); // only a problem in production
  });

  it('an_old_queued_email_and_a_failed_email_raise_attention_with_fixed_codes_and_no_personal_data', async () => {
    await email('old', { createdAt: hoursAgo(1) });
    await email('failed', { status: 'failed', error: 'bounce for secret-person@example.test' });
    const res = await (await staff([PERMISSIONS.systemRead]))();
    expect(res.body.status).toBe('attention');
    expect(res.body.reasons).toEqual(expect.arrayContaining(['mail_queued_old', 'mail_failed']));
    expect(res.body.mail.queued).toBeGreaterThanOrEqual(1);
    expect(res.body.mail.oldestQueuedSeconds).toBeGreaterThan(MONITOR_LIMITS.mailQueuedSeconds);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('secret-person');
    expect(text).not.toContain('example.test');
    expect(text).not.toContain('bounce');
  });

  it('an_undispatched_old_event_is_flagged', async () => {
    await t.prisma.outboxEvent.create({
      data: { type: 'testing.monitor', aggregateType: 'Test', aggregateId: crypto.randomUUID(), payload: {}, actorType: 'system', occurredAt: hoursAgo(1) },
    });
    const res = await (await staff([PERMISSIONS.systemRead]))();
    expect(res.body.reasons).toContain('events_pending_old');
    expect(res.body.events.pendingEvents).toBeGreaterThanOrEqual(1);
  });

  it('a_fresh_queued_email_is_not_a_problem', async () => {
    await email('fresh');
    const res = await (await staff([PERMISSIONS.systemRead]))();
    expect(res.body.reasons).not.toContain('mail_queued_old');
  });
});

describe('last backup as the monitor sees it', () => {
  const monitor = (file?: string, appEnv?: string) =>
    new SystemMonitorService(p.prisma, { ...p.config, BACKUP_STATUS_FILE: file, ...(appEnv ? { APP_ENV: appEnv as never } : {}) }, new FeatureFlagService(p.prisma));
  const write = (name: string, body: string) => {
    const f = join(tmp, name);
    writeFileSync(f, body);
    return f;
  };

  it('fresh_backup_is_ok', async () => {
    const f = write('ok.json', JSON.stringify({ finishedAt: hoursAgo(3).toISOString(), offsite: true, encrypted: true }));
    const s = await monitor(f).status();
    expect(s.backup).toMatchObject({ state: 'ok', offsite: true, encrypted: true });
    expect(s.backup.ageHours).toBeGreaterThan(2.9);
    expect(s.reasons).not.toContain('backup_stale');
  });

  it('old_backup_is_stale_and_raises_attention', async () => {
    const f = write('stale.json', JSON.stringify({ finishedAt: hoursAgo(MONITOR_LIMITS.backupStaleHours + 2).toISOString() }));
    const s = await monitor(f).status();
    expect(s.backup.state).toBe('stale');
    expect(s.status).toBe('attention');
    expect(s.reasons).toContain('backup_stale');
  });

  it('missing_or_damaged_status_file_is_unknown_never_an_error_and_a_problem_only_in_production', async () => {
    for (const f of [join(tmp, 'absent.json'), write('junk.json', 'not json'), write('wrong.json', '{"finishedAt":"yesterday-ish"}'), write('empty.json', '')]) {
      const s = await monitor(f).status();
      expect(s.backup.state).toBe('unknown');
      expect(s.reasons).not.toContain('backup_unknown');
    }
    expect((await monitor(join(tmp, 'absent.json'), 'production').status()).reasons).toContain('backup_unknown');
  });
});

/** The owner of the database: the API role cannot change when pg-boss says something happened. */
async function asOwner(sql: string, values: unknown[] = []): Promise<void> {
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query(sql, values);
  } finally {
    await owner.end();
  }
}

describe('daily jobs as the monitor sees them (task 24.6)', () => {
  const queue = QUEUES.paymentsLedger;
  const names = () => DAILY_JOBS.map((q) => q.name);
  const clear = async () => {
    await asOwner('DELETE FROM pgboss.schedule WHERE name = ANY($1)', [names()]);
    await asOwner('DELETE FROM pgboss.job WHERE name = ANY($1)', [names()]);
  };
  beforeAll(async () => {
    await clear();
    await t.app.get(JobsService).schedule(queue, '40 17 * * *');
  });
  afterAll(clear);

  const read = async () => {
    const s = await t.app.get(SystemMonitorService).status();
    return { reasons: s.reasons, job: s.dailyJobs.find((j) => j.name === queue.name)! };
  };
  /** A run that ends well, made as the worker makes it: sent, fetched and completed through pg-boss. */
  const runOnce = async () => {
    const jobs = t.app.get(JobsService);
    const boss = (jobs as unknown as { boss: PgBoss }).boss;
    await jobs.send(queue, {});
    const [job] = await boss.fetch(queue.name);
    await boss.complete(queue.name, job!.id);
  };
  const age = (column: string, table: string, hours: number) => asOwner(`UPDATE pgboss.${table} SET ${column} = now() - make_interval(hours => $2) WHERE name = $1`, [queue.name, hours]);

  it('lists_every_daily_job_and_a_new_schedule_is_not_overdue', async () => {
    const s = await t.app.get(SystemMonitorService).status();
    expect(s.dailyJobs.map((j) => j.name).sort()).toEqual(['auth.maintenance', 'payments.ledger', 'payments.reconciliation']);
    expect((await read()).job).toEqual({ name: queue.name, lastSucceededAt: null, overdue: false });
  });

  it('a_job_that_has_never_finished_is_overdue_a_day_and_two_hours_after_its_schedule_was_made', async () => {
    await age('created_on', 'schedule', 25);
    expect((await read()).job.overdue).toBe(false);
    await age('created_on', 'schedule', 27);
    const after = await read();
    expect(after.job.overdue).toBe(true);
    expect(after.reasons).toContain('job_overdue:payments.ledger');
  });

  /** A run that ends badly with no retry left: pg-boss stores it as failed, with a completion time of now. */
  const failOnce = async () => {
    const boss = (t.app.get(JobsService) as unknown as { boss: PgBoss }).boss;
    await boss.send(queue.name, {}, { retryLimit: 0 });
    const [job] = await boss.fetch(queue.name);
    await boss.fail(queue.name, job!.id);
  };

  it('a_failed_run_is_not_a_finished_one', async () => {
    await asOwner('DELETE FROM pgboss.job WHERE name = $1', [queue.name]);
    await age('created_on', 'schedule', 1);
    await runOnce();
    await age('completed_on', 'job', 27);
    const before = (await read()).job.lastSucceededAt;
    await failOnce();
    const after = await read();
    expect(after.job).toEqual({ name: queue.name, lastSucceededAt: before, overdue: true });
    expect(after.reasons).toContain('job_overdue:payments.ledger');
  });

  it('shows_when_it_last_finished_and_is_overdue_26_hours_later', async () => {
    await runOnce();
    const fresh = await read();
    expect(fresh.job.overdue).toBe(false);
    expect(fresh.job.lastSucceededAt).not.toBeNull();
    expect(fresh.reasons).not.toContain('job_overdue:payments.ledger');
    await age('completed_on', 'job', 27);
    const late = await read();
    expect(late.job.overdue).toBe(true);
    expect(late.reasons).toContain('job_overdue:payments.ledger');
  });
});

describe('a backup that is not offsite or not encrypted (task 24.6)', () => {
  const reasons = async (appEnv: string, flags: Record<string, boolean>) => {
    const f = join(tmp, `flags-${appEnv}.json`);
    writeFileSync(f, JSON.stringify({ finishedAt: hoursAgo(1).toISOString(), ...flags }));
    const config = { ...p.config, BACKUP_STATUS_FILE: f, APP_ENV: appEnv as never };
    return (await new SystemMonitorService(p.prisma, config, new FeatureFlagService(p.prisma)).status()).reasons.filter((r) => r.startsWith('backup_'));
  };

  it.each(['production', 'staging'])('is_a_problem_in_%s', async (env) => {
    expect(await reasons(env, { offsite: false, encrypted: true })).toEqual(['backup_not_offsite']);
    expect(await reasons(env, { offsite: true, encrypted: false })).toEqual(['backup_not_encrypted']);
    expect(await reasons(env, { offsite: true, encrypted: true })).toEqual([]);
  });

  it.each(['production', 'staging'])('is_assumed_in_%s_when_the_status_file_does_not_say', async (env) => {
    expect(await reasons(env, {})).toEqual(['backup_not_offsite', 'backup_not_encrypted']);
    expect(await reasons(env, { offsite: 'yes', encrypted: 1 } as never)).toEqual(['backup_not_offsite', 'backup_not_encrypted']);
  });

  it.each(['development', 'test', 'ci'])('is_not_in_%s_where_backups_stay_local', async (env) => {
    expect(await reasons(env, { offsite: false, encrypted: false })).toEqual([]);
  });
});

describe('the email about a system that needs attention (task 24.6)', () => {
  const owners: string[] = [];
  let otherOwners: string[] = [];
  const service = () => t.app.get(MonitorAlertService);
  const alerts = () => t.prisma.outboundEmail.findMany({ where: { templateKey: 'platform.monitor_attention', to: { in: owners } } });
  const send = async () => {
    for (const e of await alerts()) await t.app.get(MailService).processSend(e.id);
  };
  const sentTo = () => t.mail.sent.filter((m) => owners.includes(m.to));
  /** The test database carries what other files left, so "all is fine" is the real status with its reasons taken out. */
  const allFine = async () => {
    const monitor = t.app.get(SystemMonitorService);
    const real = await monitor.status();
    return vi.spyOn(monitor, 'status').mockResolvedValue({ ...real, status: 'ok', reasons: [] });
  };
  /** Something for the monitor to report: an email that failed. */
  let causes = 0;
  const somethingWrong = () => email(`alert-cause-${(causes += 1)}`, { status: 'failed' });
  const activeOwners = async () =>
    (await t.prisma.user.findMany({ where: { kind: 'staff', status: 'active', roles: { some: { role: { key: OWNER_ROLE } } } }, select: { id: true } })).map((u) => u.id);

  beforeAll(async () => {
    // Owners left by other test files stand aside, so what is sent can be counted.
    otherOwners = await activeOwners();
    await t.prisma.user.updateMany({ where: { id: { in: otherOwners } }, data: { status: 'disabled' } });
    const role = await t.prisma.role.findUniqueOrThrow({ where: { key: OWNER_ROLE } });
    const owner = await createStaff(t, { permissions: [] });
    await t.prisma.userRole.create({ data: { userId: owner.id, roleId: role.id } });
    owners.push(owner.email);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.prisma.outboundEmail.deleteMany({ where: { templateKey: 'platform.monitor_attention' } });
    await t.prisma.setting.deleteMany({ where: { key: MONITOR_ALERT_SETTING } });
  });
  afterAll(async () => {
    await t.prisma.user.updateMany({ where: { email: { in: owners } }, data: { status: 'disabled' } });
    await t.prisma.user.updateMany({ where: { id: { in: otherOwners } }, data: { status: 'active' } });
  });

  it('nothing_is_queued_when_the_monitor_is_ok', async () => {
    await allFine();
    await service().run();
    expect(await alerts()).toEqual([]);
  });

  it('one_email_a_day_to_each_owner_with_the_reason_codes_and_the_monitor_address', async () => {
    await somethingWrong();
    await service().run();
    await service().run();
    expect(await alerts()).toHaveLength(1);
    const before = sentTo().length;
    await send();
    await send();
    expect(sentTo()).toHaveLength(before + 1);
    const mail = sentTo().at(-1)!;
    expect(mail.text).toContain('mail_failed');
    // The page where the reasons are shown and where the email is turned off.
    expect(mail.text).toContain(`${new URL(t.config.WEB_ORIGIN).origin}/admin/settings`);
    expect(mail.text).toContain('System monitor');
    expect(mail.text).not.toContain('secret-person');
    // The next day it may be told again.
    await service().run(new Date(Date.now() + 26 * 3600_000));
    expect(await alerts()).toHaveLength(2);
  });

  it('is_not_sent_if_all_is_fine_again_by_the_time_it_goes', async () => {
    await somethingWrong();
    await service().run();
    await allFine();
    const before = sentTo().length;
    await send();
    expect(sentTo()).toHaveLength(before);
    expect((await alerts())[0]!.status).toBe('suppressed');
    // Nothing was told, so a problem later the same day still is.
    vi.restoreAllMocks();
    await somethingWrong();
    await service().run();
    await service().run();
    expect((await alerts()).map((e) => e.status).sort()).toEqual(['queued', 'suppressed']);
    await send();
    expect(sentTo()).toHaveLength(before + 1);
    // And now it has been told: no third one today.
    await service().run();
    expect(await alerts()).toHaveLength(2);
  });

  it('an_email_that_failed_does_not_use_up_the_day', async () => {
    await somethingWrong();
    await service().run();
    vi.spyOn(t.mail, 'send').mockRejectedValue(new Error('smtp down'));
    const [first] = await alerts();
    for (let i = 0; i < 5; i++) await t.app.get(MailService).processSend(first!.id).catch(() => undefined);
    vi.restoreAllMocks();
    expect((await alerts())[0]!.status).toBe('failed');
    await service().run();
    expect((await alerts()).map((e) => e.status).sort()).toEqual(['failed', 'queued']);
  });

  it('is_not_sent_if_it_was_turned_off_after_it_was_queued', async () => {
    await somethingWrong();
    await service().run();
    await t.prisma.setting.create({ data: { key: MONITOR_ALERT_SETTING, value: false, schemaVersion: 1 } });
    const before = sentTo().length;
    await send();
    expect(sentTo()).toHaveLength(before);
    expect((await alerts())[0]!.status).toBe('suppressed');
  });

  it('is_not_sent_to_someone_who_stopped_being_an_owner', async () => {
    await somethingWrong();
    await service().run();
    const user = await t.prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'staff', email: owners[0]! } } });
    const held = await t.prisma.userRole.findMany({ where: { userId: user.id, role: { key: OWNER_ROLE } }, select: { userId: true, roleId: true } });
    await t.prisma.userRole.deleteMany({ where: { userId: user.id, roleId: { in: held.map((h) => h.roleId) } } });
    try {
      const before = sentTo().length;
      await send();
      expect(sentTo()).toHaveLength(before);
      expect((await alerts())[0]!.status).toBe('failed');
    } finally {
      await t.prisma.userRole.createMany({ data: held });
    }
  });

  it('can_be_turned_off', async () => {
    await somethingWrong();
    await t.prisma.setting.create({ data: { key: MONITOR_ALERT_SETTING, value: false, schemaVersion: 1 } });
    await service().run();
    expect(await alerts()).toEqual([]);
    expect((await t.app.get(SystemMonitorService).status()).alertEmail.enabled).toBe(false);
  });

  it('with_no_owner_address_nothing_is_sent_and_the_monitor_says_so', async () => {
    await t.prisma.user.updateMany({ where: { email: { in: owners } }, data: { status: 'disabled' } });
    try {
      await somethingWrong();
      await service().run();
      expect(await t.prisma.outboundEmail.count({ where: { templateKey: 'platform.monitor_attention' } })).toBe(0);
      const s = await t.app.get(SystemMonitorService).status();
      expect(s.alertEmail).toEqual({ enabled: true, recipients: 0 });
      expect(s.reasons).toContain('alert_no_recipient');
    } finally {
      await t.prisma.user.updateMany({ where: { email: { in: owners } }, data: { status: 'active' } });
    }
  });
});
