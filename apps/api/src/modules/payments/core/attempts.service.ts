import { Inject, Injectable } from '@nestjs/common';
import { SIMULATOR_EMBEDDED_FRAME_PATH } from '@mt/shared';
import type { AccountPaymentRecord, EmbeddedComponent, EmbeddedPaymentView, PaymentAttemptView, PaymentInProgressReason, PaymentMethod, PaymentNextAction, PaymentPlanView, PaymentPresentation, StartPayment } from '@mt/shared';
import type { Prisma } from '../../../generated/prisma/client';
import { AuditService } from '../../../platform/audit/audit.service';
import type { AuditActor } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import type { AppConfig } from '../../../platform/config/config';
import { bossDb } from '../../../platform/database/boss-db';
import { APP_CONFIG, PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import { OutboxService } from '../../../platform/events/outbox.service';
import { ApiError, conflict, notFound, unprocessable } from '../../../platform/http/api-error';
import { IdempotencyInProgressError, IdempotencyKeyReuseError, IdempotencyService } from '../../../platform/idempotency/idempotency.service';
import { JobsService } from '../../../platform/jobs/jobs.service';
import { QUEUES } from '../../../platform/jobs/queues';
import { SettingsService } from '../../../platform/flags/flags.service';
import { BookingInstantApproval, lockPaymentsOpen, readBookingForPayments } from '../../bookings';
import { EDITION_CLOSED, editionClosed } from '../../catalogue';
import type { BookingForPayments, LockedBooking } from '../../bookings';
import { LIVE_STATUSES, LockedPayment, PAYMENT_EVENTS, PaymentStateMachine, lockPayment } from './attempt-state';
import { ACCOUNT_PUBLIC_SELECT, ProviderGateway, embeddedKeyReady } from './gateway';
import { allocate } from './allocation';
import { moneyOnHold, payable, netCollectedSource } from './payable';
import type { ProviderPayment } from './provider';
import { BROWSER_CLIENT_SECRET, ProviderError } from './provider';
import { CoverageFailedError } from './coverage.service';
import { PaymentRouting } from './routing';
import { embedsMethod } from './registry';
import { TermsService } from './terms.service';
import { MANUAL_KEY } from '../adapters/manual/manual';
import { ManualMethodsService, isManualMethod } from './manual-methods.service';
import { PAYABLE_STATES, PAYMENT_TX_OPTIONS } from './payable-states';
import { PAYMENT_SETTINGS } from './settings';
import { mismatchTaskRef, paymentBlock, paymentBlocked } from './refunds.service';
import { PaymentMismatchService, amountDiffers } from './payment-mismatch.service';
import { planItems } from './schedule';

type Tx = Prisma.TransactionClient;

/** What the plan view reads of the booking's live attempt. */
const LIVE_VIEW_SELECT = {
  status: true, method: true, amountMinor: true, currency: true, adapterKey: true, presentation: true, paymentLinkId: true, providerAccountId: true, pendingExpiresAt: true,
} as const satisfies Prisma.PaymentSelect;
type LiveRow = Prisma.PaymentGetPayload<{ select: typeof LIVE_VIEW_SELECT }>;

export { PAYABLE_STATES, PAYMENT_TX_OPTIONS };

const ENDED_WITHOUT_MONEY: readonly string[] = ['failed', 'cancelled', 'expired'];

/** The outcome of replacing a live attempt (plan 3.2, section 4). */
export type ReplaceOutcome = 'replaced' | 'recorded' | 'unresolved';

/**
 * Transaction A found a live attempt the customer asked to replace; nothing was written. Task 20.4 (plan 20.4, sections
 * 2.2 and 2.3): `maybeHosted`, the same payment asked for on the gateway's page, where its object may already be; `refusal`,
 * why the new payment could not be made now (no account takes the method, or a booking request has no time left for a new
 * attempt), so nothing alive is closed for a payment that cannot follow; null when it can.
 */
class ReplacementNeeded extends Error {
  constructor(readonly paymentId: string, readonly collectedMinor: bigint, readonly maybeHosted: boolean, readonly refusal: ApiError | null) {
    super('replacement needed');
  }
}

/**
 * Task 20.4 (plan 20.4, section 2.4): the booking's live payment stops a new one, and why, from a closed list the
 * customer's page has words for. Without a reason for a payment link and for the gateway wrapper's own refusals.
 */
const inProgress = (reason: PaymentInProgressReason | null, message: string) => conflict('payment_attempt_in_progress', message, reason ? { reason } : {});

/** A live attempt past its expiry and not swept yet: not resumable; why it still blocks (task 20.4). */
interface ExpiredLive { expiredLive: string; reason: PaymentInProgressReason }

/** The idempotency record's answer when a replacement revealed money already in. */
const ALREADY_RECORDED = 'PaymentAlreadyRecorded';

/** Task 20.1: the booking has no live attempt to mount (none, ended or past its expiry); nothing secret is said. */
const notOpen = () => conflict('payment_not_open', 'This payment is no longer open. Check your booking for where it stands.');

const alreadyRecorded = () => conflict('payment_already_recorded', 'A payment for this booking has just been recorded. Check the booking before paying again.');

const busy = () => conflict('busy_try_again', 'Many people are doing this at once. Try again.');

function mapLoadError(err: unknown): unknown {
  if (err instanceof Error && !(err instanceof ApiError) && /P2024|P2028|Transaction already closed|Unable to start a transaction in the given time/.test(err.message)) return busy();
  return err;
}

/**
 * Task 20.1: what drive() found the customer must do next. `embedded` carries the gateway's browser secret: it goes only to
 * the read route of the booking's owner (mounted there), never into the start answer, a record, an audit row or a log.
 */
export type DriveAction = { type: 'redirect'; url: string } | { type: 'embedded'; component: EmbeddedComponent; clientSecret: string };

/** Task 20.1: a browser secret we pass on (a gateway's client secret, opaque; the simulator's checkout token). */
const CLIENT_SECRET = BROWSER_CLIENT_SECRET;
/** The simulator's token is a piece of our own frame's address, so it keeps the strict shape its page checks too. */
const SIMULATOR_TOKEN = /^[A-Za-z0-9_-]{16,512}$/;

/**
 * Task 20.1 (plan 20.1, section 2, review change 4): the canonical idempotency body of a checkout start. `presentation`
 * is written only when it is not the default, so a request without it and one with `redirect` are the same request, and
 * records made before task 20.1 still match a retry.
 */
export function canonicalStartBody(body: StartPayment): StartPayment {
  const { presentation, ...rest } = body;
  return presentation === 'embedded' ? { ...rest, presentation } : rest;
}

const providerUnavailable = () => new ApiError(503, 'provider_unavailable', 'The payment service is not answering. Try again in a moment.', { 'Retry-After': '30' });

/**
 * Payment attempts (plan 3.1, section 5): created or resumed in transaction A with the booking locked, then the
 * gateway is called outside any transaction with our idempotency key, then transaction B records what it said, with
 * the booking and the payment locked in that order.
 */
@Injectable()
export class PaymentAttemptsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentRouting) private readonly routing: PaymentRouting,
    @Inject(PaymentStateMachine) private readonly machine: PaymentStateMachine,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(TermsService) private readonly terms: TermsService,
    @Inject(ManualMethodsService) private readonly manual: ManualMethodsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(BookingInstantApproval) private readonly instant: BookingInstantApproval,
    @Inject(PaymentMismatchService) private readonly mismatch: PaymentMismatchService,
  ) {}

  // ---- Customer: the plan ----

  async planView(reference: string): Promise<PaymentPlanView> {
    const b = await readBookingForPayments(this.prisma, { reference });
    if (!b) throw notFound();
    if (b.status === 'requested' && b.instantBooking) {
      const view = await this.instantPlanView(b);
      if (view) return view;
    }
    const items = await this.prisma.paymentScheduleItem.findMany({ where: { bookingId: b.id, state: 'active' }, orderBy: { sequence: 'asc' }, select: { kind: true, sequence: true, amountMinor: true, dueDate: true } });
    const collected = await netCollectedSource.collected(this.prisma, b.id, this.gateway.mode);
    const p = payable(items, collected);
    const split = allocate(items, collected);
    const paid = new Map(split.items.map((i) => [i.sequence, i.paidMinor]));
    // At the amount of the next item (plan 4.2, 2.1): a larger `upToSequence` may still find no method (limits).
    const methods = await this.routing.methods(this.prisma, { currency: b.currency, country: b.residenceCountry, amountMinor: p.next?.amountMinor ?? null });
    const live = await this.prisma.payment.findUnique({ where: { liveBookingId: b.id }, select: LIVE_VIEW_SELECT });
    const intent = await this.prisma.payment.findFirst({ where: { bookingId: b.id, origin: 'manual_intent', status: 'created' }, select: { method: true, amountMinor: true, currency: true, pendingExpiresAt: true } });
    // Task 21.4: no bank details to pay into for an edition that closed.
    // Task 22.2: nor while a payment of theirs is being checked: nothing asks them to pay again.
    const blocked = await paymentBlock(this.prisma, b.id, this.gateway.mode);
    const manualIntent = intent && !b.paymentsClosed && blocked !== 'payment_being_checked' ? await this.manual.instructionsFor(this.prisma, { method: intent.method, amountMinor: intent.amountMinor, currency: intent.currency, reference: b.reference, expiresAt: intent.pendingExpiresAt }) : null;
    // Task 20.fix-2: a booking under review takes no payment (transaction A refuses it), so the plan does not offer one.
    const resumable = !blocked && !b.paymentsClosed && live !== null && p.next !== null && (await this.resumable(live, p.next.amountMinor));
    // Money of theirs we are checking is what they have to know first, whatever else keeps the booking from being paid.
    const reason = blocked === 'payment_being_checked' ? blocked : b.status === 'balance_paid' ? 'nothing_to_pay' : !PAYABLE_STATES.includes(b.status) ? 'booking_not_payable'
      // Task 21.4: its race was called off, or it finished before the deposit was paid.
      : b.paymentsClosed ? EDITION_CLOSED
      : b.status === 'approved' && b.approvalExpiresAt && b.approvalExpiresAt.getTime() <= Date.now() ? 'approval_expired'
        : !p.next ? 'nothing_to_pay'
          : blocked ? blocked
          // Task 20.4 (plan 20.4, section 2.5): a payment already waiting can be finished whatever the rules or the
          // gateway's health say now, so the customer is never shut out of it.
          // Task 20.fix-2: one on its way is waited for; "no method" would hide that there is a payment at all.
          : methods.length === 0 && !resumable && live?.status !== 'pending' ? 'no_payment_method_available' : undefined;
    return {
      reference: b.reference, currency: b.currency, payable: reason === undefined, ...(reason ? { notPayableReason: reason } : {}),
      items: items.map((i) => ({ kind: i.kind, sequence: i.sequence, amountMinor: i.amountMinor.toString(), dueDate: i.dueDate.toISOString().slice(0, 10), paidMinor: (paid.get(i.sequence) ?? 0n).toString() })),
      collectedMinor: p.collectedMinor.toString(), outstandingMinor: p.outstandingMinor.toString(), overpaidMinor: split.overpaidMinor.toString(),
      // The deposit date is a Brisbane day, but the approval ends at this instant (plan 3.2, section 11, point 2).
      depositDueBy: b.status === 'approved' && b.approvalExpiresAt ? b.approvalExpiresAt.toISOString() : null,
      nextPayable: p.next ? { sequence: p.next.sequence, amountMinor: p.next.amountMinor.toString() } : null,
      methods,
      liveAttempt: live ? this.liveView(live, resumable) : null,
      manualIntent,
    };
  }

  /**
   * Task 10.4 (plan 10.4, section 5.2): a booking request that a payment the gateway confirms would confirm on its own.
   * The items are the plan approval would make, from the snapshot, computed here; the methods only those that can
   * confirm it. Null when the request cannot be paid now (it then reads as before: not payable, no items).
   */
  private async instantPlanView(b: BookingForPayments): Promise<PaymentPlanView | null> {
    const db = this.prisma as unknown as Tx;
    const minutes = await this.settings.get(PAYMENT_SETTINGS.attemptExpiryMinutes.key, PAYMENT_SETTINGS.attemptExpiryMinutes.fallback);
    const live = await this.prisma.payment.findUnique({ where: { liveBookingId: b.id }, select: LIVE_VIEW_SELECT });
    // With an attempt live, the plan stays visible (it may be resumed) whatever time is left.
    const preview = await this.instantItems(db, b, false, live ? 0 : minutes);
    if (!preview) return null;
    const { items } = preview;
    const collected = await netCollectedSource.collected(this.prisma, b.id, this.gateway.mode);
    const p = payable(items, collected);
    const methods = await this.routing.methods(this.prisma, { currency: b.currency, country: b.residenceCountry, amountMinor: p.next?.amountMinor ?? null, instantOnly: true });
    if (!p.next || (methods.length === 0 && !live)) return null;
    const blocked = await paymentBlock(this.prisma, b.id, this.gateway.mode);
    const split = allocate(items, collected);
    const paid = new Map(split.items.map((i) => [i.sequence, i.paidMinor]));
    return {
      reference: b.reference, currency: b.currency, payable: !blocked, ...(blocked ? { notPayableReason: blocked } : {}), instant: true,
      items: items.map((i) => ({ kind: i.kind, sequence: i.sequence, amountMinor: i.amountMinor.toString(), dueDate: i.dueDate, paidMinor: (paid.get(i.sequence) ?? 0n).toString() })),
      collectedMinor: p.collectedMinor.toString(), outstandingMinor: p.outstandingMinor.toString(), overpaidMinor: split.overpaidMinor.toString(),
      depositDueBy: null, nextPayable: { sequence: p.next.sequence, amountMinor: p.next.amountMinor.toString() }, methods,
      liveAttempt: live ? this.liveView(live, !blocked && (await this.resumable(live, p.next.amountMinor))) : null,
      manualIntent: null,
    };
  }

  /**
   * The plan an instant approval would make now (plan 10.4, section 3.1), or null when the request cannot be confirmed
   * on its own; `strict` throws 409 instant_booking_unavailable with the reason instead. With `share`, the caller holds
   * the booking's lock and the package is shared (transaction A).
   */
  private async instantItems(db: Tx, b: BookingForPayments, strict: boolean, attemptMinutes: number): Promise<{ items: Array<{ kind: 'deposit' | 'balance' | 'instalment' | 'adjustment' | 'penalty'; sequence: number; amountMinor: bigint; dueDate: string }> } | null> {
    const check = await this.instant.check(db, b.id, strict);
    // A new attempt must end before the request stops holding its stock: otherwise the money could arrive for places
    // already released (plan 10.4, section 7).
    const reason = check.reason ?? (check.requestExpiresAt.getTime() <= check.at.getTime() + attemptMinutes * 60_000 ? 'request_expired' : null);
    if (reason) {
      if (strict) throw conflict('instant_booking_unavailable', 'This booking cannot be confirmed straight away. We will review your request.', { reason });
      return null;
    }
    const hours = await this.instant.approvalHours(db);
    return { items: planItems({ totalMinor: b.totalMinor, depositMinor: b.depositMinor, balanceDueDate: b.balanceDueDate, approvalExpiresAt: new Date(check.at.getTime() + hours * 3_600_000) }) };
  }

  /**
   * The payments a customer sees in their account (task 5.1): the attempts of the booking that succeeded in this
   * environment's mode, oldest first. A record of money received, not a receipt: no ids, references or failure codes.
   */
  async paymentRecords(reference: string): Promise<AccountPaymentRecord[]> {
    const rows = await this.prisma.payment.findMany({
      where: { booking: { reference }, mode: this.gateway.mode, status: 'succeeded' }, orderBy: [{ succeededAt: 'asc' }, { attemptNumber: 'asc' }],
      select: { succeededAt: true, amountMinor: true, currency: true, method: true },
    });
    return rows.map((r) => ({ succeededAt: r.succeededAt!.toISOString(), amountMinor: r.amountMinor.toString(), currency: r.currency, method: r.method as PaymentMethod }));
  }

  // ---- Customer: start (or resume) a payment ----

  async start(user: { id: string }, reference: string, body: StartPayment, key: string, actor: AuditActor): Promise<PaymentAttemptView> {
    const booking = await readBookingForPayments(this.prisma, { reference });
    if (!booking) throw notFound();
    // The route of the record carries the booking id, so one key on two bookings is two records (plan 3.1, 14.4).
    // Task 20.1: the record keeps the canonical body; a transfer never reaches a gateway, so it never asks to be embedded.
    const { presentation, ...rest } = body;
    const asked: StartPayment = isManualMethod(body.method) || presentation !== 'embedded' ? rest : body;
    return this.startWith(booking, { actorType: 'customer', actorId: user.id, route: `POST /booking-requests/${booking.id}/payments` }, canonicalStartBody(body), asked, key, actor, null);
  }

  /**
   * A payment through a payment link (task 5.1, plan section 5). The link's holder has no session: the idempotency
   * record belongs to the token (its hash) and the link, the amount is the plan's up to the link's target item, and the
   * terms must already have been accepted by the signed-in customer. Nothing here accepts terms or replaces an attempt.
   */
  async startViaLink(link: { id: string; bookingId: string; tokenHash: string; targetSequence: number }, method: StartPayment['method'], key: string): Promise<PaymentAttemptView> {
    // A bank transfer needs the customer's own session (the instructions carry the business's bank details and the reference).
    if (isManualMethod(method)) throw conflict('no_payment_method_available', 'This payment method is not available for this booking right now');
    const booking = await readBookingForPayments(this.prisma, { id: link.bookingId });
    if (!booking) throw notFound();
    const actor: AuditActor = { type: 'payment_link', id: link.id };
    return this.startWith(booking, { actorType: 'token', actorId: link.tokenHash, route: `POST /payment-links/${link.id}/payments` }, { method }, { method, upToSequence: link.targetSequence }, key, actor, link.id);
  }

  private async startWith(
    booking: BookingForPayments, record: { actorType: 'customer' | 'token'; actorId: string; route: string }, recordBody: object, body: StartPayment,
    key: string, actor: AuditActor, viaLink: string | null,
  ): Promise<PaymentAttemptView> {
    const outcome = await this.idempotency.run({ ...record, key, body: recordBody }, async () => {
      try {
        // The current booking terms must have been accepted (task 3.5). Inside the record, so a retry of a payment that
        // was already created replays it even if the terms changed since; a refusal deletes the record: nothing stored.
        // A booking that cannot take a payment at all keeps its own error (booking_not_payable and the like).
        if (!booking.paymentsClosed && (PAYABLE_STATES.includes(booking.status) || (booking.status === 'requested' && booking.instantBooking))) await this.terms.assertAccepted(booking.id);
        const paymentId = await this.createOrReplace(booking.id, body, actor, viaLink);
        return { status: 201, resourceType: 'Payment', resourceId: paymentId };
      } catch (err) {
        // Stored as this key's answer, so a retry with the same key and body never pays the next item (review, point 4).
        if (err instanceof ApiError && err.code === 'payment_already_recorded') return { status: 409, resourceType: ALREADY_RECORDED };
        throw err;
      }
    }).catch((err: unknown) => {
      if (err instanceof IdempotencyKeyReuseError) throw unprocessable('idempotency_key_reused', 'This Idempotency-Key was used with a different request body');
      if (err instanceof IdempotencyInProgressError) throw conflict('idempotency_in_progress', 'A request with this Idempotency-Key is still being processed');
      throw err;
    });
    if (outcome.result.resourceType === ALREADY_RECORDED) throw alreadyRecorded();
    const payment = await this.prisma.payment.findUnique({ where: { id: outcome.result.resourceId! }, select: { id: true, bookingId: true } });
    if (!payment || payment.bookingId !== booking.id) throw unprocessable('idempotency_key_reused', 'This Idempotency-Key was used with a different request');
    const action = await this.drive(payment.id);
    // Task 20.1: an embedded payment goes to our own page for its component; the secret stays out of this answer.
    const nextAction: PaymentNextAction | undefined = action?.type === 'embedded'
      ? { type: 'embedded', component: action.component, url: this.embeddedPageUrl(action.component, booking.reference) }
      : action;
    return this.attemptView(payment.id, nextAction);
  }

  /** Task 20.1: our page that mounts a component for a booking's attempt (built from WEB_ORIGIN and a fixed path). */
  embeddedPageUrl(component: EmbeddedComponent, reference: string): string {
    return `${this.config.WEB_ORIGIN}/pay/embedded/${component}/${encodeURIComponent(reference)}`;
  }

  /**
   * Task 20.1 (plan 20.1, section 2, review change 4): the presentation that counts for an adapter and method: what was
   * asked when the adapter embeds that method, `redirect` otherwise (for such an adapter both give the same object).
   * Resume compares this, so an adapter that cannot embed a method never refuses a request over the presentation.
   */
  effectivePresentation(adapterKey: string, method: string, asked: PaymentPresentation): PaymentPresentation {
    return asked === 'embedded' && embedsMethod(this.gateway.registry.get(adapterKey)?.manifest, method) ? 'embedded' : 'redirect';
  }

  /**
   * Task 20.1: the component of a live attempt that asked to be paid inside the site, or null (the plan view's routing
   * hint). It does not read the account's switch on purpose: what an attempt uses is decided by its gateway object, never
   * by the switch now (20.3 C3). An attempt that asked `embedded` on an account whose switch was off gets the page, and
   * the read answers 409 `payment_not_embedded` (no URL, no secret).
   */
  private embeddedComponentOf(live: { adapterKey: string; method: string; presentation: PaymentPresentation; paymentLinkId: string | null }): EmbeddedComponent | null {
    if (live.paymentLinkId !== null || this.effectivePresentation(live.adapterKey, live.method, live.presentation) !== 'embedded') return null;
    return this.gateway.registry.get(live.adapterKey)?.manifest.capabilities.embeddedCheckout?.component ?? null;
  }

  /**
   * Task 20.4 (plan 20.4, section 2.5): the component whose page would have paid this attempt, when checkout asked for the
   * gateway's own page instead (the fallback), or null. A routing hint, as `embeddedComponent`: never a secret.
   */
  private hostedComponentOf(live: LiveRow): EmbeddedComponent | null {
    const manifest = this.gateway.registry.get(live.adapterKey)?.manifest;
    if (live.paymentLinkId !== null || live.presentation !== 'redirect' || !embedsMethod(manifest, live.method)) return null;
    return manifest?.capabilities.embeddedCheckout?.component ?? null;
  }

  /** Task 20.4: whether checkout can carry on with this live attempt as it is (the rule of transaction A, read only). */
  private async resumable(live: LiveRow, dueMinor: bigint): Promise<boolean> {
    if (live.paymentLinkId !== null || live.status === 'pending' || live.amountMinor !== dueMinor || live.pendingExpiresAt.getTime() <= Date.now()) return false;
    return this.routing.canResumeOn(await this.prisma.providerAccount.findUnique({ where: { id: live.providerAccountId }, select: ACCOUNT_PUBLIC_SELECT }));
  }

  private liveView(live: LiveRow, resumable: boolean): NonNullable<PaymentPlanView['liveAttempt']> {
    return {
      status: live.status, method: live.method as PaymentMethod, amountMinor: live.amountMinor.toString(), currency: live.currency,
      embeddedComponent: this.embeddedComponentOf(live), hostedComponent: this.hostedComponentOf(live), resumable,
    };
  }

  /**
   * Task 20.4 (plan 20.4, section 2.2): whether a live attempt's object is already on the gateway's own page. Found as
   * the cancellation finds it (by reference, or by our key when the answer of its creation was lost). It reads only, and
   * never through drive(), which refuses an embedded object it cannot show: the very case the fallback is for.
   */
  private async isHosted(paymentId: string): Promise<boolean> {
    const p = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { providerAccountId: true, providerPaymentRef: true, idempotencyKey: true, createdAt: true } });
    try {
      const remote = await this.gateway.call(p.providerAccountId, 'retrieve', (provider, ctx) =>
        provider.retrievePayment(ctx, p.providerPaymentRef ? { ref: p.providerPaymentRef } : { idempotencyKey: p.idempotencyKey, createdAt: p.createdAt }));
      return remote?.status === 'requires_action' && remote.nextAction?.type === 'redirect';
    } catch (err) {
      throw this.forCustomer(err);
    }
  }

  /** The sync service's replacement of a live attempt (registered by it: the two services need each other). */
  private replacer?: (paymentId: string) => Promise<ReplaceOutcome>;

  useReplacer(fn: (paymentId: string) => Promise<ReplaceOutcome>): void {
    this.replacer = fn;
  }

  /**
   * Transaction A, and with `replaceLiveAttempt` the replacement of P2 (plan 3.2, sections 4 and 11.1): the live attempt
   * is ended only once the gateway confirms its cancellation, and transaction A runs once more. If that showed money
   * came in, or anything was collected between the two, nothing new is created: the customer did not ask for that item.
   */
  async createOrReplace(bookingId: string, body: StartPayment, actor: AuditActor, viaLink: string | null = null): Promise<string> {
    try {
      return await this.createOrResume(bookingId, body, actor, undefined, viaLink);
    } catch (err) {
      if (!(err instanceof ReplacementNeeded)) throw err;
      if (!this.replacer) throw inProgress('waiting', 'A payment for this booking is already in progress');
      // Task 20.4: first, never cancel a hosted object to make the same one (criterion C9); then, never close a payment
      // for one that nothing could take.
      if (err.maybeHosted && (await this.isHosted(err.paymentId))) return err.paymentId;
      if (err.refusal) throw err.refusal;
      let outcome: ReplaceOutcome;
      try {
        outcome = await this.replacer(err.paymentId);
      } catch (e) {
        throw this.forCustomer(e);
      }
      if (outcome === 'recorded') throw alreadyRecorded();
      if (outcome !== 'replaced') {
        const now = await this.prisma.payment.findUniqueOrThrow({ where: { id: err.paymentId }, select: { status: true } });
        // Another request (a second tab) closed it first: it ended without money, so this one goes on as if it had.
        if (!ENDED_WITHOUT_MONEY.includes(now.status)) throw inProgress(now.status === 'pending' ? 'processing' : 'unconfirmed', 'A payment for this booking is still being processed. Try again shortly.');
      }
      return this.createOrResume(bookingId, body, actor, { expectCollected: err.collectedMinor }, viaLink);
    }
  }

  /** Transaction A (plan 3.1, section 5.1). Returns the id of a new or resumed live attempt. */
  async createOrResume(bookingId: string, body: StartPayment, actor: AuditActor, again?: { expectCollected: bigint }, viaLink: string | null = null): Promise<string> {
    // Task 20.1: what the customer asked for; a link always pays on the gateway's page (5.1 G2 is not reopened).
    const asked: PaymentPresentation = viaLink === null && body.presentation === 'embedded' ? 'embedded' : 'redirect';
    const expiryMinutes = await this.settings.get(PAYMENT_SETTINGS.attemptExpiryMinutes.key, PAYMENT_SETTINGS.attemptExpiryMinutes.fallback);
    let result: string | ExpiredLive;
    try {
      result = await runTransaction(this.prisma, async (tx): Promise<string | ExpiredLive> => {
        const b = await readBookingForPayments(tx, { id: bookingId }, true);
        if (!b) throw notFound();
        const [{ at }] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at` as [{ at: Date }];
        // Task 21.4: the edition, shared until this commits: no payment starts, or goes on, once it is called off.
        if ((PAYABLE_STATES.includes(b.status) || b.status === 'requested') && !(await lockPaymentsOpen(tx, b))) throw editionClosed();
        // Task 10.4: a booking request of an instant package takes a payment through a method that can confirm it on its
        // own; the booking does not change here (it is approved when the gateway confirms the money, plan 10.4, D1).
        const resumable = b.status === 'requested' && (await tx.payment.count({ where: { liveBookingId: b.id } })) > 0;
        const instant = b.status === 'requested' && b.instantBooking && !viaLink ? await this.instantItems(tx, b, true, resumable ? 0 : expiryMinutes) : null;
        if (!instant) this.assertPayable(b, at);
        // A booking under review after money went out takes no new payment until Oscar closes the task (plan 3.3, 12.3),
        // nor does one whose money is on hold until staff decide (task 22.2).
        const blocked = await paymentBlock(tx, b.id, this.gateway.mode);
        if (blocked) throw paymentBlocked(blocked);
        // Through a link: the link must still be active and in date, checked with the booking locked (Booking → PaymentLink).
        // Its target must still be an active item of the plan, at the sequence the caller pays up to: a regenerated plan
        // (superseded items) makes the link not found (review round 1, point 2).
        if (viaLink) {
          const link = await tx.$queryRaw<Array<{ ok: boolean }>>`
            SELECT (l.status = 'active' AND l."expiresAt" > ${at} AND i.state = 'active' AND i.sequence = ${body.upToSequence ?? -1}) AS ok
            FROM payment_links l JOIN payment_schedule_items i ON i.id = l."targetScheduleItemId" AND i."bookingId" = l."bookingId"
            WHERE l.id = ${viaLink}::uuid AND l."bookingId" = ${b.id}::uuid FOR UPDATE OF l`;
          if (!link[0]?.ok) throw notFound('payment_link_not_found', 'This payment link is not valid');
        }
        const items: Array<{ id: string | null; sequence: number; amountMinor: bigint }> = instant
          ? instant.items.map((i) => ({ id: null, sequence: i.sequence, amountMinor: i.amountMinor }))
          : await tx.paymentScheduleItem.findMany({ where: { bookingId: b.id, state: 'active' }, select: { id: true, sequence: true, amountMinor: true } });
        if (body.upToSequence !== undefined && !items.some((i) => i.sequence === body.upToSequence)) throw unprocessable('unknown_plan_item', 'There is no such item in the payment plan');
        const collected = await netCollectedSource.collected(tx, b.id, this.gateway.mode);
        if (again && collected !== again.expectCollected) throw alreadyRecorded();
        const due = payable(items, collected, body.upToSequence).next;
        if (!due) throw conflict('nothing_to_pay', 'There is nothing to pay on this booking right now');

        const live = await tx.$queryRaw<Array<{ id: string; status: string; method: string; amountMinor: bigint; pendingExpiresAt: Date; providerAccountId: string; providerPaymentRef: string | null; paymentLinkId: string | null; adapterKey: string; presentation: PaymentPresentation }>>`
          SELECT id::text AS id, status::text AS status, method::text AS method, "amountMinor", "pendingExpiresAt", "providerAccountId"::text AS "providerAccountId", "providerPaymentRef",
                 "paymentLinkId"::text AS "paymentLinkId", "adapterKey", presentation::text AS presentation
          FROM payments WHERE "liveBookingId" = ${b.id}::uuid FOR UPDATE`;
        const current = live[0];
        if (current) {
          // Past its expiry but not swept yet: not resumable; its sweep is queued after this transaction (plan 3.1, 14.9).
          if (current.pendingExpiresAt.getTime() <= at.getTime()) {
            // One the gateway never confirmed it holds takes a while to end, or never does on its own (plan 20.fix-2,
            // section 4): never "in a moment", and never "try the same payment again", which would be refused too.
            return { expiredLive: current.id, reason: current.status === 'pending' ? 'processing' : current.providerPaymentRef === null ? 'unconfirmed_expired' : 'closing' };
          }
          // Resumed only with the same account (still able to take charges), method and amount (plan 3.1, 5.1). Whatever
          // the routing rules or the gateway's health say now: a retry keeps its key on its account (plan 4.2, 4.3).
          const currentAccount = await tx.providerAccount.findUnique({ where: { id: current.providerAccountId }, select: ACCOUNT_PUBLIC_SELECT });
          const sameAccount = this.routing.canResumeOn(currentAccount);
          // Never across paths (task 5.1, review G2): checkout resumes only its own attempts and a link only the attempts it
          // started, so the return address and the holder always match the attempt.
          const samePath = (current.paymentLinkId ?? null) === viaLink;
          // Task 20.1 (review change 4): the same effective presentation, so an adapter that cannot embed this method
          // resumes whatever was asked, and an attempt stored before 20.1 (`redirect`) is resumed by an `embedded` request.
          // Task 20.4 (plan 20.4, section 2.1): `embedded` is a wish and `redirect` a demand. A payment that went to the
          // gateway's page (the fallback) is carried on there, never cancelled to go back to the form that failed.
          const had = this.effectivePresentation(current.adapterKey, current.method, current.presentation);
          const samePresentation = had === 'redirect' || had === this.effectivePresentation(current.adapterKey, body.method, asked);
          const samePayment = samePath && current.status !== 'pending' && sameAccount && current.method === body.method && current.amountMinor === due.amountMinor;
          if (samePayment && samePresentation) return current.id;
          // P2: replaced only on request, never a pending debit, and once only (plan 3.2, section 4).
          if (body.replaceLiveAttempt && !again && current.status !== 'pending') {
            const served = await this.routing.methods(tx, { currency: b.currency, country: b.residenceCountry, amountMinor: due.amountMinor, instantOnly: instant !== null });
            // A request pays inside its own time: a payment already open may be finished, but a new one has to fit (10.4).
            const fits = instant === null || (await this.instantItems(tx, b, false, expiryMinutes)) !== null;
            const refusal = !fits ? conflict('instant_booking_unavailable', 'This booking cannot be confirmed straight away. We will review your request.', { reason: 'request_expired' })
              : served.includes(body.method) ? null : conflict('no_payment_method_available', 'This payment method is not available for this booking right now');
            throw new ReplacementNeeded(current.id, collected, samePayment, refusal);
          }
          throw inProgress(viaLink ? null : current.status === 'pending' ? 'processing' : 'waiting', 'A payment for this booking is already in progress');
        }

        // A new attempt: the rules choose its account for the server's due amount (plan 4.2, section 2); a half-open
        // account is taken only with its probe claimed in this transaction (plan 4.2, 15.2).
        const chosen = await this.routing.choose(tx, { method: body.method, currency: b.currency, country: b.residenceCountry, amountMinor: due.amountMinor, instantOnly: instant !== null });
        if (!chosen) throw conflict('no_payment_method_available', 'This payment method is not available for this booking right now');
        const account = chosen.account;
        const routed = { routingRuleId: chosen.choice.ruleId, ...(chosen.choice.backupFor ? { backupFor: chosen.choice.backupFor } : {}) };
        const target = items.find((i) => i.sequence === due.sequence)!;
        // A request to pay by transfer never reaches a gateway and never takes the live-attempt slot (task 3.4, plan section 2).
        const open = await tx.$queryRaw<Array<{ id: string; method: string; amountMinor: bigint; pendingExpiresAt: Date }>>`
          SELECT id::text AS id, method::text AS method, "amountMinor", "pendingExpiresAt" FROM payments
          WHERE "bookingId" = ${b.id}::uuid AND origin = 'manual_intent' AND status = 'created' FOR UPDATE`;
        const manualOpen = open[0];
        const wantsManual = account.adapterKey === MANUAL_KEY;
        if (manualOpen) {
          // Same request, still in date: resumed with its original expiry (P3). Anything else closes it (a new card attempt, another amount).
          if (wantsManual && manualOpen.method === body.method && manualOpen.amountMinor === due.amountMinor && manualOpen.pendingExpiresAt.getTime() > at.getTime()) return manualOpen.id;
          const lockedIntent = await lockPayment(tx, b, manualOpen.id);
          if (lockedIntent) await this.machine.apply(tx, b, lockedIntent, manualOpen.pendingExpiresAt.getTime() <= at.getTime() ? 'expire_confirmed' : 'cancelled', { source: 'api' });
        }
        const last = await tx.payment.aggregate({ where: { bookingId: b.id }, _max: { attemptNumber: true } });
        const n = (last._max.attemptNumber ?? 0) + 1;
        if (wantsManual && instant) throw conflict('no_payment_method_available', 'This payment method is not available for this booking right now');
        if (wantsManual) {
          const days = await this.settings.get(PAYMENT_SETTINGS.manualIntentExpiryDays.key, PAYMENT_SETTINGS.manualIntentExpiryDays.fallback);
          const lapse = at.getTime() + days * 86_400_000;
          const expiresAt = new Date(b.status === 'approved' && b.approvalExpiresAt ? Math.min(lapse, b.approvalExpiresAt.getTime()) : lapse);
          const intent = await tx.payment.create({
            data: {
              bookingId: b.id, currency: b.currency, origin: 'manual_intent', attemptNumber: n, targetScheduleItemId: target.id, payerCustomerId: b.customerId,
              providerAccountId: account.id, mode: account.mode, adapterKey: account.adapterKey, method: body.method, amountMinor: due.amountMinor,
              status: 'created', idempotencyKey: `booking:${b.id}:attempt:${n}`, pendingExpiresAt: expiresAt,
            },
            select: { id: true },
          });
          await this.audit.record(tx, {
            actor, action: 'payments.payment.created', entityType: 'Payment', entityId: intent.id, model: 'Payment',
            after: { status: 'created', method: body.method, amountMinor: due.amountMinor.toString(), currency: b.currency, attemptNumber: n },
            context: { bookingId: b.id, upToSequence: due.sequence, origin: 'manual_intent', ...routed },
          });
          return intent.id;
        }
        const created = await tx.payment.create({
          data: {
            bookingId: b.id, currency: b.currency, origin: 'collection', attemptNumber: n, targetScheduleItemId: target.id, instantRequest: instant !== null, payerCustomerId: b.customerId,
            providerAccountId: account.id, mode: account.mode, adapterKey: account.adapterKey, method: body.method, amountMinor: due.amountMinor,
            status: 'created', liveBookingId: b.id, idempotencyKey: `booking:${b.id}:attempt:${n}`, paymentLinkId: viaLink,
            pendingExpiresAt: new Date(at.getTime() + expiryMinutes * 60_000), presentation: asked,
          },
          select: { id: true },
        });
        await this.audit.record(tx, {
          actor, action: 'payments.payment.created', entityType: 'Payment', entityId: created.id, model: 'Payment',
          after: { status: 'created', method: body.method, amountMinor: due.amountMinor.toString(), currency: b.currency, attemptNumber: n, presentation: asked },
          context: { bookingId: b.id, upToSequence: due.sequence, ...routed, ...(instant ? { instantRequest: true } : {}) },
        });
        await this.outbox.publish(tx, { type: PAYMENT_EVENTS.created, aggregateType: 'Payment', aggregateId: created.id, aggregateVersion: 0, payload: { paymentId: created.id, bookingId: b.id }, actorType: actor.type, actorId: actor.id ?? undefined });
        return created.id;
      }, PAYMENT_TX_OPTIONS);
    } catch (err) {
      throw mapLoadError(err);
    }
    if (typeof result === 'string') return result;
    await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: result.expiredLive, action: 'expire' }, { singletonKey: `expire:${result.expiredLive}` });
    throw inProgress(viaLink ? null : result.reason, 'A payment for this booking is still being processed. Try again shortly.');
  }

  /** Back to the page of the path the attempt was started on: a link's holder may have no session (review G2). */
  returnUrlOf(p: { paymentLinkId: string | null; booking: { reference: string } }): string {
    return p.paymentLinkId ? `${this.config.WEB_ORIGIN}/pay/return` : `${this.config.WEB_ORIGIN}/payments/return?ref=${p.booking.reference}`;
  }

  assertPayable(b: BookingForPayments, at: Date, instantRequest = false): void {
    // Task 10.4: an instant request's attempt goes on while its booking is still a request.
    if (instantRequest && b.status === 'requested') {
      if (b.paymentsClosed) throw editionClosed();
      return;
    }
    // Paid in full (plan 0.1, 6.2: "409, nothing outstanding"): say so rather than "not payable".
    if (b.status === 'balance_paid') throw conflict('nothing_to_pay', 'There is nothing to pay on this booking right now');
    if (!PAYABLE_STATES.includes(b.status)) throw conflict('booking_not_payable', 'This booking cannot take a payment in its current state');
    // Task 21.4: every way to pay ends here or in transaction A.
    if (b.paymentsClosed) throw editionClosed();
    if (b.status === 'approved' && (!b.approvalExpiresAt || b.approvalExpiresAt.getTime() <= at.getTime())) throw conflict('approval_expired', 'The time to pay the deposit for this booking has run out');
  }

  /**
   * Calls the gateway for a live attempt (create with our key if it has no reference yet, otherwise retrieve) and
   * records the answer in transaction B. Returns the redirect only if the booking can still pay and the attempt is
   * still waiting for the customer (plan 3.1, 14.10).
   */
  async drive(paymentId: string): Promise<DriveAction | undefined> {
    const p = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { id: true, bookingId: true, origin: true, paymentLinkId: true, booking: { select: { reference: true } }, status: true, adapterKey: true, providerAccountId: true, providerPaymentRef: true, idempotencyKey: true, amountMinor: true, currency: true, method: true, createdAt: true, pendingExpiresAt: true, presentation: true, payerCustomer: { select: { countryOfResidence: true } } },
    });
    if (!LIVE_STATUSES.includes(p.status) || p.origin === 'manual_intent') return undefined;
    if (p.providerPaymentRef === null && p.pendingExpiresAt.getTime() <= Date.now()) return this.lookUpExpired(p);
    // Task 21.4: nowhere to pay is made or handed out for an edition that closed. A payment already made is still read
    // and recorded first: the money may be in.
    const closed = (await readBookingForPayments(this.prisma, { id: p.bookingId }))?.paymentsClosed === true;
    if (closed && p.providerPaymentRef === null) throw editionClosed();
    let remote: ProviderPayment | null;
    if (p.providerPaymentRef) {
      // The object exists at the gateway: an error reading it never ends the attempt (plan 3.1, 14.3; review G1).
      try {
        remote = await this.gateway.call(p.providerAccountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref: p.providerPaymentRef! }));
      } catch (err) {
        throw this.forCustomer(err);
      }
    } else {
      // Task 20.1: embedded only when asked, for a method the adapter embeds, on an account whose switch is on. The switch
      // is read now; what was used comes back in the object (a retry under the same key finds the first object).
      const account = await this.prisma.providerAccount.findUnique({ where: { id: p.providerAccountId }, select: { embeddedCheckout: true } });
      const presentation: PaymentPresentation = p.paymentLinkId === null && account?.embeddedCheckout === true ? this.effectivePresentation(p.adapterKey, p.method, p.presentation) : 'redirect';
      try {
        remote = await this.gateway.call(p.providerAccountId, 'create', (provider, ctx) => provider.createPayment(ctx, {
          amount: { amountMinor: p.amountMinor, currency: p.currency }, method: p.method, idempotencyKey: p.idempotencyKey,
          metadata: { paymentId: p.id, bookingId: p.bookingId }, returnUrl: this.returnUrlOf(p), customerCountry: p.payerCustomer.countryOfResidence,
          // Always the row's (plan 3.3, 12.5): every retry under this key sends the same parameters. Task 20.3: never an
          // embedded object without the browser key its component mounts with (plan 20.3, section 1, second lock).
          createdAt: p.createdAt, presentation: presentation === 'embedded' && embeddedKeyReady(provider.manifest, ctx) ? 'embedded' : 'redirect',
        }));
      } catch (err) {
        if (!(err instanceof ProviderError)) throw this.forCustomer(err);
        if (err.retryable) throw providerUnavailable();
        remote = await this.lookUpByKey(p.providerAccountId, p.idempotencyKey, p.createdAt);
        if (remote === null) {
          // The gateway refused and holds no object under our key: nothing can be charged; a new attempt may start.
          await this.record(p.id, null, 'api', err.code);
          return undefined;
        }
      }
    }
    if (!remote) return undefined;
    // Right after the create the object is new: nothing to finish, and no extra call may fail the checkout (review L2).
    if (p.providerPaymentRef) {
      try {
        remote = await this.completeIfDue(p.id, remote, 'api');
      } catch (err) {
        throw this.forCustomer(err);
      }
    }
    const ok = await this.record(p.id, remote, 'api');
    if (closed && remote.status === 'requires_action') throw editionClosed();
    const action = remote.nextAction;
    const manifest = this.gateway.registry.get(p.adapterKey)?.manifest;
    // Task 20.3 (plan 20.3, section 16, point 7): an attempt that asked to be embedded, for a method the adapter embeds,
    // whose object waits for the customer with no action at all (an embedded session without a usable client secret)
    // cannot be paid here: staff are told and the customer gets a 503, never a page with nothing to mount. A hosted object
    // found by key keeps its redirect (payment_not_embedded). The attempt's own expiry cancels the object later.
    if (ok && !action && remote.status === 'requires_action' && p.paymentLinkId === null && p.presentation === 'embedded' && embedsMethod(manifest, p.method)) {
      await this.prisma.$transaction((tx) => this.tasks.createSystemIn(tx, {
        title: 'A payment inside the site could not be shown to the customer',
        description: 'The payment gateway answered without what the payment page needs. The customer was asked to try again later; the attempt ends on its own when it expires. Check the account with the gateway.',
        entityType: 'Payment', entityId: p.id, sourceRef: `payments:embedded-unmountable:${p.id}`,
      }));
      throw providerUnavailable();
    }
    if (!ok || !action || !manifest) return undefined;
    if (action.type === 'embedded') {
      // Task 20.1: only for an attempt that asked for it, of the adapter's own component, with a secret of a sane shape.
      const declared = manifest.capabilities.embeddedCheckout;
      if (p.paymentLinkId !== null || p.presentation !== 'embedded' || !declared || action.component !== declared.component || !declared.methods.includes(p.method) || !CLIENT_SECRET.test(action.clientSecret)) return undefined;
      return { type: 'embedded', component: action.component, clientSecret: action.clientSecret };
    }
    const url = action.url;
    const origin = manifest.checkoutOrigin;
    if (!url || !origin || !url.startsWith(`${origin}/`)) return undefined;
    return { type: 'redirect', url };
  }

  /**
   * Task 20.fix-2 (plan 20.fix-2, section 4.2): a retry of a start whose attempt ran out of time without a reference. It
   * never makes an object at the gateway, so none is born after the time the closing rule counts from; one that is found
   * is recorded and closed, and its address is given to nobody.
   */
  private async lookUpExpired(p: { id: string; paymentLinkId: string | null; providerAccountId: string; idempotencyKey: string; createdAt: Date }): Promise<undefined> {
    const remote = await this.lookUpByKey(p.providerAccountId, p.idempotencyKey, p.createdAt);
    if (remote) await this.record(p.id, remote, 'api');
    const { status } = await this.prisma.payment.findUniqueOrThrow({ where: { id: p.id }, select: { status: true } });
    if (!LIVE_STATUSES.includes(status)) return undefined;
    await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: p.id, action: 'expire' }, { singletonKey: `expire:${p.id}` });
    throw inProgress(p.paymentLinkId ? null : status === 'pending' ? 'processing' : remote ? 'closing' : 'unconfirmed_expired', 'A payment for this booking is still being processed. Try again shortly.');
  }

  /**
   * Task 20.1 (plan 20.1, section 3): what the booking's own page needs to mount the gateway's component for the live
   * attempt, through drive() (it creates the object with the attempt's own key if it has none: idempotent). The mount is
   * given only while the attempt waits for the customer on an active account of a payable booking; anything else answers
   * without a secret. 404 for an attempt of another component, one that did not ask to be embedded or one started
   * through a payment link (there is no embedded page for links).
   */
  async embedded(reference: string, component: EmbeddedComponent): Promise<EmbeddedPaymentView> {
    const b = await readBookingForPayments(this.prisma, { reference });
    if (!b) throw notFound();
    const live = await this.prisma.payment.findUnique({
      where: { liveBookingId: b.id },
      select: { id: true, adapterKey: true, method: true, presentation: true, paymentLinkId: true, pendingExpiresAt: true, instantRequest: true },
    });
    if (!live) throw notOpen();
    if (this.embeddedComponentOf(live) !== component) throw notFound();
    const now = new Date();
    if (live.pendingExpiresAt.getTime() <= now.getTime()) {
      await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: live.id, action: 'expire' }, { singletonKey: `expire:${live.id}` });
      throw notOpen();
    }
    // Before any gateway call: an unpayable booking never gets a gateway object from a read.
    this.assertPayable(b, now, live.instantRequest);
    const blocked = await paymentBlock(this.prisma, b.id, this.gateway.mode);
    if (blocked) throw paymentBlocked(blocked);
    const action = await this.drive(live.id);
    // The object is on the gateway's own page (the switch was off when it was made): nothing to mount here.
    if (action?.type === 'redirect') throw conflict('payment_not_embedded', 'This payment continues on the payment provider\'s page. Go back to checkout.');
    const row = await this.prisma.payment.findUniqueOrThrow({ where: { id: live.id }, select: { status: true, amountMinor: true, currency: true, providerAccountId: true } });
    const mount = action?.type === 'embedded' && row.status === 'requires_action' ? await this.mountOf(action, row.providerAccountId) : undefined;
    return { status: row.status, amountMinor: row.amountMinor.toString(), currency: row.currency, component, ...(mount ? { mount } : {}) };
  }

  /** Task 20.1: what a component mounts. The simulator's frame is ours, served through the web origin's /api proxy. */
  private async mountOf(action: Extract<DriveAction, { type: 'embedded' }>, accountId: string): Promise<NonNullable<EmbeddedPaymentView['mount']>> {
    // Exhaustive by component (code review, point 3): a new component fails to compile here until it says how it is
    // mounted, so a gateway's client secret can never end up in a URL under /api by default.
    switch (action.component) {
      case 'simulator':
        if (!SIMULATOR_TOKEN.test(action.clientSecret)) throw providerUnavailable();
        return { component: 'simulator', frameUrl: `${new URL(this.config.WEB_ORIGIN).origin}${SIMULATOR_EMBEDDED_FRAME_PATH}${action.clientSecret}` };
      case 'stripe': {
        // Task 20.3 (plan 20.3, section 5): Stripe.js mounts with the session's client secret and the account's
        // publishable key, both only in this answer's body (no-store), never in a URL. Without the key (not reachable
        // through the switch, which needs it) the payment cannot be shown here: 409, no secret.
        const publishableKey = await this.gateway.exposedCredential(accountId, 'embedded_page');
        if (!publishableKey) throw conflict('embedded_component_unavailable', 'This payment cannot be shown on this page. Go back to checkout or contact us.');
        return { component: 'stripe', clientSecret: action.clientSecret, publishableKey };
      }
      default: {
        const unknown: never = action.component;
        throw new Error(`no mount for embedded component ${String(unknown)}`);
      }
    }
  }

  /**
   * Task 4.3 (plan 4.3, section 5.3): a payment the customer approved at the gateway but not finished there (PayPal's
   * capture) is finished only here, only while the attempt is live, the booking can pay and the account is active.
   * Called from sync, drive and expire; never from cancel, replace, orphan or refund paths. Returns the gateway's answer
   * after it, or `remote` unchanged when nothing is due.
   */
  async completeIfDue(paymentId: string, remote: ProviderPayment, source: 'api' | 'sweep'): Promise<ProviderPayment> {
    if (remote.status !== 'requires_action') return remote;
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true, bookingId: true, providerAccountId: true, providerPaymentRef: true, idempotencyKey: true, amountMinor: true, currency: true, instantRequest: true } });
    if (!p || !LIVE_STATUSES.includes(p.status)) return remote;
    // Only an object whose reference we hold (or that the gateway just named for this attempt) is ever finished.
    if (p.providerPaymentRef !== null && p.providerPaymentRef !== remote.ref) return remote;
    // Never finish an object of another amount or currency (review L1): `record` then settles the mismatch (task 22.2).
    if (amountDiffers(p, remote)) return remote;
    const b = await readBookingForPayments(this.prisma, { id: p.bookingId });
    if (!b) return remote;
    try {
      this.assertPayable(b, new Date(), p.instantRequest);
    } catch {
      return remote;
    }
    // Task 22.2: nor while other money of this booking is on hold: finishing it would charge the customer twice.
    if (await moneyOnHold(this.prisma, b.id)) return remote;
    try {
      return (await this.gateway.complete(p.providerAccountId, remote.ref, p.idempotencyKey)) ?? remote;
    } catch (err) {
      // The gateway refused to finish it (an unknown 422 at PayPal, review M1): what was read stands, the attempt still
      // waits for the customer and expiry cancels it. Anything else (credentials, an object not found, a retryable
      // failure) records the read first and goes up, so the sweep tries again and its 24-hour task shows it.
      if (err instanceof ProviderError && err.code === 'provider_rejected') return remote;
      await this.record(paymentId, remote, source);
      throw err;
    }
  }


  /**
   * After a definitive refusal of createPayment (credentials, a concurrent request with the same key…), asks the
   * gateway whether an object exists under our key. Only a clear "none" lets the attempt fail; any doubt is a 503 and
   * the attempt stays live (plan 3.1, 14.3; review G1).
   */
  private async lookUpByKey(accountId: string, idempotencyKey: string, createdAt: Date): Promise<ProviderPayment | null> {
    try {
      return await this.gateway.call(accountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { idempotencyKey, createdAt }));
    } catch (err) {
      throw this.forCustomer(err);
    }
  }

  /**
   * What a customer sees of a gateway problem: a 503 for the gateway, and for the gateway wrapper's own refusals
   * (account paused, adapter blocked…) the neutral "payment in progress", never the internal code (review round 2, 4).
   */
  forCustomer(err: unknown): unknown {
    if (err instanceof ProviderError) return providerUnavailable();
    if (err instanceof ApiError && err.status === 409) return conflict('payment_attempt_in_progress', 'This payment cannot continue right now. Try again later.');
    return err;
  }

  /**
   * Transaction B: booking, then payment, locked; the reference filled in once; the gateway's status applied by the
   * state machine (forward only). A gateway amount or currency that is not ours ends the attempt its own way (task 22.2,
   * payment-mismatch.service.ts). Returns whether the booking is still payable and the attempt still waits for the customer.
   */
  async record(paymentId: string, remote: ProviderPayment | null, source: 'api' | 'sweep', failureCode?: string): Promise<boolean> {
    try {
      return await this.recordOnce(paymentId, remote, source, failureCode);
    } catch (err) {
      throw await this.afterCoverageFailure(err);
    }
  }

  /**
   * A payment whose coverage could not be applied is not recorded (its transaction was undone): Oscar gets a task, the
   * customer a 503 that says it is being processed, and the sweep leaves the attempt alone (plan 3.2, section 11.8).
   */
  async afterCoverageFailure(err: unknown): Promise<unknown> {
    if (!(err instanceof CoverageFailedError)) return err;
    const p = await this.prisma.payment.findUnique({ where: { id: err.paymentId }, select: { booking: { select: { reference: true } } } });
    await this.machine.coverageFailed(this.prisma, err, p?.booking.reference ?? 'unknown');
    return new ApiError(503, 'payment_processing_delayed', 'Your payment is being processed. Check this booking again shortly.', { 'Retry-After': '60' });
  }

  private async recordOnce(paymentId: string, remote: ProviderPayment | null, source: 'api' | 'sweep', failureCode?: string): Promise<boolean> {
    return runTransaction(this.prisma, async (tx) => {
      const b = await this.lockBookingOf(tx, paymentId);
      if (!b) throw notFound();
      const p = await lockPayment(tx, b, paymentId);
      if (!p) throw notFound();
      if (!remote) {
        // Only an attempt the gateway never took (created, no reference) fails without the gateway saying so.
        if (p.status === 'created' && p.providerPaymentRef === null) await this.machine.apply(tx, b, p, 'failed', { source, failureCode });
        return false;
      }
      await this.machine.setReference(tx, p, remote.ref);
      if (amountDiffers(p, remote)) {
        await this.mismatch.settle(tx, b, p, remote, source);
        return false;
      }
      // Only an attempt that ended without money (never a collected one) can leave an orphan (review round 3, point 2).
      if (ENDED_WITHOUT_MONEY.includes(p.status) && (remote.status === 'requires_action' || remote.status === 'pending')) {
        // Our attempt already ended but the gateway holds an object that could still be paid: cancel it after this
        // commits and tell Oscar (review round 2, point 2). A late success is still recorded by the state machine.
        await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: p.id, action: 'cancel_orphan' }, { db: bossDb(tx), singletonKey: `orphan:${p.id}` });
        await this.tasks.createSystemIn(tx, {
          title: `Open gateway payment for an ended attempt on booking ${b.reference}`,
          description: 'The payment gateway still has a payable object for a payment attempt that had ended. It is being cancelled; check it was.',
          entityType: 'Payment', entityId: p.id, sourceRef: `payments:orphan:${p.id}`,
        });
        return false;
      }
      await this.machine.apply(tx, b, p, remote.status, { source, failureCode: remote.failureCode });
      const [{ at }] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at` as [{ at: Date }];
      const stillPayable = !b.paymentsClosed && ((PAYABLE_STATES.includes(b.status) && !(b.status === 'approved' && (!b.approvalExpiresAt || b.approvalExpiresAt <= at))) || (b.status === 'requested' && p.instantRequest));
      // No redirect to the hosted page of an account that no longer takes charges (review M3).
      const account = await tx.providerAccount.findUnique({ where: { id: p.providerAccountId }, select: { status: true } });
      return stillPayable && p.status === 'requires_action' && account?.status === 'active';
    }, PAYMENT_TX_OPTIONS);
  }

  async lockBookingOf(tx: Tx, paymentId: string): Promise<LockedBooking | null> {
    const row = await tx.payment.findUnique({ where: { id: paymentId }, select: { bookingId: true } });
    return row ? readBookingForPayments(tx, { id: row.bookingId }, true) : null;
  }

  /** An event that cannot be this payment's: it names another gateway object, or an amount the gateway itself denies. */
  async mismatchTask(tx: Tx, p: LockedPayment, reference: string): Promise<void> {
    await this.tasks.createSystemIn(tx, {
      title: `Payment amount mismatch on booking ${reference}`,
      description: 'The payment gateway sent an event for this payment that does not match it: another payment at the gateway, or an amount or currency that the gateway itself does not hold. Nothing was recorded from it; check the gateway.',
      entityType: 'Payment', entityId: p.id, sourceRef: mismatchTaskRef(p.id),
    });
  }

  async attemptView(paymentId: string, nextAction?: PaymentNextAction): Promise<PaymentAttemptView> {
    const p = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { status: true, method: true, origin: true, amountMinor: true, currency: true, pendingExpiresAt: true, booking: { select: { reference: true } } } });
    const manual = p.origin === 'manual_intent' && p.status === 'created'
      ? await this.manual.instructionsFor(this.prisma, { method: p.method, amountMinor: p.amountMinor, currency: p.currency, reference: p.booking.reference, expiresAt: p.pendingExpiresAt })
      : null;
    return { status: p.status, method: p.method as PaymentMethod, amountMinor: p.amountMinor.toString(), currency: p.currency, ...(nextAction && p.status === 'requires_action' ? { nextAction } : {}), ...(manual ? { manual } : {}) };
  }
}
