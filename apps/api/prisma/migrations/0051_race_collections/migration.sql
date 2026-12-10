-- Task 17.3: race collections ("Most extreme", "Big city classics"...) that staff manage in the panel, and the races in each.
-- Plan: docs/plans/17.3-race-collections.md. Two new tables, nothing changes in existing ones. "Leaving soon" is not stored:
-- the API computes it from the dates of the editions (see LEAVING_SOON_SLUG in packages/shared).
-- Rollback (safe at any time; collections and their memberships are lost):
--   DROP TABLE "race_collection_races"; DROP TABLE "race_collections";

CREATE TABLE "race_collections" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB NOT NULL DEFAULT '{}',
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "race_collections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "race_collections_slug_key" ON "race_collections"("slug");
ALTER TABLE "race_collections" ADD CONSTRAINT "race_collections_check" CHECK (
  "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") <= 80
  AND "slug" <> 'leaving-soon'
  AND jsonb_typeof("name") = 'object' AND jsonb_typeof("description") = 'object'
  AND "displayOrder" BETWEEN 0 AND 999
);

CREATE TABLE "race_collection_races" (
    "id" UUID NOT NULL,
    "collectionId" UUID NOT NULL,
    "raceId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "race_collection_races_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "race_collection_races_collectionId_raceId_key" ON "race_collection_races"("collectionId", "raceId");
CREATE INDEX "race_collection_races_raceId_idx" ON "race_collection_races"("raceId");
ALTER TABLE "race_collection_races" ADD CONSTRAINT "race_collection_races_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "race_collections"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "race_collection_races" ADD CONSTRAINT "race_collection_races_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "races"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
