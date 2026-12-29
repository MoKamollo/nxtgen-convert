-- Deployment settings, the plan catalog, plan aliases and monthly usage counters.
-- Every value below is data. It can be changed with UPDATE, without a release.

CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- These rows keep an existing installation working after its URLs left the code.
-- An environment variable of the same purpose always wins (see .env.example).
-- An empty value hides the related link or button.
INSERT INTO app_settings (key, value, description) VALUES
  ('brand_name', 'NxtGen Convergence', 'Product name shown in the app and in emails'),
  ('app_url', 'https://convert.nxtgen-stack.com', 'Public address of this app'),
  ('marketing_url', 'https://nxtgen-stack.com/convert/', 'Sales page'),
  ('contact_url', 'https://nxtgen-stack.com/contact/', 'Contact page used by Contact Sales buttons'),
  ('support_email', 'hello@nxtgen-stack.com', 'Support address shown to customers'),
  ('unsubscribe_email', '', 'Mailbox for List-Unsubscribe mailto. Empty uses support_email'),
  ('terms_url', 'https://nxtgen-stack.com/terms-of-use/', 'Terms of Use'),
  ('privacy_url', 'https://nxtgen-stack.com/privacy-policy/', 'Privacy Policy'),
  ('refund_url', 'https://nxtgen-stack.com/refund-and-cancellation-policy/', 'Refund and Cancellation Policy'),
  ('terms_version', '', 'Version recorded with each acceptance. Empty records the date only'),
  ('command_center_url', 'https://command.nxtgen-stack.com', 'Command Center link in the user menu'),
  ('brain_url', 'https://brain.nxtgen-stack.com', 'Knowledge service base address'),
  ('default_sender', 'NxtGen Convergence <noreply@nxtgen-stack.com>', 'Platform sender used until a customer verifies a domain'),
  ('space_base_url', 'https://space.nxtgen-stack.com', 'Account service base address'),
  ('space_login_path', '/api/auth/login.php', 'Account service: sign in'),
  ('space_register_path', '/api/auth/register.php', 'Account service: sign up'),
  ('space_forgot_password_path', '/api/auth/password-reset-request.php', 'Account service: password reset request'),
  ('space_resend_verification_path', '/api/auth/resend-verify.php', 'Account service: resend the verification email'),
  ('space_google_oauth_path', '/api/auth/google-oauth.php', 'Account service: Google sign in'),
  ('space_verify_token_path', '/api/auth/verify-auto-token.php', 'Account service: verified email token'),
  ('space_product_key', 'convergence', 'Product key sent to the account and billing services'),
  ('space_billing_url', '', 'Billing page that accepts product, plan and billing_period. Empty shows Contact us instead'),
  ('space_security_url', '', 'Account security page. Empty hides the link'),
  ('logo_on_dark', '/brand/logo-on-dark.png', 'Logo for dark backgrounds'),
  ('logo_on_light', '/brand/logo-on-light.png', 'Logo for light backgrounds'),
  ('auth_background', '/space-bg.png', 'Background image of the sign-in pages')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS plans (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  name text NOT NULL,
  sort_order integer NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  monthly_price_cents integer CHECK (monthly_price_cents >= 0),
  yearly_price_cents integer CHECK (yearly_price_cents >= 0),
  contact_sales boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  contact_limit integer CHECK (contact_limit >= 0),
  seat_limit integer CHECK (seat_limit >= 0),
  ai_request_limit integer CHECK (ai_request_limit >= 0),
  email_send_limit integer CHECK (email_send_limit >= 0),
  workflow_message_limit integer CHECK (workflow_message_limit >= 0),
  provisional_fields text[] NOT NULL DEFAULT '{}',
  features text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plans_price_shape CHECK (
    (contact_sales AND monthly_price_cents IS NULL AND yearly_price_cents IS NULL)
    OR (NOT contact_sales AND monthly_price_cents IS NOT NULL AND yearly_price_cents IS NOT NULL)
  )
);

