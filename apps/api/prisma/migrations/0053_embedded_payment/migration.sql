-- Task 20.1 (plan docs/plans/20.1-embedded-payment-common.md, section 5): paying inside the site, the common part.
-- Three additive columns with constant defaults (no table rewrite) and two guards replaced to keep them immutable.

-- The presentation the customer asked for (redirect to the gateway's page, or embedded in ours). Written with the
-- attempt in transaction A and never changed: resume compares it inside the transaction that locks the attempt.
CREATE TYPE "PaymentPresentation" AS ENUM ('redirect', 'embedded');
ALTER TABLE "payments" ADD COLUMN "presentation" "PaymentPresentation" NOT NULL DEFAULT 'redirect';
-- Only a checkout attempt may ask for the embedded page: payment links and transfers stay on redirect (plan 20.1, section 2).
ALTER TABLE "payments" ADD CONSTRAINT "payments_presentation_path" CHECK ("presentation" = 'redirect' OR ("origin" = 'collection' AND "paymentLinkId" IS NULL));

-- The per-account switch "pay inside the site". Off by default; outside the credentials, so it never moves
-- credentialsChangedAt (the 0034 guard only moves it with the ciphertexts).
ALTER TABLE "provider_accounts" ADD COLUMN "embeddedCheckout" BOOLEAN NOT NULL DEFAULT false;

-- SHA-256 of a webhook body as received, set only when a browser secret (client_secret) was removed before storing it.
ALTER TABLE "webhook_events" ADD COLUMN "rawBodySha256" CHAR(64);
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_rawBodySha256_hex" CHECK ("rawBodySha256" IS NULL OR "rawBodySha256" ~ '^[0-9a-f]{64}$');

-- The payment guard of 0032, plus: the presentation never changes.
CREATE OR REPLACE FUNCTION public.mt_payment_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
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
     OR NEW."amountMinor" IS DISTINCT FROM OLD."amountMinor" OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
     OR NEW."pendingExpiresAt" IS DISTINCT FROM OLD."pendingExpiresAt" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."paymentLinkId" IS DISTINCT FROM OLD."paymentLinkId" OR NEW."payerReference" IS DISTINCT FROM OLD."payerReference"
     OR NEW."presentation" IS DISTINCT FROM OLD."presentation"
     OR (OLD."providerPaymentRef" IS NOT NULL AND NEW."providerPaymentRef" IS DISTINCT FROM OLD."providerPaymentRef")
     OR (OLD."succeededAt" IS NOT NULL AND NEW."succeededAt" IS DISTINCT FROM OLD."succeededAt") THEN
    RAISE EXCEPTION 'the identity of a payment never changes' USING ERRCODE = 'insufficient_privilege';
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
$$;


-- The webhook event guard of 0035, plus: the hash of the original body never changes.
CREATE OR REPLACE FUNCTION public.mt_webhook_event_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a webhook event is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."providerAccountId" IS DISTINCT FROM OLD."providerAccountId"
     OR NEW."providerEventId" IS DISTINCT FROM OLD."providerEventId" OR NEW."type" IS DISTINCT FROM OLD."type"
     OR NEW."headers" IS DISTINCT FROM OLD."headers" OR NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt"
     OR NEW."rawBodySha256" IS DISTINCT FROM OLD."rawBodySha256"
     OR (NEW."rawBody" IS DISTINCT FROM OLD."rawBody" AND NEW."rawBody" IS NOT NULL)
     OR (OLD."bookingId" IS NOT NULL AND NEW."bookingId" IS DISTINCT FROM OLD."bookingId")
     OR (OLD."paymentId" IS NOT NULL AND NEW."paymentId" IS DISTINCT FROM OLD."paymentId")
     OR (OLD."refundId" IS NOT NULL AND NEW."refundId" IS DISTINCT FROM OLD."refundId")
     OR (OLD."disputeId" IS NOT NULL AND NEW."disputeId" IS DISTINCT FROM OLD."disputeId") THEN
    RAISE EXCEPTION 'a webhook event is never edited, only matched and processed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

