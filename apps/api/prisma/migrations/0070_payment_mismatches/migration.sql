-- Task 22.2 (plan docs/plans/22.2-stuck-payment-states.md): payment states that could get stuck have a way out.
-- Additive: two tables, columns with constant defaults (no rewrite), and two guards replaced.

-- A payment the gateway holds for another amount or currency than ours: what we asked for and what it says.
--   no_money: it ended without money. held: it was collected; the money waits for staff outside the payment plan.
--   accepted: staff applied it to the booking.
-- Otherwise it goes back, in one part or several, or is taken by the customer's bank; it is on hold while any of it is left.
-- "extra": the gateway collected what we asked, while other money of the booking was on hold.
--   returned: all of it went back. charged_back: none is left and the bank took some of it.
CREATE TYPE "PaymentMismatchState" AS ENUM ('no_money', 'held', 'accepted', 'returned', 'charged_back');
CREATE TYPE "PaymentMismatchMovementKind" AS ENUM ('refund', 'refund_reversed', 'chargeback', 'chargeback_reversed');
CREATE TABLE "payment_mismatches" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "expectedMinor" BIGINT NOT NULL,
    "expectedCurrency" CHAR(3) NOT NULL,
    "reportedMinor" BIGINT NOT NULL,
    "reportedCurrency" CHAR(3) NOT NULL,
    "state" "PaymentMismatchState" NOT NULL,
    "extra" BOOLEAN NOT NULL DEFAULT false,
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
  ADD CONSTRAINT "payment_mismatches_amounts_check" CHECK ("expectedMinor" > 0 AND "reportedMinor" >= 0 AND ("state" = 'no_money' OR "reportedMinor" > 0)),
  ADD CONSTRAINT "payment_mismatches_currency_check" CHECK ("reportedCurrency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "payment_mismatches_differs_check" CHECK ("extra" = ("expectedMinor" = "reportedMinor" AND "expectedCurrency" = "reportedCurrency")),
  -- A booking has one currency: money in another one can only go back.
  ADD CONSTRAINT "payment_mismatches_outcome_check" CHECK ("state" <> 'accepted' OR ("expectedCurrency" = "reportedCurrency" AND "resolvedById" IS NOT NULL)),
  ADD CONSTRAINT "payment_mismatches_returned_check" CHECK (("state" = 'returned') = ("returnedRef" IS NOT NULL) AND ("returnedRef" IS NULL OR char_length("returnedRef") BETWEEN 1 AND 255)),
  ADD CONSTRAINT "payment_mismatches_resolved_check" CHECK (("state" IN ('accepted', 'returned', 'charged_back')) = ("resolvedAt" IS NOT NULL) AND ("resolvedAt" IS NOT NULL OR "resolvedById" IS NULL));

-- What left, or came back to, money collected in another currency: one row per part, each with its ledger posting.
CREATE TABLE "payment_mismatch_movements" (
    "id" UUID NOT NULL,
    "mismatchId" UUID NOT NULL,
    "kind" "PaymentMismatchMovementKind" NOT NULL,
    "providerRef" TEXT NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "recordedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_mismatch_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_mismatch_movements_amount_check" CHECK ("amountMinor" > 0),
    CONSTRAINT "payment_mismatch_movements_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "payment_mismatch_movements_ref_check" CHECK (char_length("providerRef") BETWEEN 1 AND 255)
);
CREATE UNIQUE INDEX "payment_mismatch_movements_mismatchId_kind_providerRef_key" ON "payment_mismatch_movements"("mismatchId", "kind", "providerRef");
ALTER TABLE "payment_mismatch_movements" ADD CONSTRAINT "payment_mismatch_movements_mismatchId_fkey" FOREIGN KEY ("mismatchId") REFERENCES "payment_mismatches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- What is still on hold of one mismatch, in the currency it was collected in. In the booking's own currency its refunds
-- and disputes are the usual ones; in another one they are the movements above. A refund that is only on its way has not
-- given anything back yet.
CREATE FUNCTION public.mt_mismatch_left(mismatch uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN m."state" NOT IN ('held', 'returned', 'charged_back') THEN 0
    WHEN m."reportedCurrency" <> m."expectedCurrency" THEN m."reportedMinor" - COALESCE((
      SELECT sum(CASE WHEN v."kind" IN ('refund', 'chargeback') THEN v."amountMinor" ELSE -v."amountMinor" END) FROM payment_mismatch_movements v WHERE v."mismatchId" = m."id"), 0)
    WHEN p."status" <> 'succeeded' THEN 0
    ELSE GREATEST(0, p."amountMinor"
      - COALESCE((SELECT sum(r."amountMinor") FROM refunds r WHERE r."paymentId" = p."id" AND r."status" = 'succeeded'), 0)
      - COALESCE((SELECT sum(d."amountMinor") FROM disputes d WHERE d."paymentId" = p."id" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL), 0))
  END::bigint
  FROM payment_mismatches m JOIN payments p ON p."id" = m."paymentId" WHERE m."id" = mismatch
$$;

-- Whether a booking has money on hold for staff to decide on, in any currency. While it does, the customer is not asked
-- to pay again and the booking does not expire: the plan, checkout, links, reminders and the expiry all read this.
CREATE FUNCTION public.mt_booking_money_on_hold(booking uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM payment_mismatches m WHERE m."bookingId" = booking AND m."state" = 'held' AND public.mt_mismatch_left(m."id") > 0)
$$;

CREATE FUNCTION public.mt_mismatch_movement_insert() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  parent record;
BEGIN
  SELECT m."state", m."expectedCurrency", m."reportedCurrency" INTO parent FROM payment_mismatches m WHERE m."id" = NEW."mismatchId" FOR UPDATE;
  IF NOT FOUND OR parent."state" NOT IN ('held', 'returned', 'charged_back') OR parent."reportedCurrency" = parent."expectedCurrency" OR NEW."currency" <> parent."reportedCurrency" THEN
    RAISE EXCEPTION 'only money collected in another currency moves here, in that currency' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" IN ('refund', 'chargeback') THEN
    IF NEW."amountMinor" > public.mt_mismatch_left(NEW."mismatchId") THEN
      RAISE EXCEPTION 'more than is left of a payment mismatch cannot go back' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM payment_mismatch_movements v WHERE v."mismatchId" = NEW."mismatchId" AND v."providerRef" = NEW."providerRef" AND v."amountMinor" = NEW."amountMinor"
      AND v."kind" = CASE NEW."kind" WHEN 'refund_reversed' THEN 'refund'::"PaymentMismatchMovementKind" ELSE 'chargeback' END) THEN
    RAISE EXCEPTION 'only what went back can come back' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "payment_mismatch_movements_insert" BEFORE INSERT ON "payment_mismatch_movements" FOR EACH ROW EXECUTE FUNCTION public.mt_mismatch_movement_insert();
CREATE TRIGGER "payment_mismatch_movements_append_only" BEFORE UPDATE OR DELETE ON "payment_mismatch_movements" FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
CREATE TRIGGER "payment_mismatch_movements_no_truncate" BEFORE TRUNCATE ON "payment_mismatch_movements" FOR EACH STATEMENT EXECUTE FUNCTION public.mt_reject_modification();
REVOKE UPDATE, DELETE, TRUNCATE ON "payment_mismatch_movements" FROM mt_app;

-- Whether a payment already recorded as collected says something else than this.
CREATE FUNCTION public.mt_mismatch_contradicts(payment uuid, minor bigint, currency text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM payments p WHERE p."id" = payment AND p."status" IN ('succeeded', 'voided') AND (p."amountMinor" <> minor OR p."currency" <> currency))
$$;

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
    IF NEW."state" = 'held' AND public.mt_mismatch_contradicts(NEW."paymentId", NEW."reportedMinor", NEW."reportedCurrency") THEN
      RAISE EXCEPTION 'this payment is already recorded for something else' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."bookingId" IS DISTINCT FROM OLD."bookingId"
     OR NEW."expectedMinor" IS DISTINCT FROM OLD."expectedMinor" OR NEW."expectedCurrency" IS DISTINCT FROM OLD."expectedCurrency"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR (OLD."state" <> 'no_money' AND (NEW."reportedMinor" IS DISTINCT FROM OLD."reportedMinor" OR NEW."reportedCurrency" IS DISTINCT FROM OLD."reportedCurrency" OR NEW."extra" IS DISTINCT FROM OLD."extra")) THEN
    RAISE EXCEPTION 'what a payment mismatch recorded never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Who decided, when and with which refund stay as they were written.
  IF NEW."state" = OLD."state" AND OLD."state" IN ('accepted', 'returned', 'charged_back') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'a resolved payment mismatch never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."state" IS DISTINCT FROM OLD."state" THEN
    IF NOT ((OLD."state", NEW."state") IN (('no_money'::"PaymentMismatchState", 'held'::"PaymentMismatchState"), ('held', 'accepted'), ('held', 'returned'), ('held', 'charged_back'), ('returned', 'held'), ('charged_back', 'held'),
      ('returned', 'charged_back'), ('charged_back', 'returned'))) THEN
      RAISE EXCEPTION 'a payment mismatch cannot go from % to %', OLD."state", NEW."state" USING ERRCODE = 'check_violation';
    END IF;
    -- What went back or was taken says whether any is left, never the caller.
    IF (NEW."state" IN ('returned', 'charged_back') AND public.mt_mismatch_left(OLD."id") <> 0) OR (OLD."state" IN ('returned', 'charged_back') AND NEW."state" = 'held' AND public.mt_mismatch_left(OLD."id") <= 0) THEN
      RAISE EXCEPTION 'the movements of a payment mismatch say otherwise' USING ERRCODE = 'check_violation';
    END IF;
    -- With nothing left either way, the bank can still take what had already gone back, or give that back to us. Its
    -- disputes say which of the two it is. Money in another currency never gets here: no part of it goes beyond what is left.
    IF OLD."state" IN ('returned', 'charged_back') AND NEW."state" IN ('returned', 'charged_back') AND (OLD."reportedCurrency" <> OLD."expectedCurrency"
       OR (NEW."state" = 'charged_back') <> EXISTS (SELECT 1 FROM disputes d WHERE d."paymentId" = OLD."paymentId" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL)) THEN
      RAISE EXCEPTION 'the disputes of a payment mismatch say otherwise' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."state" = 'held' AND public.mt_mismatch_contradicts(NEW."paymentId", NEW."reportedMinor", NEW."reportedCurrency") THEN
      RAISE EXCEPTION 'this payment is already recorded for something else' USING ERRCODE = 'check_violation';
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

-- Refused credentials are tested again by the sweep: when next, and how many tests so far.
ALTER TABLE "provider_account_health" ADD COLUMN "retestAt" TIMESTAMPTZ(3), ADD COLUMN "retests" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "provider_account_health" ADD CONSTRAINT "provider_account_health_retests_check" CHECK ("retests" >= 0);
-- Accounts already out for that reason start being tested too.
UPDATE "provider_account_health" SET "retestAt" = clock_timestamp() WHERE "openUntil" >= '9999-12-31';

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
      SELECT 1 FROM public.payment_mismatches m WHERE m."paymentId" = OLD."id" AND m."state" = 'held' AND m."expectedMinor" = OLD."amountMinor"
        AND m."reportedMinor" = NEW."amountMinor" AND m."reportedCurrency" = OLD."currency")) THEN
    RAISE EXCEPTION 'the identity of a payment never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Nor does it succeed for what we asked while what was collected is recorded as something else.
  IF NEW."status" = 'succeeded' AND OLD."status" <> 'succeeded' AND EXISTS (
    SELECT 1 FROM public.payment_mismatches m WHERE m."paymentId" = OLD."id" AND m."state" <> 'no_money' AND (m."reportedMinor" <> NEW."amountMinor" OR m."reportedCurrency" <> NEW."currency")) THEN
    RAISE EXCEPTION 'this payment was collected for something else' USING ERRCODE = 'check_violation';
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
     AND NOT EXISTS (SELECT 1 FROM public.payment_mismatches m WHERE m."paymentId" = parent."paymentId" AND m."state" IN ('held', 'returned', 'charged_back') AND m."reportedCurrency" = NEW."currency") THEN
    RAISE EXCEPTION 'the entries of a payment are in its currency' USING ERRCODE = 'check_violation';
  END IF;
  IF parent."supplierPaymentId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM supplier_payments s WHERE s.id = parent."supplierPaymentId" AND (s.currency = NEW."currency" OR s."baseCurrency" = NEW."currency")) THEN
    RAISE EXCEPTION 'the entries of a supplier payment are in its currency or its bank currency' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;
