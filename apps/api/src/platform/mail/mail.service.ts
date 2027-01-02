import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { AppConfig } from '../config/config';
import { emailHash, sha256Hex, unsubscribeToken } from '../crypto/hmac';
import { bossDb } from '../database/boss-db';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { traces } from '../errors/error-trace';
import { AppError, formatSafeError, safeError } from '../errors/safe-error';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { evaluateMailGuard, isLiveMail } from './mail-guard';
import { MAIL_SENDER, MailDeliveryError, MailSender, SmtpFailureReason } from './mail-sender';
import { DEFAULT_DELIVERY, DeliveryContext, MailTemplate, MailTemplateRegistry, RenderedMail } from './templates';
import { UNRECORDED_PREFIX, mayHaveArrived, unrecordedSends, withUnrecorded } from './unrecorded';
import { restoreCutOff } from '../../restore/restored-at';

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
/** The closed list the database checks (migration 0063). */
export const FAILURE_REASONS = ['smtp_unreachable', 'smtp_temporary', 'smtp_setup', 'smtp_refused', 'smtp_unconfirmed', 'mail_not_sendable', 'send_error', 'stale'] as const;
export type FailureReason = SmtpFailureReason | 'mail_not_sendable' | 'send_error' | 'stale';
/**
 * Attempts for a failure of our own while building the message (pg-boss retries those within minutes), and for a
 * temporary failure of a kind that staff decide about.
 */
const MAX_ATTEMPTS = 5;
/**
 * Task 24.2: the waits between attempts while the mail server does not answer or says "later": 14 attempts over about
 * 12 hours. Each next job is stored in pg-boss, so it survives a restart.
 */
export const RETRY_WAIT_SECONDS: readonly number[] = [30, 60, 120, 240, 480, 900, 1800, 3600, 3600, 7200, 7200, 7200, 10800];
/** Sent or retried this long after being queued, an email is late. */
const LATE_MS = 30 * 60_000;
/** How long a worker has an email to itself while it sends it. After that the worker is taken to have died. */
const CLAIM_MS = 5 * 60_000;
/** Task 24.13: copies sent after one whose result was never recorded, before the email is left to staff. */
const MAX_EXTRA_COPIES = 2;
/** Task 24.13: when a send job looks again at a queued email whose row someone else holds. */
const BUSY_ROW_SECONDS = 10;

/** A failed attempt whose next job is already stored: the worker must not let pg-boss retry this one too. */
class RetryScheduled extends AppError {}

