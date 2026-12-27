-- Restores the function from 0003.
CREATE OR REPLACE FUNCTION nxtgen_enforce_user_membership() RETURNS trigger AS $$
DECLARE candidate uuid;
BEGIN
  candidate := CASE TG_ARGV[0]
    WHEN 'owner_id' THEN NEW.owner_id
    WHEN 'user_id' THEN NEW.user_id
    WHEN 'assignee_id' THEN NEW.assignee_id
    WHEN 'created_by_id' THEN NEW.created_by_id
    WHEN 'recorded_by_user_id' THEN NEW.recorded_by_user_id
    ELSE NULL
  END;
  IF candidate IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM organization_memberships m
    WHERE m.organization_id = NEW.organization_id AND m.user_id = candidate AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Referenced user is not an active member of this organization' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

