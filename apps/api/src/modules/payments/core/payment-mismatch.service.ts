// A payment the gateway holds for another amount or currency than ours (task 22.2, plan
// docs/plans/22.2-stuck-payment-states.md, section 3). One place decides, whoever saw it: a webhook, the customer coming
// back, the sweep. The attempt always ends once the gateway's object can take no more money, so the booking can be
// charged again; money really collected is in the ledger and waits for staff, outside the payment plan.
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
import { loadRefundable } from './refundable';
import { mismatchTaskRef } from './refunds.service';

type Tx = Prisma.TransactionClient;

/** Whether the gateway holds this payment for something else than what we asked for. */
export const amountDiffers = (p: { amountMinor: bigint; currency: string }, remote: Pick<ProviderPayment, 'amount'>): boolean =>
  remote.amount.amountMinor !== p.amountMinor || remote.amount.currency !== p.currency;

/**
 * waiting: the gateway's object is not final (it is being cancelled, or the money is on its way). ended: it ended without
 * money. held: collected, recorded for what it is and held. other_currency: the same, in a currency the booking is not in.
 * already_recorded: the payment had already succeeded; nothing changes.
 */
export type MismatchOutcome = 'waiting' | 'ended' | 'held' | 'other_currency' | 'already_recorded';

export const MISMATCH_FAILURE = { amount: 'amount_mismatch', currency: 'currency_mismatch' } as const;

