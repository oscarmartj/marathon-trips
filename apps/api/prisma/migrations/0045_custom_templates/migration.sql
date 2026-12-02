-- Task 12.2: email templates staff create from the panel (plan docs/plans/12.2-custom-templates.md). A definition is a
-- name and who receives it; its wording is ordinary message_templates revisions under the key custom.<slug>. Rows are never
-- deleted and the key and audience never change: a rule's permissions and the checks on its emails depend on the audience.
-- Also outbound_emails.templateRevision: the revision of the wording an email was sent with (null for senders that do not say).
-- Rollback (safe while no custom template exists): DROP TABLE "custom_template_definitions"; DROP FUNCTION
-- public.mt_custom_template_fixed(); DROP TYPE "CustomTemplateStatus"; DROP TYPE "CustomTemplateAudience";
-- ALTER TABLE "outbound_emails" DROP COLUMN "templateRevision".

-- CreateEnum
CREATE TYPE "CustomTemplateAudience" AS ENUM ('customer', 'staff');
CREATE TYPE "CustomTemplateStatus" AS ENUM ('active', 'archived');

-- CreateTable
CREATE TABLE "custom_template_definitions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "audience" "CustomTemplateAudience" NOT NULL,
    "status" "CustomTemplateStatus" NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "custom_template_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "custom_template_definitions_key_key" ON "custom_template_definitions"("key");
CREATE INDEX "custom_template_definitions_status_idx" ON "custom_template_definitions"("status");

-- Constraints and indexes that Prisma cannot express.
ALTER TABLE "custom_template_definitions"
  ADD CONSTRAINT "custom_template_definitions_key_form" CHECK ("key" ~ '^custom\.[a-z0-9]+(_[a-z0-9]+)*$' AND length("key") <= 55),
  ADD CONSTRAINT "custom_template_definitions_label_check" CHECK (length(btrim("label")) BETWEEN 1 AND 120 AND "label" !~ '[[:cntrl:]]'),
  ADD CONSTRAINT "custom_template_definitions_version_check" CHECK ("version" >= 0),
  ADD CONSTRAINT "custom_template_definitions_archived_check" CHECK (("status" = 'archived') = ("archivedAt" IS NOT NULL));

-- Two templates in use never share a name (the rule editor lists them by name).
CREATE UNIQUE INDEX "custom_template_definitions_active_label" ON "custom_template_definitions"(lower(btrim("label"))) WHERE "status" = 'active';

-- The key and the audience never change, and an archived template stays archived.
CREATE FUNCTION public.mt_custom_template_fixed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."key" IS DISTINCT FROM OLD."key" OR NEW."audience" IS DISTINCT FROM OLD."audience" THEN
    RAISE EXCEPTION 'custom_template_definitions: key and audience never change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'archived' AND NEW."status" <> 'archived' THEN
    RAISE EXCEPTION 'custom_template_definitions: an archived template stays archived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER custom_template_definitions_fixed BEFORE UPDATE ON "custom_template_definitions"
  FOR EACH ROW EXECUTE FUNCTION public.mt_custom_template_fixed();
-- Never deleted, for every role.
CREATE TRIGGER custom_template_definitions_no_delete BEFORE DELETE ON "custom_template_definitions"
  FOR EACH ROW EXECUTE FUNCTION public.mt_reject_modification();
CREATE TRIGGER custom_template_definitions_no_truncate BEFORE TRUNCATE ON "custom_template_definitions"
  FOR EACH STATEMENT EXECUTE FUNCTION public.mt_reject_modification();
REVOKE DELETE, TRUNCATE ON "custom_template_definitions" FROM mt_app;

-- AlterTable
ALTER TABLE "outbound_emails" ADD COLUMN "templateRevision" INTEGER;
ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_templateRevision_check" CHECK ("templateRevision" IS NULL OR "templateRevision" >= 1);
