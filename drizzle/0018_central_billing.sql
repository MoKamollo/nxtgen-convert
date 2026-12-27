-- Plans now come from the central billing service, never from the account service.
DELETE FROM app_settings WHERE key IN ('space_unpaid_plan', 'space_billing_url');

-- The address the other products use. The old one limits all customers together,
-- because every request reaches it from the same server.
UPDATE app_settings SET value = '/api/auth/resend-verification.php', updated_at = now()
  WHERE key = 'space_resend_verification_path' AND value = '/api/auth/resend-verify.php';

COMMENT ON COLUMN organizations.plan_source IS 'space: the starting plan. billing: set by the billing service. manual: set by the owner, and billing never changes it.';