interface MismatchRow {
  id: string;
  paymentId: string;
  expectedAmountMinor: bigint;
  expectedCurrency: string;
  reportedAmountMinor: bigint;
  reportedCurrency: string;
  state: 'no_money' | 'held' | 'accepted' | 'returned';
  returnedRef: string | null;
  version: number;
}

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
      await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway collected ${said}. The money is recorded and on hold: it does not count towards the booking, and the customer can pay again. In the booking's payments, refund it or accept it as part of what the booking owes.`, true);
      return 'held';
    }
    if (live) await this.machine.apply(tx, b, p, 'failed', { source, failureCode: MISMATCH_FAILURE.currency });
    await this.ledger.postReceivedOtherCurrency(tx, b, p, remote.amount);
    await this.tell(tx, b, p, `We asked for ${asked} and the payment gateway collected ${said}. The money is recorded in that currency and on hold: it cannot count towards this booking. Refund all of it at the payment gateway, in one refund; it is recorded here when the gateway tells us, or in the booking's payments with the refund's reference.`, true);
    return 'other_currency';
  }

  // ---- Staff ----

  /** The mismatches of a booking, for the panel: amounts, codes and what can be done now. */
  async forBooking(bookingId: string): Promise<PaymentMismatchView[]> {
    const rows = await this.prisma.paymentMismatch.findMany({ where: { bookingId, payment: { mode: this.gateway.mode } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (rows.length === 0) return [];
    const refundable = await this.prisma.$transaction((tx) => loadRefundable(tx, bookingId, this.gateway.mode));
    return rows.map((r) => {
      const same = r.expectedCurrency === r.reportedCurrency;
      const left = r.state !== 'held' ? 0n : same ? (refundable.find((x) => x.paymentId === r.paymentId)?.overpaymentMinor ?? 0n) : r.reportedAmountMinor;
      return {
        paymentId: r.paymentId, state: r.state, version: r.version, expectedAmountMinor: r.expectedAmountMinor.toString(), expectedCurrency: r.expectedCurrency,
        reportedAmountMinor: r.reportedAmountMinor.toString(), reportedCurrency: r.reportedCurrency, heldMinor: left.toString(), returnedRef: r.returnedRef,
        action: left === 0n ? null : same ? 'accept_or_refund' : 'record_return',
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
      await this.audit.record(tx, { actor, action: 'payments.mismatch.accepted', entityType: 'Payment', entityId: p.id, context: { bookingId: b.id, amountMinor: entry.netMinor.toString(), currency: p.currency } });
      await this.tasks.closeSystemIn(tx, mismatchTaskRef(p.id));
    }, PAYMENT_TX_OPTIONS);
    return this.forBooking(bookingId);
  }

  /**
   * Staff record that money in another currency went back, with the gateway's reference of the refund. The gateway must
   * confirm it: that reference, of this payment, for all of it, settled. Anything else changes nothing.
   */
  async recordReturn(paymentId: string, input: { version: number; providerRefundRef: string }, actor: AuditActor): Promise<PaymentMismatchView[]> {
    const { bookingId, providerAccountId, providerPaymentRef } = await this.find(paymentId);
    const row = await this.rowOf(this.prisma, paymentId);
    if (!row) throw notFound('payment_mismatch_not_found', 'This payment has no amount to resolve');
    if (row.state === 'returned' && row.returnedRef === input.providerRefundRef) return this.forBooking(bookingId);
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
    if (!this.isWhole(row, refund)) throw conflict('refund_amount_mismatch', 'The refund at the gateway is not for all of this money.');
    await runTransaction(this.prisma, async (tx) => {
      const locked = await this.lock(tx, bookingId, paymentId);
      if (locked.row.state === 'returned' && locked.row.returnedRef === refund.ref) return;
      this.assertHeld(locked.row, input.version);
      await this.returned(tx, locked.b, locked.p, locked.row, refund.ref, actor);
    }, PAYMENT_TX_OPTIONS);
    return this.forBooking(bookingId);
  }

  /**
   * The gateway's own word that a refund gave back money in another currency (a refund event). Null when it was recorded
   * or already was; otherwise the code of why it was not, for the event and its task.
   */
  async returnedByGateway(tx: Tx, b: LockedBooking, p: LockedPayment, refund: ProviderRefund): Promise<string | null> {
    const row = await this.rowOf(tx, p.id, true);
    if (!row) return 'refund_of_uncollected_payment';
    if (row.state === 'returned' && row.returnedRef === refund.ref) return refund.status === 'failed' || refund.status === 'cancelled' ? 'other_currency_refund_reversed' : null;
    if (row.state !== 'held' || !this.isWhole(row, refund)) return 'other_currency_refund_amount';
    if (refund.status !== 'succeeded') return refund.status === 'pending' ? 'other_currency_refund_pending' : 'other_currency_refund_failed';
    await this.returned(tx, b, p, row, refund.ref, SYSTEM_ACTOR);
    return null;
  }

  // ---- helpers ----

  private isWhole(row: MismatchRow, refund: ProviderRefund): boolean {
    return refund.amount.currency === row.reportedCurrency && refund.amount.amountMinor === row.reportedAmountMinor;
  }

  private async returned(tx: Tx, b: LockedBooking, p: LockedPayment, row: MismatchRow, ref: string, actor: AuditActor): Promise<void> {
    await this.resolve(tx, row, { state: 'returned', actorId: actor.type === 'staff' ? (actor.id ?? null) : null, returnedRef: ref });
    await this.ledger.postReturnedOtherCurrency(tx, b, p, { amountMinor: row.reportedAmountMinor, currency: row.reportedCurrency });
    await this.audit.record(tx, { actor, action: 'payments.mismatch.returned', entityType: 'Payment', entityId: p.id, context: { bookingId: b.id, amountMinor: row.reportedAmountMinor.toString(), currency: row.reportedCurrency } });
    await this.tasks.closeSystemIn(tx, mismatchTaskRef(p.id));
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
      data: { paymentId: p.id, bookingId: p.bookingId, expectedAmountMinor: p.amountMinor, expectedCurrency: p.currency, reportedAmountMinor: remote.amount.amountMinor, reportedCurrency: remote.amount.currency, state },
    });
    await this.recorded(tx, p, remote, state, source);
  }

  /** An attempt that had ended without money, collected after all: the row says what was really taken. */
  private async toHeld(tx: Tx, p: LockedPayment, row: MismatchRow, remote: ProviderPayment, source: string): Promise<void> {
    const n = await tx.paymentMismatch.updateMany({ where: { id: row.id, version: row.version, state: 'no_money' }, data: { state: 'held', reportedAmountMinor: remote.amount.amountMinor, reportedCurrency: remote.amount.currency, version: { increment: 1 } } });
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

  private async resolve(tx: Tx, row: MismatchRow, to: { state: 'accepted' | 'returned'; actorId: string | null; returnedRef?: string }): Promise<void> {
    const n = await tx.paymentMismatch.updateMany({
      where: { id: row.id, version: row.version, state: 'held' },
      data: { state: to.state, resolvedById: to.actorId, resolvedAt: new Date(), returnedRef: to.returnedRef ?? null, version: { increment: 1 } },
    });
    if (n.count !== 1) throw conflict('version_conflict', 'Someone else changed this. Reload and try again.');
  }

  /** One task per payment: opened once, and its words follow what happened (`changed`: something did). */
  private async tell(tx: Tx, b: LockedBooking, p: LockedPayment, words: string, changed = false): Promise<void> {
    if (changed && (await this.tasks.noteSystemIn(tx, mismatchTaskRef(p.id), words)) > 0) return;
    await this.tasks.createSystemIn(tx, { title: `Payment amount mismatch on booking ${b.reference}`, description: words, entityType: 'Payment', entityId: p.id, sourceRef: mismatchTaskRef(p.id) });
  }
}
