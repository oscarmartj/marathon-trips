import type { Prisma } from '../../generated/prisma/client';
import type { EntityDef } from '../../platform/entities/entity-registry';

type Tx = Prisma.TransactionClient;

/**
 * How each payments table reaches its customer (plan 0.1, 4.9; task 5.5 runs the handlers). Plans and attempts hold no
 * personal data; a matched webhook's raw body can, so erasure empties it (erasure_clears_matched_webhook_raw_body).
 * Provider accounts and rejections have no customer.
 */
export const PAYMENT_ENTITIES: EntityDef[] = [
  { entityType: 'ProviderAccount', model: 'ProviderAccount' },
  { entityType: 'WebhookRejection', model: 'WebhookRejection' },
  // The business's own payee details: no customer (task 3.4).
  { entityType: 'PaymentMethodConfig', model: 'PaymentMethodConfig' },
  {
    entityType: 'Payment', model: 'Payment', customerLink: { kind: 'column', column: 'payerCustomerId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.payment.findMany({ where: { payerCustomerId: customerId }, select: { bookingId: true, method: true, amountMinor: true, currency: true, status: true, createdAt: true, succeededAt: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'PaymentSchedule', model: 'PaymentSchedule', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.paymentSchedule.findMany({ where: { booking: { customerId } }, select: { id: true, bookingId: true, version: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'PaymentScheduleItem', model: 'PaymentScheduleItem', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      // Task 22.7: replaced lines are kept and labelled, current ones first. The version is the payment plan's, not the
      // booking's (a cancellation or an expired approval replaces lines too), and a replaced line is never written again,
      // so its `updatedAt` is when it was replaced.
      export: async (tx: Tx, customerId) => {
        const rows = await tx.paymentScheduleItem.findMany({
          where: { schedule: { booking: { customerId } } },
          select: { bookingId: true, kind: true, sequence: true, amountMinor: true, currency: true, dueDate: true, state: true, supersededInVersion: true, updatedAt: true },
          orderBy: [{ bookingId: 'asc' }, { planVersion: 'asc' }, { sequence: 'asc' }],
        });
        return rows
          .map(({ supersededInVersion, updatedAt, ...r }) => ({ ...r, current: r.state === 'active', replacedInPaymentPlanVersion: supersededInVersion, replacedAt: r.state === 'active' ? null : updatedAt }))
          .sort((a, b) => (a.replacedInPaymentPlanVersion ?? 0) - (b.replacedInPaymentPlanVersion ?? 0));
      },
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'TermsAcceptance', model: 'TermsAcceptance', customerLink: { kind: 'column', column: 'customerId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.termsAcceptance.findMany({ where: { customerId }, select: { bookingId: true, documentSlug: true, locale: true, contentVersion: true, textDigest: true, acceptedAt: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'WebhookEvent', model: 'WebhookEvent', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      // Provider events are internal records (task 5.5): only the owner's `full` export lists them.
      export: async (tx: Tx, customerId, opts) => (opts?.audience === 'full' ? tx.webhookEvent.findMany({ where: { booking: { customerId } }, select: { bookingId: true, type: true, receivedAt: true, status: true } }) : []),
      anonymise: async (tx: Tx, customerId) => {
        await tx.webhookEvent.updateMany({ where: { booking: { customerId }, rawBody: { not: null } }, data: { rawBody: null } });
      },
    },
  },
  {
    // Task 3.3: a refund's reason is staff's free text about the customer (task 4.5): erasure empties it.
    entityType: 'Refund', model: 'Refund', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.refund.findMany({ where: { payment: { booking: { customerId } } }, select: { bookingId: true, amountMinor: true, currency: true, status: true, origin: true, createdAt: true, succeededAt: true } }),
      anonymise: async (tx: Tx, customerId) => {
        await tx.refund.updateMany({ where: { payment: { booking: { customerId } }, reason: { not: null } }, data: { reason: null } });
        // Task 4.5 (P13): a manual refund keeps only a masked hint of where it went once it left `requested` (erasure is
        // refused while one is requested); that hint goes too.
        await tx.refund.updateMany({ where: { payment: { booking: { customerId } }, destinationHint: { not: null } }, data: { destinationHint: null } });
      },
    },
  },
  {
    // Task 4.5: a dispute holds codes, amounts and dates only; erasure is refused while one is open (0035).
    entityType: 'Dispute', model: 'Dispute', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.dispute.findMany({ where: { payment: { booking: { customerId } } }, select: { bookingId: true, amountMinor: true, currency: true, status: true, reasonCode: true, createdAt: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    // Task 22.2: amounts and codes of a payment the gateway held for another amount; nothing personal to erase.
    entityType: 'PaymentMismatch', model: 'PaymentMismatch', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.paymentMismatch.findMany({ where: { payment: { booking: { customerId } } }, select: { bookingId: true, expectedMinor: true, expectedCurrency: true, reportedMinor: true, reportedCurrency: true, state: true, createdAt: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    entityType: 'PaymentMismatchMovement', model: 'PaymentMismatchMovement', customerLink: { kind: 'via', entityType: 'PaymentMismatch', column: 'mismatchId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.paymentMismatchMovement.findMany({ where: { mismatch: { payment: { booking: { customerId } } } }, select: { kind: true, amountMinor: true, currency: true, createdAt: true } }),
      anonymise: async () => undefined,
    },
  },
  {
    // Task 3.3: the ledger holds no personal data (codes, amounts, ids) and is kept when a customer is erased.
    entityType: 'LedgerTransaction', model: 'LedgerTransaction', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: { export: async () => [], anonymise: async () => undefined },
  },
  {
    entityType: 'LedgerEntry', model: 'LedgerEntry', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: { export: async () => [], anonymise: async () => undefined },
  },
  { entityType: 'LedgerAccount', model: 'LedgerAccount' },
  // Task 4.6: settlements, reconciliation runs and numbers hold gateway references, codes and amounts: no customer.
  { entityType: 'Settlement', model: 'Settlement' },
  { entityType: 'SettlementLine', model: 'SettlementLine' },
  { entityType: 'ReconciliationRun', model: 'ReconciliationRun' },
  { entityType: 'ReceiptNumber', model: 'ReceiptNumber' },
  {
    entityType: 'SettlementLineMatch', model: 'SettlementLineMatch', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: { export: async () => [], anonymise: async () => undefined },
  },
  // Task 4.6: receipts and notes are kept as financial records when a customer is erased; they hold no personal data
  // (no name, email or address: plan 4.6, section 4.5), so there is nothing to redact.
  ...(['Receipt', 'ReceiptNote'] as const).map((model): EntityDef => ({
    entityType: model, model, customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => (model === 'Receipt'
        ? tx.receipt.findMany({ where: { payment: { booking: { customerId } } }, select: { number: true, bookingId: true, amountMinor: true, currency: true, issuedAt: true } })
        : tx.receiptNote.findMany({ where: { receipt: { payment: { booking: { customerId } } } }, select: { number: true, kind: true, bookingId: true, amountMinor: true, currency: true, issuedAt: true } })),
      anonymise: async () => undefined,
    },
  })),
  {
    // Task 5.1: a link holds no personal data, but it is a way into the customer's booking: erasure revokes it and drops
    // its token hash, so nothing can use it again.
    entityType: 'PaymentLink', model: 'PaymentLink', customerLink: { kind: 'via', entityType: 'Booking', column: 'bookingId' },
    handlers: {
      export: (tx: Tx, customerId) => tx.paymentLink.findMany({ where: { booking: { customerId } }, select: { bookingId: true, status: true, expiresAt: true, createdAt: true, usedAt: true, revokedAt: true } }),
      anonymise: async (tx: Tx, customerId) => {
        // Lock order Booking → Payment → PaymentLink (review round 1, point 3): the customer's bookings first, so a payment
        // succeeding through one of these links cannot interleave with the revocation.
        await tx.$queryRaw`SELECT id FROM bookings WHERE "customerId" = ${customerId}::uuid ORDER BY id FOR UPDATE`;
        await tx.paymentLink.updateMany({ where: { booking: { customerId }, status: 'active' }, data: { status: 'revoked', revokedAt: new Date(), tokenHash: null } });
        await tx.paymentLink.updateMany({ where: { booking: { customerId }, status: { in: ['revoked', 'used'] }, tokenHash: { not: null } }, data: { tokenHash: null } });
      },
    },
  },
];
