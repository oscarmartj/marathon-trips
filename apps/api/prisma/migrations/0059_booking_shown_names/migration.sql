-- Task 22.5: the race and package names the customer was shown when the booking was made. Only the original snapshot of a
-- new booking has them; the table is append-only, so existing rows stay without.
ALTER TABLE "booking_snapshots" ADD COLUMN "shownNames" JSONB;