-- provisional_fields marks values the owner still has to confirm.
INSERT INTO plans (key, name, sort_order, monthly_price_cents, yearly_price_cents, contact_sales,
  contact_limit, seat_limit, ai_request_limit, email_send_limit, workflow_message_limit, provisional_fields, features) VALUES
  ('starter', 'Starter', 10, 4900, 47040, false, 2500, 1, 100, 3000, 500,
    ARRAY['email_send_limit','workflow_message_limit','features'],
    ARRAY['ai_revenue_assistance','crm_pipeline','consent_timeline','email_campaigns','analytics']),
  ('growth', 'Growth', 20, 19900, 191040, false, 25000, 5, 600, 30000, 5000,
    ARRAY['email_send_limit','workflow_message_limit','features'],
    ARRAY['ai_revenue_assistance','crm_pipeline','consent_timeline','email_campaigns','analytics',
      'ai_workflow_drafting','commerce','customer_success','developer_api','journey_orchestration','segmentation','support_nps']),
  ('agency', 'Agency', 30, 94900, 911040, false, 200000, 15, 4000, 200000, 50000,
    ARRAY['email_send_limit','workflow_message_limit','features'],
    ARRAY['ai_revenue_assistance','crm_pipeline','consent_timeline','email_campaigns','analytics',
      'ai_workflow_drafting','commerce','customer_success','developer_api','journey_orchestration','segmentation','support_nps',
      'loyalty','personalization','governance']),
  ('enterprise', 'Enterprise', 40, NULL, NULL, true, 1000000, 50, 15000, NULL, NULL,
    ARRAY['features'],
    ARRAY['ai_revenue_assistance','crm_pipeline','consent_timeline','email_campaigns','analytics',
      'ai_workflow_drafting','commerce','customer_success','developer_api','journey_orchestration','segmentation','support_nps',
      'loyalty','personalization','governance'])
ON CONFLICT (key) DO NOTHING;

-- Maps the plan names other services send to a catalog key. A NULL plan_key is a
-- known old name whose mapping the owner has not decided. Set it here to map it.
CREATE TABLE IF NOT EXISTS plan_aliases (
  alias text PRIMARY KEY CHECK (alias = lower(alias)),
  plan_key text REFERENCES plans(key) ON UPDATE CASCADE
);
INSERT INTO plan_aliases (alias, plan_key) VALUES
  ('starter', 'starter'), ('growth', 'growth'), ('agency', 'agency'), ('enterprise', 'enterprise'),
  ('professional', NULL), ('pro', NULL), ('unlimited', NULL)
ON CONFLICT (alias) DO NOTHING;

-- organizations.plan (the old enum) stays in place, unused by new code, so the
-- previous release keeps working while this one deploys and after a rollback.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_key text REFERENCES plans(key) ON UPDATE CASCADE;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_source text NOT NULL DEFAULT 'space';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_checked_at timestamptz;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS legacy_features boolean NOT NULL DEFAULT false;

DO $$
DECLARE old_value record;
BEGIN
  FOR old_value IN SELECT COALESCE(plan::text, '(empty)') AS plan, count(*) AS total FROM organizations GROUP BY 1 ORDER BY 1 LOOP
    RAISE NOTICE 'workspaces on old plan %: %', old_value.plan, old_value.total;
  END LOOP;
END $$;

-- starter and enterprise keep their name. professional and unlimited stay NULL,
-- which the app treats as a legacy plan without limits until the owner maps them.
UPDATE organizations SET plan_key = COALESCE(plan::text, 'starter')
  WHERE plan IS NULL OR plan::text IN ('starter', 'enterprise');
-- Workspaces that exist today keep every module they can open today.
UPDATE organizations SET legacy_features = true;
ALTER TABLE organizations ALTER COLUMN plan_key SET DEFAULT 'starter';

CREATE TABLE IF NOT EXISTS usage_counters (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  metric text NOT NULL CHECK (metric IN ('email_sends', 'workflow_messages', 'ai_requests')),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, period, metric)
);
INSERT INTO usage_counters (organization_id, period, metric, used)
  SELECT organization_id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 'email_sends', count(*)
  FROM email_deliveries
  WHERE accepted_at >= date_trunc('month', now() AT TIME ZONE 'UTC')
  GROUP BY organization_id
ON CONFLICT DO NOTHING;
INSERT INTO usage_counters (organization_id, period, metric, used)
  SELECT organization_id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 'workflow_messages', count(*)
  FROM workflow_step_executions
  WHERE step_type = 'send_email' AND status = 'completed'
    AND completed_at >= date_trunc('month', now() AT TIME ZONE 'UTC')
  GROUP BY organization_id
ON CONFLICT DO NOTHING;

ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_counters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS usage_counters_tenant_isolation ON usage_counters;
CREATE POLICY usage_counters_tenant_isolation ON usage_counters
  USING (organization_id = nxtgen_current_tenant())
  WITH CHECK (organization_id = nxtgen_current_tenant());
