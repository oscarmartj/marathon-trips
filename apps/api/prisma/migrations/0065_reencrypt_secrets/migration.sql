-- Task 24.5: changing APP_ENCRYPTION_KEY without losing what it encrypts (plan docs/plans/24.5-keys.md, section 5).
-- A gateway account's secrets and a refund's destination may be stored again under another key version by the two functions
-- below and by nothing else: mt_app still cannot do it with an UPDATE of its own. Each function changes one row that still holds
-- the value the caller read, checks that nothing else in it changed and writes its audit row in the same transaction.
-- The database has no key: whether the plaintext is the same is checked by the application before it calls.
-- No table, column or data changes. Rollback: DROP both functions and run the two CREATE OR REPLACE of 0034 and 0035 again.

-- The guard of 0034, with one exception more.
CREATE OR REPLACE FUNCTION public.mt_provider_account_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  secrets_changed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a provider account is never deleted; retire or archive it' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Task 24.5: the same secret under another key, and nothing else in the row. Only inside payments_reencrypt_account_secret.
  IF current_user = 'mt_owner'
     AND (pg_catalog.to_jsonb(NEW) - 'credentialsCiphertext' - 'credentialsKeyVersion' - 'webhookSecretCiphertext' - 'webhookKeyVersion')
       = (pg_catalog.to_jsonb(OLD) - 'credentialsCiphertext' - 'credentialsKeyVersion' - 'webhookSecretCiphertext' - 'webhookKeyVersion')
     AND ((NEW."credentialsCiphertext" = OLD."credentialsCiphertext" AND NEW."credentialsKeyVersion" = OLD."credentialsKeyVersion")
       OR (NEW."credentialsCiphertext" <> OLD."credentialsCiphertext" AND NEW."credentialsKeyVersion" <> OLD."credentialsKeyVersion"))
     AND ((NEW."webhookSecretCiphertext" IS NOT DISTINCT FROM OLD."webhookSecretCiphertext" AND NEW."webhookKeyVersion" IS NOT DISTINCT FROM OLD."webhookKeyVersion")
       OR (NEW."webhookSecretCiphertext" <> OLD."webhookSecretCiphertext" AND NEW."webhookKeyVersion" <> OLD."webhookKeyVersion")) THEN
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."mode" IS DISTINCT FROM OLD."mode" OR NEW."adapterKey" IS DISTINCT FROM OLD."adapterKey"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'the mode and adapter of a provider account never change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" AND (OLD."status"::text || '>' || NEW."status"::text) NOT IN
     ('active>paused', 'paused>active', 'active>retired', 'paused>retired', 'retired>archived') THEN
    RAISE EXCEPTION 'provider account status % cannot become %', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
  END IF;
  secrets_changed := NEW."credentialsCiphertext" IS DISTINCT FROM OLD."credentialsCiphertext"
    OR NEW."credentialsKeyVersion" IS DISTINCT FROM OLD."credentialsKeyVersion"
    OR NEW."webhookSecretCiphertext" IS DISTINCT FROM OLD."webhookSecretCiphertext"
    OR NEW."webhookKeyVersion" IS DISTINCT FROM OLD."webhookKeyVersion";
  IF secrets_changed AND NEW."credentialsChangedAt" <= OLD."credentialsChangedAt" THEN
    RAISE EXCEPTION 'a credentials change must move credentialsChangedAt forward' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT secrets_changed AND NEW."credentialsChangedAt" IS DISTINCT FROM OLD."credentialsChangedAt" THEN
    RAISE EXCEPTION 'credentialsChangedAt only moves with the credentials' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'paused' AND NEW."status" = 'active'
     AND (NEW."lastConnectionTestResult" IS DISTINCT FROM 'ok' OR NEW."lastConnectionTestAt" IS NULL OR NEW."lastConnectionTestAt" < NEW."credentialsChangedAt") THEN
    RAISE EXCEPTION 'an account is activated only after an ok connection test of its current credentials' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- The guard of 0035, with one exception more.
