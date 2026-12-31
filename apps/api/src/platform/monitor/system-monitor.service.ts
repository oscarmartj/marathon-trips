import { Inject, Injectable, Optional } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { Prisma } from '../../generated/prisma/client';
import { AppConfig } from '../config/config';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { FLAGS } from '../flags/flag-registry';
import { FeatureFlagService } from '../flags/flags.service';
import { clientIpWatch } from '../http/client-ip-watch';
import { OWNER_ROLE } from '../access/access.service';
import { SecretKeysService } from '../crypto/secret-keys.service';
import { DAILY_JOBS, QUEUE_LIST } from '../jobs/queues';

/** Thresholds, in seconds unless the name says otherwise. One place, so the monitor and its tests agree. */
export const MONITOR_LIMITS = {
  queueWaitingSeconds: 300,
  outboxPendingSeconds: 300,
  mailQueuedSeconds: 600,
  backupStaleHours: 26,
  clientIpPrivateHours: 1,
  /** Task 24.6: a day and two hours without a daily job finishing well. */
  dailyJobOverdueHours: 26,
} as const;

/** Task 24.6: whether the owners are emailed about `attention`. A setting, on unless it is stored as false. */
export const MONITOR_ALERT_SETTING = 'monitorAlertEmail';

export type BackupState = 'ok' | 'stale' | 'unknown';

export interface SystemStatus {
  status: 'ok' | 'attention';
  /** Fixed codes such as queue_backlog:mail.send. Never a value from the database. */
  reasons: string[];
  checkedAt: string;
  appEnv: string;
  database: { up: true; roundTripMs: number };
  maintenance: boolean;
  queues: Array<{ name: string; waiting: number; active: number; failedLast24h: number; oldestWaitingSeconds: number | null }>;
  events: { pendingEvents: number; oldestPendingSeconds: number | null; pendingDeliveries: number; failedDeliveries: number };
  mail: { queued: number; oldestQueuedSeconds: number | null; failedLast24h: number };
  /** Task 24.6: when each once-a-day job last finished without failing (pg-boss keeps that for 7 days). */
  dailyJobs: Array<{ name: string; lastSucceededAt: string | null; overdue: boolean }>;
  /** Task 24.6: the email to the owners: whether it is on, and how many owners it can go to. */
  alertEmail: { enabled: boolean; recipients: number };
  backup: { state: BackupState; finishedAt: string | null; ageHours: number | null; offsite: boolean | null; encrypted: boolean | null };
  /** Outgoing webhooks (task 8.4): counts only, never an address. */
  webhooks: { pending: number; sending: number; oldestPendingSeconds: number | null; failedLast24h: number; autoDisabledSubscriptions: number };
  /** Task 24.5: how the stored secrets stand with the configured keys, read at most once an hour. Counts and versions only. */
  secrets: { currentKeyVersion: number; previousKeyVersion: number | null; onPreviousKey: number; unreadable: number } | null;
  /** Task 8.5: browser requests since start-up whose client address came out private (the real one was lost). Counts only. */
  clientIp: { proxiedRequests: number; privateAddressRequests: number; lastPrivateAt: string | null };
}

const seconds = (from: Date | null, now: Date): number | null => (from ? Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000)) : null);

/**
 * Task 8.6, the "system monitor" of docs/architecture.md. Counts, ages, queue names and fixed codes only: no addresses,
 * no job data and no error text ever leave this service. Webhook-out health is in `webhooks` (task 8.4).
 */
