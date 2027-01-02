// A payment the gateway holds for another amount or currency than ours (task 22.2, plan
// docs/plans/22.2-stuck-payment-states.md, section 3). One place decides, whoever saw it: a webhook, the customer coming
// back, the sweep. The attempt always ends once the gateway's object can take no more money. If it ended without any, the
// booking can be charged again; money really collected is in the ledger and waits for staff outside the payment plan, and
// until they decide the customer is not asked to pay again and the booking does not expire (moneyOnHold).
import { Inject, Injectable } from '@nestjs/common';
import type { PaymentMismatchView } from '@mt/shared';
import type { Prisma } from '../../../generated/prisma/client';
import { AuditService, SYSTEM_ACTOR } from '../../../platform/audit/audit.service';
import type { AuditActor } from '../../../platform/audit/audit.service';
import { TasksService } from '../../../platform/common/tasks/tasks.service';
import { bossDb } from '../../../platform/database/boss-db';
import { PrismaService } from '../../../platform/database/prisma.service';
import { runTransaction } from '../../../platform/database/transaction';
import { ApiError, conflict, notFound } from '../../../platform/http/api-error';
import { JobsService } from '../../../platform/jobs/jobs.service';
import { QUEUES } from '../../../platform/jobs/queues';
import { lockPaymentsOpen, readBookingForPayments } from '../../bookings';
import type { LockedBooking } from '../../bookings';
import { editionClosed } from '../../catalogue';
import { LIVE_STATUSES, PaymentStateMachine, lockPayment } from './attempt-state';
import type { LockedPayment } from './attempt-state';
import { PaymentCoverageService } from './coverage.service';
import { formatMinor } from './format';
import { ProviderGateway } from './gateway';
import { LedgerService } from './ledger.service';
import { PAYABLE_STATES, PAYMENT_TX_OPTIONS } from './payable-states';
import type { ProviderPayment, ProviderRefund } from './provider';
import { disputeWords } from './other-currency-words';
import { moneyOnHold } from './payable';
import { loadRefundable } from './refundable';
import { PaymentRefundStateMachine, mismatchTaskRef } from './refunds.service';

/** The task of a dispute still open. Here because the disputes' service, which opens it, uses this one. */
export const disputeTaskRef = (id: string) => `payments:dispute:${id}`;

type Tx = Prisma.TransactionClient;

/** What was collected in another currency less what left of it: below 0 when the bank took what had gone back (task 25.1). */
const leftOf = (reportedMinor: bigint, parts: ReadonlyArray<{ kind: MovementKind; amountMinor: bigint }>): bigint =>
  parts.reduce((s, v) => (v.kind === 'refund' || v.kind === 'chargeback' ? s - v.amountMinor : s + v.amountMinor), reportedMinor);

/** All of a task's text. */
const WHOLE = /^[\s\S]*$/;
const above0 = (x: bigint): bigint => (x > 0n ? x : 0n);

/** Whether the gateway holds this payment for something else than what we asked for. */
export const amountDiffers = (p: { amountMinor: bigint; currency: string }, remote: Pick<ProviderPayment, 'amount'>): boolean =>
  remote.amount.amountMinor !== p.amountMinor || remote.amount.currency !== p.currency;

/**
 * waiting: the gateway's object is not final (it is being cancelled, or the money is on its way). ended: it ended without
 * money. held: collected, recorded for what it is and held. other_currency: the same, in a currency the booking is not in.
 * already_recorded: the payment had already succeeded; nothing changes.
 */
export type MismatchOutcome = 'waiting' | 'ended' | 'held' | 'other_currency' | 'already_recorded';

const OTHER_CURRENCY_HOLD = 'it cannot count towards this booking. Until all of it has gone back, the customer is told that we are checking a payment and is not asked to pay again, and the booking does not expire. Refund it at the payment gateway, in one refund or several; each is recorded here when the gateway tells us, or in the booking\'s payments with the refund\'s reference.';

export const MISMATCH_FAILURE = { amount: 'amount_mismatch', currency: 'currency_mismatch' } as const;

interface MismatchRow {
  id: string;
  paymentId: string;
  expectedMinor: bigint;
  expectedCurrency: string;
  reportedMinor: bigint;
  reportedCurrency: string;
  state: PaymentMismatchView['state'];
  extra: boolean;
  returnedRef: string | null;
  version: number;
}

