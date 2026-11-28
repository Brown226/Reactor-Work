DROP INDEX IF EXISTS models_provider_ref_idx;
ALTER TABLE models DROP COLUMN IF EXISTS provider_ref;
DROP TABLE IF EXISTS model_providers;
