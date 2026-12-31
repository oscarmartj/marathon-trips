import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuditActor } from '../../platform/audit/audit.service';
import { AuditService } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { AppError } from '../../platform/errors/safe-error';
import { notFound, tooManyRequests, unprocessable } from '../../platform/http/api-error';
import { MAIL_NOT_SENDABLE, MailService } from '../../platform/mail/mail.service';
import { staleAfter } from '../../platform/mail/templates';
import type { MailTemplate, RenderContext, RenderedMail } from '../../platform/mail/templates';
import type { Tx } from './support';
import { TemplatesService } from './templates.service';

/** The mail template of a test send (task 12.2). */
export const TEST_SEND_TEMPLATE_KEY = 'templates.test_send';
export const TEST_SENDS_PER_HOUR = 5;
const WINDOW_MS = 3_600_000;
const dedupePrefix = (userId: string) => `templates.test:${userId}:`;

/**
 * A `[Test]` copy of an email template revision, with sample data, sent only to the staff member who asks (task 12.2).
 * The recipient never comes from the request: it is the address of the signed-in user, which must be an active staff
 * account, and must not also be a customer's address (a staff address is not verified, and addresses are unique only per
 * kind of user). The same is checked again when the email is sent, so even a queue row written some other way can only
 * reach a staff member. Sample values only: no payment link token or customer value is ever filled in.
 */
@Injectable()
export class TemplateTestSendService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TemplatesService) private readonly templates: TemplatesService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The staff address a test may go to, or null. */
  private async staffAddress(db: Tx | PrismaService, userId: string): Promise<string | null> {
    const user = await db.user.findUnique({ where: { id: userId }, select: { kind: true, status: true, email: true } });
    if (!user || user.kind !== 'staff' || user.status !== 'active' || user.email.trim() === '') return null;
    return (await this.isCustomerAddress(db, user.email)) ? null : user.email;
  }

  /**
   * Whether an address belongs to someone outside the team as far as we know: a customer record or account, an opening
   * alert subscription or a waiting list entry (case-insensitive, as stored). A staff account made with such an address
   * (staff addresses are not verified) cannot receive tests. Someone in none of these tables cannot be detected.
   */
  private async isCustomerAddress(db: Tx | PrismaService, email: string): Promise<boolean> {
    const [row] = await db.$queryRaw<Array<{ hit: boolean }>>`
      SELECT (EXISTS (SELECT 1 FROM customers WHERE email = ${email}::citext)
           OR EXISTS (SELECT 1 FROM users WHERE kind = 'customer' AND email = ${email}::citext)
           OR EXISTS (SELECT 1 FROM alert_subscriptions WHERE email = ${email}::citext)
           OR EXISTS (SELECT 1 FROM waitlist_entries WHERE email = ${email}::citext)) AS hit`;
    return row?.hit === true;
  }

  async send(actor: AuditActor & { id: string }, revisionId: string, now: Date = new Date()): Promise<{ queued: true }> {
    if (actor.type !== 'staff') throw unprocessable('test_send_unavailable', 'A test can only be sent to a staff member’s own address');
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.messageTemplate.findFirst({ where: { id: revisionId, channel: 'email' }, select: { id: true, key: true, subject: true, body: true } });
      if (!row) throw notFound('template_not_found', 'Not found');
      const p = await this.templates.previewWording('email', { key: row.key, subject: row.subject, body: row.body });
      if (p.subject === null || p.body === null) throw unprocessable('template_wording_invalid', 'The wording uses a variable this template does not have, or has braces that are not a variable');
      // One user's test sends count one after another; at most TEST_SENDS_PER_HOUR an hour per user, counted in the database.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`template-test:${actor.id}`}, 0))`;
      const to = await this.staffAddress(tx, actor.id);
      if (!to) throw unprocessable('test_send_unavailable', 'A test can only be sent to an active staff member’s own address, and not one a customer or subscriber uses');
      const since = new Date(now.getTime() - WINDOW_MS);
      const recent = await tx.outboundEmail.findMany({
        where: { templateKey: TEST_SEND_TEMPLATE_KEY, dedupeKey: { startsWith: dedupePrefix(actor.id) }, createdAt: { gt: since } },
        orderBy: { createdAt: 'asc' }, select: { createdAt: true }, take: TEST_SENDS_PER_HOUR,
      });
      if (recent.length >= TEST_SENDS_PER_HOUR) throw tooManyRequests((recent[0]!.createdAt.getTime() + WINDOW_MS - now.getTime()) / 1000);
      const r = await this.mail.enqueue({
        to, templateKey: TEST_SEND_TEMPLATE_KEY, templateVersion: 1, locale: 'en-AU', dedupeKey: `${dedupePrefix(actor.id)}${randomUUID()}`,
        relatedEntityType: 'MessageTemplate', relatedEntityId: row.id,
      }, tx);
      // Ids only: never the address, the subject or the wording.
      await this.audit.record(tx, { actor, action: 'templates.template.test_sent', entityType: 'MessageTemplate', entityId: row.id, context: { outboundEmailId: r.id } });
      return { queued: true as const };
    });
  }

  mailTemplate(): MailTemplate {
    return { key: TEST_SEND_TEMPLATE_KEY, version: 1, suppressedBy: 'all', render: (ctx) => this.render(ctx), delivery: { isStale: staleAfter(1) } };
  }

  /** Rendered at send time from the revision, with sample values only; refused unless it goes to an active staff address that is nobody else's we know of. */
  private async render(ctx: RenderContext): Promise<RenderedMail> {
    const e = ctx.email;
    if (e.customerId !== null || e.relatedEntityType !== 'MessageTemplate' || !e.relatedEntityId) throw new AppError(MAIL_NOT_SENDABLE, 'A test email is not linked to a template');
    const staff = await ctx.tx.user.findFirst({ where: { kind: 'staff', status: 'active', email: e.to }, select: { id: true } });
    if (!staff || (await this.isCustomerAddress(ctx.tx, e.to))) throw new AppError(MAIL_NOT_SENDABLE, 'A test email goes only to an active staff address that no customer or subscriber uses');
    const row = await ctx.tx.messageTemplate.findFirst({ where: { id: e.relatedEntityId, channel: 'email' }, select: { key: true, subject: true, body: true, revision: true } });
    if (!row) throw new AppError(MAIL_NOT_SENDABLE, 'The template revision is gone');
    let p;
    try {
      p = await this.templates.previewWording('email', { key: row.key, subject: row.subject, body: row.body });
    } catch {
      throw new AppError(MAIL_NOT_SENDABLE, 'The template is no longer known');
    }
    if (p.subject === null || p.body === null) throw new AppError(MAIL_NOT_SENDABLE, 'The wording has problems');
    return {
      subject: `[Test] ${p.subject}`,
      text: `${p.body}\n\n--\nThis is a test of revision ${row.revision} with sample data. It was sent only to you.\n`,
      revision: row.revision,
    };
  }
}
