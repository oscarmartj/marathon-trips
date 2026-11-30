-- Task 11.3: who was in an organiser export, one row per place (plan docs/plans/11.3-volume-limits.md).
-- The audit row of an export used to hold the whole list of places in its JSON (~175 KB for 5000 runners). It now holds
-- the count and a digest, and the places live here. Existing audit rows are not touched (they keep their inline list).
-- Also an index on bookings.requestedAt: the reports query filters a window of it, and EXPLAIN on 300,000 bookings went from a
-- parallel sequential scan (about 62 ms) to a bitmap index scan (1 ms for a day, 27 ms for 30 days); see docs/done/11.3.md.
-- Rollback (safe while no export has been made since): DROP TABLE "organiser_export_places"; DROP INDEX "bookings_requestedAt_idx".

CREATE TABLE "organiser_export_places" (
    "id" UUID NOT NULL,
    "auditLogId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,

    CONSTRAINT "organiser_export_places_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organiser_export_places_auditLogId_reference_slot_key" ON "organiser_export_places"("auditLogId", "reference", "slot");
CREATE INDEX "organiser_export_places_reference_idx" ON "organiser_export_places"("reference");

ALTER TABLE "organiser_export_places" ADD CONSTRAINT "organiser_export_places_auditLogId_fkey" FOREIGN KEY ("auditLogId") REFERENCES "audit_logs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "organiser_export_places" ADD CONSTRAINT "organiser_export_places_slot_check" CHECK ("slot" >= 1);

-- Append-only for every role (plan 4.9), like audit_logs.
CREATE TRIGGER organiser_export_places_append_only BEFORE UPDATE OR DELETE ON "organiser_export_places"
  FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
CREATE TRIGGER organiser_export_places_no_truncate BEFORE TRUNCATE ON "organiser_export_places"
  FOR EACH STATEMENT EXECUTE FUNCTION public.mt_reject_modification();
REVOKE UPDATE, DELETE ON "organiser_export_places" FROM mt_app;

-- Reports filter bookings by a window of requestedAt (reports/engine.ts). Plain CREATE INDEX: writers to bookings wait for the build
-- (a moment at today's volume; a 300,000-row table builds in seconds).
CREATE INDEX "bookings_requestedAt_idx" ON "bookings"("requestedAt");
