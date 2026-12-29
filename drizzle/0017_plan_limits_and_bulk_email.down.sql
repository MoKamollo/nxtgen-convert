DROP INDEX IF EXISTS integration_event_receipts_org_type_idx;
DROP INDEX IF EXISTS email_deliveries_queue_idx;
ALTER TABLE email_deliveries ALTER COLUMN provider SET DEFAULT 'resend';
ALTER TABLE sending_domains ALTER COLUMN provider SET DEFAULT 'resend';

DELETE FROM usage_counters WHERE metric = 'daily_emails' OR length(period) <> 7;
ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_metric_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_metric_check
  CHECK (metric IN ('email_sends', 'workflow_messages', 'ai_requests'));
ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_period_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_period_check CHECK (period ~ '^\d{4}-\d{2}$');

DELETE FROM app_settings WHERE key IN ('refund_days', 'space_unpaid_plan');
ALTER TABLE organizations DROP COLUMN IF EXISTS sending_resumed_at;
ALTER TABLE organizations DROP COLUMN IF EXISTS sending_pause_reason;
ALTER TABLE organizations DROP COLUMN IF EXISTS sending_paused_at;

ALTER TABLE organizations ALTER COLUMN plan_key SET DEFAULT 'starter';
UPDATE organizations SET plan_key = NULL
  WHERE plan_source = 'space' AND ((plan::text = 'professional' AND plan_key = 'growth') OR (plan::text = 'unlimited' AND plan_key = 'agency'));
UPDATE organizations SET plan_key = 'starter' WHERE plan_key = 'free';
UPDATE terms_acceptances SET selected_plan_key = NULL WHERE selected_plan_key = 'free';
UPDATE plan_aliases SET plan_key = NULL WHERE alias IN ('professional', 'pro', 'unlimited');
DELETE FROM plan_aliases WHERE alias IN ('free', 'explorer', 'explore free');
DELETE FROM plans WHERE key = 'free';

UPDATE plans p SET
  contact_limit = v.contacts, seat_limit = v.seats, ai_request_limit = v.ai, email_send_limit = v.emails,
  workflow_message_limit = v.workflow_messages, provisional_fields = v.provisional,
  features = array_remove(p.features, 'sending_domain')
FROM (VALUES
  ('starter',    2500,    1,  100,   3000,          500,           ARRAY['email_send_limit','workflow_message_limit','features']),
  ('growth',     25000,   5,  600,   30000,         5000,          ARRAY['email_send_limit','workflow_message_limit','features']),
  ('agency',     200000,  15, 4000,  200000,        50000,         ARRAY['email_send_limit','workflow_message_limit','features']),
  ('enterprise', 1000000, 50, 15000, NULL::integer, NULL::integer, ARRAY['features'])
) AS v(key, contacts, seats, ai, emails, workflow_messages, provisional)
WHERE p.key = v.key;
UPDATE plans SET features = array_remove(features, 'developer_api') WHERE key = 'starter';

ALTER TABLE plans DROP COLUMN IF EXISTS coming_soon;
ALTER TABLE plans DROP COLUMN IF EXISTS complaint_pause_bps;
ALTER TABLE plans DROP COLUMN IF EXISTS bounce_pause_bps;
ALTER TABLE plans DROP COLUMN IF EXISTS email_badge;
ALTER TABLE plans DROP COLUMN IF EXISTS client_workspace_limit;
ALTER TABLE plans DROP COLUMN IF EXISTS daily_email_limit;
ALTER TABLE plans DROP COLUMN IF EXISTS pipeline_limit;
ALTER TABLE plans DROP COLUMN IF EXISTS workflow_limit;
