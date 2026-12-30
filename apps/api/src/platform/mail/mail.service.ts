import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { AppConfig } from '../config/config';
import { emailHash, sha256Hex, unsubscribeToken } from '../crypto/hmac';
import { bossDb } from '../database/boss-db';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { AppError, formatSafeError, safeError } from '../errors/safe-error';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { evaluateMailGuard, isLiveMail } from './mail-guard';
import { MAIL_SENDER, MailDeliveryError, MailSender, SmtpFailureReason } from './mail-sender';
import { DEFAULT_DELIVERY, DeliveryContext, MailTemplate, MailTemplateRegistry } from './templates';

export interface EnqueueMailInput {
  to: string;
  templateKey: string;
  templateVersion: number;
  locale: string;
  /** Derived from the fact that caused the email, such as booking:<id>:approved. One fact, one email. */
  dedupeKey: string;
  category?: 'transactional' | 'marketing';
  customerId?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
}

export type SendOutcome = 'sent' | 'suppressed' | 'noop' | 'failed' | 'expired';
export type FailureReason = SmtpFailureReason | 'mail_not_sendable' | 'send_error' | 'stale';
/** Attempts for a failure of our own while building the message; pg-boss retries those within minutes. */
const MAX_ATTEMPTS = 5;
/**
 * Task 24.2: the waits between attempts while the mail server does not answer or says "later": 14 attempts over about
 * 12 hours. Each next job is stored in pg-boss, so it survives a restart.
 */
export const RETRY_WAIT_SECONDS: readonly number[] = [30, 60, 120, 240, 480, 900, 1800, 3600, 3600, 7200, 7200, 7200, 10800];
/** Sent or retried this long after being queued, an email is late. */
const LATE_MS = 30 * 60_000;
/** SMTP can take longer than the 5 s a transaction gets by default; rolled back after a send, the email would go twice. */
const SEND_TRANSACTION = { timeout: 90_000, maxWait: 10_000 };

/** A failed attempt whose next job is already stored: the worker must not let pg-boss retry this one too. */
class RetryScheduled extends AppError {}

type LockedEmail = Prisma.OutboundEmailGetPayload<object>;
/** Why an email must not go out now. */
type Block = { status: 'suppressed'; reason: string } | { status: 'expired' };
export type ResendResult = 'queued' | 'expired' | 'suppressed' | 'not_failed' | 'not_found';
/** A template throws this when the email must never go out (the person or the thing it is about is gone): failed at once, no retries. */
export const MAIL_NOT_SENDABLE = 'mail_not_sendable';
/**
 * A template throws this (message = a short reason code) when the email must not go out now and that is not a failure,
 * for example its module is switched off: the email is marked suppressed with the reason, and is not retried.
 */
