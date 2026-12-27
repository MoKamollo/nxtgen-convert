-- The function from 0003 named every possible user column in one expression, so
-- PostgreSQL rejected each row whose table lacks one of them ('record "new" has
-- no field ...') and inserts into contacts, companies, deals and tasks failed.
-- The column named by the trigger is now read by name. The rule is unchanged.
CREATE OR REPLACE FUNCTION nxtgen_enforce_user_membership() RETURNS trigger AS $$
DECLARE candidate uuid;
BEGIN
  candidate := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  IF candidate IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM organization_memberships m
    WHERE m.organization_id = NEW.organization_id AND m.user_id = candidate AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Referenced user is not an active member of this organization' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
