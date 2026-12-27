-- Approved plan limits, the Free plan, old plan mapping, and Amazon SES bulk email.
-- NULL in a limit column means unlimited. On a Contact Sales plan it means "set by contract".

ALTER TABLE plans ADD COLUMN IF NOT EXISTS workflow_limit integer CHECK (workflow_limit >= 0);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS pipeline_limit integer CHECK (pipeline_limit >= 0);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS daily_email_limit integer CHECK (daily_email_limit >= 0);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS client_workspace_limit integer CHECK (client_workspace_limit >= 0);
-- Adds the small "Sent with" line to every email.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS email_badge boolean NOT NULL DEFAULT false;
-- Hundredths of a percent. NULL turns the automatic pause off.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS bounce_pause_bps integer CHECK (bounce_pause_bps > 0);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS complaint_pause_bps integer CHECK (complaint_pause_bps > 0);
-- Listed for buyers, not built yet.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS coming_soon text[] NOT NULL DEFAULT '{}';

INSERT INTO plans (key, name, sort_order, monthly_price_cents, yearly_price_cents, contact_sales, features) VALUES
  ('free', 'Free', 5, 0, 0, false,
    ARRAY['ai_revenue_assistance','crm_pipeline','consent_timeline','email_campaigns','analytics'])
ON CONFLICT (key) DO NOTHING;

UPDATE plans p SET
  contact_limit = v.contacts, email_send_limit = v.emails, daily_email_limit = v.daily, seat_limit = v.seats,
  ai_request_limit = v.ai, workflow_limit = v.workflows, pipeline_limit = v.pipelines, client_workspace_limit = v.workspaces,
  email_badge = v.badge, bounce_pause_bps = v.bounce, complaint_pause_bps = v.complaint, coming_soon = v.soon,
  -- Workflow emails now count towards the one email allowance.
  workflow_message_limit = NULL, provisional_fields = ARRAY['features'], updated_at = now()
FROM (VALUES
  ('free',       2500,   500,     100,           2,             25,    2,             1,             NULL::integer, true,  500,           30,            '{}'::text[]),
  ('starter',    10000,  40000,   NULL::integer, NULL::integer, 1000,  20,            NULL::integer, NULL,          false, NULL::integer, NULL::integer, '{}'),
  ('growth',     50000,  200000,  NULL,          NULL,          5000,  NULL::integer, NULL,          NULL,          false, NULL,          NULL,          '{}'),
  ('agency',     250000, 1000000, NULL,          NULL,          20000, NULL,          NULL,          25,            false, NULL,          NULL,          '{client_workspaces}'),
  ('enterprise', NULL,   NULL,    NULL,          NULL,          NULL,  NULL,          NULL,          NULL,          false, NULL,          NULL,          '{}')
) AS v(key, contacts, emails, daily, seats, ai, workflows, pipelines, workspaces, badge, bounce, complaint, soon)
WHERE p.key = v.key;

UPDATE plans SET features = array_append(features, 'sending_domain')
  WHERE key IN ('starter', 'growth', 'agency', 'enterprise') AND NOT 'sending_domain' = ANY(features);
UPDATE plans SET features = array_append(features, 'developer_api')
  WHERE key = 'starter' AND NOT 'developer_api' = ANY(features);

INSERT INTO plan_aliases (alias, plan_key) VALUES
  ('free', 'free'), ('explorer', 'free'), ('explore free', 'free'), ('professional', 'growth'), ('pro', 'growth'), ('unlimited', 'agency')
ON CONFLICT (alias) DO UPDATE SET plan_key = excluded.plan_key;
UPDATE organizations SET plan_key = CASE plan::text WHEN 'professional' THEN 'growth' ELSE 'agency' END, updated_at = now()
  WHERE plan_key IS NULL AND plan::text IN ('professional', 'unlimited');
ALTER TABLE organizations ALTER COLUMN plan_key SET DEFAULT 'free';

-- Set when a plan with automatic pause passes its bounce or complaint limit. Only support clears it.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sending_paused_at timestamptz;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sending_pause_reason text;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sending_resumed_at timestamptz;

INSERT INTO app_settings (key, value, description) VALUES
  ('refund_days', '14', 'Refund window in days, shown next to the refund policy link. Empty hides it'),
  ('space_unpaid_plan', 'starter', 'Plan name the account service gives every new account before any payment. A new workspace with it starts on the lowest plan. Empty trusts the name')
ON CONFLICT (key) DO NOTHING;

-- One counter for all customer email, and a daily one beside it.
ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_period_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_period_check CHECK (period ~ '^\d{4}-\d{2}(-\d{2})?$');
ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_metric_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_metric_check
  CHECK (metric IN ('email_sends', 'daily_emails', 'workflow_messages', 'ai_requests'));
INSERT INTO usage_counters (organization_id, period, metric, used)
  SELECT organization_id, period, 'email_sends', used FROM usage_counters WHERE metric = 'workflow_messages'
ON CONFLICT (organization_id, period, metric) DO UPDATE SET used = usage_counters.used + excluded.used, updated_at = now();
DELETE FROM usage_counters WHERE metric = 'workflow_messages';

ALTER TABLE sending_domains ALTER COLUMN provider SET DEFAULT 'ses';
ALTER TABLE email_deliveries ALTER COLUMN provider SET DEFAULT 'ses';
CREATE INDEX IF NOT EXISTS email_deliveries_queue_idx ON email_deliveries (campaign_id, created_at) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS integration_event_receipts_org_type_idx ON integration_event_receipts (organization_id, event_type, received_at);
