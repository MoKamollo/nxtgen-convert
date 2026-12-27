ALTER TABLE users ALTER COLUMN timezone SET DEFAULT 'America/New_York';
DROP TABLE IF EXISTS terms_acceptances;
DROP TABLE IF EXISTS contact_import_batches;
DROP TABLE IF EXISTS sending_domains;
ALTER TABLE organizations DROP COLUMN IF EXISTS postal_address;
