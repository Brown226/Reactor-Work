ALTER TABLE desktop_audit_event DROP COLUMN IF EXISTS direct_base_url;
ALTER TABLE model_calls DROP CONSTRAINT IF EXISTS model_calls_source_check;
DROP INDEX IF EXISTS model_calls_direct_event_idx;
ALTER TABLE model_calls DROP COLUMN IF EXISTS source;
