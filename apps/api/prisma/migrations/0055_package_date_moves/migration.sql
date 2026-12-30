-- Task 22.1 (plan docs/plans/22.1-move-package-dates.md): moving the dates of a package together with its live bookings.
-- One append-only record per move, and the amendment of every booking it moved points at it.

-- The new value is not used in this file: PostgreSQL refuses a value added in the same transaction. The functions below
-- compare it as text, when they run.
ALTER TYPE "BookingAmendmentChange" ADD VALUE IF NOT EXISTS 'dates';

CREATE TABLE "package_date_moves" (
    "id" UUID NOT NULL,
    "packageId" UUID NOT NULL,
    "fromCheckInDate" DATE NOT NULL,
    "fromCheckOutDate" DATE NOT NULL,
    "fromBalanceDueDate" DATE NOT NULL,
    "toCheckInDate" DATE NOT NULL,
    "toCheckOutDate" DATE NOT NULL,
    "toBalanceDueDate" DATE NOT NULL,
    "bookings" INTEGER NOT NULL,
    "actorUserId" UUID NOT NULL,
    "requestKeyHash" CHAR(64) NOT NULL,
    "requestBodyHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_date_moves_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "package_date_moves_requestKeyHash_key" ON "package_date_moves"("requestKeyHash");
CREATE INDEX "package_date_moves_packageId_idx" ON "package_date_moves"("packageId");
ALTER TABLE "package_date_moves" ADD CONSTRAINT "package_date_moves_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "packages"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "booking_amendments" ADD COLUMN "packageDateMoveId" UUID;
CREATE INDEX "booking_amendments_packageDateMoveId_idx" ON "booking_amendments"("packageDateMoveId");
ALTER TABLE "booking_amendments" ADD CONSTRAINT "booking_amendments_packageDateMoveId_fkey" FOREIGN KEY ("packageDateMoveId") REFERENCES "package_date_moves"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Constraints and triggers that Prisma cannot express.
ALTER TABLE "package_date_moves"
  ADD CONSTRAINT "package_date_moves_dates_check" CHECK (
    "toCheckOutDate" > "toCheckInDate" AND "toBalanceDueDate" <= "toCheckInDate" AND "bookings" >= 0
    -- The package itself may already have the new dates, when only its bookings were behind.
    AND ("bookings" > 0 OR ("fromCheckInDate", "fromCheckOutDate", "fromBalanceDueDate") IS DISTINCT FROM ("toCheckInDate", "toCheckOutDate", "toBalanceDueDate")));
CREATE TRIGGER package_date_moves_append_only BEFORE UPDATE OR DELETE ON "package_date_moves"
  FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
CREATE TRIGGER package_date_moves_no_truncate BEFORE TRUNCATE ON "package_date_moves"
  FOR EACH STATEMENT EXECUTE FUNCTION public.mt_reject_modification();

-- A move never touches the price.
ALTER TABLE "booking_amendments"
  ADD CONSTRAINT "booking_amendments_move_check" CHECK ("packageDateMoveId" IS NULL OR ("initiatedBy" = 'staff' AND "priceDifferenceMinor" = 0 AND "basisDriftMinor" = 0));

-- Replaces the 0029 version. The dates of a booking only change with the move of its own package, and that move may also
-- take bookings that have not paid their deposit yet (requested, approved). Everything else is as in 0029.
CREATE OR REPLACE FUNCTION public.mt_booking_amendment_insert() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  b record;
BEGIN
  SELECT "status"::text AS "status", "currentSnapshotVersion", "packageId" INTO b FROM public.bookings WHERE "id" = NEW."bookingId";
  IF NOT FOUND OR b."currentSnapshotVersion" <> NEW."toVersion"
     OR NOT (b."status" IN ('deposit_paid', 'confirmed', 'balance_paid') OR (NEW."packageDateMoveId" IS NOT NULL AND b."status" IN ('requested', 'approved'))) THEN
    RAISE EXCEPTION 'a booking is only changed after its deposit, to its current snapshot' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."packageDateMoveId" IS NOT NULL AND NEW."changes"::text[] <> ARRAY['dates']) OR (NEW."packageDateMoveId" IS NULL AND 'dates' = ANY(NEW."changes"::text[])) THEN
    RAISE EXCEPTION 'only the move of a package changes the dates of a booking, and it changes nothing else' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."packageDateMoveId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.package_date_moves m WHERE m."id" = NEW."packageDateMoveId" AND m."packageId" = b."packageId") THEN
    RAISE EXCEPTION 'a booking is only moved by the move of its own package' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.booking_snapshots s WHERE s."bookingId" = NEW."bookingId" AND s."version" = NEW."fromVersion" AND s."totalMinor" = NEW."previousTotalMinor")
     OR NOT EXISTS (SELECT 1 FROM public.booking_snapshots s WHERE s."bookingId" = NEW."bookingId" AND s."version" = NEW."toVersion" AND s."kind" = 'amendment' AND s."totalMinor" = NEW."newTotalMinor") THEN
    RAISE EXCEPTION 'an amendment''s totals are those of its two snapshots' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