@Injectable()
export class SystemMonitorService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(FeatureFlagService) private readonly flags: FeatureFlagService,
    @Optional() @Inject(SecretKeysService) private readonly secrets?: SecretKeysService,
  ) {}

  async status(now: Date = new Date()): Promise<SystemStatus> {
    const t0 = Date.now();
    await this.prisma.$queryRaw`SELECT 1`;
    const roundTripMs = Date.now() - t0;
    const day = new Date(now.getTime() - 24 * 3600 * 1000);

    const [jobRows, pendingEvents, oldestEvent, deliveries, mailGroups, oldestMail, mailFailed, maintenance, backup, webhooks, dailyJobs, alertEmail, keys] = await Promise.all([
      this.prisma.$queryRaw<Array<{ name: string; waiting: number; active: number; failed: number; oldest: Date | null }>>`
        SELECT name,
               count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS waiting,
               count(*) FILTER (WHERE state = 'active')::int AS active,
               count(*) FILTER (WHERE state = 'failed' AND completed_on > ${day})::int AS failed,
               min(created_on) FILTER (WHERE state IN ('created', 'retry') AND start_after <= now()) AS oldest
        FROM pgboss.job GROUP BY name`,
      this.prisma.outboxEvent.count({ where: { dispatchedAt: null } }),
      this.prisma.outboxEvent.aggregate({ where: { dispatchedAt: null }, _min: { occurredAt: true } }),
      this.prisma.eventDelivery.groupBy({ by: ['status'], where: { status: { in: ['pending', 'failed'] } }, _count: { _all: true } }),
      this.prisma.outboundEmail.count({ where: { status: 'queued' } }),
      this.prisma.outboundEmail.aggregate({ where: { status: 'queued' }, _min: { createdAt: true } }),
      // Task 24.2: an email that expired after failed attempts never went out either.
      this.prisma.outboundEmail.count({ where: { updatedAt: { gt: day }, OR: [{ status: 'failed' }, { status: 'expired', failureReason: { not: 'stale' } }] } }),
      this.flags.isEnabled(FLAGS.maintenance),
      this.backupState(now),
      this.webhookState(now, day),
      this.dailyJobState(now),
      this.alertState(),
      this.secrets?.health(now),
    ]);

    const byName = new Map(jobRows.map((r) => [r.name, r]));
    const queues = QUEUE_LIST.map((q) => {
      const r = byName.get(q.name);
      return { name: q.name, waiting: r?.waiting ?? 0, active: r?.active ?? 0, failedLast24h: r?.failed ?? 0, oldestWaitingSeconds: seconds(r?.oldest ?? null, now) };
    });
    const delivery = (s: string) => deliveries.find((d) => d.status === s)?._count._all ?? 0;
    const events = { pendingEvents, oldestPendingSeconds: seconds(oldestEvent._min.occurredAt, now), pendingDeliveries: delivery('pending'), failedDeliveries: delivery('failed') };
    const mail = { queued: mailGroups, oldestQueuedSeconds: seconds(oldestMail._min.createdAt, now), failedLast24h: mailFailed };

    const reasons: string[] = [];
    if (maintenance) reasons.push('maintenance_on');
    // Task 24.4: nothing is sent, expired or reminded while the jobs are off (after a restore, for instance).
    if (this.config.JOBS_WORKERS !== 'on') reasons.push('jobs_paused');
    for (const q of queues) {
      if ((q.oldestWaitingSeconds ?? 0) > MONITOR_LIMITS.queueWaitingSeconds) reasons.push(`queue_backlog:${q.name}`);
      if (q.failedLast24h > 0) reasons.push(`queue_failed:${q.name}`);
    }
    if ((events.oldestPendingSeconds ?? 0) > MONITOR_LIMITS.outboxPendingSeconds) reasons.push('events_pending_old');
    if (events.failedDeliveries > 0) reasons.push('event_deliveries_failed');
    if ((mail.oldestQueuedSeconds ?? 0) > MONITOR_LIMITS.mailQueuedSeconds) reasons.push('mail_queued_old');
    if (mail.failedLast24h > 0) reasons.push('mail_failed');
    if (webhooks.failedLast24h > 0) reasons.push('webhook_deliveries_failed');
    if (webhooks.autoDisabledSubscriptions > 0) reasons.push('webhooks_auto_disabled');
    for (const j of dailyJobs) if (j.overdue) reasons.push(`job_overdue:${j.name}`);
    if (alertEmail.enabled && alertEmail.recipients === 0) reasons.push('alert_no_recipient');
    // Task 24.5: a secret nobody can read, or a change of key that is not finished.
    if (keys && keys.unreadable > 0) reasons.push('secrets_unreadable');
    if (keys && keys.onPrevious > 0) reasons.push('secrets_on_previous_key');
    if (backup.state === 'stale') reasons.push('backup_stale');
    // Task 24.6: a backup only on this server, or readable by whoever gets the file. Development keeps both that way.
    if (this.config.APP_ENV === 'production' || this.config.APP_ENV === 'staging') {
      // A status file that does not say so counts as not (fail closed); without a readable file it is backup_unknown.
      if (backup.finishedAt && backup.offsite !== true) reasons.push('backup_not_offsite');
      if (backup.finishedAt && backup.encrypted !== true) reasons.push('backup_not_encrypted');
    }
    // Outside production nobody runs the backup script, so "unknown" is only a problem there.
    if (backup.state === 'unknown' && this.config.APP_ENV === 'production') reasons.push('backup_unknown');
    // Task 8.5 (S-04): in production a browser is never on a private address; locally everyone is on localhost.
    const lastPrivate = clientIpWatch.lastPrivateAt;
    if (this.config.APP_ENV === 'production' && lastPrivate && now.getTime() - lastPrivate.getTime() < MONITOR_LIMITS.clientIpPrivateHours * 3600_000) reasons.push('client_ip_private');

    return {
      status: reasons.length === 0 ? 'ok' : 'attention',
      reasons,
      checkedAt: now.toISOString(),
      appEnv: this.config.APP_ENV,
      database: { up: true, roundTripMs },
      maintenance,
      queues,
      events,
      mail,
      dailyJobs,
      alertEmail,
      backup,
      webhooks,
      secrets: keys ? { currentKeyVersion: keys.currentVersion, previousKeyVersion: keys.previousVersion, onPreviousKey: keys.onPrevious, unreadable: keys.unreadable } : null,
      clientIp: { proxiedRequests: clientIpWatch.proxied, privateAddressRequests: clientIpWatch.privateAddress, lastPrivateAt: lastPrivate?.toISOString() ?? null },
    };
  }

  /**
   * A daily job is overdue 26 hours after it last finished without failing, or after its schedule was first registered
   * when pg-boss holds no finished run. Without either (no schedule yet) there is nothing to be late against.
   */
  async dailyJobState(now: Date): Promise<SystemStatus['dailyJobs']> {
    const names = DAILY_JOBS.map((q) => q.name);
    const rows = await this.prisma.$queryRaw<Array<{ name: string; scheduled: Date | null; succeeded: Date | null }>>`
      SELECT q.name,
             (SELECT min(s.created_on) FROM pgboss.schedule s WHERE s.name = q.name) AS scheduled,
             (SELECT max(j.completed_on) FROM pgboss.job j WHERE j.name = q.name AND j.state = 'completed') AS succeeded
      FROM unnest(${names}::text[]) AS q(name)`;
    return names.map((name) => {
      const r = rows.find((x) => x.name === name);
      const since = r?.succeeded ?? r?.scheduled ?? null;
      const overdue = !!since && now.getTime() - since.getTime() > MONITOR_LIMITS.dailyJobOverdueHours * 3600_000;
      return { name, lastSucceededAt: r?.succeeded?.toISOString() ?? null, overdue };
    });
  }

  /** Active staff who hold the owner role: where the daily email goes. */
  ownerRecipients(): Promise<Array<{ id: string; email: string }>> {
    return this.prisma.user.findMany({
      where: { kind: 'staff', status: 'active', anonymisedAt: null, roles: { some: { role: { key: OWNER_ROLE }, scope: { equals: Prisma.DbNull } } } },
      select: { id: true, email: true },
      orderBy: { id: 'asc' },
    });
  }

  async alertState(): Promise<SystemStatus['alertEmail']> {
    const [setting, owners] = await Promise.all([
      this.prisma.setting.findUnique({ where: { key: MONITOR_ALERT_SETTING }, select: { value: true } }),
      this.ownerRecipients(),
    ]);
    return { enabled: setting?.value !== false, recipients: owners.length };
  }

  async webhookState(now: Date, day: Date): Promise<SystemStatus['webhooks']> {
    const [pending, sending, oldest, failed, autoDisabled] = await Promise.all([
      this.prisma.webhookDelivery.count({ where: { status: 'pending' } }),
      this.prisma.webhookDelivery.count({ where: { status: 'sending' } }),
      this.prisma.webhookDelivery.aggregate({ where: { status: 'pending' }, _min: { createdAt: true } }),
      this.prisma.webhookDelivery.count({ where: { status: 'failed', lastAttemptAt: { gt: day } } }),
      this.prisma.webhookSubscription.count({ where: { deletedAt: null, disabledReason: 'consecutive_failures' } }),
    ]);
    return { pending, sending, oldestPendingSeconds: seconds(oldest._min.createdAt, now), failedLast24h: failed, autoDisabledSubscriptions: autoDisabled };
  }

  /** Reads the file backup.sh writes after a good backup. Missing, unreadable or malformed is "unknown", never an error. */
  async backupState(now: Date): Promise<SystemStatus['backup']> {
    const unknown = { state: 'unknown' as const, finishedAt: null, ageHours: null, offsite: null, encrypted: null };
    const file = this.config.BACKUP_STATUS_FILE;
    if (!file) return unknown;
    try {
      const j = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      const finished = typeof j.finishedAt === 'string' ? new Date(j.finishedAt) : null;
      if (!finished || Number.isNaN(finished.getTime())) return unknown;
      const ageHours = Math.max(0, Math.round(((now.getTime() - finished.getTime()) / 3600_000) * 10) / 10);
      return {
        state: ageHours > MONITOR_LIMITS.backupStaleHours ? 'stale' : 'ok',
        finishedAt: finished.toISOString(),
        ageHours,
        offsite: typeof j.offsite === 'boolean' ? j.offsite : null,
        encrypted: typeof j.encrypted === 'boolean' ? j.encrypted : null,
      };
    } catch {
      return unknown;
    }
  }
}