/** Money of a payment collected in another currency than the booking's. */
export interface OtherCurrencyMoney {
  id: string;
  amountMinor: bigint;
  currency: string;
  askedMinor: bigint;
  askedCurrency: string;
}

type MovementKind = PaymentMismatchView['movements'][number]['kind'];

const money = (r: MismatchRow): OtherCurrencyMoney => ({ id: r.id, amountMinor: r.reportedMinor, currency: r.reportedCurrency, askedMinor: r.expectedMinor, askedCurrency: r.expectedCurrency });

@Injectable()
export class PaymentMismatchService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProviderGateway) private readonly gateway: ProviderGateway,
    @Inject(PaymentStateMachine) private readonly machine: PaymentStateMachine,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PaymentCoverageService) private readonly coverage: PaymentCoverageService,
    @Inject(TasksService) private readonly tasks: TasksService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(PaymentRefundStateMachine) private readonly refunds: PaymentRefundStateMachine,
  ) {}

  /**
   * What to do with a payment whose amount or currency is not ours, in the caller's transaction, with the booking and the
   * payment locked. `remote` is what the gateway itself answers now, never only what an event said, and its reference is
   * already the payment's. Safe to repeat and in any order: a row that holds money never changes what it recorded.
   */
  async settle(tx: Tx, b: LockedBooking, p: LockedPayment, remote: ProviderPayment, source: 'api' | 'webhook' | 'sweep'): Promise<MismatchOutcome> {
    const asked = formatMinor(p.amountMinor, p.currency);
    const said = formatMinor(remote.amount.amountMinor, remote.amount.currency);
    const live = LIVE_STATUSES.includes(p.status);
    if (p.status === 'succeeded' || p.status === 'voided') {
      await this.tell(tx, b, p, `This payment is recorded as ${asked}, and the payment gateway now says ${said}. Nothing was changed: check it at the gateway.`);
      return 'already_recorded';
    }
    if (remote.status === 'requires_action' || remote.status === 'pending') {
      if (remote.status === 'requires_action' || !live) {
        // It can still be paid: it is cancelled there first. The attempt ends when the gateway confirms it, never before,
        // so the customer cannot pay this one and a new one.
        const action = live ? 'cancel' : 'cancel_orphan';
        await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: p.id, action }, { db: bossDb(tx), singletonKey: `${live ? 'cancel' : 'orphan'}:${p.id}` });
      }
      await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway says ${said}. ${remote.status === 'pending' ? 'The payment is on its way: the booking takes no other payment until the gateway says how it ended.' : 'It is being cancelled at the gateway; when that is confirmed the customer can pay again.'} This task is updated when it ends.`);
      return 'waiting';
    }
    const row = await this.rowOf(tx, p.id);
    const sameCurrency = remote.amount.currency === p.currency;
    if (remote.status !== 'succeeded' || remote.amount.amountMinor <= 0n) {
      if (live) await this.machine.apply(tx, b, p, 'failed', { source, failureCode: sameCurrency ? MISMATCH_FAILURE.amount : MISMATCH_FAILURE.currency });
      if (!row) {
        await this.create(tx, p, remote, 'no_money', source);
        await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway held it for ${said}. It ended without money and the customer can pay again. Check why the gateway changed it, then close this task.`, true);
      }
      return 'ended';
    }
    // Money in another currency, already recorded: a repeated or late event changes nothing.
    if (row && row.state !== 'no_money') return 'other_currency';

    await (row ? this.toHeld(tx, p, row, remote, source) : this.create(tx, p, remote, 'held', source));
    if (sameCurrency) {
      await this.machine.apply(tx, b, p, 'succeeded', { source, held: { amountMinor: remote.amount.amountMinor } });
      await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway collected ${said}. The money is recorded and on hold: it does not count towards the booking. Until you decide, the customer is told that we are checking a payment and is not asked to pay again, and the booking does not expire. In the booking's payments, refund it or accept it as part of what the booking owes.`, true);
      await this.cancelOther(tx, b, p);
      return 'held';
    }
    if (live) await this.machine.apply(tx, b, p, 'failed', { source, failureCode: MISMATCH_FAILURE.currency });
    await this.ledger.postReceivedOtherCurrency(tx, b, p, remote.amount);
    await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway collected ${said}. The money is recorded in that currency and on hold: ${OTHER_CURRENCY_HOLD}`, true);
    await this.cancelOther(tx, b, p);
    return 'other_currency';
  }

  /**
   * A payment whose amount and currency are ours, with everything locked: what the gateway says of it is applied. Except
   * money that comes in while other money of the booking is on hold (task 22.2): the customer may have been charged twice, so
   * it goes on hold too, whole, and never to the plan until staff decide on both.
   */
  async applyAsAsked(tx: Tx, b: LockedBooking, p: LockedPayment, remote: ProviderPayment, source: 'api' | 'webhook' | 'sweep'): Promise<void> {
    if (remote.status !== 'succeeded' || p.status === 'succeeded' || p.status === 'voided' || !(await moneyOnHold(tx, b.id))) {
      await this.machine.apply(tx, b, p, remote.status, { source, failureCode: remote.failureCode });
      return;
    }
    const row = await this.rowOf(tx, p.id);
    if (row && row.state !== 'no_money') return;
    await (row ? this.toHeld(tx, p, row, remote, source) : this.create(tx, p, remote, 'held', source));
    await this.machine.apply(tx, b, p, 'succeeded', { source, held: { amountMinor: remote.amount.amountMinor } });
    await this.tell(tx, b, p, `The payment gateway collected ${formatMinor(remote.amount.amountMinor, remote.amount.currency)}, as we asked, while another payment of this booking was on hold: the customer may have paid twice. It is recorded and on hold too, and does not count towards the booking. In the booking's payments, refund it or accept it as part of what the booking owes.`, true);
    await this.cancelOther(tx, b, p);
  }

  /** Money has just gone on hold: a payment of the booking still open is cancelled at the gateway, or it could be paid too. */
  private async cancelOther(tx: Tx, b: LockedBooking, p: LockedPayment): Promise<void> {
    const other = await tx.payment.findUnique({ where: { liveBookingId: b.id }, select: { id: true } });
    if (other && other.id !== p.id) await this.jobs.send(QUEUES.paymentsAttempts, { paymentId: other.id, action: 'cancel' }, { db: bossDb(tx), singletonKey: `cancel:${other.id}` });
  }

  // ---- Staff ----

  /** The mismatches of a booking, for the panel: amounts, codes and what can be done now. */
  async forBooking(bookingId: string): Promise<PaymentMismatchView[]> {
    const rows = await this.prisma.paymentMismatch.findMany({ where: { bookingId, payment: { mode: this.gateway.mode } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { movements: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } });
    if (rows.length === 0) return [];
    const refundable = await this.prisma.$transaction((tx) => loadRefundable(tx, bookingId, this.gateway.mode));
    // A booking that ended, or whose race was called off, takes no money: what is on hold can only be refunded.
    const b = await readBookingForPayments(this.prisma, { id: bookingId });
    const canAccept = !!b && !b.paymentsClosed && (PAYABLE_STATES.includes(b.status) || b.status === 'requested');
    return rows.map((r) => {
      const same = r.expectedCurrency === r.reportedCurrency;
      const standing = same ? 0n : leftOf(r.reportedMinor, r.movements);
      const left = r.state !== 'held' ? 0n : same ? (refundable.find((x) => x.paymentId === r.paymentId)?.overpaymentMinor ?? 0n) : standing;
      return {
        paymentId: r.paymentId, state: r.state, version: r.version, expectedMinor: r.expectedMinor.toString(), expectedCurrency: r.expectedCurrency,
        reportedMinor: r.reportedMinor.toString(), reportedCurrency: r.reportedCurrency, extra: r.extra, heldMinor: left.toString(), owedMinor: above0(-standing).toString(), returnedRef: r.returnedRef,
        movements: r.movements.map((v) => ({ kind: v.kind, providerRef: v.providerRef, amountMinor: v.amountMinor.toString(), at: v.createdAt.toISOString() })),
        action: left === 0n ? null : !same ? 'record_return' : canAccept ? 'accept_or_refund' : 'refund',
      };
    });
  }

  /**
   * Staff accept money of another amount as part of what the booking owes: it leaves the hold, fills the plan as any other
   * payment and may move the booking on. Once: a repeated request answers the same and posts nothing.
   */
  async accept(paymentId: string, version: number, actor: AuditActor): Promise<PaymentMismatchView[]> {
    const { bookingId } = await this.find(paymentId);
    await runTransaction(this.prisma, async (tx) => {
      const { b, p, row } = await this.lock(tx, bookingId, paymentId);
      if (row.state === 'accepted') return;
      if (row.state === 'returned' || row.state === 'charged_back') throw conflict('mismatch_being_refunded', 'This money has been refunded or is on its way back.');
      this.assertHeld(row, version);
      if (row.reportedCurrency !== row.expectedCurrency) throw conflict('mismatch_other_currency', 'This money is in another currency than the booking. It can only be refunded.');
      if (!PAYABLE_STATES.includes(b.status) && b.status !== 'requested') throw conflict('booking_not_payable', 'This booking cannot take a payment in its current state. Refund this money instead.');
      if (!(await lockPaymentsOpen(tx, b))) throw editionClosed();
      const entry = (await loadRefundable(tx, b.id, p.mode)).find((x) => x.paymentId === p.id);
      if (!entry || entry.blocked) throw conflict('mismatch_payment_blocked', 'This payment has a dispute or a refund in progress. Settle it first.');
      // A refund already asked for has promised this money back.
      if (entry.netMinor <= 0n || entry.overpaymentMinor !== entry.netMinor) throw conflict('mismatch_being_refunded', 'This money has been refunded or is on its way back.');
      await this.resolve(tx, row, { state: 'accepted', actorId: actor.id ?? null });
      await this.ledger.reallocate(tx, b, p.mode, `payment:${p.id}:mismatch_accepted`);
      await this.coverage.apply(tx, b, actor);
      await this.machine.checkOverpayment(tx, p, b.reference);
      await this.coverage.holdEnded(tx, b.id, actor);
      await this.audit.record(tx, { actor, action: 'payments.mismatch.accepted', entityType: 'Payment', entityId: p.id, context: { bookingId: b.id, amountMinor: entry.netMinor.toString(), currency: p.currency } });
      await this.tasks.closeSystemIn(tx, mismatchTaskRef(p.id));
    }, PAYMENT_TX_OPTIONS);
    return this.forBooking(bookingId);
  }

  /**
   * Staff record that money in another currency went back, with the gateway's reference of the refund: all of it, or one
   * part of several, until none is left. The gateway must confirm it: that reference, of this payment, settled, and for no
   * more than what is on hold. Anything else changes nothing.
   */
  async recordReturn(paymentId: string, input: { version: number; providerRefundRef: string }, actor: AuditActor): Promise<PaymentMismatchView[]> {
    const { bookingId, providerAccountId, providerPaymentRef } = await this.find(paymentId);
    const row = await this.rowOf(this.prisma, paymentId);
    if (!row) throw notFound('payment_mismatch_not_found', 'This payment has no amount to resolve');
    if (await this.moved(this.prisma, row.id, 'refund', input.providerRefundRef)) return this.forBooking(bookingId);
    this.assertHeld(row, input.version);
    if (row.reportedCurrency === row.expectedCurrency) throw conflict('mismatch_same_currency', 'This money is in the booking\'s currency. Refund it in the booking\'s payments.');
    let refund: ProviderRefund | null;
    let refunded: ProviderPayment | null;
    try {
      refund = await this.gateway.call(providerAccountId, 'retrieve', (provider, ctx) => provider.retrieveRefund(ctx, { ref: input.providerRefundRef }));
      refunded = refund ? await this.gateway.call(providerAccountId, 'retrieve', (provider, ctx) => provider.retrievePayment(ctx, { ref: refund!.paymentRef })) : null;
    } catch {
      throw new ApiError(502, 'gateway_unavailable', 'The payment gateway did not answer. Nothing was changed; try again later.');
    }
    if (!refund || !refunded || refunded.ref !== providerPaymentRef) throw conflict('refund_not_at_gateway', 'The payment gateway has no refund of this payment with that reference. Check it and try again.');
    if (refund.status !== 'succeeded') throw conflict('refund_not_settled', 'The payment gateway has not finished this refund yet. Try again when it has.');
    await runTransaction(this.prisma, async (tx) => {
      const locked = await this.lock(tx, bookingId, paymentId);
      if (await this.moved(tx, locked.row.id, 'refund', refund.ref)) return;
      this.assertHeld(locked.row, input.version);
      if (refund.amount.currency !== locked.row.reportedCurrency || refund.amount.amountMinor > (await this.left(tx, locked.row.id))) throw conflict('refund_amount_mismatch', 'The refund at the gateway is for more than this money, or in another currency.');
      await this.move(tx, locked.b, locked.p, locked.row, 'refund', refund.ref, refund.amount.amountMinor, actor);
    }, PAYMENT_TX_OPTIONS);
    return this.forBooking(bookingId);
  }

  /** Whether this payment's money came in another currency than the booking's: its refunds and disputes are recorded here. */
  async inOtherCurrency(db: Pick<Tx, 'paymentMismatch'>, paymentId: string): Promise<boolean> {
    return (await this.otherCurrency(db, paymentId)) !== null;
  }

  /**
   * A refund at the gateway of money in another currency, as the gateway says it is now (an event, the reconciliation):
   * each part is posted once, and one that comes back is on hold again. What the bank has already taken does not stop a
   * refund from being recorded (task 25.1): the money did go, and what left beyond what came in is owed to us. Null when
   * what it says is recorded; otherwise the code of why it is not, for the event and its task.
   */
  async returnedByGateway(tx: Tx, b: LockedBooking, p: LockedPayment, refund: ProviderRefund): Promise<string | null> {
    const row = await this.rowOf(tx, p.id, true);
    if (!row || row.state === 'no_money') return 'refund_of_uncollected_payment';
    const went = await this.moved(tx, row.id, 'refund', refund.ref);
    if (refund.status === 'failed' || refund.status === 'cancelled') {
      if (!went) return 'other_currency_refund_failed';
      if (!(await this.moved(tx, row.id, 'refund_reversed', refund.ref))) {
        await this.move(tx, b, p, row, 'refund_reversed', refund.ref, went.amountMinor, SYSTEM_ACTOR);
        await this.refundUndone(tx, b, p, row, went, refund.ref);
      }
      return null;
    }
    if (went) return null;
    if (refund.status === 'pending') return 'other_currency_refund_pending';
    if (refund.amount.currency !== row.reportedCurrency || refund.amount.amountMinor <= 0n || refund.amount.amountMinor > row.reportedMinor - (await this.whereabouts(tx, money(row))).givenBackMinor) return 'other_currency_refund_amount';
    const beyond = refund.amount.amountMinor > (await this.left(tx, row.id));
    const made = await this.move(tx, b, p, row, 'refund', refund.ref, refund.amount.amountMinor, SYSTEM_ACTOR);
    if (beyond) await this.returnedTwice(tx, b, p, row, made);
    return null;
  }

  /** This payment's money when it came in another currency than the booking's: what was collected, and its row's id. */
  async otherCurrency(db: Pick<Tx, 'paymentMismatch'>, paymentId: string): Promise<OtherCurrencyMoney | null> {
    const row = await db.paymentMismatch.findUnique({ where: { paymentId } });
    return row && row.state !== 'no_money' && row.expectedCurrency !== row.reportedCurrency ? money(row) : null;
  }

  /**
   * Where that money is now, by its movements: `givenBackMinor` by refunds that stand, `takenMinor` by the bank, and
   * `owedMinor`, what left beyond what came in: our own money, which the customer owes unless a dispute is won.
   */
  async whereabouts(db: Pick<Tx, 'paymentMismatchMovement'>, money: OtherCurrencyMoney): Promise<{ givenBackMinor: bigint; takenMinor: bigint; owedMinor: bigint }> {
    const parts = await db.paymentMismatchMovement.findMany({ where: { mismatchId: money.id }, select: { kind: true, amountMinor: true } });
    const net = (out: MovementKind, back: MovementKind) => parts.reduce((s, v) => (v.kind === out ? s + v.amountMinor : v.kind === back ? s - v.amountMinor : s), 0n);
    const givenBackMinor = net('refund', 'refund_reversed');
    const takenMinor = net('chargeback', 'chargeback_reversed');
    return { givenBackMinor, takenMinor, owedMinor: above0(givenBackMinor + takenMinor - money.amountMinor) };
  }

  /**
   * The tasks staff have open about the disputes of this money say what is recorded now, and nothing that no longer is
   * (task 25.1). Returns how many are open.
   */
  async tellDisputes(tx: Tx, paymentId: string, money: OtherCurrencyMoney, news?: string): Promise<number> {
    const now = await this.whereabouts(tx, money);
    let open = 0;
    for (const d of await tx.dispute.findMany({ where: { paymentId }, orderBy: { id: 'asc' } })) {
      const words = disputeWords(money, now, d, news);
      for (const ref of [disputeTaskRef(d.id), `payments:dispute_outcome:${d.id}`]) {
        const task = await tx.task.findFirst({ where: { sourceRef: ref, source: 'system', status: 'open', deletedAt: null }, select: { description: true } });
        if (!task) continue;
        open += 1;
        if (task.description !== words) await this.tasks.noteSystemIn(tx, ref, words, { replaces: WHOLE });
      }
    }
    return open;
  }

  /** What was recorded as taken, or given back, for this dispute: a chargeback can be older than its dispute's row (task 25.1). */
  async takenFor(tx: Tx, money: OtherCurrencyMoney, kind: 'chargeback' | 'chargeback_reversed', disputeRef: string): Promise<bigint | null> {
    return (await this.moved(tx, money.id, kind, disputeRef))?.amountMinor ?? null;
  }

  /** The bank took money in another currency for this dispute, or gave it back: once each, the dispute's row written first. */
  async bankMoved(tx: Tx, b: LockedBooking, p: LockedPayment, kind: 'chargeback' | 'chargeback_reversed', dispute: { id: string; ref: string; amountMinor: bigint }): Promise<void> {
    const row = (await this.rowOf(tx, p.id, true))!;
    if (await this.moved(tx, row.id, kind, dispute.ref)) return;
    await this.move(tx, b, p, row, kind, dispute.ref, dispute.amountMinor, SYSTEM_ACTOR, dispute.id);
  }

  // ---- helpers ----

  /**
   * Task 25.1: a refund went out of money the bank had already taken. As after any such refund in the booking's currency,
   * the booking is under review and staff are told: in the task of the dispute they are answering or, when it has ended, in
   * one of its own, or the debt would grow without anyone knowing.
   */
  private async returnedTwice(tx: Tx, b: LockedBooking, p: LockedPayment, row: MismatchRow, made: { id: string; amountMinor: bigint }): Promise<void> {
    await this.refunds.afterMoneyOut(tx, b, {}, SYSTEM_ACTOR, { forceReview: true });
    const words = `A refund of ${formatMinor(made.amountMinor, row.reportedCurrency)} at the payment gateway is now recorded, of money the customer's bank had taken too.`;
    if ((await this.tellDisputes(tx, p.id, money(row), words)) > 0) return;
    const { owedMinor } = await this.whereabouts(tx, money(row));
    await this.tasks.createSystemIn(tx, { title: `Refund at the payment gateway beyond what was left on booking ${b.reference}`, description: `${words} The customer owes ${formatMinor(owedMinor, row.reportedCurrency)} unless a dispute is won. Check the booking and the gateway.`, entityType: 'Payment', entityId: p.id, sourceRef: `payments:refund_over_cap:${made.id}` });
  }

  /**
   * Task 25.1: a refund of money the bank disputed did not go through after all. It is no evidence any more, and it is not
   * owed: whatever staff have open about it says so, or they would answer the bank with it, or claim it from the customer.
   */
  private async refundUndone(tx: Tx, b: LockedBooking, p: LockedPayment, row: MismatchRow, went: { id: string; amountMinor: bigint }, ref: string): Promise<void> {
    if ((await tx.dispute.count({ where: { paymentId: p.id } })) === 0) return;
    const words = `The refund of ${formatMinor(went.amountMinor, row.reportedCurrency)} at the payment gateway (reference ${ref}) did not go through: the customer never received it, so it is no answer to the bank.`;
    const { owedMinor } = await this.whereabouts(tx, money(row));
    const own = `${words} ${owedMinor > 0n ? `The customer owes ${formatMinor(owedMinor, row.reportedCurrency)} now.` : `Nothing is owed in ${row.reportedCurrency} for this payment.`} Check the booking and the gateway.`;
    const told = (await this.tellDisputes(tx, p.id, money(row), words)) + (await this.tasks.noteSystemIn(tx, `payments:refund_over_cap:${went.id}`, own, { replaces: WHOLE }));
    // Money on hold again has its own task, which says so too.
    if (told === 0 && row.state !== 'held') await this.tasks.createSystemIn(tx, { title: `Refund at the payment gateway did not go through on booking ${b.reference}`, description: own, entityType: 'Payment', entityId: p.id, sourceRef: `payments:refund_undone:${went.id}` });
  }

  private moved(db: Pick<Tx, 'paymentMismatchMovement'>, mismatchId: string, kind: MovementKind, providerRef: string): Promise<{ id: string; amountMinor: bigint } | null> {
    return db.paymentMismatchMovement.findUnique({ where: { mismatchId_kind_providerRef: { mismatchId, kind, providerRef } }, select: { id: true, amountMinor: true } });
  }

  private async left(tx: Tx, mismatchId: string): Promise<bigint> {
    const [x] = await tx.$queryRaw<Array<{ left: bigint }>>`SELECT public.mt_mismatch_left(${mismatchId}::uuid) AS left`;
    return x!.left;
  }

  /**
   * One part of money in another currency that left or came back, with everything locked: its row, its posting, and the
   * state that follows from what is left. Each way out is capped by what was collected; together they can go beyond it, as
   * the bank can take what had already gone back (task 25.1). The database refuses any other part and a state the parts deny.
   */
  private async move(tx: Tx, b: LockedBooking, p: LockedPayment, row: MismatchRow, kind: MovementKind, ref: string, amountMinor: bigint, actor: AuditActor, disputeId?: string): Promise<{ id: string; amountMinor: bigint }> {
    const by = actor.type === 'staff' ? (actor.id ?? null) : null;
    const undoes = kind === 'refund_reversed' ? await this.moved(tx, row.id, 'refund', ref) : kind === 'chargeback_reversed' ? await this.moved(tx, row.id, 'chargeback', ref) : null;
    const partsOf = () => tx.paymentMismatchMovement.findMany({ where: { mismatchId: row.id }, select: { kind: true, amountMinor: true, providerRef: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const beforeMinor = leftOf(row.reportedMinor, await partsOf());
    const made = await tx.paymentMismatchMovement.create({ data: { mismatchId: row.id, kind, providerRef: ref, amountMinor, currency: row.reportedCurrency, recordedById: by }, select: { id: true, amountMinor: true } });
    await this.ledger.postOtherCurrencyMovement(tx, b, p, { id: made.id, kind, amountMinor, currency: row.reportedCurrency, beforeMinor, disputeId, undoes: undoes?.id });
    const left = await this.left(tx, row.id);
    const parts = await partsOf();
    const byBank = parts.reduce((s, v) => s + (v.kind === 'chargeback' ? v.amountMinor : v.kind === 'chargeback_reversed' ? -v.amountMinor : 0n), 0n);
    const state = left > 0n ? 'held' : byBank > 0n ? 'charged_back' : 'returned';
    // A row that had ended and ends the same way stays as it was written: only what is owed changed.
    if (state === 'held' || state !== row.state) {
      // Returned by the last refund that stands, which is not this movement when the bank gives its part back.
      const standing = parts.filter((v) => v.kind === 'refund' && !parts.some((r) => r.kind === 'refund_reversed' && r.providerRef === v.providerRef)).at(-1);
      const n = await tx.paymentMismatch.updateMany({
        where: { id: row.id, version: row.version, state: row.state },
        data: { state, version: { increment: 1 }, ...(state === 'held' ? { resolvedById: null, resolvedAt: null, returnedRef: null } : { resolvedById: by, resolvedAt: new Date(), returnedRef: state === 'returned' ? (standing?.providerRef ?? null) : null }) },
      });
      if (n.count !== 1) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
      row.version += 1;
      row.state = state;
    }
    await this.audit.record(tx, { actor, action: `payments.mismatch.${kind}`, entityType: 'Payment', entityId: p.id, context: { bookingId: b.id, amountMinor: amountMinor.toString(), currency: row.reportedCurrency, leftMinor: left.toString(), state } });
    if (left > 0n) {
      const what = { refund: 'was given back', refund_reversed: 'came back to us: its refund did not go through', chargeback: 'was taken by the customer\'s bank', chargeback_reversed: 'was given back to us by the bank' }[kind];
      await this.tell(tx, b, p, `Of the ${formatMinor(row.reportedMinor, row.reportedCurrency)} the payment gateway collected instead of ${formatMinor(row.expectedMinor, row.expectedCurrency)}, ${formatMinor(amountMinor, row.reportedCurrency)} ${what}. ${formatMinor(left, row.reportedCurrency)} is on hold: ${OTHER_CURRENCY_HOLD}${kind === 'chargeback' ? ' Do not refund it while the dispute is open: the bank may take it too.' : ''}`, true);
    } else {
      await this.tasks.closeSystemIn(tx, mismatchTaskRef(p.id));
      // Not when the bank gives back what had already gone: nothing was on hold, so the time to pay was running.
      if (state === 'returned' && kind === 'refund') await this.coverage.holdEnded(tx, b.id, actor);
    }
    return made;
  }

  private assertHeld(row: MismatchRow, version: number): void {
    if (row.state !== 'held') throw conflict('mismatch_not_held', 'There is no money on hold for this payment');
    if (row.version !== version) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
  }

  private async find(paymentId: string): Promise<{ bookingId: string; providerAccountId: string; providerPaymentRef: string | null }> {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { bookingId: true, providerAccountId: true, providerPaymentRef: true, mismatch: { select: { id: true } } } });
    if (!p) throw notFound('payment_not_found', 'Payment not found');
    if (!p.mismatch) throw notFound('payment_mismatch_not_found', 'This payment has no amount to resolve');
    return p;
  }

  /** Booking, then every payment of it, then the mismatch (the order refunds and disputes take). */
  private async lock(tx: Tx, bookingId: string, paymentId: string): Promise<{ b: LockedBooking; p: LockedPayment; row: MismatchRow }> {
    const b = await readBookingForPayments(tx, { id: bookingId }, true);
    if (!b) throw notFound('booking_not_found', 'Booking not found');
    await tx.$queryRaw`SELECT id FROM payments WHERE "bookingId" = ${bookingId}::uuid ORDER BY id FOR UPDATE`;
    const p = await lockPayment(tx, b, paymentId);
    const row = await this.rowOf(tx, paymentId, true);
    if (!p || !row) throw notFound('payment_mismatch_not_found', 'This payment has no amount to resolve');
    return { b, p, row };
  }

  private async rowOf(db: Pick<Tx, 'paymentMismatch' | '$queryRaw'>, paymentId: string, lock = false): Promise<MismatchRow | null> {
    if (lock) await db.$queryRaw`SELECT id FROM payment_mismatches WHERE "paymentId" = ${paymentId}::uuid FOR UPDATE`;
    return db.paymentMismatch.findUnique({ where: { paymentId } });
  }

  private async create(tx: Tx, p: LockedPayment, remote: ProviderPayment, state: 'no_money' | 'held', source: string): Promise<void> {
    await tx.paymentMismatch.create({
      data: { paymentId: p.id, bookingId: p.bookingId, expectedMinor: p.amountMinor, expectedCurrency: p.currency, reportedMinor: remote.amount.amountMinor, reportedCurrency: remote.amount.currency, state, extra: !amountDiffers(p, remote) },
    });
    await this.recorded(tx, p, remote, state, source);
  }

  /** An attempt that had ended without money, collected after all: the row says what was really taken. */
  private async toHeld(tx: Tx, p: LockedPayment, row: MismatchRow, remote: ProviderPayment, source: string): Promise<void> {
    const n = await tx.paymentMismatch.updateMany({ where: { id: row.id, version: row.version, state: 'no_money' }, data: { state: 'held', reportedMinor: remote.amount.amountMinor, reportedCurrency: remote.amount.currency, extra: !amountDiffers(p, remote), version: { increment: 1 } } });
    if (n.count !== 1) throw conflict('payment_state_changed', 'This payment changed. Try again.');
    await this.recorded(tx, p, remote, 'held', source);
  }

  private recorded(tx: Tx, p: LockedPayment, remote: ProviderPayment, state: string, source: string): Promise<unknown> {
    return this.audit.record(tx, {
      actor: SYSTEM_ACTOR, action: 'payments.mismatch.recorded', entityType: 'Payment', entityId: p.id,
      context: {
        bookingId: p.bookingId, source, state, expectedMinor: p.amountMinor.toString(), expectedCurrency: p.currency,
        reportedMinor: remote.amount.amountMinor.toString(), reportedCurrency: remote.amount.currency,
      },
    });
  }

  private async resolve(tx: Tx, row: MismatchRow, to: { state: 'accepted'; actorId: string | null }): Promise<void> {
    const n = await tx.paymentMismatch.updateMany({
      where: { id: row.id, version: row.version, state: 'held' },
      data: { state: to.state, resolvedById: to.actorId, resolvedAt: new Date(), version: { increment: 1 } },
    });
    if (n.count !== 1) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
  }

  /** One task per payment: opened once, and its words follow what happened (`changed`: something did). */
  private async tell(tx: Tx, b: LockedBooking, p: LockedPayment, words: string, changed = false): Promise<void> {
    if (changed && (await this.tasks.noteSystemIn(tx, mismatchTaskRef(p.id), words)) > 0) return;
    await this.tasks.createSystemIn(tx, { title: `Payment amount mismatch on booking ${b.reference}`, description: words, entityType: 'Payment', entityId: p.id, sourceRef: mismatchTaskRef(p.id) });
  }
}
