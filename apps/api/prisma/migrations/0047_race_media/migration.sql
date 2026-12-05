-- Task 15.2a: race images (plan docs/plans/15.2-race-media.md, section 4). Uploaded images (platform: image_assets and
-- media_purge_queue), the race's main image and its gallery (catalogue: races.mainImageId, race_media_items), and the
-- media.maintenance queue. Rows are never physically deleted. Files live outside the database (private area: masters and
-- staging derivatives; public area: approved derivatives only); the database holds keys, never URLs.
-- Rollback (safe while no image was uploaded; the website shows placeholders):
--   DROP TABLE "race_media_items"; ALTER TABLE "races" DROP COLUMN "mainImageId"; DROP TABLE "media_purge_queue";
--   DROP TABLE "image_assets"; DROP FUNCTION public.mt_race_media_approved(); DROP FUNCTION public.mt_image_asset_in_use();
--   DROP TYPE "RaceMediaKind", "VideoProvider", "ImageAssetStatus", "ImageLicence", "MediaArea", "MediaPurgeReason";
--   SELECT pgboss.delete_queue('media.maintenance');

-- CreateEnum
CREATE TYPE "ImageAssetStatus" AS ENUM ('processing', 'ready', 'retired');
CREATE TYPE "ImageLicence" AS ENUM ('own', 'permission', 'creative_commons', 'other');
CREATE TYPE "MediaArea" AS ENUM ('public', 'private');
CREATE TYPE "MediaPurgeReason" AS ENUM ('replaced', 'retired', 'takedown', 'race_deleted', 'stale_processing');
CREATE TYPE "RaceMediaKind" AS ENUM ('image', 'video');
CREATE TYPE "VideoProvider" AS ENUM ('youtube', 'vimeo');