CREATE OR REPLACE FUNCTION public.mt_refund_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a refund is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" = 'reversed' THEN
      RAISE EXCEPTION 'a refund cannot start reversed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."origin" = 'app' AND (NEW."status" <> 'requested' OR NEW."providerRefundRef" IS NOT NULL OR NEW."reason" IS NULL
        OR char_length(btrim(NEW."reason")) < 3 OR char_length(NEW."reason") > 500 OR NEW."requestedById" IS NULL
        OR NEW."confirmedById" IS NOT NULL OR NEW."destinationCiphertext" IS NOT NULL) THEN
      RAISE EXCEPTION 'an app refund starts requested, with a reason and the staff who asked' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Task 24.5: the same destination under another key, and nothing else in the row. Only inside payments_reencrypt_refund_destination.
  IF current_user = 'mt_owner' AND OLD."status" = 'requested'
     AND (pg_catalog.to_jsonb(NEW) - 'destinationCiphertext' - 'destinationKeyVersion') = (pg_catalog.to_jsonb(OLD) - 'destinationCiphertext' - 'destinationKeyVersion')
     AND NEW."destinationCiphertext" <> OLD."destinationCiphertext" AND NEW."destinationKeyVersion" <> OLD."destinationKeyVersion" THEN
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."bookingId" IS DISTINCT FROM OLD."bookingId"
     OR NEW."providerAccountId" IS DISTINCT FROM OLD."providerAccountId" OR NEW."mode" IS DISTINCT FROM OLD."mode"
     OR NEW."currency" IS DISTINCT FROM OLD."currency" OR NEW."amountMinor" IS DISTINCT FROM OLD."amountMinor"
     OR NEW."origin" IS DISTINCT FROM OLD."origin" OR NEW."purpose" IS DISTINCT FROM OLD."purpose"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."requestedById" IS DISTINCT FROM OLD."requestedById" OR NEW."manualRefund" IS DISTINCT FROM OLD."manualRefund"
     OR (OLD."providerRefundRef" IS NOT NULL AND NEW."providerRefundRef" IS DISTINCT FROM OLD."providerRefundRef")
     OR (OLD."succeededAt" IS NOT NULL AND NEW."succeededAt" IS DISTINCT FROM OLD."succeededAt")
     OR (OLD."confirmedById" IS NOT NULL AND NEW."confirmedById" IS DISTINCT FROM OLD."confirmedById")
     OR NEW."requestAttempts" < OLD."requestAttempts" THEN
    RAISE EXCEPTION 'the identity of a refund never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The reason and the hint are personal data: erasure may only empty them.
  IF NEW."reason" IS DISTINCT FROM OLD."reason" AND NEW."reason" IS NOT NULL THEN
    RAISE EXCEPTION 'a refund reason is never rewritten' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."destinationHint" IS DISTINCT FROM OLD."destinationHint" AND (NEW."destinationHint" IS NOT NULL AND OLD."destinationHint" IS NOT NULL) THEN
    RAISE EXCEPTION 'a refund destination is set once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The destination is set once, while requested, and then only removed.
  IF NEW."destinationCiphertext" IS DISTINCT FROM OLD."destinationCiphertext" AND NEW."destinationCiphertext" IS NOT NULL
     AND (OLD."destinationCiphertext" IS NOT NULL OR OLD."destinationHint" IS NOT NULL OR NOT OLD."manualRefund" OR OLD."status" <> 'requested') THEN
    RAISE EXCEPTION 'a refund destination is set once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."destinationHint" IS NOT NULL AND OLD."destinationHint" IS NULL AND NEW."destinationCiphertext" IS NULL THEN
    RAISE EXCEPTION 'a refund destination comes with its hint' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    -- Review of the code, H1: an app refund we had failed that the gateway nevertheless made is recorded (the money
    -- went): failed → succeeded, for gateway app refunds only, with the gateway's reference.
    IF NOT ((OLD."status", NEW."status") IN (
      ('requested'::"RefundStatus", 'pending'::"RefundStatus"), ('requested', 'succeeded'), ('requested', 'failed'),
      ('pending', 'succeeded'), ('pending', 'failed'),
      ('succeeded', 'reversed')
    ) OR (OLD."status" = 'failed' AND NEW."status" = 'succeeded' AND OLD."origin" = 'app' AND NOT OLD."manualRefund" AND NEW."providerRefundRef" IS NOT NULL)) THEN
      RAISE EXCEPTION 'refund status cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."version" <= OLD."version" THEN
      RAISE EXCEPTION 'a change of refund status bumps its version' USING ERRCODE = 'check_violation';
    END IF;
    -- A manual refund succeeds only with its bank reference and the staff who confirmed it.
    IF OLD."manualRefund" AND NEW."status" = 'succeeded' AND (NEW."confirmedById" IS NULL OR NEW."providerRefundRef" IS NULL) THEN
      RAISE EXCEPTION 'a manual refund is confirmed with a bank reference' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.payments_reencrypt_account_secret(
  p_account uuid, p_which text, p_old_ciphertext text, p_old_version integer, p_new_ciphertext text, p_new_version integer, p_run uuid
) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before public.provider_accounts;
  v_after public.provider_accounts;
  v_same boolean;
  v_changes jsonb;
