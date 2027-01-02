-- Task 25.1 (plan docs/plans/25.1-foreign-currency-chargeback.md): money a gateway collected in another currency than the
-- booking's has disputes too, and the bank can take it after it went back. One index, one foreign key and guards replaced;
-- no row is changed.

-- A dispute is in the currency that was collected, which may not be the payment's: the foreign key keeps everything else,
-- and the dispute's guard checks the currency.
CREATE UNIQUE INDEX "payments_id_bookingId_providerAccountId_mode_key" ON "payments"("id", "bookingId", "providerAccountId", "mode");
ALTER TABLE "disputes" DROP CONSTRAINT "disputes_payment_fkey";
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_payment_fkey" FOREIGN KEY ("paymentId", "bookingId", "providerAccountId", "mode") REFERENCES "payments"("id", "bookingId", "providerAccountId", "mode") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Whether the disputes of a payment are part of its booking's money. Money in another currency never makes its payment
-- succeed (the guards of 0070), and its disputes are never added to, or taken from, the booking's own currency. Everyone
-- who adds disputes up by booking asks this (checked by a test).
CREATE FUNCTION public.mt_disputes_count_for_booking(payment uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.payments p WHERE p."id" = payment AND p."status" = 'succeeded')
$$;

-- What the bank has of money collected in another currency, by its movements.
CREATE FUNCTION public.mt_mismatch_taken(mismatch uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(sum(CASE v."kind" WHEN 'chargeback' THEN v."amountMinor" ELSE -v."amountMinor" END), 0)::bigint
  FROM payment_mismatch_movements v WHERE v."mismatchId" = mismatch AND v."kind" IN ('chargeback', 'chargeback_reversed')
$$;

-- As in 0070, except that money in another currency is never below 0 either: what is owed to us is not "left".
CREATE OR REPLACE FUNCTION public.mt_mismatch_left(mismatch uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN m."state" NOT IN ('held', 'returned', 'charged_back') THEN 0
    WHEN m."reportedCurrency" <> m."expectedCurrency" THEN GREATEST(0, m."reportedMinor" - COALESCE((
      SELECT sum(CASE WHEN v."kind" IN ('refund', 'chargeback') THEN v."amountMinor" ELSE -v."amountMinor" END) FROM payment_mismatch_movements v WHERE v."mismatchId" = m."id"), 0))
    WHEN p."status" <> 'succeeded' THEN 0
    ELSE GREATEST(0, p."amountMinor"
      - COALESCE((SELECT sum(r."amountMinor") FROM refunds r WHERE r."paymentId" = p."id" AND r."status" = 'succeeded'), 0)
      - COALESCE((SELECT sum(d."amountMinor") FROM disputes d WHERE d."paymentId" = p."id" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL), 0))
  END::bigint
  FROM payment_mismatches m JOIN payments p ON p."id" = m."paymentId" WHERE m."id" = mismatch
$$;

-- As in 0070, except what one movement may take (see inside).
CREATE OR REPLACE FUNCTION public.mt_mismatch_movement_insert() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  parent record;
  gone bigint;
BEGIN
  SELECT m."state", m."expectedCurrency", m."reportedCurrency", m."reportedMinor", m."paymentId" INTO parent FROM payment_mismatches m WHERE m."id" = NEW."mismatchId" FOR UPDATE;
  IF NOT FOUND OR parent."state" NOT IN ('held', 'returned', 'charged_back') OR parent."reportedCurrency" = parent."expectedCurrency" OR NEW."currency" <> parent."reportedCurrency" THEN
    RAISE EXCEPTION 'only money collected in another currency moves here, in that currency' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" IN ('refund', 'chargeback') THEN
    -- Task 25.1: what was given back and what the bank took are each capped by what was collected. Together they can be more:
    -- the bank can take money that had already gone back. What a person records is never more than what is left.
    SELECT COALESCE(sum(CASE WHEN v."kind" = NEW."kind" THEN v."amountMinor" ELSE -v."amountMinor" END), 0) INTO gone FROM payment_mismatch_movements v
      WHERE v."mismatchId" = NEW."mismatchId" AND v."kind" IN (NEW."kind", CASE NEW."kind" WHEN 'refund' THEN 'refund_reversed'::"PaymentMismatchMovementKind" ELSE 'chargeback_reversed' END);
    IF NEW."amountMinor" > parent."reportedMinor" - gone OR (NEW."recordedById" IS NOT NULL AND NEW."amountMinor" > public.mt_mismatch_left(NEW."mismatchId")) THEN
      RAISE EXCEPTION 'more than is left of a payment mismatch cannot go back' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM payment_mismatch_movements v WHERE v."mismatchId" = NEW."mismatchId" AND v."providerRef" = NEW."providerRef" AND v."amountMinor" = NEW."amountMinor"
      AND v."kind" = CASE NEW."kind" WHEN 'refund_reversed' THEN 'refund'::"PaymentMismatchMovementKind" ELSE 'chargeback' END) THEN
    RAISE EXCEPTION 'only what went back can come back' USING ERRCODE = 'check_violation';
  END IF;
  -- Task 25.1: what the bank took, or gave back, is what its dispute says.
  IF NEW."kind" IN ('chargeback', 'chargeback_reversed') AND NOT EXISTS (
    SELECT 1 FROM disputes d WHERE d."paymentId" = parent."paymentId" AND d."providerDisputeRef" = NEW."providerRef" AND d."amountMinor" = NEW."amountMinor" AND d."currency" = NEW."currency"
      AND CASE NEW."kind" WHEN 'chargeback' THEN d."fundsWithdrawnAt" ELSE d."fundsReinstatedAt" END IS NOT NULL) THEN
    RAISE EXCEPTION 'the disputes of a payment mismatch say otherwise' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- As in 0070, except who says that the bank has money that had already gone back (see inside).
CREATE OR REPLACE FUNCTION public.mt_payment_mismatch_guard() RETURNS trigger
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
    -- With nothing left either way, the bank can still take what had already gone back, or give that back to us. In the
    -- booking's currency its disputes say which of the two it is. In another one the movements do (task 25.1): chargebacks
    -- recorded before their disputes were kept have no dispute.
    IF NEW."state" IN ('returned', 'charged_back') AND (CASE
         WHEN OLD."reportedCurrency" <> OLD."expectedCurrency" THEN (NEW."state" = 'charged_back') <> (public.mt_mismatch_taken(OLD."id") > 0)
         ELSE OLD."state" <> 'held' AND (NEW."state" = 'charged_back') <> EXISTS (SELECT 1 FROM disputes d WHERE d."paymentId" = OLD."paymentId" AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL)
       END) THEN
      RAISE EXCEPTION 'the disputes of a payment mismatch say otherwise' USING ERRCODE = 'check_violation';
    END IF;
    -- Task 25.1: money in another currency is "returned" by a refund of this payment that still stands.
    IF NEW."state" = 'returned' AND OLD."reportedCurrency" <> OLD."expectedCurrency" AND NOT EXISTS (
      SELECT 1 FROM payment_mismatch_movements v WHERE v."mismatchId" = OLD."id" AND v."kind" = 'refund' AND v."providerRef" = NEW."returnedRef"
        AND NOT EXISTS (SELECT 1 FROM payment_mismatch_movements r WHERE r."mismatchId" = OLD."id" AND r."kind" = 'refund_reversed' AND r."providerRef" = v."providerRef")) THEN
      RAISE EXCEPTION 'the refund of a returned payment mismatch is one of its own' USING ERRCODE = 'check_violation';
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

-- As in 0035, except the currency (see inside).
CREATE OR REPLACE FUNCTION public.mt_dispute_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  collected text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a dispute is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Review of the code, L2: a dispute starts with no funds posted, no evidence recorded and version 0.
    IF NEW."fundsWithdrawnAt" IS NOT NULL OR NEW."fundsReinstatedAt" IS NOT NULL OR NEW."evidenceSubmittedAt" IS NOT NULL
       OR NEW."evidenceSubmittedById" IS NOT NULL OR NEW."version" <> 0 THEN
      RAISE EXCEPTION 'a dispute starts with no funds and no evidence recorded' USING ERRCODE = 'check_violation';
    END IF;
    -- Task 25.1 (instead of the currency in disputes_payment_fkey): a dispute is about the money that was collected, so it is
    -- in that currency and in no other: the one the gateway reported when it is not the payment's.
    SELECT COALESCE((SELECT m."reportedCurrency" FROM payment_mismatches m WHERE m."paymentId" = p."id" AND m."state" <> 'no_money'), p."currency") INTO collected
      FROM payments p WHERE p."id" = NEW."paymentId";
    IF NEW."currency" IS DISTINCT FROM collected THEN
      RAISE EXCEPTION 'a dispute is in the currency that was collected' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."bookingId" IS DISTINCT FROM OLD."bookingId"
     OR NEW."providerAccountId" IS DISTINCT FROM OLD."providerAccountId" OR NEW."mode" IS DISTINCT FROM OLD."mode"
     OR NEW."currency" IS DISTINCT FROM OLD."currency" OR NEW."providerDisputeRef" IS DISTINCT FROM OLD."providerDisputeRef"
     OR NEW."amountMinor" IS DISTINCT FROM OLD."amountMinor" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR (OLD."fundsWithdrawnAt" IS NOT NULL AND NEW."fundsWithdrawnAt" IS DISTINCT FROM OLD."fundsWithdrawnAt")
     OR (OLD."fundsReinstatedAt" IS NOT NULL AND NEW."fundsReinstatedAt" IS DISTINCT FROM OLD."fundsReinstatedAt")
     OR (OLD."evidenceSubmittedAt" IS NOT NULL AND NEW."evidenceSubmittedAt" IS DISTINCT FROM OLD."evidenceSubmittedAt")
     OR (OLD."evidenceSubmittedById" IS NOT NULL AND NEW."evidenceSubmittedById" IS DISTINCT FROM OLD."evidenceSubmittedById") THEN
    RAISE EXCEPTION 'the identity of a dispute never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status", NEW."status") IN (
      ('open'::"DisputeStatus", 'evidence_submitted'::"DisputeStatus"), ('open', 'won'), ('open', 'lost'), ('open', 'closed'),
      ('evidence_submitted', 'won'), ('evidence_submitted', 'lost'), ('evidence_submitted', 'closed')
    )) THEN
      RAISE EXCEPTION 'dispute status cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."version" <= OLD."version" THEN
    RAISE EXCEPTION 'a change of a dispute bumps its version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- As in 0038, except that disputes in another currency are not taken from what is held in the booking's.
