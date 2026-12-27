-- Verified sending domains, postal address, terms acceptance and import consent.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS postal_address text;

CREATE TABLE IF NOT EXISTS sending_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  domain text NOT NULL CHECK (domain = lower(domain)),
  provider text NOT NULL DEFAULT 'resend',
  provider_domain_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  dns_records jsonb NOT NULL DEFAULT '[]'::jsonb,
  addresses text[] NOT NULL DEFAULT '{}',
  created_by_user_id uuid REFERENCES users(id),
  verified_at timestamptz,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One workspace per domain, across all workspaces.
CREATE UNIQUE INDEX IF NOT EXISTS sending_domains_domain_uidx ON sending_domains (domain);
CREATE INDEX IF NOT EXISTS sending_domains_org_idx ON sending_domains (organization_id);

CREATE TABLE IF NOT EXISTS contact_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES users(id),
  file_name text,
  consent_basis text NOT NULL CHECK (consent_basis IN ('column', 'confirmation')),
  consent_statement text,
  total_rows integer NOT NULL DEFAULT 0,
  inserted_rows integer NOT NULL DEFAULT 0,
  skipped_rows integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contact_import_batches_org_idx ON contact_import_batches (organization_id, created_at DESC);

-- Written at sign-up, before a workspace exists, then claimed at first sign-in.
CREATE TABLE IF NOT EXISTS terms_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  terms_version text,
  terms_url text,
  privacy_url text,
  source text NOT NULL,
  ip_hash text,
  selected_plan_key text REFERENCES plans(key) ON UPDATE CASCADE,
  selected_billing_period text CHECK (selected_billing_period IN ('monthly', 'yearly')),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz
);
CREATE INDEX IF NOT EXISTS terms_acceptances_email_idx ON terms_acceptances (email_hash, accepted_at DESC);
CREATE INDEX IF NOT EXISTS terms_acceptances_user_idx ON terms_acceptances (user_id);

ALTER TABLE users ALTER COLUMN timezone DROP DEFAULT;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['sending_domains', 'contact_import_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_tenant_isolation', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (organization_id = nxtgen_current_tenant()) WITH CHECK (organization_id = nxtgen_current_tenant())',
      table_name || '_tenant_isolation', table_name);
  END LOOP;
END $$;