export const MAIL_SKIPPED = 'mail_skipped';

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(MAIL_SENDER) private readonly sender: MailSender,
    @Inject(MailTemplateRegistry) private readonly templates: MailTemplateRegistry,
  ) {
    const { warning } = isLiveMail(config);
    if (warning) this.logger.warn(warning);
  }

  /**
   * Records the email and queues the send, in the caller's transaction when one is given. Calling it twice for the
   * same dedupeKey creates one email. The job carries only the email id: the body is rendered at send time.
   */
  async enqueue(input: EnqueueMailInput, tx?: Prisma.TransactionClient): Promise<{ id: string; created: boolean }> {
    if (!tx) return this.prisma.$transaction((t) => this.enqueue(input, t));
    const existing = await tx.outboundEmail.findUnique({ where: { dedupeKey: input.dedupeKey }, select: { id: true } });
    if (existing) return { id: existing.id, created: false };
    // ON CONFLICT keeps a concurrent duplicate from aborting the caller's transaction.
    const id = (await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO outbound_emails (id, "to", "templateKey", "templateVersion", locale, "dedupeKey", category, "customerId", "relatedEntityType", "relatedEntityId", "updatedAt")
      VALUES (gen_random_uuid(), ${input.to}, ${input.templateKey}, ${input.templateVersion}, ${input.locale}, ${input.dedupeKey},
        ${input.category ?? 'transactional'}::"MailCategory", ${input.customerId ?? null}::uuid, ${input.relatedEntityType ?? null}, ${input.relatedEntityId ?? null}::uuid, now())
      ON CONFLICT ("dedupeKey") DO NOTHING RETURNING id`)[0]?.id;
    if (!id) {
      const winner = await tx.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: input.dedupeKey }, select: { id: true } });
      return { id: winner.id, created: false };
    }
    await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id });
    return { id, created: true };
  }

  /**
   * Task 8.5 (S-07): a cap on emails of one template to one address, counted in the database so a restart, a second API
   * instance or a flood of other addresses cannot reset it (an in-memory table could be churned). Call it in the
   * transaction that enqueues: the advisory lock makes concurrent requests for the same address count one after another.
   */
  async withinAddressCap(tx: Prisma.TransactionClient, input: { to: string; templateKey: string; max: number; windowMs: number }): Promise<boolean> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`mail-cap:${input.templateKey}:${input.to.toLowerCase()}`}, 0))`;
    const since = new Date(Date.now() - input.windowMs);
    const [row] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM outbound_emails WHERE "to" = ${input.to} AND "templateKey" = ${input.templateKey} AND "createdAt" > ${since}::timestamptz`;
    return Number(row?.n ?? 0) < input.max;
  }

  /** What the worker runs. A failure that already has its next job ends this one quietly. */
  async runJob(outboundEmailId: string): Promise<void> {
    try {
      await this.processSend(outboundEmailId);
    } catch (err) {
      if (!(err instanceof RetryScheduled)) throw err;
    }
  }

  /**
   * The send step. The row is locked and only a `queued` email is processed, so a repeated job never sends twice.
   * Rendering happens inside this transaction: a one-time token minted by the template commits with the send, and
   * a retry mints a fresh one (the failed attempt's token rolled back with it).
   */
  async processSend(outboundEmailId: string): Promise<SendOutcome> {
    let attemptsBefore = 0;
    let started = false;
    let autoRetry = true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM outbound_emails WHERE id = ${outboundEmailId}::uuid AND status = 'queued' FOR UPDATE SKIP LOCKED`;
        if (locked.length === 0) return 'noop';
        const email = await tx.outboundEmail.findUniqueOrThrow({ where: { id: outboundEmailId } });
        started = true;
        attemptsBefore = email.attempts;

        const template = this.templates.get(email.templateKey, email.templateVersion);
        autoRetry = template?.delivery?.autoRetry !== false;
        const context = this.deliveryContext(tx, email, email.attempts > 0 || email.resentAt !== null);
        const block = await this.blocked(tx, email, template, context);
        if (block) return this.stop(tx, email.id, block);
        if (!template) throw new AppError('mail_template_not_registered', 'No template is registered for this email');
        const token = unsubscribeToken(this.config.EMAIL_HASH_KEY, email.id);
        const rendered = await template.render({
          tx, unsubscribeToken: token,
          email: {
            templateKey: email.templateKey, id: email.id, to: email.to, locale: email.locale, customerId: email.customerId, relatedEntityType: email.relatedEntityType, relatedEntityId: email.relatedEntityId,
            category: email.category, queuedAt: email.createdAt,
          },
        });
        const { providerMessageId } = await this.sender.send({
          from: this.config.MAIL_FROM, to: email.to, subject: rendered.subject, text: rendered.text, html: rendered.html,
          // RFC 8058 one-click: mail clients POST to the address (task 5.5); the address alone changes nothing on GET.
          ...(email.category === 'marketing' ? { headers: { 'List-Unsubscribe': `<${this.config.API_BASE_URL}/unsubscribe/${email.id}.${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
        });
        await tx.outboundEmail.update({
          where: { id: email.id },
          data: {
            status: 'sent', sentAt: new Date(), providerMessageId, attempts: { increment: 1 }, error: null, failureReason: null,
            subject: rendered.subject, bodySha256: sha256Hex(`${rendered.text}\n${rendered.html ?? ''}`), templateRevision: rendered.revision ?? null,
          },
        });
        if (context.late) await template.delivery?.afterLateSend?.(context);
        return 'sent';
      }, SEND_TRANSACTION);
    } catch (err) {
      if (!started) throw err;
      if (err instanceof AppError && err.code === MAIL_SKIPPED) {
        await this.prisma.outboundEmail.updateMany({ where: { id: outboundEmailId, status: 'queued' }, data: { status: 'suppressed', error: err.message } });
        return 'suppressed';
      }
      return this.recordFailure(outboundEmailId, err, attemptsBefore + 1, autoRetry);
    }
  }

  private async recordFailure(id: string, err: unknown, attempts: number, autoRetry: boolean): Promise<SendOutcome> {
    const info = safeError(err);
    const ours = info.code === MAIL_NOT_SENDABLE || info.code === 'mail_template_not_registered';
    const reason: FailureReason = err instanceof MailDeliveryError ? err.reason
      : info.code === 'smtp_send_failed' ? 'smtp_unreachable' : ours ? 'mail_not_sendable' : 'send_error';
    // A temporary answer from the mail server, or none: wait and try again.
    const temporary = reason === 'smtp_unreachable' || reason === 'smtp_temporary' || reason === 'smtp_setup';
    const wait = temporary && autoRetry ? RETRY_WAIT_SECONDS[attempts - 1] : undefined;
    const failed = reason === 'send_error' ? attempts >= MAX_ATTEMPTS : wait === undefined;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.outboundEmail.updateMany({
        where: { id, status: 'queued' },
        data: { attempts, error: formatSafeError(info), failureReason: reason, ...(failed ? { status: 'failed' as const } : {}) },
      });
      if (count === 1 && wait !== undefined) await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id, startAfter: wait });
    });
    this.logger.warn(`email ${id} failed: ${info.code} (${reason})`);
    if (failed) return 'failed';
    if (wait !== undefined) throw new RetryScheduled(info.code, info.message);
    throw err;
  }

  private deliveryContext(tx: Prisma.TransactionClient, email: LockedEmail, repeated: boolean): DeliveryContext {
    const now = new Date();
    return { tx, email, now, late: repeated || now.getTime() - email.createdAt.getTime() > LATE_MS };
  }

  /** Task 24.2: everything that must still be true at the moment of a send, a retry or a resend. */
  private async blocked(tx: Prisma.TransactionClient, email: LockedEmail, template: MailTemplate | undefined, context: DeliveryContext): Promise<Block | null> {
    const suppressed = (reason: string): Block => ({ status: 'suppressed', reason });
    // The customer was erased after this email was queued (task 5.5): it is never sent. Erasure also marks its
    // queued emails, but one enqueued by a path that read the customer before the erasure would still be here.
    if (email.customerId) {
      const [owner] = await tx.$queryRaw<Array<{ erased: boolean }>>`SELECT ("anonymisedAt" IS NOT NULL) AS erased FROM customers WHERE id = ${email.customerId}::uuid`;
      if (owner?.erased) return suppressed('recipient_erased');
    }
    // Erasure overwrites the address of every email of the person, the ones of no customer record included.
    if (email.to.endsWith('@invalid')) return suppressed('recipient_erased');
    const guard = evaluateMailGuard(this.config, email.to);
    if (!guard.allowed) return suppressed(guard.reason ?? 'suppressed');
    if (email.category === 'marketing' || template?.suppressedBy === 'all') {
      const hit = await tx.emailSuppression.findUnique({ where: { emailHash: emailHash(this.config.EMAIL_HASH_KEY, email.to) }, select: { scope: true } });
      // Marketing stops on any suppression; a transactional email of a template that asks for it, only on `all` (task 5.5).
      if (hit && (email.category === 'marketing' || hit.scope === 'all')) return suppressed('recipient_suppressed');
    }
    if (template && (await (template.delivery ?? DEFAULT_DELIVERY).isStale(context))) return { status: 'expired' };
    return null;
  }

  private async stop(tx: Prisma.TransactionClient, id: string, block: Block): Promise<'suppressed' | 'expired'> {
    await tx.outboundEmail.update({
      where: { id },
      data: block.status === 'expired' ? { status: 'expired', failureReason: 'stale' } : { status: 'suppressed', error: block.reason },
    });
    return block.status;
  }

  /**
   * Task 24.2: "send again" for a failed email. The row lock and the status make two requests one email. With `dryRun`
   * nothing is written. The caller audits in the same transaction.
   */
  async resend(tx: Prisma.TransactionClient, id: string, opts: { dryRun?: boolean } = {}): Promise<ResendResult> {
    const locked = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM outbound_emails WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked[0]) return 'not_found';
    if (locked[0].status !== 'failed') return 'not_failed';
    const email = await tx.outboundEmail.findUniqueOrThrow({ where: { id } });
    const template = this.templates.get(email.templateKey, email.templateVersion);
    const block = await this.blocked(tx, email, template, this.deliveryContext(tx, email, true));
    if (block) return opts.dryRun ? block.status : this.stop(tx, id, block);
    if (opts.dryRun) return 'queued';
    await tx.outboundEmail.update({ where: { id }, data: { status: 'queued', attempts: 0, failureReason: null, error: null, resentAt: new Date() } });
    await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id });
    return 'queued';
  }

  /**
   * Records a bounce, unsubscribe or complaint. Only an HMAC of the address is kept. A suppression is never downgraded:
   * an `all` one (bounce, complaint) stays `all` when an unsubscribe (`marketing`) comes in later (task 5.5).
   */
  async addSuppression(email: string, reason: 'unsubscribed' | 'bounced' | 'complaint', scope: 'marketing' | 'all', db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<void> {
    const hash = emailHash(this.config.EMAIL_HASH_KEY, email);
    await db.$executeRaw`
      INSERT INTO email_suppressions (id, "emailHash", reason, scope)
      VALUES (gen_random_uuid(), ${hash}, ${reason}::"EmailSuppressionReason", ${scope}::"EmailSuppressionScope")
      ON CONFLICT ("emailHash") DO UPDATE SET reason = EXCLUDED.reason, scope = EXCLUDED.scope
      WHERE email_suppressions.scope = 'marketing' OR EXCLUDED.scope = 'all'`;
  }

  /**
   * Lifts an unsubscribe when the person gives marketing consent again (task 5.5). Only a `marketing` suppression made
   * by an unsubscribe goes; a bounce or a complaint stays.
   */
  async liftMarketingUnsubscribe(email: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<void> {
    await db.emailSuppression.deleteMany({ where: { emailHash: emailHash(this.config.EMAIL_HASH_KEY, email), reason: 'unsubscribed', scope: 'marketing' } });
  }

  /** The suppression scope of an address, if any: `all` stops every email, `marketing` only marketing (task 5.5). */
  async suppressionScope(email: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<'marketing' | 'all' | null> {
    const row = await db.emailSuppression.findUnique({ where: { emailHash: emailHash(this.config.EMAIL_HASH_KEY, email) }, select: { scope: true } });
    return row?.scope ?? null;
  }
}
