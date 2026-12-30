import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { AuditActor, AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { notFound } from '../http/api-error';
import { MailService, ResendResult } from './mail.service';
import { MailTemplateRegistry } from './templates';

const LIST_LIMIT = 200;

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
}

/** `smtp_refused` is left for one-at-a-time: the mail server said no to that very message. */
export type BulkOutcome = 'queued' | 'would_queue' | 'expired' | 'suppressed' | 'not_failed' | 'skipped_refused' | 'error';
export interface BulkCount { templateKey: string; reason: string; outcome: BulkOutcome; count: number }

@Injectable()
export class MailAdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(MailTemplateRegistry) private readonly templates: MailTemplateRegistry,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The newest first; `total` says when there are more than the page holds. */
  async failed(): Promise<{ items: FailedEmail[]; total: number }> {
    const where = { status: { in: ['failed', 'expired'] as Array<'failed' | 'expired'> } };
    const [rows, total] = await Promise.all([
      this.prisma.outboundEmail.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: LIST_LIMIT }),
      this.prisma.outboundEmail.count({ where }),
    ]);
    const items: FailedEmail[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const e of rows) {
        const reference = (await this.templates.get(e.templateKey, e.templateVersion)?.delivery?.reference?.(tx, e)) ?? null;
        items.push({
          id: e.id, templateKey: e.templateKey, status: e.status as FailedEmail['status'], reason: e.failureReason, reference,
          customerId: e.customerId, failedAt: e.updatedAt.toISOString(),
        });
      }
    }, { timeout: 30_000 });
    return { items, total };
  }

  async resend(actor: AuditActor, id: string): Promise<{ result: Exclude<ResendResult, 'not_found'> }> {
    const result = await this.prisma.$transaction((tx) => this.resendAndAudit(tx, actor, id));
    if (result === 'not_found') throw notFound('email_not_found', 'Not found');
    return { result };
  }

  /** The same checks as "send again", for every email that failed since `since`. Each one commits by itself. */
  async retryFailed(actor: AuditActor, since: Date, dryRun: boolean): Promise<BulkCount[]> {
    const rows = await this.prisma.outboundEmail.findMany({
      where: { status: 'failed', updatedAt: { gte: since } }, orderBy: { createdAt: 'asc' }, select: { id: true, templateKey: true, failureReason: true },
    });
    const counts = new Map<string, BulkCount>();
    for (const row of rows) {
      const reason = row.failureReason ?? 'unknown';
      let outcome: BulkOutcome;
      if (reason === 'smtp_refused') outcome = 'skipped_refused';
      else {
        try {
          const result = await this.prisma.$transaction((tx) => (dryRun ? this.mail.resend(tx, row.id, { dryRun }) : this.resendAndAudit(tx, actor, row.id)));
          outcome = result === 'not_found' ? 'not_failed' : result === 'queued' && dryRun ? 'would_queue' : result;
        } catch {
          // One email that cannot be checked does not stop the others.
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

  private async resendAndAudit(tx: Prisma.TransactionClient, actor: AuditActor, id: string): Promise<ResendResult> {
    const result = await this.mail.resend(tx, id);
    if (result !== 'not_found' && result !== 'not_failed') {
      await this.audit.record(tx, { actor, action: 'platform.mail.resent', entityType: 'OutboundEmail', entityId: id, context: { result } });
    }
    return result;
  }
}
