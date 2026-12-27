COMMENT ON COLUMN organizations.plan_source IS NULL;
UPDATE app_settings SET value = '/api/auth/resend-verify.php', updated_at = now()
  WHERE key = 'space_resend_verification_path' AND value = '/api/auth/resend-verification.php';
INSERT INTO app_settings (key, value, description) VALUES
  ('space_unpaid_plan', 'starter', 'Plan name the account service gives every new account before any payment. A new workspace with it starts on the lowest plan. Empty trusts the name'),
  ('space_billing_url', '', 'Billing page that accepts product, plan and billing_period. Empty shows Contact us instead')
ON CONFLICT (key) DO NOTHING;
