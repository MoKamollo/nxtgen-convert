DROP TABLE IF EXISTS usage_counters;
ALTER TABLE organizations DROP COLUMN IF EXISTS legacy_features;
ALTER TABLE organizations DROP COLUMN IF EXISTS plan_overrides;
ALTER TABLE organizations DROP COLUMN IF EXISTS plan_checked_at;
ALTER TABLE organizations DROP COLUMN IF EXISTS plan_source;
ALTER TABLE organizations DROP COLUMN IF EXISTS plan_key;
DROP TABLE IF EXISTS plan_aliases;
DROP TABLE IF EXISTS plans;
DROP TABLE IF EXISTS app_settings;
