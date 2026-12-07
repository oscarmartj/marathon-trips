-- Task 16.1a: a race's catalogue of extras (plan docs/plans/16.1a-race-extras-catalogue.md). Each existing extra
-- becomes a package's offer of a catalogue entry and keeps its id, so price version rates, booking lines, stored price
-- terms, quotes and snapshots keep pointing at the same row: no total changes. kind, name, description, pricingUnit and
-- availableTo stay on "extras" as a read copy of the entry, kept by the triggers below.
-- Rollback (safe at any time; the enum value "experience" stays, unused rows of it must be changed first):
--   DROP TRIGGER extras_catalogue_copy ON "extras"; DROP TRIGGER race_extras_propagate ON "race_extras";
--   DROP TRIGGER race_extras_race_immutable ON "race_extras"; DROP TRIGGER packages_extras_same_race ON "packages";
--   DROP TRIGGER race_editions_extras_same_race ON "race_editions";
--   DROP FUNCTION public.mt_extras_catalogue_copy(), public.mt_race_extras_propagate(), public.mt_race_extras_race_immutable(),
--     public.mt_packages_extras_same_race(), public.mt_race_editions_extras_same_race();
--   DROP INDEX "extras_package_race_extra_live_key"; DROP INDEX "extras_raceExtraId_idx";
--   ALTER TABLE "extras" DROP COLUMN "raceExtraId"; DROP TABLE "race_extras";

-- AlterEnum (not used by this migration, so it may run in the same transaction)
ALTER TYPE "ExtraKind" ADD VALUE IF NOT EXISTS 'experience' AFTER 'excursion';

-- CreateTable
CREATE TABLE "race_extras" (
    "id" UUID NOT NULL,
    "raceId" UUID NOT NULL,
    "kind" "ExtraKind" NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB NOT NULL,
    "pricingUnit" "PricingUnit" NOT NULL,
    "availableTo" "ExtraAudience" NOT NULL DEFAULT 'all',
    "archivedAt" TIMESTAMPTZ(3),
    "archivedById" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "race_extras_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "race_extras_id_raceId_key" ON "race_extras"("id", "raceId");
CREATE INDEX "race_extras_raceId_idx" ON "race_extras"("raceId");
ALTER TABLE "race_extras" ADD CONSTRAINT "race_extras_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "races"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "race_extras" ADD CONSTRAINT "race_extras_archived_by_check" CHECK ("archivedById" IS NULL OR "archivedAt" IS NOT NULL);

ALTER TABLE "extras" ADD COLUMN "raceExtraId" UUID;

-- BEGIN race extras backfill (the test runs this block again, so it only touches extras without an entry)
-- Extras of the same race with the same kind, pricing unit, audience, name and description become one entry. `dup`
-- numbers the not-withdrawn copies of one key inside one package (createdAt, id), so two identical extras of one
-- package go to two entries and the unique index "one offer of an entry per package not withdrawn" holds; withdrawn
-- extras always join dup 1. An entry with no offer that is both not withdrawn and in a package not deleted is
-- archived. The entry id is derived from the key, so the two statements below agree without a mapping table.
WITH src AS (
  SELECT x."id", x."packageId", e."raceId", x."kind", x."pricingUnit", x."availableTo", x."name", x."description", x."createdAt",
         x."deletedAt" IS NULL AS offered, (x."deletedAt" IS NULL AND p."deletedAt" IS NULL) AS live
  FROM "extras" x JOIN "packages" p ON p."id" = x."packageId" JOIN "race_editions" e ON e."id" = p."editionId"
  WHERE x."raceExtraId" IS NULL
), ranked AS (
  SELECT s.*, CASE WHEN s.offered THEN row_number() OVER (
    PARTITION BY s."packageId", s."raceId", s."kind", s."pricingUnit", s."availableTo", s."name", s."description", s.offered
    ORDER BY s."createdAt", s."id") ELSE 1 END AS dup
  FROM src s
)
INSERT INTO "race_extras" ("id", "raceId", "kind", "name", "description", "pricingUnit", "availableTo", "archivedAt", "createdAt", "updatedAt")
SELECT md5(concat_ws('|', r."raceId", r."kind", r."pricingUnit", r."availableTo", r."name"::text, r."description"::text, r.dup))::uuid,
       r."raceId", r."kind", (array_agg(r."name"))[1], (array_agg(r."description"))[1], r."pricingUnit", r."availableTo",
       CASE WHEN bool_or(r.live) THEN NULL ELSE CURRENT_TIMESTAMP END, min(r."createdAt"), CURRENT_TIMESTAMP
FROM ranked r
GROUP BY r."raceId", r."kind", r."pricingUnit", r."availableTo", r."name", r."description", r.dup;

WITH src AS (
  SELECT x."id", x."packageId", e."raceId", x."kind", x."pricingUnit", x."availableTo", x."name", x."description", x."createdAt",
         x."deletedAt" IS NULL AS offered, (x."deletedAt" IS NULL AND p."deletedAt" IS NULL) AS live
  FROM "extras" x JOIN "packages" p ON p."id" = x."packageId" JOIN "race_editions" e ON e."id" = p."editionId"
  WHERE x."raceExtraId" IS NULL
), ranked AS (
  SELECT s.*, CASE WHEN s.offered THEN row_number() OVER (
    PARTITION BY s."packageId", s."raceId", s."kind", s."pricingUnit", s."availableTo", s."name", s."description", s.offered
    ORDER BY s."createdAt", s."id") ELSE 1 END AS dup
  FROM src s
)
UPDATE "extras" x
SET "raceExtraId" = md5(concat_ws('|', r."raceId", r."kind", r."pricingUnit", r."availableTo", r."name"::text, r."description"::text, r.dup))::uuid
FROM ranked r
WHERE x."id" = r."id";
-- END race extras backfill

ALTER TABLE "extras" ALTER COLUMN "raceExtraId" SET NOT NULL;
CREATE INDEX "extras_raceExtraId_idx" ON "extras"("raceExtraId");
ALTER TABLE "extras" ADD CONSTRAINT "extras_raceExtraId_fkey" FOREIGN KEY ("raceExtraId") REFERENCES "race_extras"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- One live offer of an entry per package.
CREATE UNIQUE INDEX "extras_package_race_extra_live_key" ON "extras"("packageId", "raceExtraId") WHERE "deletedAt" IS NULL;

-- An offer's copy of the entry's fields never differs from the entry, the entry belongs to the package's race, and an
-- offer never moves to another package or entry. The entry is read FOR SHARE, so a concurrent rename or archive waits
-- for this offer's transaction (or this offer waits for it) and the copy is never stale (plan review, point 2).
CREATE FUNCTION public.mt_extras_catalogue_copy() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  entry record;
  package_race uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."packageId" IS DISTINCT FROM OLD."packageId" OR NEW."raceExtraId" IS DISTINCT FROM OLD."raceExtraId") THEN
    RAISE EXCEPTION 'extra_offer_immutable: an offer never moves to another package or catalogue entry' USING ERRCODE = 'check_violation';
  END IF;
  SELECT x."raceId", x."kind", x."name", x."description", x."pricingUnit", x."availableTo" INTO entry
    FROM "race_extras" x WHERE x."id" = NEW."raceExtraId" FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'extra_entry_missing: the catalogue entry does not exist' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT e."raceId" INTO package_race FROM "packages" p JOIN "race_editions" e ON e."id" = p."editionId" WHERE p."id" = NEW."packageId";
  IF package_race IS DISTINCT FROM entry."raceId" THEN
    RAISE EXCEPTION 'extra_other_race: a package can only offer extras of its own race' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" IS DISTINCT FROM entry."kind" OR NEW."name" IS DISTINCT FROM entry."name" OR NEW."description" IS DISTINCT FROM entry."description"
     OR NEW."pricingUnit" IS DISTINCT FROM entry."pricingUnit" OR NEW."availableTo" IS DISTINCT FROM entry."availableTo" THEN
    RAISE EXCEPTION 'extra_copy_mismatch: an offer copies its catalogue entry; change the entry instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER extras_catalogue_copy BEFORE INSERT OR UPDATE ON "extras"
  FOR EACH ROW EXECUTE FUNCTION public.mt_extras_catalogue_copy();

