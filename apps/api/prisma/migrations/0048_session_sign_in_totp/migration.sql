-- Task fix-owner-step-up (review round 1): an owner's step-up exemption rests on how the session SIGNED IN, not on its
-- last TOTP check, which a step-up also moves. "signInTotpAt" is set only by the sign-in second-factor check with a TOTP
-- code; a recovery-code sign-in leaves it null, and so do sessions created before this migration (no exemption: the
-- conservative reading). A trigger keeps it from ever changing after the row is created.
-- Rollback: DROP TRIGGER sessions_sign_in_totp_immutable ON "sessions"; DROP FUNCTION public.mt_session_sign_in_totp_immutable();
--   ALTER TABLE "sessions" DROP COLUMN "signInTotpAt";

ALTER TABLE "sessions" ADD COLUMN "signInTotpAt" TIMESTAMPTZ(3);
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sign_in_totp_staff_check" CHECK ("kind" = 'staff' OR "signInTotpAt" IS NULL);

CREATE FUNCTION public.mt_session_sign_in_totp_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."signInTotpAt" IS DISTINCT FROM OLD."signInTotpAt" THEN
    RAISE EXCEPTION 'signInTotpAt cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sessions_sign_in_totp_immutable BEFORE UPDATE ON "sessions"
  FOR EACH ROW EXECUTE FUNCTION public.mt_session_sign_in_totp_immutable();
