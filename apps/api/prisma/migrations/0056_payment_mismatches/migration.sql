-- Task 22.2 (plan docs/plans/22.2-stuck-payment-states.md): payment states that could get stuck have a way out.
-- Additive: one table, one column with a constant default (no rewrite), and two guards replaced.

-- A payment the gateway holds for another amount or currency than ours: what we asked for and what it says.
--   no_money: it ended without money. held: it was collected; the money waits for staff outside the payment plan.
--   accepted: staff applied it to the booking. returned: money in another currency that went back to the customer.
CREATE TYPE "PaymentMismatchState" AS ENUM ('no_money', 'held', 'accepted', 'returned');
CREATE TABLE "payment_mismatches" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "expectedAmountMinor" BIGINT NOT NULL,
    "expectedCurrency" CHAR(3) NOT NULL,
    "reportedAmountMinor" BIGINT NOT NULL,
    "reportedCurrency" CHAR(3) NOT NULL,
    "state" "PaymentMismatchState" NOT NULL,
    "returnedRef" TEXT,
    "resolvedById" UUID,
    "resolvedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_mismatches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "payment_mismatches_paymentId_key" ON "payment_mismatches"("paymentId");
CREATE UNIQUE INDEX "payment_mismatches_paymentId_bookingId_expectedCurrency_key" ON "payment_mismatches"("paymentId", "bookingId", "expectedCurrency");
CREATE INDEX "payment_mismatches_bookingId_idx" ON "payment_mismatches"("bookingId");
ALTER TABLE "payment_mismatches" ADD CONSTRAINT "payment_mismatches_payment_fkey" FOREIGN KEY ("paymentId", "bookingId", "expectedCurrency") REFERENCES "payments"("id", "bookingId", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "payment_mismatches"
  ADD CONSTRAINT "payment_mismatches_amounts_check" CHECK ("expectedAmountMinor" > 0 AND "reportedAmountMinor" >= 0 AND ("state" = 'no_money' OR "reportedAmountMinor" > 0)),
  ADD CONSTRAINT "payment_mismatches_currency_check" CHECK ("reportedCurrency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "payment_mismatches_differs_check" CHECK ("expectedAmountMinor" <> "reportedAmountMinor" OR "expectedCurrency" <> "reportedCurrency"),
  -- A booking has one currency: money in another one can only go back, and money in its own goes back as a refund.
  ADD CONSTRAINT "payment_mismatches_outcome_check" CHECK (("state" <> 'accepted' OR ("expectedCurrency" = "reportedCurrency" AND "resolvedById" IS NOT NULL)) AND ("state" <> 'returned' OR "expectedCurrency" <> "reportedCurrency")),
  ADD CONSTRAINT "payment_mismatches_returned_check" CHECK (("state" = 'returned') = ("returnedRef" IS NOT NULL) AND ("returnedRef" IS NULL OR char_length("returnedRef") BETWEEN 1 AND 255)),
  ADD CONSTRAINT "payment_mismatches_resolved_check" CHECK (("state" IN ('accepted', 'returned')) = ("resolvedAt" IS NOT NULL));

CREATE FUNCTION public.mt_payment_mismatch_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a payment mismatch is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."state" NOT IN ('no_money', 'held') THEN
      RAISE EXCEPTION 'a payment mismatch starts without money or held' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."bookingId" IS DISTINCT FROM OLD."bookingId"
     OR NEW."expectedAmountMinor" IS DISTINCT FROM OLD."expectedAmountMinor" OR NEW."expectedCurrency" IS DISTINCT FROM OLD."expectedCurrency"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR (OLD."state" <> 'no_money' AND (NEW."reportedAmountMinor" IS DISTINCT FROM OLD."reportedAmountMinor" OR NEW."reportedCurrency" IS DISTINCT FROM OLD."reportedCurrency")) THEN
    RAISE EXCEPTION 'what a payment mismatch recorded never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."state" IS DISTINCT FROM OLD."state" THEN
    IF NOT ((OLD."state", NEW."state") IN (('no_money'::"PaymentMismatchState", 'held'::"PaymentMismatchState"), ('held', 'accepted'), ('held', 'returned'))) THEN
      RAISE EXCEPTION 'a payment mismatch cannot go from % to %', OLD."state", NEW."state" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."version" <= OLD."version" THEN
      RAISE EXCEPTION 'a change of a payment mismatch bumps its version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "payment_mismatches_guard" BEFORE INSERT OR UPDATE OR DELETE ON "payment_mismatches" FOR EACH ROW EXECUTE FUNCTION public.mt_payment_mismatch_guard();
CREATE TRIGGER "payment_mismatches_no_truncate" BEFORE TRUNCATE ON "payment_mismatches" FOR EACH STATEMENT EXECUTE FUNCTION public.mt_reject_modification();
REVOKE DELETE, TRUNCATE ON "payment_mismatches" FROM mt_app;

-- What a reconciliation could not read at the gateway, item by item (kind, the gateway's reference and a code).
ALTER TABLE "reconciliation_runs" ADD COLUMN "unreadItems" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_unread_check" CHECK (jsonb_typeof("unreadItems") = 'array');

-- The payment guard of 0053, except for the amount (see inside).
CREATE OR REPLACE FUNCTION public.mt_payment_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a payment is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'created' THEN
      RAISE EXCEPTION 'a payment attempt starts as created' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."bookingId" IS DISTINCT FROM OLD."bookingId" OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."origin" IS DISTINCT FROM OLD."origin" OR NEW."attemptNumber" IS DISTINCT FROM OLD."attemptNumber"
     OR NEW."targetScheduleItemId" IS DISTINCT FROM OLD."targetScheduleItemId" OR NEW."payerCustomerId" IS DISTINCT FROM OLD."payerCustomerId"
     OR NEW."providerAccountId" IS DISTINCT FROM OLD."providerAccountId" OR NEW."mode" IS DISTINCT FROM OLD."mode"
     OR NEW."adapterKey" IS DISTINCT FROM OLD."adapterKey" OR NEW."method" IS DISTINCT FROM OLD."method"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
     OR NEW."pendingExpiresAt" IS DISTINCT FROM OLD."pendingExpiresAt" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."paymentLinkId" IS DISTINCT FROM OLD."paymentLinkId" OR NEW."payerReference" IS DISTINCT FROM OLD."payerReference"
     OR NEW."presentation" IS DISTINCT FROM OLD."presentation"
     OR (OLD."providerPaymentRef" IS NOT NULL AND NEW."providerPaymentRef" IS DISTINCT FROM OLD."providerPaymentRef")
     OR (OLD."succeededAt" IS NOT NULL AND NEW."succeededAt" IS DISTINCT FROM OLD."succeededAt") THEN
    RAISE EXCEPTION 'the identity of a payment never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Task 22.2: the amount changes once at most, when the payment succeeds, to what the gateway really collected, and only
  -- if the mismatch recorded for it says exactly that amount in the payment's currency.
  IF NEW."amountMinor" IS DISTINCT FROM OLD."amountMinor" AND NOT (
    OLD."status" NOT IN ('succeeded', 'voided') AND NEW."status" = 'succeeded' AND EXISTS (
      SELECT 1 FROM public.payment_mismatches m WHERE m."paymentId" = OLD."id" AND m."state" = 'held' AND m."expectedAmountMinor" = OLD."amountMinor"
        AND m."reportedAmountMinor" = NEW."amountMinor" AND m."reportedCurrency" = OLD."currency")) THEN
    RAISE EXCEPTION 'the identity of a payment never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status", NEW."status") IN (
      ('created'::"PaymentStatus", 'requires_action'::"PaymentStatus"), ('created', 'pending'), ('created', 'succeeded'), ('created', 'failed'), ('created', 'cancelled'), ('created', 'expired'),
      ('requires_action', 'pending'), ('requires_action', 'succeeded'), ('requires_action', 'failed'), ('requires_action', 'cancelled'), ('requires_action', 'expired'),
      ('pending', 'succeeded'), ('pending', 'failed'),
      ('failed', 'succeeded'), ('cancelled', 'succeeded'), ('expired', 'succeeded'),
      ('succeeded', 'voided')
    )) THEN
      RAISE EXCEPTION 'payment status cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'voided' AND OLD."origin" <> 'inbound' THEN
      RAISE EXCEPTION 'only a confirmed transfer can be voided' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."version" <= OLD."version" THEN
      RAISE EXCEPTION 'a change of payment status bumps its version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- The ledger entry guard of 0040, plus the other currency (see inside).
CREATE OR REPLACE FUNCTION public.mt_ledger_entry_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  parent record;
BEGIN
  SELECT t."createdTxId", t."bookingId", t."paymentId", t."supplierPaymentId" INTO parent FROM ledger_transactions t WHERE t.id = NEW."transactionId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a ledger entry needs its transaction' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF parent."createdTxId" IS DISTINCT FROM pg_current_xact_id()::text::bigint THEN
    RAISE EXCEPTION 'entries cannot be added to a committed ledger transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."bookingId" IS DISTINCT FROM parent."bookingId" THEN
    RAISE EXCEPTION 'a ledger entry carries the booking of its transaction' USING ERRCODE = 'check_violation';
  END IF;
  -- Task 22.2: money a gateway collected in another currency than ours is posted in the currency it is in.
  IF parent."paymentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = parent."paymentId" AND p.currency = NEW."currency")
     AND NOT EXISTS (SELECT 1 FROM public.payment_mismatches m WHERE m."paymentId" = parent."paymentId" AND m."state" IN ('held', 'returned') AND m."reportedCurrency" = NEW."currency") THEN
    RAISE EXCEPTION 'the entries of a payment are in its currency' USING ERRCODE = 'check_violation';
  END IF;
  IF parent."supplierPaymentId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM supplier_payments s WHERE s.id = parent."supplierPaymentId" AND (s.currency = NEW."currency" OR s."baseCurrency" = NEW."currency")) THEN
    RAISE EXCEPTION 'the entries of a supplier payment are in its currency or its bank currency' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;