-- A change to an entry reaches every offer of it, live and withdrawn, and bumps their version (an open form on an old
-- copy gets a version conflict).
CREATE FUNCTION public.mt_race_extras_propagate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE "extras" SET "kind" = NEW."kind", "name" = NEW."name", "description" = NEW."description",
    "pricingUnit" = NEW."pricingUnit", "availableTo" = NEW."availableTo", "version" = "version" + 1, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "raceExtraId" = NEW."id";
  RETURN NULL;
END;
$$;
CREATE TRIGGER race_extras_propagate AFTER UPDATE OF "kind", "name", "description", "pricingUnit", "availableTo" ON "race_extras"
  FOR EACH ROW
  WHEN (OLD."kind" IS DISTINCT FROM NEW."kind" OR OLD."name" IS DISTINCT FROM NEW."name" OR OLD."description" IS DISTINCT FROM NEW."description"
        OR OLD."pricingUnit" IS DISTINCT FROM NEW."pricingUnit" OR OLD."availableTo" IS DISTINCT FROM NEW."availableTo")
  EXECUTE FUNCTION public.mt_race_extras_propagate();

CREATE FUNCTION public.mt_race_extras_race_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."raceId" IS DISTINCT FROM OLD."raceId" THEN
    RAISE EXCEPTION 'race_extra_race_immutable: a catalogue entry never moves to another race' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER race_extras_race_immutable BEFORE UPDATE ON "race_extras"
  FOR EACH ROW EXECUTE FUNCTION public.mt_race_extras_race_immutable();

-- No code moves a package or an edition to another race; if one ever does, it cannot take offers of the old race's
-- catalogue with it.
CREATE FUNCTION public.mt_packages_extras_same_race() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."editionId" IS DISTINCT FROM OLD."editionId" AND EXISTS (
    SELECT 1 FROM "extras" x JOIN "race_extras" r ON r."id" = x."raceExtraId"
    WHERE x."packageId" = NEW."id" AND r."raceId" IS DISTINCT FROM (SELECT e."raceId" FROM "race_editions" e WHERE e."id" = NEW."editionId")
  ) THEN
    RAISE EXCEPTION 'extra_other_race: the package offers extras of its current race' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER packages_extras_same_race BEFORE UPDATE OF "editionId" ON "packages"
  FOR EACH ROW EXECUTE FUNCTION public.mt_packages_extras_same_race();

CREATE FUNCTION public.mt_race_editions_extras_same_race() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."raceId" IS DISTINCT FROM OLD."raceId" AND EXISTS (
    SELECT 1 FROM "extras" x JOIN "packages" p ON p."id" = x."packageId" JOIN "race_extras" r ON r."id" = x."raceExtraId"
    WHERE p."editionId" = NEW."id" AND r."raceId" IS DISTINCT FROM NEW."raceId"
  ) THEN
    RAISE EXCEPTION 'extra_other_race: packages of the edition offer extras of its current race' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER race_editions_extras_same_race BEFORE UPDATE OF "raceId" ON "race_editions"
  FOR EACH ROW EXECUTE FUNCTION public.mt_race_editions_extras_same_race();
