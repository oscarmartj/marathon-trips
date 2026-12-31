import { Inject, Injectable } from '@nestjs/common';
import { traceCommandFailure } from '../errors/console-failure';
import type { Prisma } from '../../generated/prisma/client';
import { AuditActor, AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { notFound } from '../http/api-error';
import { MailService, ResendResult } from './mail.service';
import { MailTemplateRegistry } from './templates';
import { restoreCutOff } from '../../restore/restored-at';

const PAGE_SIZE = 50;

/** Task 24.2: what staff see of the emails that did not go out, and sending one again. Never an address, subject or body. */
export interface FailedEmail {
  id: string;
  templateKey: string;
  status: 'failed' | 'expired';
  reason: string | null;
  /** The booking or quote reference, when the email is about one. */
  reference: string | null;
  customerId: string | null;
  failedAt: string;
  /** Task 24.13: failed and from before a restore, so "send again" needs a confirmation. */
  beforeRestore: boolean;
}

/**
 * What the console order leaves to one-at-a-time: the mail server said no to that very message (`refused`); it may have
 * arrived (`unconfirmed`); or nobody can tell whether it is still worth sending (`staff_decides`, unless named).
 */
export type BulkOutcome = 'queued' | 'would_queue' | 'expired' | 'suppressed' | 'link_issued' | 'not_failed' | 'skipped_refused' | 'skipped_unconfirmed' | 'skipped_staff_decides' | 'skipped_before_restore' | 'error';
export interface BulkCount { templateKey: string; reason: string; outcome: BulkOutcome; count: number }

@Injectable()
export class MailAdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(MailTemplateRegistry) private readonly templates: MailTemplateRegistry,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The newest first, a page at a time; `reason` narrows it, so that an outage can be worked through. */
  async failed(query: { reason?: string; page: number }): Promise<{ items: FailedEmail[]; total: number; page: number; pageSize: number }> {
    const where = { status: { in: ['failed', 'expired'] as Array<'failed' | 'expired'> }, ...(query.reason ? { failureReason: query.reason } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.outboundEmail.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      this.prisma.outboundEmail.count({ where }),
    ]);
    const items: FailedEmail[] = [];
    const cutOff = await restoreCutOff(this.prisma);
    await this.prisma.$transaction(async (tx) => {
      for (const e of rows) {
        const reference = (await this.templates.get(e.templateKey, e.templateVersion)?.delivery?.reference?.(tx, e)) ?? null;
        items.push({
          id: e.id, templateKey: e.templateKey, status: e.status as FailedEmail['status'], reason: e.failureReason, reference,
          customerId: e.customerId, failedAt: e.updatedAt.toISOString(),
          beforeRestore: e.status === 'failed' && cutOff !== null && e.createdAt < cutOff,
        });
      }
    }, { timeout: 30_000 });
    return { items, total, page: query.page, pageSize: PAGE_SIZE };
  }

  async resend(actor: AuditActor, id: string, confirmedBeforeRestore = false): Promise<{ result: Exclude<ResendResult, 'not_found'> }> {
    const result = await this.prisma.$transaction((tx) => this.resendAndAudit(tx, actor, id, confirmedBeforeRestore));
    if (result === 'not_found') throw notFound('email_not_found', 'Not found');
    return { result };
  }

  /** The same checks as "send again", for every email that failed since `since`. Each one commits by itself. */
  async retryFailed(actor: AuditActor, since: Date, dryRun: boolean, kinds: readonly string[] = [], includeBeforeRestore = false): Promise<BulkCount[]> {
    const rows = await this.prisma.outboundEmail.findMany({
      where: { status: 'failed', updatedAt: { gte: since } }, orderBy: { createdAt: 'asc' }, select: { id: true, templateKey: true, templateVersion: true, failureReason: true },
    });
    const counts = new Map<string, BulkCount>();
    for (const row of rows) {
      const reason = row.failureReason ?? 'unknown';
      let outcome: BulkOutcome;
      if (reason === 'smtp_refused') outcome = 'skipped_refused';
      else if (reason === 'smtp_unconfirmed') outcome = 'skipped_unconfirmed';
      else if (this.templates.get(row.templateKey, row.templateVersion)?.delivery?.staffDecides && !kinds.includes(row.templateKey)) outcome = 'skipped_staff_decides';
      else {
        try {
          const result = await this.prisma.$transaction((tx) => (dryRun
            ? this.mail.resend(tx, row.id, { dryRun, confirmedBeforeRestore: includeBeforeRestore })
            : this.resendAndAudit(tx, actor, row.id, includeBeforeRestore)));
          outcome = result === 'not_found' ? 'not_failed' : result === 'before_restore' ? 'skipped_before_restore' : result === 'queued' && dryRun ? 'would_queue' : result;
        } catch (e) {
          // One email that cannot be checked does not stop the others; why it could not is in the log (task 24.11).
          traceCommandFailure('mail:retry-failed', e);
          outcome = 'error';
        }
      }
      const key = `${row.templateKey} ${reason} ${outcome}`;
      const entry = counts.get(key) ?? { templateKey: row.templateKey, reason, outcome, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()];
  }

  private async resendAndAudit(tx: Prisma.TransactionClient, actor: AuditActor, id: string, confirmedBeforeRestore: boolean): Promise<ResendResult> {
    const result = await this.mail.resend(tx, id, { confirmedBeforeRestore });
    // Nothing happened to the email, so there is nothing to record.
    if (result !== 'not_found' && result !== 'not_failed' && result !== 'before_restore') {
      await this.audit.record(tx, { actor, action: 'platform.mail.resent', entityType: 'OutboundEmail', entityId: id, context: { result } });
    }
    return result;
  }
}