BEGIN
  IF p_new_version < 1 OR p_new_version = p_old_version OR p_new_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'
     OR p_old_version IS NULL OR p_new_version IS NULL OR p_new_ciphertext IS NULL OR p_run IS NULL THEN
    RAISE EXCEPTION 'not a re-encryption' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_which = 'credentials' THEN
    SELECT * INTO v_before FROM public.provider_accounts t
      WHERE t.id = p_account AND t."credentialsCiphertext" = p_old_ciphertext AND t."credentialsKeyVersion" = p_old_version FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    UPDATE public.provider_accounts t SET "credentialsCiphertext" = p_new_ciphertext, "credentialsKeyVersion" = p_new_version WHERE t.id = p_account RETURNING * INTO v_after;
    v_same := (pg_catalog.to_jsonb(v_after) - 'credentialsCiphertext' - 'credentialsKeyVersion') = (pg_catalog.to_jsonb(v_before) - 'credentialsCiphertext' - 'credentialsKeyVersion');
    v_changes := pg_catalog.jsonb_build_object('credentialsCiphertext', '[changed]', 'credentialsKeyVersion', pg_catalog.jsonb_build_object('before', p_old_version, 'after', p_new_version));
  ELSIF p_which = 'webhook_secret' THEN
    SELECT * INTO v_before FROM public.provider_accounts t
      WHERE t.id = p_account AND t."webhookSecretCiphertext" = p_old_ciphertext AND t."webhookKeyVersion" = p_old_version FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    UPDATE public.provider_accounts t SET "webhookSecretCiphertext" = p_new_ciphertext, "webhookKeyVersion" = p_new_version WHERE t.id = p_account RETURNING * INTO v_after;
    v_same := (pg_catalog.to_jsonb(v_after) - 'webhookSecretCiphertext' - 'webhookKeyVersion') = (pg_catalog.to_jsonb(v_before) - 'webhookSecretCiphertext' - 'webhookKeyVersion');
    v_changes := pg_catalog.jsonb_build_object('webhookSecretCiphertext', '[changed]', 'webhookKeyVersion', pg_catalog.jsonb_build_object('before', p_old_version, 'after', p_new_version));
  ELSE
    RAISE EXCEPTION 'unknown secret' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_same IS NOT TRUE THEN
    RAISE EXCEPTION 'a re-encryption changes the ciphertext and its key version only' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.audit_logs (id, "actorType", action, "entityType", "entityId", changes, "requestId")
  VALUES (pg_catalog.gen_random_uuid(), 'system', 'payments.providerAccount.secretReencrypted', 'ProviderAccount', p_account, v_changes, p_run::text);
  RETURN true;
END;
$$;

CREATE FUNCTION public.payments_reencrypt_refund_destination(
  p_refund uuid, p_old_ciphertext text, p_old_version integer, p_new_ciphertext text, p_new_version integer, p_run uuid
) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before public.refunds;
  v_after public.refunds;
  v_same boolean;
  v_changes jsonb;
BEGIN
  IF p_new_version < 1 OR p_new_version = p_old_version OR p_new_ciphertext !~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'
     OR p_old_version IS NULL OR p_new_version IS NULL OR p_new_ciphertext IS NULL OR p_run IS NULL THEN
    RAISE EXCEPTION 'not a re-encryption' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_before FROM public.refunds t
    WHERE t.id = p_refund AND t."destinationCiphertext" = p_old_ciphertext AND t."destinationKeyVersion" = p_old_version AND t."status" = 'requested' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE public.refunds t SET "destinationCiphertext" = p_new_ciphertext, "destinationKeyVersion" = p_new_version WHERE t.id = p_refund RETURNING * INTO v_after;
  v_same := (pg_catalog.to_jsonb(v_after) - 'destinationCiphertext' - 'destinationKeyVersion') = (pg_catalog.to_jsonb(v_before) - 'destinationCiphertext' - 'destinationKeyVersion');
  v_changes := pg_catalog.jsonb_build_object('destinationCiphertext', '[changed]', 'destinationKeyVersion', pg_catalog.jsonb_build_object('before', p_old_version, 'after', p_new_version));
  IF v_same IS NOT TRUE THEN
    RAISE EXCEPTION 'a re-encryption changes the ciphertext and its key version only' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.audit_logs (id, "actorType", action, "entityType", "entityId", changes, "requestId")
  VALUES (pg_catalog.gen_random_uuid(), 'system', 'payments.refund.destinationReencrypted', 'Refund', p_refund, v_changes, p_run::text);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.payments_reencrypt_account_secret(uuid, text, text, integer, text, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.payments_reencrypt_refund_destination(uuid, text, integer, text, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.payments_reencrypt_account_secret(uuid, text, text, integer, text, integer, uuid) TO mt_app;
GRANT EXECUTE ON FUNCTION public.payments_reencrypt_refund_destination(uuid, text, integer, text, integer, uuid) TO mt_app;
