import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import type { FailedWebhookEventView } from '@mt/shared';
import { AuditService } from '../../../platform/audit/audit.service';
import type { AuditActor } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import type { AppConfig } from '../../../platform/config/config';
import { bossDb } from '../../../platform/database/boss-db';
import { APP_CONFIG, PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import { hmacHex, sha256Hex } from '../../../platform/crypto/hmac';
import { AppError } from '../../../platform/errors/safe-error';
import { ApiError, conflict, notFound } from '../../../platform/http/api-error';
import { JobsService } from '../../../platform/jobs/jobs.service';
import { QUEUES } from '../../../platform/jobs/queues';
import { readBookingForPayments } from '../../bookings';
import type { LockedBooking } from '../../bookings';
import { PaymentStateMachine, lockPayment } from './attempt-state';
import type { LockedPayment } from './attempt-state';
import { redactBrowserSecrets, redactsBrowserSecrets } from './browser-secrets';
import { CoverageFailedError } from './coverage.service';
import { PAYMENT_TX_OPTIONS, PaymentAttemptsService } from './attempts.service';
import { ACCOUNT_PUBLIC_SELECT, ProviderGateway, failureCodeOf } from './gateway';
import type { AccountForCall } from './gateway';
import { matchPayment, resolveGatewayPayment } from './gateway-payment';
import { PaymentMismatchService, amountDiffers } from './payment-mismatch.service';
import type { ProviderDispute, ProviderPayment, ProviderRefund } from './provider';
import { PaymentDisputesService } from './disputes.service';
import { PaymentRefundStateMachine, lockRefund, refundEventOf } from './refunds.service';
import type { RefundEvent } from './refunds.service';

export const WEBHOOK_PATH_PREFIX = '/payments/webhooks';
export const WEBHOOK_MAX_BYTES = 256 * 1024;
/** Path tokens are 32 random bytes in base64url. */
const PATH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Headers kept with an event or a rejection; signature headers are kept by name only. */
const KEPT_HEADERS = ['content-type', 'content-length', 'user-agent'];

export const webhookPathTokenHash = (key: string, token: string): string => hmacHex(key, `payments.webhook_path:${token}`);

/** An event first processed this long after it arrived is read again at the gateway, as one that is retried (task 22.2). */
export const STALE_EVENT_MINUTES = 5;
/** How many times a refund event is started again because the refund changed while the gateway was asked (task 22.2). */
const REFUND_EVENT_ROUNDS = 3;

/** The failures that say the gateway does not know what an event is about: staff may dismiss it (task 22.2). */
const UNKNOWN_AT_GATEWAY: ReadonlySet<string> = new Set(['payment_not_confirmed_by_gateway', 'refund_not_confirmed_by_gateway', 'dispute_not_confirmed_by_gateway']);
const DISMISSED = 'dismissed_by_staff';

export type ProcessOutcome = 'processed' | 'ignored' | 'skipped';

/**
 * Incoming gateway webhooks (plan 3.1, section 6). Receiving: account by the hash of the path token, signature checked
 * with that account's secret, the raw event stored once per gateway event id and a job queued in the same transaction.
 * Processing: the payment is matched first by our id (from the same account), then by the gateway reference, then the
 * state machine moves it forward. Unknown paths and oversized bodies never reach the database.
 */
@Injectable()
export class PaymentWebhooksService {
  private readonly logger = new Logger('PaymentWebhooks');
  readonly counters = { unknownAccount: 0 };

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentStateMachine) private readonly machine: PaymentStateMachine,
    @Inject(PaymentAttemptsService) private readonly attempts: PaymentAttemptsService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PaymentRefundStateMachine) private readonly refunds: PaymentRefundStateMachine,
    @Inject(PaymentDisputesService) private readonly disputes: PaymentDisputesService,
    @Inject(PaymentMismatchService) private readonly mismatch: PaymentMismatchService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  sanitiseHeaders(headers: Record<string, string | string[] | undefined>, signatureHeaders: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of KEPT_HEADERS) {
      const v = headers[k];
      if (typeof v === 'string') out[k] = v.slice(0, 200);
    }
    for (const k of signatureHeaders) if (headers[k] !== undefined) out[k] = '[present]';
    return out;
  }

  async receive(pathToken: string, rawBody: unknown, headers: Record<string, string | string[] | undefined>, now: Date = new Date()): Promise<{ received: true; duplicate: boolean }> {
    if (!Buffer.isBuffer(rawBody)) throw new ApiError(400, 'bad_request', 'The request could not be read');
    const account = PATH_TOKEN.test(pathToken)
      ? await this.prisma.providerAccount.findUnique({ where: { webhookPathTokenHash: webhookPathTokenHash(this.config.AUTH_HMAC_KEY, pathToken) }, select: ACCOUNT_PUBLIC_SELECT })
      : null;
    if (!account) {
      // No row for an unknown path: a counter and a code only (plan 3.1, section 14, point 5).
      this.counters.unknownAccount++;
      this.logger.warn('payment webhook: unknown_account');
      throw notFound();
    }
    return this.receiveForAccount(account, rawBody, headers, now);
  }

  /**
   * The simulator's hosted checkout delivers its webhook here, in the process (plan 3.6, section 3.2): the same path as
   * an HTTP delivery once the account is known by its path token. Signature, raw event, duplicate key and job as above.
   */
  async receiveForAccountId(accountId: string, rawBody: Buffer, headers: Record<string, string>, now: Date = new Date()): Promise<{ received: true; duplicate: boolean }> {
    const account = await this.prisma.providerAccount.findUnique({ where: { id: accountId }, select: ACCOUNT_PUBLIC_SELECT });
    if (!account) throw notFound();
    return this.receiveForAccount(account, rawBody, headers, now);
  }

  private async receiveForAccount(account: AccountForCall, rawBody: Buffer, headers: Record<string, string | string[] | undefined>, now: Date): Promise<{ received: true; duplicate: boolean }> {
    const flat: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) if (typeof v === 'string') flat[k.toLowerCase()] = v;
    const signatureHeaders = this.gateway.signatureHeaders(account.adapterKey);
    const verdict = await this.gateway.verifyWebhook(account, rawBody, flat, now);
    if (!verdict.ok) {
      await this.prisma.webhookRejection.create({
        data: {
          providerAccountId: account.id, reason: verdict.code, bodySha256: sha256Hex(rawBody), sizeBytes: rawBody.length,
          claimedEventId: verdict.claimedEventId ?? null, headers: this.sanitiseHeaders(headers, signatureHeaders),
        },
      });
      throw new ApiError(400, 'webhook_rejected', 'The webhook was rejected');
    }
    const event = verdict.event;
    // Task 20.1 (plan 20.1, section 9): an adapter that embeds payments in our site may send the browser's secret in its
    // events; the stored copy goes without it, with the hash of the body as received. Task 20.3: also its family (stripe_bnpl,
    // which may share the Stripe account). Others are stored byte for byte.
    const redaction = redactsBrowserSecrets(this.gateway.registry.get(account.adapterKey)?.manifest) ? redactBrowserSecrets(rawBody) : { kind: 'none' as const };
    const stored = redaction.kind === 'redacted' ? redaction.body : rawBody;
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.webhookEvent.createMany({
        data: [{
          providerAccountId: account.id, providerEventId: event.providerEventId, type: event.type, rawBody: new Uint8Array(stored), headers: this.sanitiseHeaders(headers, signatureHeaders),
          ...(redaction.kind === 'redacted' ? { rawBodySha256: sha256Hex(rawBody) } : {}),
        }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        // Task 22.2: sent again after its job gave up, the stored event is processed again; its body never changes. One
        // still waiting or done is a plain duplicate.
        const [known] = await tx.$queryRaw<Array<{ id: string; status: string }>>`SELECT id::text AS id, status::text AS status FROM webhook_events WHERE "providerAccountId" = ${account.id}::uuid AND "providerEventId" = ${event.providerEventId}`;
        if (known?.status === 'failed') await this.jobs.send(QUEUES.paymentsWebhooks, { webhookEventId: known.id }, { db: bossDb(tx), singletonKey: `webhook:${known.id}` });
        return { received: true as const, duplicate: true };
      }
      const row = await tx.webhookEvent.findUniqueOrThrow({ where: { providerAccountId_providerEventId: { providerAccountId: account.id, providerEventId: event.providerEventId } }, select: { id: true } });
      if (redaction.kind === 'unsafe') {
        // Never an event lost: it is stored as received and staff are told to look at it.
        await this.tasks.createSystemIn(tx, {
          title: 'A payment gateway event could not be stored without its browser secret',
          description: 'The event was stored as received because its body could not be read safely. Check it and empty its body if it holds a client secret.',
          entityType: 'WebhookEvent', entityId: row.id, sourceRef: `payments:webhook-secret:${row.id}`,
        });
      }
      await this.jobs.send(QUEUES.paymentsWebhooks, { webhookEventId: row.id }, { db: bossDb(tx), singletonKey: `webhook:${row.id}` });
      return { received: true as const, duplicate: false };
    });
  }

  /** Processes one stored event; safe to run twice. A failure is recorded with its code and rethrown for the job to retry. */
  async process(webhookEventId: string): Promise<ProcessOutcome> {
    try {
      return await this.processOnce(webhookEventId);
    } catch (err) {
      await this.prisma.webhookEvent.updateMany({ where: { id: webhookEventId, status: { in: ['received', 'failed'] } }, data: { status: 'failed', attempts: { increment: 1 }, errorCode: failureCodeOf(err).slice(0, 64) } });
      // The coverage rule failed: the payment is not recorded, and Oscar gets a task now (plan 3.2, section 11.8).
      if (err instanceof CoverageFailedError) await this.attempts.afterCoverageFailure(err);
      throw err;
    }
  }

  // ---- Staff (task 22.2) ----

  /** Events whose processing keeps failing, newest first, for the panel: never the body or the headers. */
  async failedEvents(limit = 100): Promise<FailedWebhookEventView[]> {
    const rows = await this.prisma.webhookEvent.findMany({
      where: { status: 'failed', providerAccount: { mode: this.gateway.mode } }, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: limit,
      select: { id: true, type: true, status: true, attempts: true, errorCode: true, receivedAt: true, updatedAt: true, bookingId: true, booking: { select: { reference: true } }, providerAccount: { select: { displayName: true } } },
    });
    return rows.map((r) => ({
      id: r.id, type: r.type, attempts: r.attempts, errorCode: r.errorCode, dismissible: UNKNOWN_AT_GATEWAY.has(r.errorCode ?? ''), receivedAt: r.receivedAt.toISOString(), lastTriedAt: r.updatedAt.toISOString(),
      accountName: r.providerAccount.displayName, bookingId: r.bookingId, bookingReference: r.booking?.reference ?? null,
    }));
  }

  /**
   * Staff ask for one event to be processed again. It is the job's own processing, so it may be asked for twice, or while
   * the job runs, without posting anything twice; one that is done answers how it ended. A failure is an answer too.
   */
  async processAgain(id: string, actor: AuditActor): Promise<{ status: string; errorCode: string | null }> {
    const ev = await this.prisma.webhookEvent.findFirst({ where: { id, providerAccount: { mode: this.gateway.mode } }, select: { status: true } });
    if (!ev) throw notFound('webhook_event_not_found', 'Payment gateway event not found');
    if (ev.status === 'failed' || ev.status === 'received') {
      await this.prisma.$transaction((tx) => this.audit.record(tx, { actor, action: 'payments.webhook_event.process_requested', entityType: 'WebhookEvent', entityId: id, context: { status: ev.status } }));
      try {
        await this.process(id);
      } catch (err) {
        this.logger.warn(`payment webhook processed again by staff and failed: ${failureCodeOf(err)}`);
      }
    }
    return this.prisma.webhookEvent.findUniqueOrThrow({ where: { id }, select: { status: true, errorCode: true } });
  }

  /**
   * Staff put away an event whose object the gateway says it does not know: it can never be processed. Only that failure
   * (its last attempt's), so an event that failed for a reason of ours is never lost this way. Its body stays, its task
   * closes and nothing else changes; asked again it only answers.
   */
  async dismiss(id: string, actor: AuditActor): Promise<{ status: string; errorCode: string | null }> {
    const known = await this.prisma.webhookEvent.count({ where: { id, providerAccount: { mode: this.gateway.mode } } });
    if (known === 0) throw notFound('webhook_event_not_found', 'Payment gateway event not found');
    return this.prisma.$transaction(async (tx) => {
      const [ev] = await tx.$queryRaw<Array<{ status: string; errorCode: string | null }>>`SELECT status::text AS status, "errorCode" FROM webhook_events WHERE id = ${id}::uuid FOR UPDATE`;
      if (ev!.status === 'ignored' && ev!.errorCode === DISMISSED) return ev!;
      if (ev!.status !== 'failed' || !UNKNOWN_AT_GATEWAY.has(ev!.errorCode ?? '')) throw conflict('event_not_dismissible', 'Only an event that the payment gateway says it does not know can be dismissed. Process it again first.');
      await this.ignoreIn(tx, id, DISMISSED);
      await this.audit.record(tx, { actor, action: 'payments.webhook_event.dismissed', entityType: 'WebhookEvent', entityId: id, context: { errorCode: ev!.errorCode } });
      return { status: 'ignored', errorCode: DISMISSED };
    });
  }

  private async processOnce(webhookEventId: string): Promise<ProcessOutcome> {
    const ev = await this.prisma.webhookEvent.findUnique({ where: { id: webhookEventId }, select: { id: true, providerAccountId: true, providerEventId: true, rawBody: true, status: true, attempts: true, receivedAt: true, providerAccount: { select: { adapterKey: true } } } });
    if (!ev) throw notFound();
    if (ev.status !== 'received' && ev.status !== 'failed') return 'skipped';
    const provider = this.gateway.registry.get(ev.providerAccount.adapterKey);
    const parsed = ev.rawBody && provider ? provider.parseEvent(Buffer.from(ev.rawBody)) : null;
    if (!parsed) return this.ignore(ev.id, ev.rawBody ? 'malformed' : 'body_purged');
    if (parsed.kind === 'refund' && parsed.refund) return this.processRefund(ev, parsed.refund);
    if (parsed.kind === 'dispute' && parsed.dispute) return this.processDispute(ev, parsed.dispute);
    if (parsed.kind !== 'payment' || !parsed.payment) return parsed.review ? this.reviewTask(ev.id, parsed.review) : this.ignore(ev.id, 'unsupported');
    let remote = parsed.payment;

    // Match first by our id, only among this account's payments; then by the gateway reference (plan 0.1, P5).
    const match = await matchPayment(this.prisma, ev.providerAccountId, remote);
    if (!match) {
      return runTransaction(this.prisma, async (tx) => {
        await this.tasks.createSystemIn(tx, {
          title: 'Payment webhook for an unknown payment',
          description: 'A payment gateway sent an event for a payment this gateway account does not hold. Check at the gateway which booking and which of our gateway accounts the money belongs to: it may already be recorded through another account that shares the same gateway account. Do not record a payment by hand from this task.',
          entityType: 'WebhookEvent', entityId: ev.id, sourceRef: `payments:unknown_event:${ev.id}`,
        });
        return this.ignoreIn(tx, ev.id, 'unknown_payment');
      });
    }
    // Task 22.2 (plan 22.2, section 3): an amount or currency that is not ours is believed only from the gateway itself,
    // read now: an event can be old, and this one can end the attempt or record money. No answer leaves it to be retried.
    const eventDiffers = amountDiffers(await this.prisma.payment.findUniqueOrThrow({ where: { id: match.id }, select: { amountMinor: true, currency: true } }), remote);
    // So is any event that is not new: tried before, or left waiting. What it says may no longer be so, and an old failure
    // must not end an attempt the customer is still paying.
    const old = ev.status === 'failed' || ev.attempts > 0 || Date.now() - ev.receivedAt.getTime() >= STALE_EVENT_MINUTES * 60_000;
    // An end without money is always read, whatever its age here: we do not know when the gateway issued it, and closing an
    // attempt that can still be paid would let the customer be charged twice.
    const ends = remote.status === 'failed' || remote.status === 'cancelled';
    const asked = eventDiffers || old || ends;
    if (asked) remote = await this.confirmed(ev.providerAccountId, remote);

    return runTransaction(this.prisma, async (tx) => {
      const b = await readBookingForPayments(tx, { id: match.bookingId }, true);
      if (!b) throw notFound();
      const p = await lockPayment(tx, b, match.id);
      if (!p) throw notFound();
      const current = await tx.webhookEvent.findUniqueOrThrow({ where: { id: ev.id }, select: { status: true } });
      if (current.status !== 'received' && current.status !== 'failed') return 'skipped' as const;
      // Matched to an erased customer's booking (task 5.5, review point 9): the raw body can quote the payer, so it is
      // not kept; the event's type, status and links are enough as a record, and the parsed event is already in memory.
      const [owner] = await tx.$queryRaw<Array<{ erased: boolean }>>`SELECT ("anonymisedAt" IS NOT NULL) AS erased FROM customers WHERE id = ${b.customerId}::uuid`;
      await tx.webhookEvent.update({ where: { id: ev.id }, data: { bookingId: b.id, paymentId: p.id, ...(owner?.erased ? { rawBody: null } : {}) } });
      if (p.providerPaymentRef !== null && p.providerPaymentRef !== remote.ref) {
        await this.attempts.mismatchTask(tx, p, b.reference);
        return this.ignoreIn(tx, ev.id, 'reference_mismatch');
      }
      if (eventDiffers && !amountDiffers(p, remote)) {
        // The event says one thing and the gateway holds another, the right one: nothing is taken from this event. What
        // the gateway holds is recorded by its own events, the customer coming back or the sweep. A payment already
        // recorded for its real amount gets its older events late: those are expected, and its own task said it all.
        if ((await tx.paymentMismatch.count({ where: { paymentId: p.id } })) === 0) await this.attempts.mismatchTask(tx, p, b.reference);
        return this.ignoreIn(tx, ev.id, 'amount_or_currency_mismatch');
      }
      await this.machine.setReference(tx, p, remote.ref);
      if (amountDiffers(p, remote)) {
        // The payment changed while the gateway was asked: looked at again from the start.
        if (!asked) throw new AppError('payment_changed_meanwhile', 'This payment changed while its event was processed');
        const outcome = await this.mismatch.settle(tx, b, p, remote, 'webhook');
        if (outcome === 'waiting' || outcome === 'already_recorded') return this.ignoreIn(tx, ev.id, 'amount_or_currency_mismatch');
      } else {
        await this.mismatch.applyAsAsked(tx, b, p, remote, 'webhook');
      }
      return this.doneIn(tx, ev.id);
    }, PAYMENT_TX_OPTIONS);
  }

  /** The payment an event names, as the gateway holds it now; one it does not know leaves the event to be retried. */
  private async confirmed(accountId: string, said: ProviderPayment): Promise<ProviderPayment> {
    const now = await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref: said.ref }));
    if (!now || now.ref !== said.ref) throw new AppError('payment_not_confirmed_by_gateway', 'The gateway does not confirm this payment');
    return now;
  }

  /**
   * A payment the gateway has collected and we have not seen succeed, before its refund or dispute (plan 0.1, P7): caught
   * up from what the gateway answers now, for its real amount (task 22.2). Null when it may go on; else the event's end.
   */
  private async catchUp(tx: Prisma.TransactionClient, b: LockedBooking, p: LockedPayment, remotePayment: ProviderPayment): Promise<'reference_mismatch' | 'other_currency' | null> {
    if (p.status === 'succeeded' || remotePayment.status !== 'succeeded') return null;
    if (p.providerPaymentRef !== null && p.providerPaymentRef !== remotePayment.ref) {
      await this.attempts.mismatchTask(tx, p, b.reference);
      return 'reference_mismatch';
    }
    await this.machine.setReference(tx, p, remotePayment.ref);
    if (!amountDiffers(p, remotePayment)) await this.mismatch.applyAsAsked(tx, b, p, remotePayment, 'webhook');
    else if ((await this.mismatch.settle(tx, b, p, remotePayment, 'webhook')) === 'other_currency') return 'other_currency';
    return null;
  }

  /**
   * Task 4.3 (review M2): money moved at the gateway without us (a capture reversal or a dispute) in an event the core
   * does not process yet. Stored as ignored, with a task for staff to check the booking and the gateway.
   */
  private reviewTask(webhookEventId: string, review: 'reversal' | 'dispute'): Promise<ProcessOutcome> {
    return runTransaction(this.prisma, async (tx) => {
      await this.tasks.createSystemIn(tx, {
        title: review === 'reversal' ? 'Payment reversed by the gateway' : 'Payment disputed at the gateway',
        description: 'A payment gateway reported money taken back or disputed. Check the booking and the gateway: the booking may still show as paid.',
        entityType: 'WebhookEvent', entityId: webhookEventId, sourceRef: `payments:gateway_review:${webhookEventId}`,
      });
      return this.ignoreIn(tx, webhookEventId, `review_${review}`);
    });
  }

  /**
   * A refund event (plan 3.3, sections 3.3 and 12.6). Outside any transaction, through the account that received it:
   * the payment it refunds (the gateway's word, also used to catch up a payment we have not seen succeed), and the real
   * state of this refund and of the payment's refunds still open locally. A gateway error leaves the event failed, to be
   * retried. Then booking, payment and refund are locked in that order and the state machine runs.
   *
   * Task 22.2: the event is only news that something changed. An event can be old when it is processed (its job gave up,
   * the gateway sends it again), and a success the bank then sent back must not be posted. So the gateway is always asked
   * what the refund is now, and if our refund changed between that answer and our locks, it is asked again.
   */
  private async processRefund(ev: { id: string; providerAccountId: string }, said: ProviderRefund): Promise<ProcessOutcome> {
    for (let round = 1; ; round++) {
      const outcome = await this.refundOnce(ev, said);
      if (outcome !== 'changed') return outcome;
      if (round >= REFUND_EVENT_ROUNDS) throw new AppError('refund_changed_meanwhile', 'This refund kept changing while its event was processed');
    }
  }

  /** What we have recorded of the gateway's refund: read before the gateway is asked, and again once it is locked. */
  private async refundSeen(db: Pick<Prisma.TransactionClient, 'refund'>, accountId: string, ref: string, ourRefundId: string | undefined): Promise<string> {
    const or = [{ providerRefundRef: ref }, ...(ourRefundId && UUID.test(ourRefundId) ? [{ id: ourRefundId }] : [])];
    const rows = await db.refund.findMany({ where: { providerAccountId: accountId, OR: or }, orderBy: { id: 'asc' }, select: { id: true, version: true } });
    return rows.map((r) => `${r.id}:${r.version}`).join();
  }

  private async refundOnce(ev: { id: string; providerAccountId: string }, said: ProviderRefund): Promise<ProcessOutcome | 'changed'> {
    const accountId = ev.providerAccountId;
    const seen = await this.refundSeen(this.prisma, accountId, said.ref, said.ourRefundId);
    const remotePayment = await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref: said.paymentRef }));
    const match = remotePayment ? await matchPayment(this.prisma, accountId, remotePayment) : null;
    if (!match || !remotePayment) return this.unknownPayment(ev.id);
    // If the gateway does not know the refund, the event stays failed and is retried (fail closed), never applied on its
    // own word; staff get the task of an event that keeps failing. Its answer also carries our refund id where the event
    // cannot (task 4.4, plan 4.4, section 7, review finding 4: Pin's refunds have no metadata), so a refund we asked for,
    // whose response is still on its way, is not recorded as made outside the app.
    const remote = await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrieveRefund(ctx, { ref: said.ref }));
    if (!remote || remote.ref !== said.ref) throw new AppError('refund_not_confirmed_by_gateway', 'The gateway does not confirm this refund');
    // Refunds of this payment still open here: their real state first, so a stale one never blocks a real refund.
    const open = await this.prisma.refund.findMany({ where: { paymentId: match.id, status: { in: ['requested', 'pending'] }, providerRefundRef: { not: null }, NOT: { providerRefundRef: said.ref } }, select: { id: true, providerRefundRef: true } });
    const refreshed: Array<{ id: string; event: RefundEvent; failureCode?: string }> = [];
    for (const o of open) {
      const r = await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrieveRefund(ctx, { ref: o.providerRefundRef! }));
      if (r) refreshed.push({ id: o.id, event: refundEventOf(r.status), failureCode: r.failureCode });
    }

    return runTransaction(this.prisma, async (tx) => {
      const b = await readBookingForPayments(tx, { id: match.bookingId }, true);
      if (!b) throw notFound();
      const p = await lockPayment(tx, b, match.id);
      if (!p) throw notFound();
      const current = await tx.webhookEvent.findUniqueOrThrow({ where: { id: ev.id }, select: { status: true } });
      if (current.status !== 'received' && current.status !== 'failed') return 'skipped' as const;
      const [owner] = await tx.$queryRaw<Array<{ erased: boolean }>>`SELECT ("anonymisedAt" IS NOT NULL) AS erased FROM customers WHERE id = ${b.customerId}::uuid`;
      await tx.webhookEvent.update({ where: { id: ev.id }, data: { bookingId: b.id, paymentId: p.id, ...(owner?.erased ? { rawBody: null } : {}) } });
      if ((await this.refundSeen(tx, accountId, said.ref, said.ourRefundId)) !== seen) return 'changed' as const;
      // The payment first (plan 0.1, P7): a refund of money we have not seen arrive catches the payment up.
      const caught = await this.catchUp(tx, b, p, remotePayment);
      if (caught === 'reference_mismatch') return this.ignoreIn(tx, ev.id, 'amount_or_currency_mismatch');
      if (caught === 'other_currency') {
        // Task 22.2: money the gateway took in another currency, given back at the gateway in one part or several.
        const code = await this.mismatch.returnedByGateway(tx, b, p, remote);
        if (code === 'other_currency_refund_pending') return this.ignoreIn(tx, ev.id, code);
        return code ? this.refusedRefund(tx, ev.id, b.reference, p.id, code) : this.doneIn(tx, ev.id);
      }
      if (p.status !== 'succeeded') return this.refusedRefund(tx, ev.id, b.reference, p.id, 'refund_of_uncollected_payment');
      // The refunded object must be this payment's own (as for payment events): another session carrying our id is not it.
      if (p.providerPaymentRef !== remotePayment.ref) {
        await this.attempts.mismatchTask(tx, p, b.reference);
        return this.ignoreIn(tx, ev.id, 'reference_mismatch');
      }
      for (const f of refreshed) {
        const r = await lockRefund(tx, p, f.id);
        if (r) await this.refunds.apply(tx, b, p, r, f.event, { source: 'webhook', failureCode: f.failureCode });
      }
      if (remote.amount.currency !== p.currency) return this.refusedRefund(tx, ev.id, b.reference, p.id, 'refund_currency_mismatch');
      // An event about another amount than the gateway holds for that refund: nothing is taken from it, and staff look.
      if (said.amount.currency !== remote.amount.currency || said.amount.amountMinor !== remote.amount.amountMinor) {
        const code = said.amount.currency !== p.currency ? 'refund_currency_mismatch' : said.amount.amountMinor > p.amountMinor ? 'refund_over_payment' : 'refund_amount_mismatch';
        return this.refusedRefund(tx, ev.id, b.reference, p.id, code);
      }

      const byOurs = remote.ourRefundId && UUID.test(remote.ourRefundId)
        ? await tx.refund.findFirst({ where: { id: remote.ourRefundId, providerAccountId: accountId }, select: { id: true } })
        : null;
      const known = byOurs ?? await tx.refund.findFirst({ where: { providerAccountId: accountId, providerRefundRef: remote.ref }, select: { id: true } });
      if (known) {
        const r = await lockRefund(tx, p, known.id);
        if (!r) throw notFound();
        if (r.amountMinor !== remote.amount.amountMinor) return this.refusedRefund(tx, ev.id, b.reference, p.id, 'refund_amount_mismatch');
        // An app refund matched by our id before the gateway answered us (task 4.5): its reference is filled in now.
        if (r.providerRefundRef !== null && r.providerRefundRef !== remote.ref) return this.refusedRefund(tx, ev.id, b.reference, p.id, 'refund_reference_mismatch');
        // Review of the code, H1: the gateway made an app refund we had failed: recorded, and Oscar checks it.
        if (await this.refunds.gatewayMovedFailedRefund(tx, b, p, r, remote, 'webhook')) return this.processedIn(tx, ev.id, r.id);
        if (await this.refunds.undoneRefundWentOut(tx, b, r, remote.status)) return this.processedIn(tx, ev.id, r.id);
        await this.refunds.setReference(tx, r, remote.ref);
        const failedNow = remote.status === 'failed' || remote.status === 'cancelled';
        const event: RefundEvent = failedNow && r.status === 'succeeded' ? 'reversal_confirmed' : refundEventOf(remote.status);
        await this.refunds.apply(tx, b, p, r, event, { source: 'webhook', failureCode: remote.failureCode, providerRefundRef: remote.ref });
        return this.processedIn(tx, ev.id, r.id);
      }
      // A refund made on the gateway's dashboard. It may not take more than is left of the payment (plan 3.3, 3.3).
      if (remote.status === 'pending' || remote.status === 'succeeded') {
        const held = await tx.refund.aggregate({ where: { paymentId: p.id, status: { in: ['requested', 'pending', 'succeeded'] } }, _sum: { amountMinor: true } });
        if ((held._sum.amountMinor ?? 0n) + remote.amount.amountMinor > p.amountMinor) return this.refusedRefund(tx, ev.id, b.reference, p.id, 'refund_over_payment');
      }
      // Task 4.5 (P10): beyond what is left of the payment after its chargebacks, the gateway's refund is still recorded
      // (the money did go); the excess is a receivable and Oscar gets a task.
      let overCap = false;
      if (remote.status === 'pending' || remote.status === 'succeeded') {
        const [x] = await tx.$queryRaw<Array<{ refunds: bigint; withdrawn: bigint }>>`
          SELECT COALESCE((SELECT sum("amountMinor") FROM refunds WHERE "paymentId" = ${p.id}::uuid AND status IN ('requested', 'pending', 'succeeded')), 0)::bigint AS refunds,
                 COALESCE((SELECT sum("amountMinor") FROM disputes WHERE "paymentId" = ${p.id}::uuid AND "fundsWithdrawnAt" IS NOT NULL AND "fundsReinstatedAt" IS NULL), 0)::bigint AS withdrawn`;
        overCap = x!.refunds + x!.withdrawn + remote.amount.amountMinor > p.amountMinor;
        // Re-review, 2: a refund from the app still in flight elsewhere on the booking may now pay twice: Oscar checks.
        const [inflight] = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM refunds WHERE "bookingId" = ${b.id}::uuid AND mode = ${p.mode}::"PaymentMode" AND origin = 'app'
            AND (status IN ('requested', 'pending') OR (status = 'failed' AND "failureCode" = 'late_pending_at_gateway'))`;
        if ((inflight?.n ?? 0n) > 0n) overCap = true;
      }
      const r = await this.refunds.createExternal(tx, b, p, remote);
      if (overCap) {
        await this.tasks.createSystemIn(tx, {
          title: `Refund at the payment gateway beyond what was left on booking ${b.reference}`,
          description: 'A refund made at the payment gateway, added to the chargebacks of this payment, is more than the payment. It is recorded; the difference is owed by the customer. Check the booking and the gateway.',
          entityType: 'Refund', entityId: r.id, sourceRef: `payments:refund_over_cap:${r.id}`,
        });
      }
      return this.processedIn(tx, ev.id, r.id);
    }, PAYMENT_TX_OPTIONS);
  }

  /**
   * A dispute event (task 4.5, plan section 5.3). Outside any transaction, through the account that received it: the
   * payment disputed and the dispute as the gateway sees it now (its word wins over the event's). Then booking, all its
   * payments and the dispute are locked, in that order.
   */
  private async processDispute(ev: { id: string; providerAccountId: string }, said: ProviderDispute): Promise<ProcessOutcome> {
    const accountId = ev.providerAccountId;
    const found = await resolveGatewayPayment(this.prisma, accountId, said.paymentRef, (fn) => this.gateway.call(accountId, 'retrieve', fn));
    const current = await this.gateway.call(accountId, 'retrieve', async (provider, ctx) => (provider.retrieveDispute ? provider.retrieveDispute(ctx, said.ref) : null));
    if (!current) throw new AppError('dispute_not_confirmed_by_gateway', 'The gateway does not confirm this dispute');
    if (!found || current.paymentRef !== said.paymentRef) return this.unknownPayment(ev.id);
    const { match, remote: remotePayment } = found;
    return runTransaction(this.prisma, async (tx) => {
      const b = await readBookingForPayments(tx, { id: match.bookingId }, true);
      if (!b) throw notFound();
      await tx.$queryRaw`SELECT id FROM payments WHERE "bookingId" = ${b.id}::uuid ORDER BY id FOR UPDATE`;
      const p = await lockPayment(tx, b, match.id);
      if (!p) throw notFound();
      const status = await tx.webhookEvent.findUniqueOrThrow({ where: { id: ev.id }, select: { status: true } });
      if (status.status !== 'received' && status.status !== 'failed') return 'skipped' as const;
      const [owner] = await tx.$queryRaw<Array<{ erased: boolean }>>`SELECT ("anonymisedAt" IS NOT NULL) AS erased FROM customers WHERE id = ${b.customerId}::uuid`;
      await tx.webhookEvent.update({ where: { id: ev.id }, data: { bookingId: b.id, paymentId: p.id, ...(owner?.erased ? { rawBody: null } : {}) } });
      // The payment first (plan 0.1, P7): a dispute of money we have not seen arrive catches the payment up.
      const caught = await this.catchUp(tx, b, p, remotePayment);
      if (caught === 'reference_mismatch') return this.ignoreIn(tx, ev.id, 'amount_or_currency_mismatch');
      if (caught === 'other_currency') {
        // Task 22.2: the bank took, or gave back, money that came in another currency: posted on what is on hold.
        const code = await this.mismatch.disputedByGateway(tx, b, p, current);
        return code ? this.refusedDispute(tx, ev.id, b.reference, p.id, code) : this.doneIn(tx, ev.id);
      }
      if (p.status !== 'succeeded' || p.providerPaymentRef !== remotePayment.ref) return this.refusedDispute(tx, ev.id, b.reference, p.id, 'dispute_of_uncollected_payment');
      const out = await this.disputes.applyRemote(tx, b, p, accountId, current, ev.id);
      if (out.kind === 'refused') return this.refusedDispute(tx, ev.id, b.reference, p.id, out.code);
      await tx.webhookEvent.update({ where: { id: ev.id }, data: { disputeId: out.disputeId, status: 'processed', processedAt: new Date(), attempts: { increment: 1 }, errorCode: null } });
      await this.tasks.closeSystemIn(tx, `payments:webhook_failed:${ev.id}`);
      return 'processed' as const;
    }, PAYMENT_TX_OPTIONS);
  }

  private async refusedDispute(tx: Prisma.TransactionClient, eventId: string, reference: string, paymentId: string, code: string): Promise<'ignored'> {
    await this.tasks.createSystemIn(tx, {
      title: `Dispute at the payment gateway not recorded on booking ${reference}`,
      description: `The payment gateway reported a dispute that cannot be recorded as it is (${code}). Nothing was posted; check the gateway and the booking.`,
      entityType: 'Payment', entityId: paymentId, sourceRef: `payments:dispute_refused:${eventId}`,
    });
    return this.ignoreIn(tx, eventId, code);
  }

  private unknownPayment(eventId: string): Promise<ProcessOutcome> {
    return runTransaction(this.prisma, async (tx) => {
      await this.tasks.createSystemIn(tx, {
        title: 'Payment webhook for an unknown payment',
        description: 'A payment gateway sent an event for a payment this gateway account does not hold. Check at the gateway which booking and which of our gateway accounts the money belongs to: it may already be recorded through another account that shares the same gateway account. Do not record a payment by hand from this task.',
        entityType: 'WebhookEvent', entityId: eventId, sourceRef: `payments:unknown_event:${eventId}`,
      });
      return this.ignoreIn(tx, eventId, 'unknown_payment');
    });
  }

  /** A refund event that is not posted (plan 3.3, 3.3): visible with its code, and a task for Oscar. */
  private async refusedRefund(tx: Prisma.TransactionClient, eventId: string, reference: string, paymentId: string, code: string): Promise<'ignored'> {
    await this.tasks.createSystemIn(tx, {
      title: `Refund at the payment gateway not recorded on booking ${reference}`,
      description: `The payment gateway reported a refund that cannot be recorded as it is (${code}). Nothing was posted; check the gateway and the booking.`,
      entityType: 'Payment', entityId: paymentId, sourceRef: `payments:refund_refused:${eventId}`,
    });
    return this.ignoreIn(tx, eventId, code);
  }

  private async processedIn(tx: Prisma.TransactionClient, eventId: string, refundId: string): Promise<'processed'> {
    await tx.webhookEvent.update({ where: { id: eventId }, data: { refundId, status: 'processed', processedAt: new Date(), attempts: { increment: 1 }, errorCode: null } });
    await this.tasks.closeSystemIn(tx, `payments:webhook_failed:${eventId}`);
    return 'processed';
  }

  /** The event went through; a task opened while it kept failing is closed (review round 2, point 3a). */
  private async doneIn(tx: Prisma.TransactionClient, eventId: string): Promise<'processed'> {
    await tx.webhookEvent.update({ where: { id: eventId }, data: { status: 'processed', processedAt: new Date(), attempts: { increment: 1 }, errorCode: null } });
    await this.tasks.closeSystemIn(tx, `payments:webhook_failed:${eventId}`);
    return 'processed';
  }

  private ignore(id: string, code: string): Promise<ProcessOutcome> {
    return this.prisma.$transaction((tx) => this.ignoreIn(tx, id, code));
  }

  private async ignoreIn(tx: Prisma.TransactionClient, id: string, code: string): Promise<'ignored'> {
    await tx.webhookEvent.update({ where: { id }, data: { status: 'ignored', processedAt: new Date(), attempts: { increment: 1 }, errorCode: code } });
    await this.tasks.closeSystemIn(tx, `payments:webhook_failed:${id}`);
    return 'ignored';
  }
}