-- CreateTable
CREATE TABLE "image_assets" (
    "id" UUID NOT NULL,
    "status" "ImageAssetStatus" NOT NULL DEFAULT 'processing',
    "masterKey" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "focusXBp" INTEGER NOT NULL DEFAULT 5000,
    "focusYBp" INTEGER NOT NULL DEFAULT 5000,
    "checksumSha256" TEXT NOT NULL,
    "derivatives" JSONB NOT NULL DEFAULT '[]',
    "altText" TEXT NOT NULL DEFAULT '',
    "decorative" BOOLEAN NOT NULL DEFAULT false,
    "credit" TEXT NOT NULL DEFAULT '',
    "licence" "ImageLicence",
    "licenceUrl" TEXT,
    "rightsConfirmedAt" TIMESTAMPTZ(3),
    "rightsConfirmedById" UUID,
    "uploadedById" UUID NOT NULL,
    "ownerModule" TEXT NOT NULL,
    "ownerId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "retiredAt" TIMESTAMPTZ(3),

    CONSTRAINT "image_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "media_purge_queue" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "area" "MediaArea" NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "doneAt" TIMESTAMPTZ(3),
    "reason" "MediaPurgeReason" NOT NULL,
    "assetId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_purge_queue_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "race_media_items" (
    "id" UUID NOT NULL,
    "raceId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "RaceMediaKind" NOT NULL,
    "imageId" UUID,
    "videoProvider" "VideoProvider",
    "videoId" TEXT,
    "videoUnlistedCode" TEXT,
    "videoTitle" JSONB,
    "posterImageId" UUID,
    "transcriptUrl" TEXT,
    "hasCaptions" BOOLEAN NOT NULL DEFAULT false,
    "caption" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "race_media_items_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "races" ADD COLUMN "mainImageId" UUID;

-- CreateIndex
CREATE INDEX "image_assets_ownerModule_ownerId_idx" ON "image_assets"("ownerModule", "ownerId");
CREATE INDEX "image_assets_status_createdAt_idx" ON "image_assets"("status", "createdAt");
CREATE INDEX "media_purge_queue_key_idx" ON "media_purge_queue"("key");
CREATE INDEX "race_media_items_raceId_idx" ON "race_media_items"("raceId");
-- The same file twice for the same owner is one asset (section 2.11), among assets that are not retired.
CREATE UNIQUE INDEX "image_assets_owner_checksum_live" ON "image_assets"("ownerModule", "ownerId", "checksumSha256") WHERE "status" <> 'retired';
-- Keys are generated and never reused.
CREATE UNIQUE INDEX "image_assets_masterKey_key" ON "image_assets"("masterKey");
-- The purge job reads what is due.
CREATE INDEX "media_purge_queue_due" ON "media_purge_queue"("dueAt") WHERE "doneAt" IS NULL;

-- AddForeignKey
ALTER TABLE "media_purge_queue" ADD CONSTRAINT "media_purge_queue_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "image_assets"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "races" ADD CONSTRAINT "races_mainImageId_fkey" FOREIGN KEY ("mainImageId") REFERENCES "image_assets"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "race_media_items" ADD CONSTRAINT "race_media_items_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "races"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "race_media_items" ADD CONSTRAINT "race_media_items_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "image_assets"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "race_media_items" ADD CONSTRAINT "race_media_items_posterImageId_fkey" FOREIGN KEY ("posterImageId") REFERENCES "image_assets"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Constraints Prisma cannot express.
ALTER TABLE "image_assets"
  ADD CONSTRAINT "image_assets_size_check" CHECK ("width" > 0 AND "height" > 0 AND "width" <= 10000 AND "height" <= 10000),
  ADD CONSTRAINT "image_assets_focus_check" CHECK ("focusXBp" BETWEEN 0 AND 10000 AND "focusYBp" BETWEEN 0 AND 10000),
  ADD CONSTRAINT "image_assets_checksum_check" CHECK ("checksumSha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "image_assets_keys_check" CHECK ("masterKey" ~ '^media/[0-9a-f-]{36}/[0-9a-f]{32}-master-[0-9]+\.jpg$' AND jsonb_typeof("derivatives") = 'array'),
  ADD CONSTRAINT "image_assets_owner_check" CHECK ("ownerModule" ~ '^[a-z][a-z0-9_]{0,39}$'),
  ADD CONSTRAINT "image_assets_version_check" CHECK ("version" >= 0),
  ADD CONSTRAINT "image_assets_retired_check" CHECK (("status" = 'retired') = ("retiredAt" IS NOT NULL)),
  ADD CONSTRAINT "image_assets_text_check" CHECK (length("altText") <= 500 AND length("credit") <= 200 AND "altText" !~ '[[:cntrl:]]' AND "credit" !~ '[[:cntrl:]]'),
  ADD CONSTRAINT "image_assets_licence_url_check" CHECK ("licenceUrl" IS NULL OR ("licenceUrl" ~ '^https://' AND length("licenceUrl") <= 500)),
  -- Section 8: Creative Commons needs credit and licence link; permission and other need credit.
  ADD CONSTRAINT "image_assets_licence_check" CHECK (
    ("licence" IS DISTINCT FROM 'creative_commons' OR (length(btrim("credit")) > 0 AND "licenceUrl" IS NOT NULL))
    AND ("licence" NOT IN ('permission', 'other') OR "licence" IS NULL OR length(btrim("credit")) > 0)),
  ADD CONSTRAINT "image_assets_rights_check" CHECK (("rightsConfirmedAt" IS NULL) = ("rightsConfirmedById" IS NULL) AND ("rightsConfirmedAt" IS NULL OR "licence" IS NOT NULL));

ALTER TABLE "media_purge_queue"
  ADD CONSTRAINT "media_purge_queue_key_check" CHECK ("key" ~ '^media/[a-z0-9][a-z0-9_./-]{0,190}$' AND "key" !~ '\.\.');

ALTER TABLE "race_media_items"
  ADD CONSTRAINT "race_media_items_position_check" CHECK ("position" BETWEEN 1 AND 24),
  ADD CONSTRAINT "race_media_items_version_check" CHECK ("version" >= 0),
  ADD CONSTRAINT "race_media_items_kind_check" CHECK (
    ("kind" = 'image' AND "imageId" IS NOT NULL AND "videoProvider" IS NULL AND "videoId" IS NULL AND "videoUnlistedCode" IS NULL
      AND "videoTitle" IS NULL AND "posterImageId" IS NULL AND "transcriptUrl" IS NULL AND NOT "hasCaptions")
    OR ("kind" = 'video' AND "imageId" IS NULL AND "videoProvider" IS NOT NULL AND "videoId" IS NOT NULL AND "videoTitle" IS NOT NULL)),
  ADD CONSTRAINT "race_media_items_video_id_check" CHECK (
    "videoId" IS NULL
    OR ("videoProvider" = 'youtube' AND "videoId" ~ '^[A-Za-z0-9_-]{11}$' AND "videoUnlistedCode" IS NULL)
    OR ("videoProvider" = 'vimeo' AND "videoId" ~ '^[0-9]{6,12}$' AND ("videoUnlistedCode" IS NULL OR "videoUnlistedCode" ~ '^[0-9a-f]{10}$'))),
  ADD CONSTRAINT "race_media_items_transcript_check" CHECK ("transcriptUrl" IS NULL OR ("transcriptUrl" ~ '^https://' AND length("transcriptUrl") <= 500)),
  -- A reorder rewrites every position in one transaction: checked at commit.
  ADD CONSTRAINT "race_media_items_position_key" UNIQUE ("raceId", "position") DEFERRABLE INITIALLY DEFERRED;

-- Approval rule (section 4), enforced by the database as well as the service: a race's main image or gallery image is a
-- ready image of that same race, with rights confirmed and alt text (a main image is never decorative). A poster follows
-- the same rule (it is shown before a video plays).
CREATE FUNCTION public.mt_race_media_approved() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  race_id uuid;
  ids uuid[];
  main boolean;
  a record;
BEGIN
  IF TG_TABLE_NAME = 'races' THEN
    IF NEW."mainImageId" IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
      IF NEW."mainImageId" IS NOT DISTINCT FROM OLD."mainImageId" THEN RETURN NEW; END IF;
    END IF;
    race_id := NEW."id"; ids := ARRAY[NEW."mainImageId"]; main := true;
  ELSE
    race_id := NEW."raceId"; ids := array_remove(ARRAY[NEW."imageId", NEW."posterImageId"], NULL); main := false;
  END IF;
  FOR a IN SELECT * FROM "image_assets" WHERE "id" = ANY(ids) LOOP
    IF a."status" <> 'ready' OR a."ownerModule" <> 'catalogue' OR a."ownerId" <> race_id OR a."rightsConfirmedAt" IS NULL
       OR (length(btrim(a."altText")) = 0 AND (main OR NOT a."decorative")) OR (main AND a."decorative") THEN
      RAISE EXCEPTION 'race media: image % is not approved for this race', a."id" USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER races_main_image_approved BEFORE INSERT OR UPDATE OF "mainImageId" ON "races"
  FOR EACH ROW EXECUTE FUNCTION public.mt_race_media_approved();
CREATE TRIGGER race_media_items_approved BEFORE INSERT OR UPDATE OF "imageId", "posterImageId", "raceId" ON "race_media_items"
  FOR EACH ROW EXECUTE FUNCTION public.mt_race_media_approved();

-- An image in use is never retired, and its approval is never withdrawn while in use (the race never points at a retired
-- or unapproved image, whatever code path writes).
CREATE FUNCTION public.mt_image_asset_in_use() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW."status" <> 'ready' OR NEW."rightsConfirmedAt" IS NULL OR (length(btrim(NEW."altText")) = 0 AND NOT NEW."decorative"))
     AND (EXISTS (SELECT 1 FROM "races" WHERE "mainImageId" = NEW."id")
       OR EXISTS (SELECT 1 FROM "race_media_items" WHERE "imageId" = NEW."id" OR "posterImageId" = NEW."id")) THEN
    RAISE EXCEPTION 'image_assets: image % is in use', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."decorative" OR length(btrim(NEW."altText")) = 0) AND EXISTS (SELECT 1 FROM "races" WHERE "mainImageId" = NEW."id") THEN
    RAISE EXCEPTION 'image_assets: image % is a main image and needs alt text', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'retired' AND NEW."status" <> 'retired' THEN
    RAISE EXCEPTION 'image_assets: a retired image stays retired' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."ownerModule" IS DISTINCT FROM OLD."ownerModule" OR NEW."ownerId" IS DISTINCT FROM OLD."ownerId" OR NEW."masterKey" IS DISTINCT FROM OLD."masterKey"
     OR NEW."checksumSha256" IS DISTINCT FROM OLD."checksumSha256" THEN
    RAISE EXCEPTION 'image_assets: owner, master and checksum never change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER image_assets_in_use BEFORE UPDATE ON "image_assets"
  FOR EACH ROW EXECUTE FUNCTION public.mt_image_asset_in_use();

-- Never deleted, for every role (the audit log refers to them).
CREATE TRIGGER image_assets_no_delete BEFORE DELETE ON "image_assets"
  FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
CREATE TRIGGER media_purge_queue_no_delete BEFORE DELETE ON "media_purge_queue"
  FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
REVOKE DELETE, TRUNCATE ON "image_assets", "media_purge_queue" FROM mt_app;

-- The media maintenance job (purge due keys, stale uploads, orphan sweep); same options as the other maintenance queues.
SELECT pgboss.create_queue('media.maintenance', '{"policy":"short","retryLimit":2,"retryDelay":60,"expireInSeconds":600,"deleteAfterSeconds":604800}'::jsonb);
