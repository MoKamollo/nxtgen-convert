-- AI limits and prices now live in Command Center. The old columns stay, unused, so the
-- previous release still runs. New code never reads them.
COMMENT ON COLUMN plans.ai_request_limit IS 'Not used. AI limits are set in Command Center and applied by the shared AI service.';
COMMENT ON COLUMN plans.monthly_price_cents IS 'Not used. Prices are read from the Command Center price list.';
COMMENT ON COLUMN plans.yearly_price_cents IS 'Not used. Prices are read from the Command Center price list.';

-- One free trial per account and per workspace. The end date is saved when the trial starts.
-- A removed workspace keeps the row, so the account cannot start a second trial.
-- No tenant policy: the one-per-account rule looks across workspaces. It holds no names or emails.
CREATE TABLE IF NOT EXISTS plan_trials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid UNIQUE REFERENCES organizations(id) ON DELETE SET NULL,
  account_hash text NOT NULL UNIQUE,
  base_plan_key text NOT NULL REFERENCES plans(key) ON UPDATE CASCADE,
  plan_key text NOT NULL REFERENCES plans(key) ON UPDATE CASCADE,
  started_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > started_at),
  created_at timestamptz NOT NULL DEFAULT now()
);
