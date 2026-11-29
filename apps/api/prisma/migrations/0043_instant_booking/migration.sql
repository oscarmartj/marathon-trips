-- Task 10.4: instant booking (plan docs/plans/10.4-instant-booking.md, section 3).

-- ---- Packages: only an owner switches instant booking on, through its own route ----
-- Until 10.4 the flag had no effect and anyone with catalogue.package.manage could set it (CSV and API keys too):
-- from now on it confirms bookings, so every package starts with it off (nothing is deployed).
UPDATE "packages" SET "instantBooking" = false WHERE "instantBooking";
ALTER TABLE "packages" ADD COLUMN "instantBookingChangedAt" TIMESTAMPTZ(3), ADD COLUMN "instantBookingChangedById" UUID;
ALTER TABLE "packages" ADD CONSTRAINT "packages_instant_booking_owner" CHECK (
  NOT "instantBooking" OR ("autoConfirmOnDeposit" AND "instantBookingChangedById" IS NOT NULL AND "instantBookingChangedAt" IS NOT NULL)
);

-- ---- Bookings: approved by the system on a payment the gateway confirmed ----
ALTER TABLE "bookings" ADD COLUMN "approvedInstantly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_approved_instantly_check" CHECK (NOT "approvedInstantly" OR "approvedAt" IS NOT NULL);
CREATE FUNCTION public.mt_booking_approved_instantly_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."approvedInstantly" IS DISTINCT FROM OLD."approvedInstantly" THEN
    IF OLD."approvedInstantly" OR NOT (OLD."status" = 'requested' AND NEW."status" = 'approved') THEN
      RAISE EXCEPTION 'approvedInstantly is set only when a request becomes approved, and never cleared' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_approved_instantly_guard BEFORE UPDATE OF "approvedInstantly" ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION public.mt_booking_approved_instantly_guard();

-- ---- Payments: an attempt started on a booking request (no plan yet) ----
ALTER TABLE "payments" ADD COLUMN "instantRequest" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "payments" DROP CONSTRAINT "payments_target_check";
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_target_check" CHECK ("origin" = 'inbound' OR "targetScheduleItemId" IS NOT NULL OR "instantRequest"),
  ADD CONSTRAINT "payments_instant_request_check" CHECK (NOT "instantRequest" OR ("origin" = 'collection' AND "targetScheduleItemId" IS NULL));
CREATE FUNCTION public.mt_payment_instant_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."instantRequest" IS DISTINCT FROM OLD."instantRequest" THEN
      RAISE EXCEPTION 'instantRequest never changes' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."instantRequest" AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b."id" = NEW."bookingId" AND b."status" = 'requested') THEN
    RAISE EXCEPTION 'an instant request payment is only started on a booking request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_instant_request_guard BEFORE INSERT OR UPDATE OF "instantRequest" ON "payments"
  FOR EACH ROW EXECUTE FUNCTION public.mt_payment_instant_request_guard();