type LockedEmail = Prisma.OutboundEmailGetPayload<object>;
/** What a send has found out so far, for recording a failure. */
interface Seen { started: boolean; longRetry: boolean; email?: LockedEmail }
/** Matches the row only while no one else has claimed or tried it since this run read it. */
const asSeen = (seen: Seen) => ({ claimedUntil: seen.email?.claimedUntil ?? null, attempts: seen.email?.attempts ?? 0 });
/** A claimed email and its message, between the first part of the send step and the last. */
interface Claimed {
  email: LockedEmail;
  rendered: RenderedMail;
  unsubscribe: string;
  template: MailTemplate;
  /** The write the template's render asked for. */
  keep?: (tx: Prisma.TransactionClient) => Promise<unknown>;
  until: Date;
  late: boolean;
}
/** Why an email must not go out now. */
type Block = { status: 'suppressed'; reason: string } | { status: 'expired' };
export type ResendResult = 'queued' | 'expired' | 'suppressed' | 'link_issued' | 'before_restore' | 'not_failed' | 'not_found';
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
   * The send step, in three parts so that no row is locked while the mail server is talked to: claim the email and build
   * the message in a short transaction, send it, then record what happened in another. Only a `queued` email that nobody
   * else has claimed is processed, so a repeated job never sends twice. A worker that dies part way leaves a claim that
   * lapses, and the email is then sent again, at most twice more (task 24.13): delivery is at least once.
   */
  async processSend(outboundEmailId: string): Promise<SendOutcome> {
    const seen: Seen = { started: false, longRetry: true };
    let claimed: Claimed;
    try {
      const result = await this.prisma.$transaction((tx) => this.claim(tx, outboundEmailId, seen));
      if (typeof result === 'string') return result;
      claimed = result;
    } catch (err) {
      if (!seen.started) throw err;
      if (err instanceof AppError && err.code === MAIL_SKIPPED) {
        const { count } = await this.prisma.outboundEmail.updateMany({ where: { id: outboundEmailId, status: 'queued', ...asSeen(seen) }, data: { status: 'suppressed', error: err.message, claimedUntil: null } });
        return count === 1 ? 'suppressed' : 'noop';
      }
      return this.recordFailure(outboundEmailId, err, seen);
    }

    const { email, rendered, unsubscribe } = claimed;
    let providerMessageId: string;
    try {
      ({ providerMessageId } = await this.sender.send({
        from: this.config.MAIL_FROM, to: email.to, subject: rendered.subject, text: rendered.text, html: rendered.html,
        // RFC 8058 one-click: mail clients POST to the address (task 5.5); the address alone changes nothing on GET.
        ...(email.category === 'marketing' ? { headers: { 'List-Unsubscribe': `<${this.config.API_BASE_URL}/unsubscribe/${email.id}.${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
      }));
    } catch (err) {
      return this.recordFailure(outboundEmailId, err, seen, claimed);
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.outboundEmail.updateMany({
        where: { id: email.id, status: 'queued', claimedUntil: claimed.until },
        data: {
          status: 'sent', sentAt: new Date(), providerMessageId, error: null, failureReason: null, claimedUntil: null,
          subject: rendered.subject, bodySha256: sha256Hex(`${rendered.text}\n${rendered.html ?? ''}`), templateRevision: rendered.revision ?? null,
        },
      });
      if (count === 1) await claimed.keep?.(tx);
    });
    if (claimed.late) await this.afterLateSend(claimed);
    return 'sent';
  }

  /** The first part of the send step: every check, the message, and the claim. The template's own writes are undone. */
  private async claim(tx: Prisma.TransactionClient, id: string, seen: Seen): Promise<Claimed | SendOutcome> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM outbound_emails WHERE id = ${id}::uuid AND status = 'queued' FOR UPDATE SKIP LOCKED`;
    if (locked.length === 0) {
      // Sent, stopped or gone: nothing to do. Still queued, so someone holds the row, such as an erasure that may yet roll
      // back (task 24.13): look again, or nothing would ever send it.
      if (await tx.outboundEmail.findFirst({ where: { id, status: 'queued' }, select: { id: true } })) {
        await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id, startAfter: BUSY_ROW_SECONDS });
      }
      return 'noop';
    }
    const email = await tx.outboundEmail.findUniqueOrThrow({ where: { id } });
    const left = email.claimedUntil ? email.claimedUntil.getTime() - Date.now() : 0;
    if (left > 0) {
      // Someone is sending it, or died doing so: look again once the claim has lapsed, so it is never left behind.
      await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id, startAfter: Math.ceil(left / 1000) + 1 });
      return 'noop';
    }
    seen.started = true;
    seen.email = email;

    const template = this.templates.get(email.templateKey, email.templateVersion);
    seen.longRetry = !template?.delivery?.staffDecides;
    const context = this.deliveryContext(tx, email, email.attempts > 0 || email.resentAt !== null);
    const block = await this.blocked(tx, email, template, context);
    if (block) return this.stop(tx, email, block);
    // Only claims whose result was never recorded get here with every attempt used, or with too many copies that may have
    // gone (task 24.13): the message may well have arrived.
    const unrecorded = unrecordedSends(email);
    if (unrecorded > MAX_EXTRA_COPIES || email.attempts - email.ownAttempts >= (seen.longRetry ? RETRY_WAIT_SECONDS.length + 1 : MAX_ATTEMPTS)) {
      await tx.outboundEmail.update({ where: { id }, data: { status: 'failed', failureReason: 'smtp_unconfirmed', claimedUntil: null } });
      this.logger.warn(`email ${id} left to staff: its sends were not confirmed`);
      return 'failed';
    }
    if (!template) throw new AppError('mail_template_not_registered', 'No template is registered for this email');
    const unsubscribe = unsubscribeToken(this.config.EMAIL_HASH_KEY, email.id);
    await tx.$executeRaw`SAVEPOINT mail_render`;
    const rendered = await template.render({
      tx, unsubscribeToken: unsubscribe,
      email: {
        templateKey: email.templateKey, id: email.id, to: email.to, locale: email.locale, customerId: email.customerId, relatedEntityType: email.relatedEntityType, relatedEntityId: email.relatedEntityId,
        category: email.category, queuedAt: email.createdAt,
      },
    });
    const keep = await template.delivery?.minted?.(context);
    // Undoes what the template wrote and lets go of every row it locked; `keep` makes the write once the message has gone.
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT mail_render`;
    const until = new Date(Date.now() + CLAIM_MS);
    // The attempt counts from here, so that sends whose result cannot be recorded still run out.
    await tx.outboundEmail.update({ where: { id }, data: { claimedUntil: until, attempts: { increment: 1 }, ...(unrecorded ? { error: withUnrecorded(email, 'send_result_not_recorded') } : {}) } });
    return { email, rendered, unsubscribe, template, keep, until, late: context.late };
  }

  /** The email has gone: nothing that fails here may make it go again. */
  private async afterLateSend({ email, template }: Claimed): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => template.delivery?.afterLateSend?.(this.deliveryContext(tx, email, true)));
    } catch (err) {
      traces.write((line) => this.logger.error(line), 'late email follow-up failed', { emailId: email.id }, err);
    }
  }

  private async recordFailure(id: string, err: unknown, seen: Seen, claimed?: Claimed): Promise<SendOutcome> {
    const info = safeError(err);
    const ours = info.code === MAIL_NOT_SENDABLE || info.code === 'mail_template_not_registered';
    const reason: FailureReason = err instanceof MailDeliveryError ? err.reason
      : info.code === 'smtp_send_failed' ? 'smtp_unreachable' : ours ? 'mail_not_sendable' : 'send_error';
    const attempts = (seen.email?.attempts ?? 0) + 1;
    const ownAttempts = (seen.email?.ownAttempts ?? 0) + (reason === 'send_error' ? 1 : 0);
    // A temporary answer from the mail server, or none before the message left: wait and try again.
    const temporary = reason === 'smtp_unreachable' || reason === 'smtp_temporary' || reason === 'smtp_setup';
    const waits = seen.longRetry ? RETRY_WAIT_SECONDS : RETRY_WAIT_SECONDS.slice(0, MAX_ATTEMPTS - 1);
    // Errors of ours and failures of the mail server are counted apart: neither uses up the other's tries.
    const wait = temporary ? waits[attempts - ownAttempts - 1] : undefined;
    const failed = reason === 'send_error' ? ownAttempts >= MAX_ATTEMPTS : wait === undefined;
    // Task 24.13: an earlier copy may have gone, so a final failure does not claim that nothing did.
    const before = seen.email;
    const arrived = before ? mayHaveArrived(before) : false;
    const recorded = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.outboundEmail.updateMany({
        // Only what is still this run's own: its claim, or, when it never got one, the row as it found it.
        where: { id, status: 'queued', ...(claimed ? { claimedUntil: claimed.until } : asSeen(seen)) },
        data: {
          attempts, ownAttempts, claimedUntil: null, error: before ? withUnrecorded(before, formatSafeError(info)) : formatSafeError(info),
          failureReason: failed && arrived ? 'smtp_unconfirmed' : reason, ...(failed ? { status: 'failed' as const } : {}),
        },
      });
      if (count !== 1) return false;
      // It may have arrived: what it carries, such as a sign-in link, has to work.
      if (reason === 'smtp_unconfirmed') await claimed?.keep?.(tx);
      if (wait !== undefined) await this.jobs.send(QUEUES.mailSend, { outboundEmailId: id }, { db: bossDb(tx), singletonKey: id, startAfter: wait });
      return true;
    });
    // Someone else has the email now (or it is gone): this run has nothing to record.
    if (!recorded) return 'noop';
    this.logger.warn(`email ${id} failed: ${info.code} (${reason})`);
    if (failed) {
      // The job ends well, so JobsService writes nothing about this last failure (task 24.1).
      traces.write((line) => this.logger.error(line), 'email failed', { emailId: id, attempt: attempts }, err);
      return 'failed';
    }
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

  private async stop(tx: Prisma.TransactionClient, email: LockedEmail, block: Block): Promise<'suppressed' | 'expired' | 'failed'> {
    // Task 24.13: too late to send, but it may already have gone: staff are told that, not that it was never sent.
    const unconfirmed = block.status === 'expired' && mayHaveArrived(email);
    await tx.outboundEmail.update({
      where: { id: email.id },
      // After a failed attempt, why it never went is kept: staff read it and the monitor counts it.
      data: unconfirmed ? { status: 'failed', failureReason: 'smtp_unconfirmed', claimedUntil: null }
        : block.status === 'expired' ? { status: 'expired', failureReason: email.failureReason ?? 'stale', claimedUntil: null }
          : { status: 'suppressed', error: block.reason, claimedUntil: null },
    });
    return unconfirmed ? 'failed' : block.status;
  }

  /**
   * Task 24.2: "send again" for a failed email. The row lock and the status make two requests one email. With `dryRun`
   * nothing is written. The caller audits in the same transaction.
   */
  async resend(tx: Prisma.TransactionClient, id: string, opts: { dryRun?: boolean; confirmedBeforeRestore?: boolean } = {}): Promise<ResendResult> {
    const locked = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM outbound_emails WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked[0]) return 'not_found';
    if (locked[0].status !== 'failed') return 'not_failed';
    const email = await tx.outboundEmail.findUniqueOrThrow({ where: { id } });
    const template = this.templates.get(email.templateKey, email.templateVersion);
    const context = this.deliveryContext(tx, email, true);
    const block = await this.blocked(tx, email, template, context);
    if (block) {
      if (!opts.dryRun) await this.stop(tx, email, block);
      return block.status;
    }
    if (await template?.delivery?.cannotResend?.(context)) return 'link_issued';
    // Task 24.13: what this database holds of an email from before a restore is older than what may have happened to it.
    if (!opts.confirmedBeforeRestore) {
      const cutOff = await restoreCutOff(tx);
      if (cutOff && email.createdAt < cutOff) return 'before_restore';
    }
    if (opts.dryRun) return 'queued';
    await tx.outboundEmail.update({ where: { id }, data: { status: 'queued', attempts: 0, ownAttempts: 0, claimedUntil: null, failureReason: null, error: mayHaveArrived(email) ? `${UNRECORDED_PREFIX}0; sent_again_by_staff` : null, resentAt: new Date() } });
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