CREATE OR REPLACE FUNCTION public.privacy_active_trip_reason(p_customer uuid) RETURNS text
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH held AS (
    SELECT b.id, b."customerId", b.status, b."totalMinor",
      (SELECT COALESCE(sum(p."amountMinor"), 0) FROM public.payments p WHERE p."bookingId" = b.id AND p.status = 'succeeded')
      - (SELECT COALESCE(sum(r."amountMinor"), 0) FROM public.refunds r WHERE r."bookingId" = b.id AND r.status = 'succeeded')
      - (SELECT COALESCE(sum(d."amountMinor"), 0) FROM public.disputes d WHERE d."bookingId" = b.id AND public.mt_disputes_count_for_booking(d."paymentId") AND d."fundsWithdrawnAt" IS NOT NULL AND d."fundsReinstatedAt" IS NULL) AS net,
      (SELECT c."penaltyMinor" FROM public.cancellations c WHERE c."bookingId" = b.id) AS penalty
    FROM public.bookings b
    WHERE b."customerId" = p_customer OR EXISTS (SELECT 1 FROM public.payments q WHERE q."bookingId" = b.id AND q."payerCustomerId" = p_customer)
  )
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.bookings b WHERE b."customerId" = p_customer
                   AND b.status IN ('requested', 'approved', 'deposit_paid', 'confirmed')) THEN 'open_booking'
    WHEN EXISTS (SELECT 1 FROM public.bookings b WHERE b."customerId" = p_customer AND b.status = 'balance_paid'
                   AND b."returnDate" >= (pg_catalog.now() AT TIME ZONE 'Australia/Brisbane')::date) THEN 'trip_not_finished'
    WHEN EXISTS (SELECT 1 FROM public.payments p
                  WHERE (p."payerCustomerId" = p_customer OR p."bookingId" IN (SELECT b.id FROM public.bookings b WHERE b."customerId" = p_customer))
                    AND p.status IN ('created', 'pending', 'requires_action'))
      OR EXISTS (SELECT 1 FROM public.refunds r JOIN public.payments p ON p.id = r."paymentId"
                  WHERE (p."payerCustomerId" = p_customer OR r."bookingId" IN (SELECT b.id FROM public.bookings b WHERE b."customerId" = p_customer))
                    AND r.status IN ('requested', 'pending')) THEN 'live_payment'
    WHEN EXISTS (SELECT 1 FROM public.disputes d JOIN public.payments p ON p.id = d."paymentId"
                  WHERE (p."payerCustomerId" = p_customer OR d."bookingId" IN (SELECT b.id FROM public.bookings b WHERE b."customerId" = p_customer))
                    AND d.status IN ('open', 'evidence_submitted')) THEN 'open_dispute'
    -- Cancelled with a cancellation (task 6.4): only while more is held than the penalty it keeps.
    WHEN EXISTS (SELECT 1 FROM held h WHERE h.status = 'cancelled' AND h.penalty IS NOT NULL AND h.net > h.penalty) THEN 'refund_may_be_due'
    -- Cancelled before 0038 (no cancellation), declined or expired: any succeeded payment, as before.
    WHEN EXISTS (SELECT 1 FROM public.bookings b JOIN public.payments p ON p."bookingId" = b.id
                  WHERE (b."customerId" = p_customer OR p."payerCustomerId" = p_customer)
                    AND (b.status IN ('declined', 'expired') OR (b.status = 'cancelled' AND NOT EXISTS (SELECT 1 FROM public.cancellations c WHERE c."bookingId" = b.id)))
                    AND p.status = 'succeeded') THEN 'refund_may_be_due'
    WHEN EXISTS (SELECT 1 FROM held h WHERE h.net > h."totalMinor") THEN 'refund_may_be_due'
  END
$$;
